// Tokenized stocks, ETFs and commodities (real-world assets) in the wallet, from CoinGecko's /rwas endpoints.
//
// The index: which Solana token addresses are real-world assets. CoinGecko lists each issuer's tokens with their contract
// address per chain (/rwas/issuers/{id}), but an issuer's token does not name the asset it tracks, so we match each token
// to an asset from /rwas/list by its symbol and name (our own matching, below). A match is only a candidate: rwaFor
// confirms it by finding the token's address among the asset's own tokens (/rwas/{id}?tokens=true) before anything is
// shown, so a wrong match costs one call and shows nothing. The index is 1 + issuers + 1 calls (36 on Dec 3 2026), each
// cached for 24 hours through the reader's cache, so about 36 CoinGecko calls a day however many runs there are.
//
// Per run, for each held asset: one /rwas/{id} call (cached 5 minutes) for CoinGecko's price of the asset and its other
// issuers' tokens, and one /simple/price call for all those other tokens together (cached 2 minutes).
import type { CallRecord } from "./calls";
import type { CoinGecko } from "./cg";
import { heldUi } from "./policy";
import type { RwaInfo, WalletSnapshot } from "./types";

const DAY = 86_400;
const ASSET_TTL = 300;
const PRICE_TTL = 120;
/** At most this many held assets are looked up in one run (the largest holdings first). */
export const MAX_RWA_PER_RUN = 10;
/** A price at least this far from CoinGecko's price for the asset is treated as a different unit (a gram of gold against
 * an ounce, a wrapped share), never as a premium. Our own rule. */
export const COMPARABLE_RATIO = 0.5;
/** Prices of other issuers' tokens older than this are left out. Our own rule. */
export const MAX_PRICE_AGE_SECONDS = DAY;

type Num = number | null;
const num = (v: unknown): Num => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};
const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

// ----------------------------------------------------------------------------------------------- parsers (pure)

export type RwaIssuerRef = { id: string; name: string };
export type RwaToken = { coinId: string; symbol: string; name: string; platforms: Record<string, string>; issuer?: RwaIssuerRef };
export type RwaIssuer = { id: string; name: string; tokens: RwaToken[] };
export type RwaListItem = { id: string; symbol: string; name: string; kind: string };
export type RwaAsset = { id: string; symbol: string; name: string; kind: string; tokens: RwaToken[]; priceUsd: Num; lastUpdated: string | null };

function parseToken(t: unknown): RwaToken | null {
  if (!isObj(t)) return null;
  const platforms: Record<string, string> = {};
  if (isObj(t.platforms)) for (const [k, v] of Object.entries(t.platforms)) if (typeof v === "string" && v) platforms[k] = v;
  const iss = isObj(t.issuer_details) ? { id: str(t.issuer_details.id), name: str(t.issuer_details.name) } : undefined;
  return { coinId: str(t.id), symbol: str(t.symbol), name: str(t.name), platforms, issuer: iss?.id ? iss : undefined };
}

/** /rwas/issuers/list: [{ id, name }] */
export function parseIssuersList(body: unknown): RwaIssuerRef[] {
  return (Array.isArray(body) ? body : []).filter(isObj).map((i) => ({ id: str(i.id), name: str(i.name) })).filter((i) => i.id);
}

/** /rwas/issuers/{id}: { id, name, tokens: [{ id, symbol, name, platforms }] } */
export function parseIssuer(body: unknown): RwaIssuer | null {
  if (!isObj(body) || !body.id) return null;
  const tokens = (Array.isArray(body.tokens) ? body.tokens : []).map(parseToken).filter((t): t is RwaToken => !!t);
  return { id: str(body.id), name: str(body.name), tokens };
}

/** /rwas/list: [{ id, symbol, name, asset_type }] */
export function parseRwaList(body: unknown): RwaListItem[] {
  return (Array.isArray(body) ? body : [])
    .filter(isObj)
    .map((r) => ({ id: str(r.id), symbol: str(r.symbol), name: str(r.name), kind: str(r.asset_type) }))
    .filter((r) => r.id && r.name);
}

/** /rwas/{id}?tokens=true&tokenized_market_data=true */
export function parseRwaAsset(body: unknown): RwaAsset | null {
  if (!isObj(body) || !body.id) return null;
  const md = isObj(body.tokenized_market_data) ? body.tokenized_market_data : {};
  return {
    id: str(body.id),
    symbol: str(body.symbol),
    name: str(body.name),
    kind: str(body.asset_type),
    tokens: (Array.isArray(body.tokens) ? body.tokens : []).map(parseToken).filter((t): t is RwaToken => !!t),
    priceUsd: num(md.current_price),
    lastUpdated: (md.last_updated as string | undefined) ?? (body.last_updated as string | undefined) ?? null,
  };
}

export type SimplePrice = { usd: Num; vol24h: Num; at: number | null };

/** /simple/price?ids=…&vs_currencies=usd&include_24hr_vol=true&include_last_updated_at=true:
 * { coinId: { usd, usd_24h_vol, last_updated_at } } */
export function parseSimplePrices(body: unknown): Record<string, SimplePrice> {
  const out: Record<string, SimplePrice> = {};
  if (!isObj(body)) return out;
  for (const [id, v] of Object.entries(body)) if (isObj(v)) out[id] = { usd: num(v.usd), vol24h: num(v.usd_24h_vol), at: num(v.last_updated_at) };
  return out;
}

// ----------------------------------------------------------------------------------------------- matching (pure)

// Words that say how a token is wrapped or what kind of company it is, not which asset it is.
const NOISE = new Set(
  "xstock xstocks prestocks prestock tokenized stock stocks token tokens the inc corp corporation company co ltd plc holdings holding group sa nv ag class adr etf trust fund shares pre ipo coin".split(" "),
);

function words(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/•/g, " ")
    .replace(/&/g, " and ")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}
const core = (s: string) => words(s).filter((w) => !NOISE.has(w));

/** Tickers an issuer's token symbol may carry: "tslax" (xStocks), "tslaon" (Ondo), "tkalshi" (Tessera), "rtsla" (Reality). */
function tickers(symbol: string): string[] {
  const s = symbol.toLowerCase();
  const out = [s];
  for (const suf of ["x", "on"]) if (s.endsWith(suf) && s.length > suf.length) out.push(s.slice(0, -suf.length));
  for (const pre of ["t", "pre", "r", "eq"]) if (s.startsWith(pre) && s.length > pre.length) out.push(s.slice(pre.length));
  return [...new Set(out)];
}

export type RwaMatch = "symbol_and_name" | "name" | "commodity" | "symbol";

export type RwaLookup = { bySymbol: Map<string, RwaListItem[]>; byCore: Map<string, RwaListItem[]>; commodities: RwaListItem[] };

export function rwaLookup(list: RwaListItem[]): RwaLookup {
  const bySymbol = new Map<string, RwaListItem[]>();
  const byCore = new Map<string, RwaListItem[]>();
  for (const r of list) {
    const s = r.symbol.toLowerCase();
    bySymbol.set(s, [...(bySymbol.get(s) ?? []), r]);
    const c = core(r.name).join(" ");
    if (c) byCore.set(c, [...(byCore.get(c) ?? []), r]);
  }
  return { bySymbol, byCore, commodities: list.filter((r) => r.kind === "commodity" && core(r.name).length > 0) };
}

/**
 * The assets an issuer's token may track, best first (our own matching; rwaFor confirms the first before use):
 * 1. a ticker in its symbol names an asset whose name starts with the same word ("tslax", "Tesla xStock" → tesla);
 * 2. its name without wrapper words equals an asset's ("Galaxy Entertainment xStock" → galaxy-entertainment);
 * 3. its name ends with a commodity's ("PAX Gold" → gold);
 * 4. a ticker in its symbol names an asset ("amdx" → amd).
 */
export function matchRwa(token: Pick<RwaToken, "symbol" | "name">, lookup: RwaLookup): { matches: RwaListItem[]; how: RwaMatch } | null {
  const c = core(token.name);
  const uniq = (xs: RwaListItem[]) => xs.filter((r, i) => xs.findIndex((y) => y.id === r.id) === i);
  const bySym = tickers(token.symbol).flatMap((t) => lookup.bySymbol.get(t) ?? []);
  if (c.length) {
    const both = bySym.filter((r) => {
      const rc = core(r.name);
      return rc.length > 0 && (rc[0] === c[0] || rc[0].startsWith(c[0]) || c[0].startsWith(rc[0]));
    });
    if (both.length) return { matches: uniq(both), how: "symbol_and_name" };
    const named = lookup.byCore.get(c.join(" ")) ?? [];
    if (named.length) return { matches: uniq(named), how: "name" };
    const commodity = lookup.commodities.filter((r) => {
      const rc = core(r.name);
      return rc.length <= c.length && rc.every((w, i) => c[c.length - rc.length + i] === w);
    });
    if (commodity.length) return { matches: uniq(commodity), how: "commodity" };
  }
  if (bySym.length) return { matches: uniq(bySym), how: "symbol" };
  return null;
}

// ----------------------------------------------------------------------------------------------- index

export type RwaIndexEntry = {
  rwaId: string; // CoinGecko RWA id of the best match, e.g. "tesla"
  name: string; // the asset: "Tesla"
  kind: string; // "stock" | "etf" | "commodity"
  issuer: string; // "xStocks"
  issuerId: string; // "xstocks-ecosystem"
  coinId: string; // the token's own CoinGecko coin id: "tesla-xstock"
  tokenName: string; // "Tesla xStock"
  alternates: string[]; // other candidate RWA ids, tried in order when the first is not confirmed
  how: RwaMatch;
};

export type RwaIndex = {
  byMint: Record<string, RwaIndexEntry>; // Solana token address -> entry
  calls: { issuersList: string | null; list: string | null; issuers: Record<string, string> }; // call ids of this run
  records: CallRecord[];
  solanaTokens: number; // Solana tokens the issuers list
  unmatched: number; // of those, how many we could not match to an asset
  failedIssuers: string[];
};

/** Builds the index from parsed answers (pure, so it can be tested on recorded or synthetic issuer answers). */
export function buildRwaIndex(issuers: RwaIssuer[], list: RwaListItem[]): Pick<RwaIndex, "byMint" | "solanaTokens" | "unmatched"> {
  const lookup = rwaLookup(list);
  const byMint: Record<string, RwaIndexEntry> = {};
  let solanaTokens = 0;
  let unmatched = 0;
  for (const iss of issuers) {
    for (const t of iss.tokens) {
      const mint = t.platforms.solana;
      if (!mint) continue;
      solanaTokens++;
      const m = matchRwa(t, lookup);
      if (!m) {
        unmatched++;
        continue;
      }
      const [best, ...rest] = m.matches;
      if (Object.hasOwn(byMint, mint)) continue; // the same address listed twice: keep the first issuer's
      byMint[mint] = {
        rwaId: best.id,
        name: best.name,
        kind: best.kind,
        issuer: iss.name,
        issuerId: iss.id,
        coinId: t.coinId,
        tokenName: t.name,
        alternates: rest.slice(0, 2).map((r) => r.id),
        how: m.how,
      };
    }
  }
  return { byMint, solanaTokens, unmatched };
}

/**
 * Which Solana tokens CoinGecko knows as real-world assets: /rwas/issuers/list, then /rwas/issuers/{id} for every issuer,
 * then /rwas/list, each cached 24 hours. A failed issuer is left out; a failed list leaves the index empty.
 */
export async function rwaIndex(cg: CoinGecko): Promise<RwaIndex> {
  const records: CallRecord[] = [];
  const calls: RwaIndex["calls"] = { issuersList: null, list: null, issuers: {} };
  const empty = (failedIssuers: string[] = []): RwaIndex => ({ byMint: {}, calls, records, solanaTokens: 0, unmatched: 0, failedIssuers });
  const keep = (e: unknown) => {
    const rec = (e as { record?: CallRecord }).record;
    if (rec) records.push(rec);
  };

  let refs: RwaIssuerRef[];
  try {
    const r = await cg.request<unknown>("who issues tokenized stocks", "/rwas/issuers/list", "/rwas/issuers/list", {}, { cacheTtl: DAY });
    records.push(r.call);
    calls.issuersList = r.call.id;
    refs = parseIssuersList(r.data);
  } catch (e) {
    keep(e);
    return empty();
  }

  const [issuerResults, listResult] = await Promise.all([
    Promise.allSettled(
      refs.map((ref) => cg.request<unknown>(`tokens issued by ${ref.name || ref.id}`, `/rwas/issuers/${encodeURIComponent(ref.id)}`, "/rwas/issuers/{id}", {}, { cacheTtl: DAY })),
    ),
    cg.request<unknown>("every tokenized stock, ETF and commodity", "/rwas/list", "/rwas/list", {}, { cacheTtl: DAY }).then(
      (r) => ({ ok: true as const, r }),
      (e: unknown) => ({ ok: false as const, e }),
    ),
  ]);

  const issuers: RwaIssuer[] = [];
  const failedIssuers: string[] = [];
  issuerResults.forEach((res, i) => {
    if (res.status === "fulfilled") {
      records.push(res.value.call);
      const parsed = parseIssuer(res.value.data);
      if (parsed) {
        issuers.push(parsed);
        calls.issuers[parsed.id] = res.value.call.id;
      } else failedIssuers.push(refs[i].id);
    } else {
      keep(res.reason);
      failedIssuers.push(refs[i].id);
    }
  });
  if (!listResult.ok) {
    keep(listResult.e);
    return empty(failedIssuers);
  }
  records.push(listResult.r.call);
  calls.list = listResult.r.call.id;
  return { ...buildRwaIndex(issuers, parseRwaList(listResult.r.data)), calls, records, failedIssuers };
}

// ----------------------------------------------------------------------------------------------- per wallet

/** Where the asset itself trades, for the market-hours fact. Our own reading of CoinGecko's fields. */
export type RwaListing = "us" | "non_us" | "private" | "none";

/**
 * RwaInfo plus the detail the card needs to cite each number exactly. Structurally an RwaInfo (it can be stored in
 * WalletSnapshot.rwa); the detector falls back to RwaInfo.callIds when these extras are missing.
 */
export type RwaVersion = RwaInfo["otherIssuers"][number] & { coinId?: string; volume24hUsd?: number | null };

export type RwaDetail = Omit<RwaInfo, "otherIssuers"> & {
  otherIssuers: RwaVersion[]; // each also carries its coin id and 24-hour volume (null when CoinGecko gave none)
  issuerId?: string;
  rwaSymbol?: string;
  listing?: RwaListing;
  referenceAt?: string | null;
  calls?: { issuer: string[]; asset: string | null; others: string | null; market: string | null };
};

/** "us" for US-listed stocks and ETFs, "non_us" for symbols with an exchange suffix ("0700.hk", "7203.t"), "private"
 * for pre-IPO assets, "none" for commodities. */
export function listingOf(asset: Pick<RwaAsset, "id" | "symbol" | "name" | "kind">): RwaListing {
  if (asset.kind === "commodity") return "none";
  if (/pre-?ipo/i.test(asset.name) || /-pre-ipo$/.test(asset.id)) return "private";
  if (/\.[a-z]{1,3}$/i.test(asset.symbol)) return "non_us";
  if (asset.kind === "stock" || asset.kind === "etf") return "us";
  return "none";
}

/** Signed percent of `price` against `reference`: +2 means 2% above. Null when either is missing or not comparable. */
export function premiumPct(price: Num | undefined, reference: Num | undefined): number | null {
  if (price == null || reference == null || !Number.isFinite(price) || !Number.isFinite(reference) || price <= 0 || reference <= 0) return null;
  const ratio = price / reference;
  if (ratio < 1 - COMPARABLE_RATIO || ratio > 1 + COMPARABLE_RATIO) return null;
  return Math.round(((price - reference) / reference) * 100 * 1e6) / 1e6; // rounded so 102 against 100 is exactly 2
}

function heldValue(mint: string, snapshot: WalletSnapshot): number | null {
  const price = snapshot.markets[mint]?.priceUsd;
  if (price == null || !Number.isFinite(price)) return null;
  const ui = snapshot.accounts.filter((a) => a.mint === mint && a.owner === snapshot.wallet).reduce((s, a) => s + heldUi(a), 0);
  return ui * price;
}

/** The address a token is best named by: its Solana mint when it has one, otherwise its first chain's. */
function preferredPlatform(t: RwaToken): { network?: string; mint?: string } {
  if (t.platforms.solana) return { network: "solana", mint: t.platforms.solana };
  const [network, mint] = Object.entries(t.platforms)[0] ?? [];
  return { network, mint };
}

/**
 * For the held tokens that are real-world assets: this token's price (from the snapshot), CoinGecko's price for the
 * asset, and the other issuers' versions with their prices. A token is only returned when the asset's own token list
 * names its address, so an index mismatch shows nothing.
 */
export async function rwaFor(
  mints: string[],
  snapshot: WalletSnapshot,
  cg: CoinGecko,
  index?: RwaIndex,
  now: () => number = Date.now,
): Promise<{ rwa: Record<string, RwaDetail>; records: CallRecord[]; index: RwaIndex }> {
  const idx = index ?? (await rwaIndex(cg));
  const records: CallRecord[] = index ? [] : [...idx.records];
  const keep = (e: unknown) => {
    const rec = (e as { record?: CallRecord }).record;
    if (rec) records.push(rec);
  };
  const held = [...new Set(mints)]
    .filter((m) => Object.hasOwn(idx.byMint, m))
    .map((m) => ({ mint: m, value: heldValue(m, snapshot) }))
    .sort((a, b) => (b.value ?? -1) - (a.value ?? -1))
    .slice(0, MAX_RWA_PER_RUN);

  const assetCache = new Map<string, Promise<{ asset: RwaAsset | null; call: string | null }>>();
  const fetchAsset = (id: string) => {
    if (!assetCache.has(id)) {
      assetCache.set(
        id,
        cg
          .request<unknown>(`tokenized versions of ${id}`, `/rwas/${encodeURIComponent(id)}`, "/rwas/{id}", { tokens: "true", tokenized_market_data: "true" }, { cacheTtl: ASSET_TTL })
          .then(
            (r) => {
              records.push(r.call);
              return { asset: parseRwaAsset(r.data), call: r.call.id };
            },
            (e: unknown) => {
              keep(e);
              return { asset: null, call: null };
            },
          ),
      );
    }
    return assetCache.get(id)!;
  };

  // Confirm each match: the asset's own tokens must name this address on Solana.
  const confirmed: { mint: string; entry: RwaIndexEntry; asset: RwaAsset; assetCall: string }[] = [];
  await Promise.all(
    held.map(async ({ mint }) => {
      const entry = idx.byMint[mint];
      for (const id of [entry.rwaId, ...entry.alternates]) {
        const { asset, call } = await fetchAsset(id);
        if (asset && call && asset.tokens.some((t) => t.platforms.solana === mint)) {
          confirmed.push({ mint, entry, asset, assetCall: call });
          return;
        }
      }
    }),
  );

  // One price call for every other issuer's token across the held assets.
  const otherTokens = (c: (typeof confirmed)[number]) => {
    const own = c.asset.tokens.find((t) => t.platforms.solana === c.mint);
    const ownIssuer = own?.issuer?.id ?? c.entry.issuerId;
    return c.asset.tokens.filter((t) => t.platforms.solana !== c.mint && (t.issuer?.id ?? "") !== ownIssuer && Object.keys(t.platforms).length > 0);
  };
  const ids = [...new Set(confirmed.flatMap((c) => otherTokens(c).map((t) => t.coinId)).filter(Boolean))].sort().slice(0, 500);
  let prices: Record<string, SimplePrice> = {};
  let priceCall: string | null = null;
  if (ids.length) {
    try {
      const r = await cg.request<unknown>(`prices of ${ids.length} other tokenized versions`, "/simple/price", "/simple/price", { ids: ids.join(","), vs_currencies: "usd", include_24hr_vol: "true", include_last_updated_at: "true" }, { cacheTtl: PRICE_TTL });
      records.push(r.call);
      priceCall = r.call.id;
      prices = parseSimplePrices(r.data);
    } catch (e) {
      keep(e);
    }
  }
  const fresh = (p: SimplePrice | undefined): Num => {
    if (!p || p.usd === null || p.usd <= 0) return null;
    if (p.at !== null && now() / 1000 - p.at > MAX_PRICE_AGE_SECONDS) return null;
    return p.usd;
  };

  const rwa: Record<string, RwaDetail> = {};
  for (const c of confirmed.sort((a, b) => (a.mint < b.mint ? -1 : 1))) {
    const issuerCall = idx.calls.issuers[c.entry.issuerId];
    const marketCall = snapshot.callIds.markets[c.mint] ?? null;
    const issuerIds = [issuerCall, idx.calls.list].filter((x): x is string => !!x);
    const others: RwaVersion[] = otherTokens(c).map((t) => {
      const priceUsd = fresh(prices[t.coinId]);
      return { issuer: t.issuer?.name || "an unnamed issuer", ...preferredPlatform(t), priceUsd, coinId: t.coinId, volume24hUsd: priceUsd === null ? null : (prices[t.coinId]?.vol24h ?? null) };
    });
    rwa[c.mint] = {
      mint: c.mint,
      rwaId: c.asset.id,
      name: c.asset.name || c.entry.name,
      kind: c.asset.kind || c.entry.kind,
      issuer: c.entry.issuer,
      otherIssuers: others,
      priceUsd: snapshot.markets[c.mint]?.priceUsd ?? null,
      referenceUsd: c.asset.priceUsd,
      callIds: [...new Set([...issuerIds, c.assetCall, ...(priceCall && others.length ? [priceCall] : []), ...(marketCall ? [marketCall] : [])])],
      issuerId: c.entry.issuerId,
      rwaSymbol: c.asset.symbol,
      listing: listingOf(c.asset),
      referenceAt: c.asset.lastUpdated,
      calls: { issuer: issuerIds, asset: c.assetCall, others: others.length ? priceCall : null, market: marketCall },
    };
  }
  return { rwa, records, index: idx };
}
