// Standing orders: rules the person wrote in plain words (see ../orders.ts), checked on every run. Each tripped order
// makes one candidate of kind "order". Orders about a held token's price or cost sell the whole holding to USDC
// through the same swap path and caps as exit cards; a share cap on one token sells only the part above the cap; a
// share cap on a category and a minimum SOL balance are information only. A tripped order stays quiet for 24 hours
// unless its numbers get worse by a set step or a new token crosses its line; the caller saves the updates returned.
import { heldUi, holdingValueUsd, swapSlippageCapBps, symbolOf, tokenLabel, uiScale, unsellable } from "../policy";
import type { TokenAccount } from "../helius";
import { USDC_MINT } from "../jupiter";
import { WSOL_MINT } from "../cg";
import { DEFAULT_THRESHOLDS, type Candidate, type CandidateAction, type OrderRule, type OrderScope, type StandingOrder, type WalletSnapshot } from "../types";
import { FactList, LAMPORTS_PER_SOL, formatSol, formatUi, formatUsd, formatUsdRule, ids, toBigInt } from "./format";
import { thinMarketMints } from "../portfolio";

// ------------------------------------------------------------------------------------------- categories

/**
 * The categories a standing order may name, ours. CoinGecko's onchain token info gives each token category ids
 * (`gt_category_ids`, e.g. dogwifhat: "with-something", "dog", "animal"), and a meme coin is often tagged by its theme
 * rather than "meme", so each of our categories matches a few of CoinGecko's ids.
 */
export const ORDER_CATEGORIES: readonly { id: string; label: string; matches: readonly string[] }[] = [
  { id: "meme", label: "meme coins", matches: ["meme", "memes", "meme-token", "memecoin", "memecoins", "dog", "cat", "frog", "animal", "pump-fun", "solana-meme-coins"] },
  { id: "ai", label: "AI tokens", matches: ["ai", "ai-agents", "ai-agent", "artificial-intelligence", "ai-meme"] },
  { id: "defi", label: "DeFi tokens", matches: ["defi", "dex", "decentralized-exchange", "lending", "yield", "perpetuals"] },
  { id: "gaming", label: "gaming tokens", matches: ["gaming", "gamefi", "play-to-earn"] },
  { id: "liquid-staking", label: "liquid staking tokens", matches: ["liquid-staking", "liquid-staking-tokens", "lst"] },
  { id: "stablecoin", label: "stablecoins", matches: ["stablecoin", "stablecoins", "usd-stablecoin"] },
  { id: "rwa", label: "real-world asset tokens", matches: ["rwa", "real-world-assets", "tokenized-stock", "tokenized-stocks", "tokenized-gold"] },
];

/** A category id as we keep it: lower case letters, digits and dashes, at most 40 characters, or "" when unusable. */
export function cleanCategoryId(id: unknown): string {
  if (typeof id !== "string") return "";
  const s = id.normalize("NFKC").toLowerCase().trim();
  return /^[a-z0-9][a-z0-9-]{0,39}$/.test(s) ? s : "";
}

/** "with-something" reads "with something". */
export const categoryLabelFromId = (id: string) => id.replace(/-/g, " ");

/** Whether a token with these CoinGecko category ids belongs to the order's category (ours, or a raw CoinGecko id). */
export function inCategory(categoryId: string, tokenCategories: readonly string[] | undefined): boolean {
  if (!tokenCategories?.length) return false;
  const ours = ORDER_CATEGORIES.find((c) => c.id === categoryId);
  const wanted = new Set([categoryId, ...(ours?.matches ?? [])]);
  return tokenCategories.some((c) => wanted.has(cleanCategoryId(c)));
}

// ------------------------------------------------------------------------------------------- our rules

/** Never build an order sale worth less than our exit cards' bar ($5): below it the card is information only. */
export const ORDER_MIN_SALE_USD = DEFAULT_THRESHOLDS.exitMinPositionUsd;
export const RETRIP_HOURS = 24;
/**
 * How much worse a tripped order's number must get before it trips again inside 24 hours. Units: percentage points of
 * wallet share (max_share), of change from the average buy price (drawdown, gain), percent past the price line
 * (price_below, price_above), and percent of the SOL minimum missing (min_sol).
 */
export const RETRIP_STEP: Record<OrderRule["type"], number> = { max_share: 5, drawdown_from_cost: 10, gain_from_cost: 25, price_below: 10, price_above: 10, min_sol: 20 };
/** An order sale may be up to this much larger than the excess measured at the tap (prices move between run and tap). */
export const EXCESS_TOLERANCE_PCT = 5;
const MAX_MEMBERS_SHOWN = 8;

/** "$0.40", "$1,234.50", "$0.000012": a price keeps its significant digits, unlike a dollar amount. */
export function formatPrice(usd: number): string {
  if (!Number.isFinite(usd)) return "unknown";
  if (usd >= 1) return `$${usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (usd >= 0.01) return `$${usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
  if (usd <= 0) return "$0";
  return `$${Number(usd.toPrecision(2)).toFixed(Math.min(20, Math.max(2, 1 - Math.floor(Math.log10(usd)))))}`;
}

const signedUsd = (usd: number) => (usd < 0 ? `−${formatUsd(-usd)}` : formatUsd(usd));
const pct = (v: number) => {
  const r = Math.round(v * 10) / 10;
  return `${r < 0 ? "−" : ""}${Math.abs(r)}%`;
};
const signedPct = (v: number) => `${v > 0 ? "+" : ""}${pct(v)}`;
const finite = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);

// ------------------------------------------------------------------------------------------- readings

/** The largest of your accounts for each token you hold: the one a sale sells from. */
function largestAccounts(snapshot: WalletSnapshot): Map<string, TokenAccount> {
  const byMint = new Map<string, TokenAccount>();
  for (const a of snapshot.accounts) {
    if (a.owner !== snapshot.wallet || toBigInt(a.amountRaw) === 0n) continue;
    const cur = byMint.get(a.mint);
    if (!cur || toBigInt(a.amountRaw) > toBigInt(cur.amountRaw)) byMint.set(a.mint, a);
  }
  return byMint;
}

/** All your accounts' value of one token at CoinGecko's price, or null without a price. */
function tokenValueUsd(snapshot: WalletSnapshot, mint: string): number | null {
  let total: number | null = null;
  for (const a of snapshot.accounts) {
    if (a.owner !== snapshot.wallet || a.mint !== mint || toBigInt(a.amountRaw) === 0n) continue;
    const v = holdingValueUsd(a, snapshot);
    if (v === null) return null;
    total = (total ?? 0) + v;
  }
  return total;
}

export type WalletValue = { usd: number; solUsd: number; unpricedTokens: number; callIds: string[] };

/**
 * What the wallet is worth: SOL at CoinGecko's SOL price plus every token CoinGecko prices. Tokens without a price are
 * left out (and counted); a holding priced by a market with almost no money in it is left out too, as on the page.
 * Null when the wallet holds SOL and there is no SOL price, so a share is never overstated.
 */
export function walletValue(snapshot: WalletSnapshot): WalletValue | null {
  const solUsd = snapshot.solLamports > 0 ? (finite(snapshot.solUsd) ? (snapshot.solLamports / LAMPORTS_PER_SOL) * snapshot.solUsd : null) : 0;
  if (solUsd === null) return null;
  let usd = solUsd;
  let unpriced = 0;
  const marketCalls: string[] = [];
  const seen = new Set<string>();
  // A holding priced by a market with almost no money in it is not counted (core/spam.ts), here as on the page.
  const thin = thinMarketMints(snapshot);
  for (const a of snapshot.accounts) {
    if (a.owner !== snapshot.wallet || toBigInt(a.amountRaw) === 0n || thin.has(a.mint)) continue;
    const v = holdingValueUsd(a, snapshot);
    if (v === null) {
      if (!seen.has(a.mint)) unpriced++;
    } else {
      usd += v;
      const c = snapshot.callIds.markets[a.mint];
      if (c) marketCalls.push(c);
    }
    seen.add(a.mint);
  }
  if (!(usd > 0)) return null;
  return { usd, solUsd, unpricedTokens: unpriced, callIds: ids(snapshot.callIds.accounts, snapshot.callIds.sol, snapshot.callIds.solUsd, marketCalls) };
}

/** One token (or, for a category share, the category) past an order's line. */
export type OrderHit = {
  mint?: string;
  level: number; // how far past the line; compared with RETRIP_STEP
  measured: number; // the number the rule reads: share %, change %, price, SOL
  account?: TokenAccount; // your largest account of the token, when held
  holdingUsd?: number | null; // all your accounts of the token
  excessRaw?: bigint; // max_share on a token: raw units above the cap, rounded up
  excessUsd?: number;
  members?: { mint: string; usd: number; sharePct: number }[]; // max_share on a category
};

export type OrderReading = { hits: OrderHit[]; wallet?: WalletValue; why?: string };

const SKIP_WIDE = new Set([USDC_MINT, WSOL_MINT]);

/** The held tokens an order's scope covers. A named token is covered even when it can't be sold (the card says why). */
function scopeMints(scope: OrderScope, snapshot: WalletSnapshot, held: Map<string, TokenAccount>): string[] {
  if (scope.kind === "token") return held.has(scope.mint) ? [scope.mint] : [];
  // A wide scope leaves out what Chief does not count (a market with almost no money in it); a named token stays
  // covered.
  const thin = thinMarketMints(snapshot);
  const all = [...held.keys()].filter((m) => !SKIP_WIDE.has(m) && !thin.has(m)).sort();
  if (scope.kind === "any_token") return all;
  return all.filter((m) => inCategory(scope.id, snapshot.categories?.[m]));
}

/** Whether a token under a wide scope (any token, a category) is worth looking at: sellable and worth our sale bar. */
function wideEligible(a: TokenAccount, snapshot: WalletSnapshot): boolean {
  if (unsellable(a, snapshot)) return false;
  const v = holdingValueUsd(a, snapshot);
  return v !== null && v >= ORDER_MIN_SALE_USD;
}

/** Raw units of `a` worth `usd` at its price, rounded up, at most the account's balance. */
function rawForUsd(a: TokenAccount, snapshot: WalletSnapshot, usd: number): bigint {
  const accountUsd = holdingValueUsd(a, snapshot);
  const raw = toBigInt(a.amountRaw);
  if (accountUsd === null || !(accountUsd > 0) || !(usd > 0)) return 0n;
  if (usd >= accountUsd) return raw;
  const num = raw * BigInt(Math.ceil(usd * 1e6));
  const den = BigInt(Math.max(1, Math.floor(accountUsd * 1e6)));
  const out = (num + den - 1n) / den;
  return out > raw ? raw : out;
}

/** Reads an order's rule against the snapshot: every token (or the category, or SOL) past its line. */
export function readOrder(rule: OrderRule, snapshot: WalletSnapshot): OrderReading {
  const held = largestAccounts(snapshot);
  switch (rule.type) {
    case "min_sol": {
      const sol = snapshot.solLamports / LAMPORTS_PER_SOL;
      if (snapshot.callIds.sol === null) return { hits: [], why: "no SOL balance this run" };
      return sol < rule.sol ? { hits: [{ level: ((rule.sol - sol) / rule.sol) * 100, measured: sol }] } : { hits: [] };
    }
    case "price_below":
    case "price_above": {
      const price = snapshot.markets[rule.mint]?.priceUsd;
      if (!finite(price)) return { hits: [], why: "no CoinGecko price this run" };
      const past = rule.type === "price_below" ? price < rule.usd : price > rule.usd;
      if (!past) return { hits: [] };
      const level = (Math.abs(price - rule.usd) / rule.usd) * 100;
      return { hits: [{ mint: rule.mint, level, measured: price, account: held.get(rule.mint), holdingUsd: tokenValueUsd(snapshot, rule.mint) }] };
    }
    case "drawdown_from_cost":
    case "gain_from_cost": {
      const hits: OrderHit[] = [];
      const mints = scopeMints(rule.scope, snapshot, held);
      let unknown = 0;
      for (const mint of mints) {
        const a = held.get(mint)!;
        if (rule.scope.kind !== "token" && !wideEligible(a, snapshot)) continue;
        const price = snapshot.markets[mint]?.priceUsd;
        const avg = snapshot.pnl[mint]?.avgBuyUsd;
        if (!finite(price) || !finite(avg) || !(avg > 0)) {
          unknown++;
          continue;
        }
        const change = ((price - avg) / avg) * 100;
        const past = rule.type === "drawdown_from_cost" ? change <= -rule.pct : change >= rule.pct;
        if (past) hits.push({ mint, level: Math.abs(change), measured: change, account: a, holdingUsd: tokenValueUsd(snapshot, mint) });
      }
      return { hits, why: !hits.length && unknown && unknown === mints.length ? "no average buy price or no current price for the tokens it covers" : undefined };
    }
    case "max_share": {
      const wallet = walletValue(snapshot);
      if (!wallet) return { hits: [], why: "no wallet value this run (no SOL price)" };
      const share = (usd: number) => (usd / wallet.usd) * 100;
      if (rule.scope.kind === "category") {
        const members: NonNullable<OrderHit["members"]> = [];
        for (const mint of scopeMints(rule.scope, snapshot, held)) {
          const usd = tokenValueUsd(snapshot, mint);
          if (usd !== null && usd > 0) members.push({ mint, usd, sharePct: share(usd) });
        }
        members.sort((x, y) => y.usd - x.usd || (x.mint < y.mint ? -1 : 1));
        const total = share(members.reduce((s, m) => s + m.usd, 0));
        return { wallet, hits: total > rule.maxPct ? [{ level: total, measured: total, members }] : [] };
      }
      const hits: OrderHit[] = [];
      for (const mint of scopeMints(rule.scope, snapshot, held)) {
        const a = held.get(mint)!;
        const usd = tokenValueUsd(snapshot, mint);
        if (usd === null) continue;
        const s = share(usd);
        if (!(s > rule.maxPct)) continue;
        const excessUsd = usd - (rule.maxPct / 100) * wallet.usd;
        hits.push({ mint, level: s, measured: s, account: a, holdingUsd: usd, excessUsd, excessRaw: rawForUsd(a, snapshot, excessUsd) });
      }
      return { wallet, hits };
    }
  }
}

// ------------------------------------------------------------------------------------------- candidates

/** A standing order as the evaluator keeps it: the contract's order plus what it last tripped at, for the 24h rule. */
export type OrderTripMemory = { level: number; mints: string[] };
export type TrackedOrder = StandingOrder & { lastTrip?: OrderTripMemory };
/** What the caller saves onto the order (both fields), once the candidate is used. */
export type OrderUpdate = { id: string; lastTrippedAt: string; lastTrip: OrderTripMemory };
export type OrderEvaluation = { candidates: Candidate[]; updates: OrderUpdate[]; quiet: { orderId: string; why: string }[] };

const worst = (hits: OrderHit[]) => [...hits].sort((x, y) => y.level - x.level || ((x.mint ?? "") < (y.mint ?? "") ? -1 : 1))[0];

/** Every active order checked on the snapshot: one candidate per tripped order, and the trip memory to save. */
export function evaluateOrders(snapshot: WalletSnapshot, orders: readonly TrackedOrder[]): OrderEvaluation {
  const out: OrderEvaluation = { candidates: [], updates: [], quiet: [] };
  const now = Date.parse(snapshot.asOf);
  for (const order of orders) {
    if (!order.active) continue;
    const reading = readOrder(order.rule, snapshot);
    if (!reading.hits.length) {
      if (reading.why) out.quiet.push({ orderId: order.id, why: `Not checked: ${reading.why}.` });
      continue;
    }
    const top = worst(reading.hits);
    const mints = reading.hits.map((h) => h.mint).filter((m): m is string => !!m).sort();
    const last = order.lastTrippedAt ? Date.parse(order.lastTrippedAt) : Number.NaN;
    if (Number.isFinite(last) && now - last < RETRIP_HOURS * 3_600_000) {
      const prev = order.lastTrip;
      const worse = prev !== undefined && top.level >= prev.level + RETRIP_STEP[order.rule.type];
      const fresh = prev !== undefined && mints.some((m) => !prev.mints.includes(m));
      if (!worse && !fresh) {
        out.quiet.push({ orderId: order.id, why: "Tripped in the last 24 hours and not worse by our step since." });
        continue;
      }
    }
    out.candidates.push(orderCandidate(order, snapshot, reading, top));
    out.updates.push({ id: order.id, lastTrippedAt: snapshot.asOf, lastTrip: { level: top.level, mints } });
  }
  return out;
}

function orderCandidate(order: StandingOrder, snapshot: WalletSnapshot, reading: OrderReading, hit: OrderHit): Candidate {
  const rule = order.rule;
  const f = new FactList(snapshot.asOf);
  f.add({ label: "your standing order", value: order.understood, unit: "text", display: order.understood, callIds: [], ours: true });
  const label = hit.mint ? tokenLabel(snapshot, hit.mint) : "";
  const marketCall = hit.mint ? snapshot.callIds.markets[hit.mint] : undefined;
  let action: CandidateAction = { type: "none" };
  let severity: Candidate["severity"] = "medium";
  const others = reading.hits.length - 1;

  /** A sale of `amountRaw` from the hit's account when it can be sold and is worth our bar; otherwise why not. */
  const sale = (amountRaw: bigint, usd: number | null | undefined): string | null => {
    if (!hit.mint || !hit.account) return `you no longer hold ${label}`;
    const why = unsellable(hit.account, snapshot);
    if (why) return `${label} can't be sold here because ${why}`;
    if (usd === null || usd === undefined) return `CoinGecko has no price for ${label}`;
    if (usd < ORDER_MIN_SALE_USD) return `the sale would be worth ${formatUsd(usd)}, under our ${formatUsdRule(ORDER_MIN_SALE_USD)} bar for a sale`;
    if (amountRaw <= 0n) return "there is nothing to sell";
    const cap = swapSlippageCapBps(hit.mint, snapshot);
    action = { type: "swap_to_usdc", mint: hit.mint, amountRaw: amountRaw.toString(), decimals: hit.account.decimals, maxSlippageBps: cap };
    return null;
  };
  const noSale = (why: string | null) => {
    if (why) f.add({ label: "why this card has nothing to sign", value: why, unit: "text", display: why, callIds: [], ours: true });
    else if (action.type === "swap_to_usdc") f.add({ label: "the most the price may slip during the sale (our cap)", value: action.maxSlippageBps / 100, unit: "pct", display: `${action.maxSlippageBps / 100}%`, callIds: [], ours: true });
  };
  const holdingFacts = () => {
    if (!hit.account) return;
    if (hit.holdingUsd !== null && hit.holdingUsd !== undefined) f.add({ label: `what your ${label} is worth now, at CoinGecko's price`, value: hit.holdingUsd, unit: "usd", display: formatUsd(hit.holdingUsd), callIds: ids(snapshot.callIds.accounts, marketCall) });
    const ui = heldUi(hit.account);
    f.add({ label: `amount of ${label} you hold`, value: ui, unit: "tokens", display: `${formatUi(ui, hit.account.decimals)} ${label}`, callIds: ids(snapshot.callIds.accounts) });
  };
  const othersFact = () => {
    if (others > 0) f.add({ label: "other tokens past this order's line too (one card at a time, the furthest first)", value: others, unit: "count", display: String(others), callIds: [], ours: true });
  };

  switch (rule.type) {
    case "drawdown_from_cost":
    case "gain_from_cost": {
      const p = snapshot.pnl[hit.mint!];
      const down = rule.type === "drawdown_from_cost";
      f.add({ label: `change in ${label}'s price from your average buy price`, value: hit.measured, unit: "pct", display: signedPct(hit.measured), callIds: ids(snapshot.callIds.pnl, marketCall), ours: true });
      f.add({ label: down ? "your order's line: a fall from your average buy price of at least" : "your order's line: a rise from your average buy price of at least", value: rule.pct, unit: "pct", display: `${rule.pct}%`, callIds: [], ours: true });
      f.add({ label: `your average buy price for ${label}`, value: p.avgBuyUsd!, unit: "usd", display: formatPrice(p.avgBuyUsd!), callIds: ids(snapshot.callIds.pnl) });
      f.add({ label: `${label}'s price now, from CoinGecko`, value: snapshot.markets[hit.mint!].priceUsd!, unit: "usd", display: formatPrice(snapshot.markets[hit.mint!].priceUsd!), callIds: ids(marketCall) });
      if (finite(p.unrealizedUsd)) f.add({ label: `your unrealized ${p.unrealizedUsd < 0 ? "loss" : "profit"} on ${label}`, value: p.unrealizedUsd, unit: "usd", display: signedUsd(p.unrealizedUsd), callIds: ids(snapshot.callIds.pnl) });
      holdingFacts();
      othersFact();
      noSale(sale(hit.account ? toBigInt(hit.account.amountRaw) : 0n, hit.account ? holdingValueUsd(hit.account, snapshot) : null));
      severity = down && (hit.holdingUsd ?? 0) >= 100 ? "high" : "medium";
      break;
    }
    case "price_below":
    case "price_above": {
      const tokenName = label || tokenLabel(snapshot, rule.mint);
      f.add({ label: `${tokenName}'s price now, from CoinGecko`, value: hit.measured, unit: "usd", display: formatPrice(hit.measured), callIds: ids(marketCall) });
      f.add({ label: rule.type === "price_below" ? "your order's line: a price under" : "your order's line: a price over", value: rule.usd, unit: "usd", display: formatPrice(rule.usd), callIds: [], ours: true });
      holdingFacts();
      noSale(sale(hit.account ? toBigInt(hit.account.amountRaw) : 0n, hit.account ? holdingValueUsd(hit.account, snapshot) : null));
      severity = rule.type === "price_below" && (hit.holdingUsd ?? 0) >= 100 ? "high" : "medium";
      break;
    }
    case "min_sol": {
      const lamports = snapshot.solLamports;
      f.add({ label: "SOL in your wallet", value: lamports / LAMPORTS_PER_SOL, unit: "sol", display: formatSol(lamports), callIds: ids(snapshot.callIds.sol) });
      f.add({ label: "your order's line: keep at least", value: rule.sol, unit: "sol", display: formatSol(Math.round(rule.sol * LAMPORTS_PER_SOL)), callIds: [], ours: true });
      const shortBy = Math.round(rule.sol * LAMPORTS_PER_SOL) - lamports;
      f.add({ label: "SOL you are short of that line", value: shortBy / LAMPORTS_PER_SOL, unit: "sol", display: formatSol(shortBy), callIds: ids(snapshot.callIds.sol), ours: true });
      severity = lamports < (rule.sol * LAMPORTS_PER_SOL) / 2 ? "high" : "medium";
      break;
    }
    case "max_share": {
      const wallet = reading.wallet!;
      const walletFact = () => {
        f.add({ label: "what your wallet is worth, SOL and every token CoinGecko prices", value: wallet.usd, unit: "usd", display: formatUsd(wallet.usd), callIds: wallet.callIds, ours: true });
        if (wallet.unpricedTokens > 0) f.add({ label: "tokens left out of that total (CoinGecko has no price for them)", value: wallet.unpricedTokens, unit: "count", display: String(wallet.unpricedTokens), callIds: ids(snapshot.callIds.accounts), ours: true });
      };
      if (rule.scope.kind === "category") {
        const scopeLabel = rule.scope.label;
        f.add({ label: `share of your wallet in ${scopeLabel}`, value: hit.measured, unit: "pct", display: pct(hit.measured), callIds: wallet.callIds, ours: true });
        f.add({ label: "your order's line: at most", value: rule.maxPct, unit: "pct", display: `${rule.maxPct}%`, callIds: [], ours: true });
        walletFact();
        for (const m of hit.members!.slice(0, MAX_MEMBERS_SHOWN)) {
          f.add({ label: `${tokenLabel(snapshot, m.mint)}'s share of your wallet`, value: m.sharePct, unit: "pct", display: `${pct(m.sharePct)} (${formatUsd(m.usd)})`, callIds: ids(snapshot.callIds.accounts, snapshot.callIds.markets[m.mint], snapshot.callIds.info[m.mint]), ours: true });
        }
        if (hit.members!.length > MAX_MEMBERS_SHOWN) f.add({ label: `more ${scopeLabel} not listed here`, value: hit.members!.length - MAX_MEMBERS_SHOWN, unit: "count", display: String(hit.members!.length - MAX_MEMBERS_SHOWN), callIds: [], ours: true });
        const why = `this order covers a category, so I show the shares and leave the choice of what to sell to you`;
        f.add({ label: "why this card has nothing to sign", value: why, unit: "text", display: why, callIds: [], ours: true });
        break;
      }
      f.add({ label: `share of your wallet in ${label}`, value: hit.measured, unit: "pct", display: pct(hit.measured), callIds: wallet.callIds, ours: true });
      f.add({ label: "your order's line: at most", value: rule.maxPct, unit: "pct", display: `${rule.maxPct}%`, callIds: [], ours: true });
      walletFact();
      holdingFacts();
      const excessRaw = hit.excessRaw ?? 0n;
      const excessUi = hit.account ? (Number(excessRaw) / 10 ** hit.account.decimals) * uiScale(hit.account) : 0;
      f.add({ label: `${label} above your line, to sell to USDC`, value: excessUi, unit: "tokens", display: `${formatUi(excessUi, hit.account?.decimals ?? 6)} ${label}`, callIds: wallet.callIds, ours: true });
      f.add({ label: "what that part is worth now", value: hit.excessUsd!, unit: "usd", display: formatUsd(hit.excessUsd!), callIds: wallet.callIds, ours: true });
      othersFact();
      noSale(sale(excessRaw, hit.excessUsd));
      break;
    }
  }

  return {
    id: `order:${order.id}`,
    kind: "order",
    subject: hit.mint ? { mint: hit.mint, symbol: symbolOf(snapshot, hit.mint), name: snapshot.markets[hit.mint]?.name } : {},
    severity,
    facts: f.facts,
    action,
    reasonCodes: [`order_${rule.type}`],
    orderId: order.id,
  };
}

// ------------------------------------------------------------------------------------------- the tap

/**
 * The re-check at build and tap time for an order card's sale (used by checkProposal in place of the exit card's
 * warning signs): the order must still be past its line for this token on the fresh snapshot, and a share sale may
 * sell at most the fresh excess plus our tolerance. Returns why not, or null when the sale still stands.
 */
export function orderSaleStillDue(order: StandingOrder, snapshot: WalletSnapshot, action: Extract<CandidateAction, { type: "swap_to_usdc" }>): string | null {
  const rule = order.rule;
  const label = tokenLabel(snapshot, action.mint);
  if (rule.type === "min_sol" || (rule.type === "max_share" && rule.scope.kind === "category")) return "this standing order never sells anything";
  const reading = readOrder(rule, snapshot);
  const hit = reading.hits.find((h) => h.mint === action.mint);
  if (!hit) return `your standing order is no longer tripped for ${label}`;
  if (rule.type === "max_share") {
    let amount: bigint;
    try {
      amount = BigInt(action.amountRaw);
    } catch {
      return `the card's amount of ${label} is not a number`;
    }
    const excess = hit.excessRaw ?? 0n;
    const limit = excess + (excess * BigInt(EXCESS_TOLERANCE_PCT) + 99n) / 100n;
    if (amount > limit) return `the card would sell more ${label} than is above your order's line now`;
  }
  return null;
}
