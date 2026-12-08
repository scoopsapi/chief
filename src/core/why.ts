// Why a holding moved, for the brief and the holdings list: the "why did it move" case file, run on the holding's own
// move over the last day, reduced to what the page and the brief need. Every finding is code's, from CoinGecko's data.
import { investigate } from "./investigate";
import type { CoinGecko } from "./cg";
import type { RwaDetail } from "./rwa";
import type { HoldingWhy, WalletSnapshot } from "./types";

import { WHY_VERSION } from "./whyFresh";
export { WHY_FRESH_MS, WHY_VERSION, whyIsFresh } from "./whyFresh";
/** The most holdings one run looks into on its own: the day's biggest movers, as many as the brief lists. */
export const WHYS_PER_RUN = 3;
/** The state keeps at most this many looks, the newest. */
export const WHYS_KEEP = 16;

/** Our rules for a tokenized stock: its other versions moving at least this much, the same way and at least half as far,
 * means the asset itself moved. This token moving at least ASSET_MIN_PCT and at least that far (and half its own move)
 * away from them means it moved on its own market. */
export const ASSET_MIN_PCT = 3;

const pctWords = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(Math.abs(n) >= 10 ? 0 : 1)}%`;
const sizeWords = (n: number) => pctWords(Math.abs(n)).replace(/^\+/, "");
const SOL_MINT = "So11111111111111111111111111111111111111112";
const SLUG = /^[a-z0-9][a-z0-9._-]{0,80}$/;
/** The case file's "nothing explains it" verdicts, with or without a headline. */
const QUIET = /^(no clear cause|nothing in its trades, holders or sector explains it)/i;
/** "Nothing in its trades ... but it is in the news: "…" (Source)" becomes "It is in the news: "…" (Source)", for a list
 * under another answer; null when the text has no headline. */
export function newsOnly(text: string): string | null {
  const m = /^nothing in its trades, holders or sector explains it, but it is in the news: (.+)$/i.exec(text);
  return m ? `It is in the news: ${m[1]}` : null;
}

/** One price call's limits, the investigation's own: a 15-second timeout and one retry on a 429, a 5xx or a network
 * error. A call that fails twice costs 2 credits (every attempt that reaches CoinGecko counts) and at most about 31
 * seconds; a cached answer costs nothing. */
const PRICE_CALL = { cacheTtl: 300, timeoutMs: 15_000, retries: 1 } as const;
/** A move this close to zero has no direction (whyFresh's flat band). */
const FLAT_PCT = 1;
/** "moved only +0.4%" for a smaller move the same way or a flat one; "went the other way (+20%)" for an opposite one.
 * Called only for an "own market" answer, where a move the same way is under half the token's, so "only" is true. */
const otherMoveWords = (who: string, pct: number, own: number, versions?: number) =>
  Math.abs(pct) >= FLAT_PCT && Math.sign(pct) !== Math.sign(own)
    ? `${who} went the other way (${pctWords(pct)} over the day${versions ? `, the middle of ${versions}` : ""})`
    : `${who} moved only ${pctWords(pct)} over the day${versions ? ` (the middle of ${versions})` : ""}`;

/** How the coin a wrapped or bridged token stands for moved over 24 hours: one CoinGecko price call (1 credit), cached
 * for 5 minutes and shared by every wallet that holds a copy of it. */
export async function coinMove(coinId: string, name: string, cg: CoinGecko): Promise<{ pct: number; callId: string } | null> {
  if (!SLUG.test(coinId)) return null;
  const r = await cg.request<Record<string, { usd_24h_change?: number | null }>>(
    `how ${name} itself moved in 24 hours`,
    "/simple/price",
    "/simple/price",
    { ids: coinId, vs_currencies: "usd", include_24hr_change: "true" },
    PRICE_CALL,
  );
  const pct = r.data?.[coinId]?.usd_24h_change;
  return typeof pct === "number" && Number.isFinite(pct) ? { pct, callId: r.call.id } : null;
}

/** How the other tokenized versions of the same asset moved over 24 hours (their median), from CoinGecko's coin prices. */
export async function assetMove(rwa: RwaDetail, cg: CoinGecko): Promise<{ medianPct: number; versions: number; callId: string } | null> {
  const ids = [...new Set(rwa.otherIssuers.map((o) => o.coinId).filter((x): x is string => typeof x === "string" && /^[a-z0-9][a-z0-9._-]{0,80}$/.test(x)))].slice(0, 20);
  if (ids.length < 2) return null;
  const r = await cg.request<Record<string, { usd_24h_change?: number | null }>>(
    `how other tokenized versions of ${rwa.name || "this asset"} moved in 24 hours`,
    "/simple/price",
    "/simple/price",
    { ids: ids.join(","), vs_currencies: "usd", include_24hr_change: "true" },
    PRICE_CALL,
  );
  const changes = ids.map((id) => r.data?.[id]?.usd_24h_change).filter((x): x is number => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (changes.length < 2) return null;
  const mid = Math.floor(changes.length / 2);
  const medianPct = changes.length % 2 ? changes[mid] : (changes[mid - 1] + changes[mid]) / 2;
  return { medianPct, versions: changes.length, callId: r.call.id };
}

export async function explainHolding(
  mint: string,
  snapshot: WalletSnapshot,
  move: { changePct: number | null; priceUsd: number | null },
  deps: { cg: CoinGecko; now?: () => Date },
  rwa?: RwaDetail,
  market?: { solChangePct: number | null; mood?: string | null },
): Promise<HoldingWhy> {
  const now = deps.now?.() ?? new Date();
  const c = await investigate(
    { mint, snapshot, trigger: { kind: "move", changePct: move.changePct ?? 0, windowMinutes: 1440, fromUsd: null, toUsd: move.priceUsd, at: now.toISOString() } },
    { cg: deps.cg, now: deps.now },
  );
  const main = c.facts.find((f) => f.label === "what we found (our rules)");
  const sentence = (t: string) => (t ? t[0].toUpperCase() + t.slice(1) : t);
  const causes = c.facts.filter((f) => f.label === "also behind the move (our rules)").map((f) => sentence(String(f.display)));
  const context = c.facts.filter((f) => f.label === "context (our rules)").map((f) => sentence(String(f.display)));
  let also = [...causes, ...context];
  let verdict = main ? sentence(String(main.display)) : "No clear cause found in what CoinGecko shows.";
  const callIds = [...new Set(c.facts.flatMap((f) => f.callIds))];
  const mainQuiet = QUIET.test(verdict);
  const news = newsOnly(verdict);
  // The asset or coin itself is the answer: nothing else may explain the same move another way ("it barely traded",
  // one wallet, big sells or buys, its sector, "it moved alone"). Warnings a holder should still see are not other
  // explanations of the price, so they stay under the answer, first: liquidity pulled, holders leaving (as the main
  // finding or a further one). Then the headline and plain context.
  const WARNING = /^(liquidity was pulled|holders are leaving)/i;
  const priceOfSomethingElse = (v: string) => {
    const warnings = [...(!mainQuiet && WARNING.test(verdict) ? [verdict] : []), ...causes.filter((t) => WARNING.test(t))];
    also = [...warnings, ...(news ? [news] : []), ...context.filter((t) => !/^it moved alone/i.test(t))];
    verdict = v;
  };
  // Not the asset's or coin's price: the chain's own findings explain this token's own market, so they follow.
  const ownMarket = (v: string) => {
    also = [...(mainQuiet ? [] : [verdict]), ...(news ? [news] : []), ...also];
    verdict = v;
  };
  // A tokenized stock: did the asset itself move, or only this version of it?
  if (rwa && move.changePct !== null) {
    const a = await assetMove(rwa, deps.cg).catch(() => null);
    if (a) {
      const name = rwa.name || "the asset";
      const own = move.changePct;
      const same = Math.sign(a.medianPct) === Math.sign(own) && Math.abs(a.medianPct) >= ASSET_MIN_PCT && Math.abs(a.medianPct) >= Math.abs(own) / 2;
      callIds.push(a.callId);
      if (same) {
        priceOfSomethingElse(`${name} itself moved: its other tokenized versions moved ${pctWords(a.medianPct)} over the day too (the middle of ${a.versions}), so this is the price of ${name}, not this token's own market.`);
      } else if (Math.abs(own) >= ASSET_MIN_PCT && Math.abs(own - a.medianPct) >= Math.max(ASSET_MIN_PCT, Math.abs(own) / 2)) {
        ownMarket(`Not ${name}'s price: ${otherMoveWords("its other tokenized versions", a.medianPct, own, a.versions)}, so this ${pctWords(own)} is this token's own market.`);
      }
    }
  }
  // A wrapped or bridged copy of a coin (Zcash on Solana): the same question, against the coin itself. Our rule, the
  // tokenized stock's: the coin moving the same way, at least ASSET_MIN_PCT and at least half as far, is the answer.
  const tracks = c.caseFile?.subject.tracks;
  if (!rwa && tracks && mint !== SOL_MINT && move.changePct !== null) {
    const k = await coinMove(tracks.coinId, tracks.name, deps.cg).catch(() => null);
    if (k) {
      const own = move.changePct;
      const name = tracks.name;
      const standsFor = `This token stands for ${name}${tracks.coinId === "solana" ? "" : " on Solana"}`;
      callIds.push(k.callId);
      if (Math.sign(k.pct) === Math.sign(own) && Math.abs(k.pct) >= ASSET_MIN_PCT && Math.abs(k.pct) >= Math.abs(own) / 2) {
        priceOfSomethingElse(`${standsFor}, and ${name} itself ${k.pct < 0 ? "fell" : "rose"} ${sizeWords(k.pct)} over the day, so this is ${name}'s price, not this token's own market.`);
      } else if (Math.abs(own) >= ASSET_MIN_PCT && Math.abs(own - k.pct) >= Math.max(ASSET_MIN_PCT, Math.abs(own) / 2)) {
        ownMarket(`Not ${name}'s price: ${standsFor.replace(/^This/, "this")}, but ${otherMoveWords(`${name} itself`, k.pct, own)}, so this ${pctWords(own)} is this token's own market.`);
      }
    }
  }
  // Nothing token-specific behind it: did it simply move with the market? SOL itself moves with the whole market; another
  // token counts as "with the market" when it moved the same way as SOL, between half and twice as far. Our rule.
  const sol = market?.solChangePct ?? null;
  // A token that barely traded but simply moved with SOL gets the market answer too: its few trades only followed it.
  // Only when nothing token-specific was found beside it (its sector moving the same way is not token-specific).
  const thin = /^it barely traded/i.test(verdict) && causes.every((t) => /^it moved with its sector/i.test(t));
  const quiet = QUIET.test(verdict) || thin;
  if (quiet && move.changePct !== null && sol !== null && Math.abs(sol) >= ASSET_MIN_PCT) {
    const own = move.changePct;
    const mood = market?.mood ? ` Bumpwise Traders' desk reads the market as ${market.mood}.` : "";
    const before = verdict;
    if (mint === SOL_MINT) {
      verdict = `It moved with the wider market; nothing in its own trades stands out.${mood}`;
    } else if (Math.sign(own) === Math.sign(sol) && Math.abs(own) >= Math.abs(sol) / 2 && Math.abs(own) <= Math.abs(sol) * 2) {
      verdict = `It moved with the market: SOL itself moved ${pctWords(sol)} over the day, and nothing token-specific stands out.${mood}`;
    }
    // Keep any headline next to the market reading.
    const headline = verdict !== before ? newsOnly(before) : null;
    if (headline) also.unshift(headline);
  }
  // A small day's move with nothing behind it is just that: say so rather than "no clear cause".
  if (move.changePct !== null && Math.abs(move.changePct) < ASSET_MIN_PCT && /^no clear cause/i.test(verdict)) {
    verdict = "A small move for one day: nothing in its trades, holders, news or sector stands out.";
  }
  return {
    v: WHY_VERSION,
    mint,
    ...(c.subject.symbol ? { symbol: c.subject.symbol } : {}),
    at: now.toISOString(),
    windowMinutes: 1440,
    changePct: move.changePct,
    verdict,
    also: also.slice(0, 3),
    checked: (c.caseFile?.sections ?? []).filter((s) => s.id !== "price").map((s) => ({ title: s.title, finding: s.finding, status: s.status })),
    callIds: [...new Set(callIds)],
  };
}

/** Keeps the newest looks, at most WHYS_KEEP. */
export function keepWhys(all: Record<string, HoldingWhy>, add: HoldingWhy[]): Record<string, HoldingWhy> {
  const merged = { ...all };
  for (const w of add) merged[w.mint] = w;
  return Object.fromEntries(Object.values(merged).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, WHYS_KEEP).map((w) => [w.mint, w]));
}
