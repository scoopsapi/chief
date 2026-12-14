// Sample content for the newer card kinds in mock mode (?mock=1): an insight card with its case file, a standing order
// that tripped with a swap, a tokenized stock, the person's standing orders, the live watch and an event run. The
// tokens MOSSY, PIXL and KELPY and every mint here are invented; news headlines here are invented too and link to
// CoinGecko's news page. The figures agree with the sample holdings in data.ts (mockPortfolio).
import type { Card, CaseFile, Fact, OrderRule, RunSummary, StandingOrder } from "../../core/types";
import type { OrderPreview } from "../live/types";
import type { CallStep } from "./data";

const iso = (t: number) => new Date(t).toISOString();

function fact(id: string, label: string, value: Fact["value"], unit: Fact["unit"], display: string, callIds: string[], asOf: number, ours = false): Fact {
  return { id, label, value, unit, display, callIds, asOf: iso(asOf), ...(ours ? { ours } : {}) };
}

export const MOSSY = { mint: "MoSSy7c2qJ8VtYbW4hNpZ3rLkD9xF6sG5aEuC1mTq2R", symbol: "MOSSY", name: "Mossy Coin" };
export const PIXL_MINT = "PiXLq4mN7bV2cZ8xW3yH6jR9sT5fD1gK4aLuEoPw8Nd";
export const TSLAX_MINT = "XsTsLa9bN2vC7xK4mQ8wZ3yH6jR5tF1dG4sLuAeP2oW";
export const KELPY_MINT = "KeLPymock1111111111111111111111111111111111";
/** MOSSY's jump: to its price in the sample holdings ($0.0118), +23.4% in 15 minutes. */
export const MOVE = { changePct: 23.4, windowMinutes: 15, fromUsd: 0.00956, toUsd: 0.0118 };

// --- calls the case file and the new cards cite ------------------------------------------------------------------------

/** The case-file look at MOSSY (code's own questions, not Claude's) plus the tokenized-stock lookup. */
export function demoFeatureCalls(start: number): CallStep[] {
  return [
    { id: "cg-9", source: "coingecko", label: "case file: MOSSY's last 300 trades", path: "/onchain/networks/solana/pools/{pool}/trades", status: 200, ms: 480, cached: false, credits: 1, start },
    { id: "cg-10", source: "coingecko", label: "case file: MOSSY's top holders", path: "/onchain/networks/solana/tokens/{address}/top_holders", status: 200, ms: 720, cached: false, credits: 1, start },
    { id: "cg-11", source: "coingecko", label: "case file: news about MOSSY", path: "/news", status: 200, ms: 390, cached: false, credits: 1, start },
    { id: "cg-12", source: "coingecko", label: "case file: how meme tokens did today", path: "/coins/categories", status: 200, ms: 4, cached: true, credits: 0, start, cachedAgeS: 380 },
    { id: "cg-13", source: "coingecko", label: "case file: MOSSY's pool, 5-minute candles", path: "/onchain/networks/solana/pools/{pool}/ohlcv/minute", status: 200, ms: 560, cached: false, credits: 1, start },
    { id: "cg-14", source: "coingecko", label: "case file: MOSSY's main pool", path: "/onchain/networks/solana/pools/{pool}", status: 200, ms: 410, cached: false, credits: 1, start },
    { id: "cg-15", source: "coingecko", label: "tokenized Tesla across issuers", path: "/coins/{id}", status: 200, ms: 630, cached: false, credits: 1, start },
  ];
}

/** The fading wallet's case file on KELPY: one question timed out and one had nothing to find. */
export function decayingFeatureCalls(start: number): CallStep[] {
  return [
    { id: "cg-9", source: "coingecko", label: "case file: KELPY's last 300 trades", path: "/onchain/networks/solana/pools/{pool}/trades", status: 200, ms: 520, cached: false, credits: 1, start },
    {
      id: "cg-10",
      source: "coingecko",
      label: "case file: KELPY's top holders",
      path: "/onchain/networks/solana/tokens/{address}/top_holders",
      status: "timeout",
      ms: 8000,
      cached: false,
      credits: 1,
      start: 400,
      note: "no answer in 8 s; the case file says so",
    },
    { id: "cg-13", source: "coingecko", label: "case file: KELPY's pool, 5-minute candles", path: "/onchain/networks/solana/pools/{pool}/ohlcv/minute", status: 200, ms: 610, cached: false, credits: 1, start },
  ];
}

// --- cards -------------------------------------------------------------------------------------------------------------

/** "Why MOSSY jumped": information only, a full case file, woken by a move. */
export function insightCard(wallet: string, at: number, movedAt: number): Card {
  const caseFile: CaseFile = {
    subject: { mint: MOSSY.mint, symbol: MOSSY.symbol, name: MOSSY.name, coinId: "mossy-coin" },
    trigger: { kind: "move", ...MOVE, at: iso(movedAt) },
    sections: [
      {
        id: "price",
        title: "Price",
        status: "ok",
        finding: "Up +23% in 15 minutes and +31% on the day. Most of it came in two 5-minute candles.",
        facts: [fact("f3", "change in the last 15 minutes", 23.4, "pct", "+23%", ["cg-13"], at), fact("f4", "change in 24 hours", 31.2, "pct", "+31%", ["cg-2"], at)],
      },
      {
        id: "trades",
        title: "Recent trades",
        status: "ok",
        finding: "Buys outnumber sells 3.1 to 1 over the last 300 trades. The largest single buy was $4,820.",
        facts: [fact("f5", "buys for every sell, last 300 trades", 3.1, "x", "3.1 to 1", ["cg-9"], at, true), fact("f6", "largest single buy", 4820, "usd", "$4,820", ["cg-9"], at)],
      },
      {
        id: "holders",
        title: "Holders",
        status: "ok",
        finding: "The top 10 wallets hold 38%, and no single wallet holds more than 7%.",
        facts: [fact("f7", "held by the top 10 wallets", 38, "pct", "38%", ["cg-10"], at), fact("f8", "the largest single holder", 7, "pct", "7%", ["cg-10"], at)],
      },
      {
        id: "liquidity",
        title: "Liquidity",
        status: "ok",
        finding: "Its main pool holds $412k, up +9% with the move, so this is not a thin pool being pushed around.",
        facts: [fact("f9", "liquidity in MOSSY's main pool", 412_000, "usd", "$412k", ["cg-14"], at), fact("f10", "pool liquidity change in 24 hours", 9, "pct", "+9%", ["cg-14"], at)],
      },
      {
        id: "news",
        title: "News",
        status: "ok",
        finding: "One article in the last day.",
        facts: [fact("f11", "Mossy Coin adds a second Solana launchpad listing", "https://www.coingecko.com/en/news", "text", "via CoinGecko news", ["cg-11"], at - 3 * 3600_000)],
      },
      {
        id: "sector",
        title: "Sector",
        status: "ok",
        finding: "Meme tokens are up +4.2% today, so MOSSY moved well ahead of its sector.",
        facts: [fact("f12", "meme tokens, 24-hour change", 4.2, "pct", "+4.2%", ["cg-12"], at)],
      },
    ],
    summary: "Real buying, not a thin pool: buys ran 3.1 to 1 and liquidity rose +9% with the price, well ahead of its sector's +4.2%.",
  };
  return {
    id: `card-insight-mossy-${wallet.slice(0, 4)}`,
    candidateId: "insight:MOSSY",
    kind: "insight",
    title: "Why MOSSY jumped +23% in 15 minutes",
    body: "Your 31,000 MOSSY are worth $365.80 now. I looked into the move before telling you; here is what I found. Nothing to do unless you want to take some off.",
    facts: [fact("f1", "your MOSSY, worth now", 365.8, "usd", "$365.80", ["cg-2", "hel-1"], at), fact("f2", "MOSSY you hold", 31_000, "tokens", "31,000 MOSSY", ["hel-1"], at)],
    action: { type: "none" },
    severity: "medium",
    status: "open",
    wording: "claude",
    caseFile,
    createdAt: iso(at),
    updatedAt: iso(at),
  };
}

/** The fading wallet's KELPY, as a case file that carries an exit. Holders timed out; there is no news to look at. */
export function kelpyInsightCard(wallet: string, at: number, movedAt: number): Card {
  const caseFile: CaseFile = {
    subject: { mint: KELPY_MINT, symbol: "KELPY", name: "Kelpy", coinId: null },
    trigger: { kind: "move", changePct: -31, windowMinutes: 60, fromUsd: 0.00304, toUsd: 0.0021, at: iso(movedAt) },
    sections: [
      {
        id: "price",
        title: "Price",
        status: "ok",
        finding: "Down −31% in the last hour, with no bounce in the last six 5-minute candles.",
        facts: [fact("f4", "change in the last hour", -31, "pct", "−31%", ["cg-13"], at)],
      },
      {
        id: "liquidity",
        title: "Liquidity",
        status: "ok",
        finding: "The money in its main market fell 46% in 24 hours.",
        facts: [fact("f5", "pool liquidity lost in 24 hours", -46, "pct", "46%", ["cg-6", "cg-8"], at)],
      },
      {
        id: "trades",
        title: "Recent trades",
        status: "ok",
        finding: "Sells outnumber buys 4.2 to 1 over the last 300 trades.",
        facts: [fact("f6", "sells for every buy, last 300 trades", 4.2, "x", "4.2 to 1", ["cg-9"], at, true)],
      },
      { id: "holders", title: "Holders", status: "error", finding: "CoinGecko's holder data did not answer in 8 s, so I could not check who is selling.", facts: [] },
      { id: "news", title: "News", status: "no_data", finding: "KELPY is not listed on CoinGecko, so there is no news to check.", facts: [] },
    ],
    summary: "The pool is draining and sellers lead 4.2 to 1; I could not see who holds it.",
  };
  return {
    id: `card-insight-kelpy-${wallet.slice(0, 4)}`,
    candidateId: "insight:KELPY",
    kind: "insight",
    title: "Why KELPY fell −31% in an hour",
    body: "Your $109.20 of KELPY can be sold for USDC now; the sale would move the price 0.4%, and Chief allows 1% at most.",
    facts: [
      fact("f1", "your position", 109.2, "usd", "$109.20", ["cg-4", "cg-2"], at),
      fact("f2", "the most the price may move against you (our limit)", 1, "pct", "1%", [], at, true),
      fact("f3", "how far this sale moves the price (Jupiter's quote)", 0.4, "pct", "0.4%", ["jup-1"], at),
    ],
    action: { type: "swap_to_usdc", mint: KELPY_MINT, amountRaw: "52000000000", decimals: 6, maxSlippageBps: 100 },
    sale: { mint: KELPY_MINT, symbol: "KELPY", amount: 52_000, usd: 109.2 },
    severity: "high",
    status: "open",
    wording: "claude",
    simulation: { ok: true, unitsConsumed: 182_300, at: iso(at), solChangeLamports: -14_000 },
    caseFile,
    createdAt: iso(at),
    updatedAt: iso(at),
  };
}

/** A standing order tripped: PIXL is down past the line the person set, and the card carries the swap. */
export function orderCard(wallet: string, at: number): Card {
  return {
    id: `card-order-pixl-${wallet.slice(0, 4)}`,
    candidateId: "order:ord-drawdown:PIXL",
    kind: "order",
    title: "PIXL is down 64% from what you paid",
    body: "You paid $48.20 for your PIXL; it is worth $17.35 now, past the 60% line you set. Cutting it sells for USDC; the sale would move the price 0.3%, and Chief allows 1% at most.",
    facts: [
      fact("f1", "what you paid for your PIXL", 48.2, "usd", "$48.20", ["cg-4"], at),
      fact("f2", "what it is worth now", 17.35, "usd", "$17.35", ["cg-2", "cg-4"], at),
      fact("f3", "down from what you paid", -64, "pct", "64%", ["cg-4", "cg-2"], at, true),
      fact("f4", "the line your order set", 60, "pct", "60%", [], at, true),
      fact("f5", "the most the price may move against you (our limit)", 1, "pct", "1%", [], at, true),
      fact("f6", "how far this sale moves the price (Jupiter's quote)", 0.3, "pct", "0.3%", ["jup-2"], at),
    ],
    action: { type: "swap_to_usdc", mint: PIXL_MINT, amountRaw: "1200000000", decimals: 6, maxSlippageBps: 100 },
    sale: { mint: PIXL_MINT, symbol: "PIXL", amount: 1200, usd: 17.35 },
    severity: "high",
    status: "open",
    wording: "claude",
    simulation: { ok: true, unitsConsumed: 176_900, at: iso(at), solChangeLamports: -13_500 },
    orderId: "ord-drawdown",
    createdAt: iso(at),
    updatedAt: iso(at),
  };
}

/** Whether the US stock market is open right now (weekdays 9:30 to 16:00 New York time; holidays not counted). */
export function usMarketOpen(now = Date.now()): boolean {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric", minute: "numeric", hourCycle: "h23" })
      .formatToParts(new Date(now))
      .map((x) => [x.type, x.value]),
  );
  if (p.weekday === "Sat" || p.weekday === "Sun") return false;
  const m = Number(p.hour) * 60 + Number(p.minute);
  return m >= 9 * 60 + 30 && m < 16 * 60;
}

/** A tokenized stock: information only. */
export function rwaCard(wallet: string, at: number): Card {
  const open = usMarketOpen(at);
  return {
    id: `card-rwa-tslax-${wallet.slice(0, 4)}`,
    candidateId: "rwa:TSLAx",
    kind: "rwa",
    title: "Your TSLAx trades at a 0.6% premium to Tesla",
    body: `You hold $105.46 of TSLAx, tokenized Tesla stock. It trades at $251.10 against $249.60 for Tesla itself. ${
      open ? "Tesla's market is trading now, so the two should stay close." : "Tesla's market is shut right now, so the token can drift from the stock until it reopens."
    }`,
    facts: [
      fact("f1", "your TSLAx, worth", 105.46, "usd", "$105.46", ["cg-2"], at),
      fact("f2", "issuer of this token", "xStocks", "text", "xStocks", ["cg-15"], at),
      fact("f3", "what it represents", "Tesla, Inc. shares (TSLA)", "text", "Tesla shares", ["cg-15"], at),
      fact("f4", "TSLAx price", 251.1, "usd", "$251.10", ["cg-2"], at),
      fact("f5", "Tesla's own price, as CoinGecko lists it", 249.6, "usd", "$249.60", ["cg-15"], at),
      fact("f6", "premium to Tesla's own price", 0.6, "pct", "0.6%", ["cg-2", "cg-15"], at, true),
      fact("f7", "other issuer: Ondo", 250.85, "usd", "$250.85", ["cg-15"], at),
      fact("f8", "other issuer: Backed", 250.3, "usd", "$250.30", ["cg-15"], at),
      fact("f9", "US stock market right now", open ? "open" : "closed", "text", open ? "open" : "closed", [], at, true),
    ],
    action: { type: "none" },
    severity: "low",
    status: "open",
    wording: "claude",
    createdAt: iso(at),
    updatedAt: iso(at),
  };
}

// --- standing orders ---------------------------------------------------------------------------------------------------

export const ORDER_EXAMPLES = ["Never let memes go over 30% of my wallet", "If anything drops 60% from what I paid, ask me about cutting it", "Keep at least 1 SOL for fees"];

export function demoOrders(now: number, trippedAt: number): StandingOrder[] {
  return [
    {
      id: "ord-memes",
      text: ORDER_EXAMPLES[0]!,
      understood: "Tell you when meme tokens make up more than 30% of your wallet's value.",
      rule: { type: "max_share", scope: { kind: "category", id: "meme-token", label: "meme tokens" }, maxPct: 30 },
      active: true,
      createdAt: iso(now - 6 * 86400_000),
    },
    {
      id: "ord-drawdown",
      text: ORDER_EXAMPLES[1]!,
      understood: "Ask you about cutting any token that falls 60% or more below what you paid for it.",
      rule: { type: "drawdown_from_cost", scope: { kind: "any_token" }, pct: 60 },
      active: true,
      createdAt: iso(now - 2 * 86400_000),
      lastTrippedAt: iso(trippedAt),
    },
  ];
}

const num = (s: string) => Number(s.replace(/,/g, ""));

/** The mock's stand-in for the agent's reading of an order: a few plain patterns, refusing anything else. */
export function understandOrder(text: string): OrderPreview {
  const t = text.trim();
  const l = t.toLowerCase();
  if (t.length < 8) return { ok: false, why: "Tell me a little more: what should I watch for?" };
  const symbol = t.match(/\b([A-Z][A-Z0-9]{1,9})\b/)?.[1];
  const scopeOf = (): { scope: Extract<OrderRule, { scope: unknown }>["scope"]; words: string } =>
    /meme/.test(l)
      ? { scope: { kind: "category", id: "meme-token", label: "meme tokens" }, words: "meme tokens" }
      : symbol && symbol !== "SOL"
        ? { scope: { kind: "token", mint: symbol, symbol }, words: symbol }
        : { scope: { kind: "any_token" }, words: "any token" };
  let m: RegExpMatchArray | null;
  if ((m = l.match(/(?:at least|minimum of|min|keep)\D{0,12}?(\d+(?:\.\d+)?)\s*sol\b/))) {
    const sol = num(m[1]!);
    return { ok: true, understood: `Warn you when your SOL balance falls under ${sol} SOL, so fees are always covered.`, rule: { type: "min_sol", sol } };
  }
  if ((m = l.match(/(?:drops?|falls?|down|loses?)\D{0,10}?(\d+(?:\.\d+)?)\s*%/)) && /paid|cost|bought|entry/.test(l)) {
    const pct = num(m[1]!);
    const { scope, words } = scopeOf();
    return { ok: true, understood: `Ask you about cutting ${words} that falls ${pct}% or more below what you paid for it.`, rule: { type: "drawdown_from_cost", scope, pct } };
  }
  if ((m = l.match(/(?:up|rises?|gains?|climbs?)\D{0,10}?(\d+(?:\.\d+)?)\s*%/)) && /paid|cost|bought|entry/.test(l)) {
    const pct = num(m[1]!);
    const { scope, words } = scopeOf();
    return { ok: true, understood: `Tell you when ${words} is up ${pct}% or more from what you paid for it.`, rule: { type: "gain_from_cost", scope, pct } };
  }
  if ((m = l.match(/(\d+(?:\.\d+)?)\s*%/)) && /wallet|portfolio/.test(l)) {
    const maxPct = num(m[1]!);
    const { scope, words } = scopeOf();
    return { ok: true, understood: `Tell you when ${words} make${scope.kind === "token" ? "s" : ""} up more than ${maxPct}% of your wallet's value.`, rule: { type: "max_share", scope, maxPct } };
  }
  if (symbol && (m = l.match(/(below|under|above|over)\s*\$\s*(\d+(?:\.\d+)?)/))) {
    const usd = num(m[2]!);
    const below = m[1] === "below" || m[1] === "under";
    return {
      ok: true,
      understood: `Tell you when ${symbol} trades ${below ? "below" : "above"} $${usd}.`,
      rule: below ? { type: "price_below", mint: symbol, usd } : { type: "price_above", mint: symbol, usd },
    };
  }
  return {
    ok: false,
    why: "I can only watch for a few kinds of order so far: a share of your wallet, a drop or gain from what you paid, a minimum SOL balance, or a price level.",
  };
}

// --- the event run and the live watch ----------------------------------------------------------------------------------

export const demoEvent = (): NonNullable<RunSummary["event"]> => ({ mint: MOSSY.mint, symbol: MOSSY.symbol, changePct: MOVE.changePct, windowMinutes: MOVE.windowMinutes });
