// Realistic sample content for mock mode (?mock=1, or whenever the agent connection is not available). Everything is
// built relative to "now" so ages and the overnight timeline read correctly. Numbers are consistent with each other:
// rent per token account is 0.00203928 SOL, so 20 closed accounts return 0.0408 SOL.
import type { Card, Fact, GuardrailBlock, MemoryRule, RunStage, RunSummary } from "../../core/types";
import type { CallRecord } from "../../core/calls";
import type { LiveState } from "../live/types";
import type { CaughtItem, Finding, FindingKind } from "../findings";
import { isDemoWallet, sampleFor } from "../config";
import { money } from "../ui/format";
import { decayingFeatureCalls, demoEvent, demoFeatureCalls, demoOrders, insightCard, KELPY_MINT, kelpyInsightCard, MOSSY, orderCard, PIXL_MINT, rwaCard, TSLAX_MINT } from "./features";
import { mockWhys } from "./whys";

export type Scenario = "demo" | "dusty" | "approval" | "decaying" | "pasted";

const RENT = 2_039_280; // lamports held by one token account

/** One call in a run script: when it starts (ms after the run starts) and how long it takes. */
export type CallStep = Omit<CallRecord, "at"> & { start: number; cachedAgeS?: number };
export type Script = { calls: CallStep[]; stages: { stage: RunStage; at: number }[]; blocksAt: number; end: number };

const iso = (t: number) => new Date(t).toISOString();

// --- the run script -------------------------------------------------------------------------------------------------

export function scriptFor(s: Scenario): Script {
  const tokens = { demo: 34, dusty: 41, approval: 12, decaying: 9, pasted: 23 }[s];
  const investigate = s === "demo" || s === "decaying";
  const look: CallStep[] = [
    { id: "hel-1", source: "helius", label: "your token accounts (Token program)", path: "getTokenAccountsByOwner", status: 200, ms: 340, cached: false, credits: 1, start: 0 },
    { id: "hel-2", source: "helius", label: "your token accounts (Token-2022)", path: "getTokenAccountsByOwner", status: 200, ms: 290, cached: false, credits: 1, start: 0 },
    { id: "hel-3", source: "helius", label: "your SOL balance", path: "getBalance", status: 200, ms: 150, cached: false, credits: 1, start: 0 },
    { id: "cg-1", source: "coingecko", label: "the price of SOL", path: "/simple/price", status: 200, ms: 3, cached: true, credits: 0, start: 60, cachedAgeS: 41 },
    { id: "cg-2", source: "coingecko", label: `prices and liquidity for ${Math.min(30, tokens)} tokens`, path: "/onchain/networks/solana/tokens/multi/{addresses}", status: 200, ms: 910, cached: false, credits: 1, start: 420 },
    ...(tokens > 30
      ? [{ id: "cg-3", source: "coingecko", label: `prices and liquidity for ${tokens - 30} tokens`, path: "/onchain/networks/solana/tokens/multi/{addresses}", status: 200, ms: 760, cached: false, credits: 1, start: 420 } as CallStep]
      : []),
    { id: "cg-4", source: "coingecko", label: "your profit and loss per token", path: "/onchain/wallets/{address}/pnl", status: 200, ms: 1840, cached: false, credits: 1, start: 420 },
    // The slow one: CoinGecko's wallet balances took 21 s in our live check. Optional, with a 30 s timeout.
    { id: "cg-5", source: "coingecko", label: "what your wallet holds, priced", path: "/onchain/wallets/{address}/balances", status: 200, ms: 7900, cached: false, credits: 1, start: 420, note: "optional detail; waits up to 30 s" },
    { id: "cg-6", source: "coingecko", label: "liquidity and volume for 3 pools", path: "/onchain/networks/solana/pools/multi/{addresses}", status: 200, ms: 620, cached: false, credits: 1, start: 1420 },
    // The newer cards: a case file on a token that moved, a tokenized stock (demo), and KELPY's case file (fading).
    ...(s === "demo" ? demoFeatureCalls(1500) : s === "decaying" ? decayingFeatureCalls(1500) : []),
  ];
  const t0 = 8500; // decide starts after the slow call answers
  const decide: CallStep[] = [
    { id: "ai-1", source: "claude", label: "Claude weighs 4 candidates against your memory", path: "/v1/messages", status: 200, ms: 2400, cached: false, credits: 0, start: t0 },
    ...(investigate
      ? ([
          { id: "cg-7", source: "coingecko", label: "Claude asked CoinGecko: who can still mint KELPY?", path: "/onchain/networks/solana/tokens/{address}/info", status: 200, ms: 540, cached: false, credits: 1, start: t0 + 2450, note: "claude: checking mint and freeze authority before suggesting an exit" },
          { id: "cg-8", source: "coingecko", label: "Claude asked CoinGecko: KELPY's pool, hourly candles", path: "/onchain/networks/solana/pools/{pool}/ohlcv/hour", status: 200, ms: 690, cached: false, credits: 1, start: t0 + 2450, note: "claude: is the liquidity drop still going?" },
        ] as CallStep[])
      : []),
    { id: "ai-2", source: "claude", label: "Claude writes your inbox", path: "/v1/messages", status: 200, ms: 1900, cached: false, credits: 0, start: t0 + (investigate ? 3250 : 2450) },
  ];
  const t1 = t0 + (investigate ? 5250 : 4450);
  const build: CallStep[] = [
    { id: "hel-4", source: "helius", label: "priority fee estimate", path: "getPriorityFeeEstimate", status: 200, ms: 210, cached: false, credits: 1, start: t1 },
    ...(s === "demo" || s === "decaying"
      ? [{ id: "jup-1", source: "jupiter", label: "exit quote: KELPY to USDC", path: "/swap/v1/quote", status: 200, ms: 430, cached: false, credits: 0, start: t1 } as CallStep]
      : []),
    ...(s === "demo" ? [{ id: "jup-2", source: "jupiter", label: "exit quote: PIXL to USDC", path: "/swap/v1/quote", status: 200, ms: 380, cached: false, credits: 0, start: t1 } as CallStep] : []),
    { id: "hel-5", source: "helius", label: "simulate each card's transaction", path: "simulateTransaction", status: 200, ms: 380, cached: false, credits: 3, start: t1 + 460 },
  ];
  const t2 = t1 + 900;
  return {
    calls: [...look, ...decide, ...build],
    stages: [
      { stage: "look", at: 0 },
      { stage: "detect", at: t0 - 500 },
      { stage: "decide", at: t0 },
      { stage: "build", at: t1 },
      { stage: "remember", at: t2 },
      { stage: "done", at: t2 + 700 },
    ],
    blocksAt: t0 - 350,
    end: t2 + 700,
  };
}

/** The calls of a finished run, stamped with real times. */
export function finishedCalls(script: Script, startedAt: number): CallRecord[] {
  return script.calls.map(({ start, cachedAgeS, ...c }) => ({ ...c, at: iso(c.cached ? startedAt + start - (cachedAgeS ?? 0) * 1000 : startedAt + start + c.ms) }));
}

// --- cards ----------------------------------------------------------------------------------------------------------

function fact(id: string, label: string, value: Fact["value"], unit: Fact["unit"], display: string, callIds: string[], asOf: number, ours = false): Fact {
  return { id, label, value, unit, display, callIds, asOf: iso(asOf), ...(ours ? { ours } : {}) };
}

function reclaimCard(wallet: string, at: number, empty: number, dust: number, dustUsd: number): Card {
  const n = empty + dust;
  const lamports = n * RENT;
  const solStr = `${(lamports / 1e9).toFixed(4)} SOL`;
  return {
    id: `card-reclaim-${wallet.slice(0, 4)}`,
    candidateId: "reclaim:9f3a2c",
    kind: "reclaim",
    title: `Reclaim ${solStr} from ${n} dead accounts`,
    body: `${empty} token accounts are empty and ${dust} hold dust worth $${dustUsd.toFixed(2)} together, under our $1 rule. Closing them sends ${solStr} of rent back to you. Nothing else moves.`,
    facts: [
      fact("f1", "rent returned to you when the accounts close", lamports / 1e9, "sol", solStr, ["hel-1", "hel-2"], at),
      fact("f2", "empty token accounts", empty, "count", String(empty), ["hel-1", "hel-2"], at),
      fact("f3", "accounts holding only dust", dust, "count", String(dust), ["hel-1", "cg-2"], at),
      fact("f4", "what that dust is worth, together", dustUsd, "usd", `$${dustUsd.toFixed(2)}`, ["cg-2"], at),
      fact("f5", "our dust rule: burn only under", 1, "usd", "$1", [], at, true),
    ],
    action: { type: "close_accounts", accounts: mockAccounts(empty, dust) },
    severity: "medium",
    status: "open",
    wording: "claude",
    simulation: { ok: true, unitsConsumed: 61_420, at: iso(at), solChangeLamports: lamports - 17_000 },
    createdAt: iso(at),
    updatedAt: iso(at),
  };
}

function revokeCard(wallet: string, at: number, symbol = "BONK", amount = "2.14M", usd = 39.59, wording: Card["wording"] = "template"): Card {
  return {
    id: `card-revoke-${symbol.toLowerCase()}-${wallet.slice(0, 4)}`,
    candidateId: `revoke:${symbol.toLowerCase()}`,
    kind: "revoke",
    title: `Revoke a forgotten approval on ${symbol}`,
    body: `Someone else, 4Nd1…kq9P, can still move up to ${amount} ${symbol} from your wallet, worth $${usd.toFixed(2)} today. Removing that permission takes the right back and costs under a cent.`,
    facts: [
      fact("f1", "who else can move these tokens", "4Nd1…kq9P", "text", "4Nd1…kq9P", ["hel-1"], at),
      fact("f2", "how much they may move", 2_140_000, "tokens", `${amount} ${symbol}`, ["hel-1"], at),
      fact("f3", "what that is worth today", usd, "usd", `$${usd.toFixed(2)}`, ["hel-1", "cg-2"], at),
    ],
    // The sample's own token account, and the figures the agent attaches for the card's face.
    action: { type: "revoke", accounts: [{ account: `4Nd1${symbol}AcctSample11111111111111111kq9P`, mint: symbol === "JUP" ? "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" : "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", program: "token", amountRaw: "0", decimals: symbol === "JUP" ? 6 : 5, lamports: 2_039_280, symbol }] },
    sale: { mint: symbol === "JUP" ? "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" : "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", symbol, amount: Number(amount.replace(/,/g, "").replace(/M$/, "")) * (amount.endsWith("M") ? 1e6 : 1), usd },
    severity: "high",
    status: "open",
    wording,
    simulation: { ok: true, unitsConsumed: 4_210, at: iso(at), solChangeLamports: -11_000 },
    createdAt: iso(at),
    updatedAt: iso(at),
  };
}

function exitCard(wallet: string, at: number): Card {
  return {
    id: `card-exit-kelpy-${wallet.slice(0, 4)}`,
    candidateId: `exit:${KELPY_MINT}`,
    kind: "exit",
    title: "Exit KELPY while money leaves its market: $109.20 to USDC",
    body: "The money in KELPY's main market fell 46% in 24 hours, and someone can still create more of the token. Your $109.20 position can be sold for USDC now; the sale would move the price 0.4%, and Chief allows 1% at most.",
    facts: [
      fact("f1", "money in its main market lost in 24 hours", -46, "pct", "46%", ["cg-6", "cg-8"], at),
      fact("f2", "who can still create more of it", "someone can", "text", "someone can", ["cg-7"], at),
      fact("f3", "your position", 109.2, "usd", "$109.20", ["cg-4", "cg-2"], at),
      fact("f4", "the most the price may move against you (our limit)", 1, "pct", "1%", [], at, true),
      fact("f5", "how far this sale moves the price (Jupiter's quote)", 0.4, "pct", "0.4%", ["jup-1"], at),
      fact("f6", "held by the top 10 wallets", 71, "pct", "71%", ["cg-7"], at),
    ],
    action: { type: "swap_to_usdc", mint: KELPY_MINT, amountRaw: "52000000000", decimals: 6, maxSlippageBps: 100 },
    sale: { mint: KELPY_MINT, symbol: "KELPY", amount: 52_000, usd: 109.2 },
    severity: "high",
    status: "open",
    wording: "claude",
    simulation: { ok: true, unitsConsumed: 182_300, at: iso(at), solChangeLamports: -14_000 },
    createdAt: iso(at),
    updatedAt: iso(at),
  };
}

/** Sample accounts for the cleanup card in mock mode: the empties, then a few dust holdings to burn (made-up mints). */
function mockAccounts(empty: number, dust: number): import("../../core/types").AccountRef[] {
  const DUST = [["MOSSY", 1_250_000_000], ["KELPY", 88_000_000], ["WEN", 3_400_000_000], ["SLERF", 9_000_000], ["POPCAT", 120_000], ["MYRO", 40_000_000], ["TREMP", 77_000]] as const;
  const fake = (i: number, tag: string) => `${tag}${String(i).padStart(2, "0")}mockAccount1111111111111111111111111`.slice(0, 44);
  const out: import("../../core/types").AccountRef[] = [];
  for (let i = 0; i < empty; i++) out.push({ account: fake(i, "Emp"), mint: fake(i, "Mnt"), program: "token", amountRaw: "0", decimals: 6, lamports: 2_039_280, symbol: undefined });
  DUST.slice(0, dust).forEach(([symbol, raw], i) => out.push({ account: fake(i, "Dst"), mint: fake(i, "Dmt"), program: "token", amountRaw: String(raw), decimals: 6, lamports: 2_039_280, symbol }));
  return out;
}

export function cardsFor(s: Scenario, wallet: string, at: number): Card[] {
  switch (s) {
    case "demo":
      return [insightCard(wallet, at, at - 40_000), orderCard(wallet, at), reclaimCard(wallet, at, 15, 5, 0.41), exitCard(wallet, at), revokeCard(wallet, at), rwaCard(wallet, at)];
    case "dusty":
      return [reclaimCard(wallet, at, 24, 7, 0.88)];
    case "approval":
      return [revokeCard(wallet, at, "JUP", "1,210", 629.2, "claude"), revokeCard(wallet, at)];
    case "decaying":
      return [kelpyInsightCard(wallet, at, at - 40_000)];
    case "pasted":
      return [reclaimCard(wallet, at, 6, 2, 0.12)];
  }
}

export function blocksFor(s: Scenario): GuardrailBlock[] {
  const all: GuardrailBlock[] = [
    { kind: "reclaim", symbol: "POPCAT", rule: "burn_value_over_1usd", detail: "Blocked: burn of POPCAT $3.18 (above our $1 dust rule)" },
    { kind: "reclaim", rule: "unpriced_deep_pool", detail: "Blocked: burn of an unpriced token with a $48k pool (our $10k rule)" },
    { rule: "frozen_account", symbol: "WEN", detail: "Left alone: WEN's account is frozen and cannot be closed" },
    { rule: "withheld_fees", detail: "Left alone: a Token-2022 account with withheld fees (skipped in version 1)" },
  ];
  if (s === "demo") return all;
  if (s === "dusty") return [all[0]!, all[1]!];
  if (s === "pasted") return [all[0]!];
  return [all[3]!];
}

const HEADLINES: Record<Scenario, string> = {
  demo: "3 things worth your time; 31 tokens checked and left alone",
  dusty: "31 dead accounts worth closing; 10 tokens left alone",
  approval: "2 approvals still open; 10 tokens left alone",
  decaying: "1 position worth exiting; 8 tokens left alone",
  pasted: "8 dead accounts worth closing; 15 tokens left alone",
};

/** What woke an event run in each scenario that has one. */
export function eventFor(s: Scenario): RunSummary["event"] | undefined {
  if (s === "demo") return demoEvent();
  if (s === "decaying") return { mint: KELPY_MINT, symbol: "KELPY", changePct: -31, windowMinutes: 60 };
  return undefined;
}
const EVENT_HEADLINES: Partial<Record<Scenario, string>> = {
  demo: "MOSSY moved +23% in 15 min: looked into it, case file added",
  decaying: "KELPY fell 31% in an hour: case file with an exit added",
};

export function runFor(s: Scenario, wallet: string, startedAt: number, trigger: RunSummary["trigger"], id: string): RunSummary {
  const script = scriptFor(s);
  const cards = cardsFor(s, wallet, startedAt + script.end);
  const event = trigger === "event" ? eventFor(s) : undefined;
  return {
    id,
    wallet,
    trigger,
    ...(event ? { event } : {}),
    startedAt: iso(startedAt),
    finishedAt: iso(startedAt + script.end),
    stage: "done",
    headline: (event && EVENT_HEADLINES[s]) || HEADLINES[s],
    calls: finishedCalls(script, startedAt),
    blocks: blocksFor(s),
    cardIds: cards.map((c) => c.id),
    skipped: [{ reason: "tokens checked, nothing worth doing", count: { demo: 31, dusty: 10, approval: 10, decaying: 8, pasted: 15 }[s] }],
    costUsd: s === "dusty" || s === "pasted" ? 0.052 : 0.071,
    credits: { coingecko: script.calls.filter((c) => c.source === "coingecko").reduce((n, c) => n + c.credits, 0), helius: script.calls.filter((c) => c.source === "helius").reduce((n, c) => n + c.credits, 0) },
    logHash: "b7c41e09d2a85f3366e1c0a9f4d27b18e5a3c90d4f1b62e8a7d5c3b2f09e4a61",
  };
}

// --- memory and the overnight timeline ------------------------------------------------------------------------------

function demoMemory(now: number): MemoryRule[] {
  return [
    {
      key: "bar:reclaim",
      kind: "reclaim",
      text: "Reclaim cards only when at least 0.0075 SOL comes back",
      why: "You turned down a 0.0041 SOL clean-up as too small",
      value: 0.0075,
      createdAt: iso(now - 4 * 86400_000),
    },
    {
      key: "mute:trim:WIF",
      kind: "trim",
      mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
      text: "No trim suggestions for WIF",
      why: "You said you're holding it long term",
      until: iso(now + 27 * 86400_000),
      createdAt: iso(now - 3 * 86400_000),
    },
    {
      key: "mute:exit:SAMO",
      kind: "exit",
      text: "No exit suggestions for SAMO",
      why: "You turned down two SAMO exits",
      until: iso(now + 19 * 86400_000),
      createdAt: iso(now - 11 * 86400_000),
    },
  ];
}

/** The checks every 4 hours before the MOSSY jump: the wallet's value at each, and the cards then waiting. The last is
 * the sample holdings' total before MOSSY's +23.4% (mockPortfolio). */
const NIGHT_VALUES: [number, number][] = [
  [3092.4, 0], [3089.95, 0], [3104.12, 0], [3096.3, 0], [3060.85, 1], [3055.1, 1],
  [3068.42, 2], [3061.77, 2], [3031.5, 3], [3034.08, 3], [3014.61, 3],
];
const needs = (n: number) => (n === 0 ? "nothing needs you" : n === 1 ? "1 thing needs you" : `${n} things need you`);
const pctText = (p: number) => (Math.abs(p) < 0.05 ? "unchanged" : `${p > 0 ? "+" : "−"}${Math.abs(p).toFixed(1)}%`);
const NIGHT: [string, number][] = NIGHT_VALUES.map(([v, n], i) => {
  const prev = i === 0 ? v : NIGHT_VALUES[i - 1]![0];
  const p = ((v - prev) / prev) * 100;
  return [`Watched 11 holdings · ${money(v)}, ${pctText(p)} since the last check · ${needs(n)}`, n];
});

/** Sample holdings and a sample brief, so mock mode shows the same first screen as a live wallet. */
const W = "So11111111111111111111111111111111111111112";
function mockPortfolio(now: number): NonNullable<LiveState["portfolio"]> {
  const rows: [string, string, string, number, number, number | null, number | null][] = [
    [W, "SOL", "Solana", 9.84, 152.3, -2.1, null],
    ["JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", "JUP", "Jupiter", 1210, 0.52, 1.4, -12.6],
    ["DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", "BONK", "Bonk", 12_400_000, 0.0000185, 3.2, 41.0],
    [MOSSY.mint, "MOSSY", MOSSY.name, 31_000, 0.0118, 23.4, 88.0],
    ["EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", "WIF", "dogwifhat", 96, 1.31, -4.8, -35.2],
    [KELPY_MINT, "KELPY", "Kelpy", 52_000, 0.0021, -31.0, -72.4],
    ["7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr", "POPCAT", "Popcat", 9.1, 0.35, -1.2, null],
    // The standing order's card: $48.20 paid, $17.35 now (−64%).
    [PIXL_MINT, "PIXL", "Pixl", 1200, 0.0144583, -6.0, -64.0],
    // The tokenized-stock card: 0.42 TSLAx at $251.10.
    [TSLAX_MINT, "TSLAx", "Tesla xStock", 0.42, 251.1, 0.3, 4.1],
  ];
  const holdings = rows
    .map(([mint, symbol, name, amount, priceUsd, change24hPct, vsBuyPct]) => ({ mint, symbol, name, amount, priceUsd, valueUsd: Math.round(amount * priceUsd * 100) / 100, change24hPct, avgBuyUsd: vsBuyPct === null ? null : priceUsd / (1 + vsBuyPct / 100), vsBuyPct, ...(mint === W ? { native: true } : {}) }))
    .sort((a, b) => b.valueUsd - a.valueUsd);
  const valueUsd = Math.round(holdings.reduce((n, h) => n + h.valueUsd, 0) * 100) / 100;
  // The whole wallet's 24-hour change, from each holding's own (so the header agrees with the rows).
  const before = holdings.reduce((n, h) => n + (h.change24hPct === null ? h.valueUsd : h.valueUsd / (1 + h.change24hPct / 100)), 0);
  const change24hPct = Math.round(((valueUsd - before) / before) * 1000) / 10;
  return { asOf: iso(now - 6 * 60_000), valueUsd, change24hPct, holdings, more: { count: 2, valueUsd: 0.41 }, unpriced: 3, callIds: ["hel-1", "cg-2"] };
}

function mockBrief(now: number, total: number): NonNullable<LiveState["brief"]> {
  return {
    at: iso(now - 5 * 60_000),
    since: iso(now - 15 * 3600_000),
    lines: [
      `Your wallet is ${money(total)}, about where it was when you last looked: KELPY's fall and SOL's dip were offset by MOSSY's jump.`,
      "KELPY fell 31% overnight and its pool is draining; there's a card about selling it waiting for you.",
      "MOSSY jumped 23% in fifteen minutes; I looked into why, and the case file is below.",
      "Your order “never let memes go over 30% of my wallet” is still within its line.",
    ],
    facts: [],
    wording: "template",
    quiet: false,
  };
}

function timeline(now: number, recent: RunSummary[], scheduled: boolean): LiveState["timeline"] {
  const runs: LiveState["timeline"] = [];
  if (scheduled) {
    // A check every 4 hours that started the day before yesterday (agents start at sign-in, so checks spread across the day).
    NIGHT.forEach(([headline, cards], i) => {
      runs.push({ runId: `run-${1000 + i}`, at: iso(now - (NIGHT.length - i) * 4 * 3600_000 - 13 * 60_000), headline, cards, trigger: "schedule" });
    });
  }
  for (const r of recent) runs.push({ runId: r.id, at: r.finishedAt ?? r.startedAt, headline: r.headline ?? "", cards: r.cardIds.length, trigger: r.trigger });
  return runs;
}

// --- whole states -----------------------------------------------------------------------------------------------------

export function scenarioFor(wallet: string): Scenario {
  // Sample data: the real example addresses and the made-up ones both name their scenario.
  if (isDemoWallet(wallet, true)) return "demo";
  return sampleFor(wallet, true)?.scenario ?? "pasted";
}

export function initialState(wallet: string, now = Date.now()): LiveState {
  const s = scenarioFor(wallet);
  const end = scriptFor(s).end;
  const minutesAgo = { demo: 19, dusty: 22, approval: 38, decaying: 47, pasted: 0 }[s];
  const startedAt = now - minutesAgo * 60_000 - end;
  const first = runFor(s, wallet, startedAt, s === "demo" ? "schedule" : "peek", `run-${s}-${Math.floor(startedAt / 1000) % 100000}`);
  // The demo and the fading wallet then woke on a move: an event run a few minutes ago is the last run.
  const evStart = now - (s === "demo" ? 6 : 31) * 60_000 - end;
  const event = eventFor(s) ? runFor(s, wallet, evStart, "event", `run-${s}-ev-${Math.floor(evStart / 1000) % 100000}`) : null;
  const lastRun = event ?? first;
  const movedAt = evStart - 25_000;
  const portfolio = mockPortfolio(now);
  const total = portfolio.valueUsd ?? 0;
  return {
    wallet,
    status: "idle",
    currentRun: null,
    lastRun,
    cards: cardsFor(s, wallet, Date.parse(lastRun.finishedAt!)).map((c) =>
      c.caseFile?.trigger.kind === "move" ? { ...c, caseFile: { ...c.caseFile, trigger: { ...c.caseFile.trigger, at: iso(movedAt) } } } : c,
    ),
    memory: s === "demo" ? demoMemory(now) : [],
    timeline: timeline(now, event ? [first, event] : [first], s === "demo"),
    reclaimedLamports: 0,
    portfolio,
    // "Why it moved" for every sample holding, answered at the holdings' look (the page never asks in mock mode).
    whys: mockWhys(Date.parse(portfolio.asOf)),
    brief:
      s === "demo"
        ? mockBrief(now, total)
        : { ...mockBrief(now, total), since: null, lines: [`This wallet is ${money(total)}, ${pctText(portfolio.change24hPct ?? 0)} over 24 hours.`, "Biggest moves today: MOSSY +23%, KELPY −31%."] },
    findings: mockFindings(s, now),
    caught: mockCaught(s, now, movedAt),
    lastSeenAt: s === "demo" ? iso(now - 15 * 3600_000) : null,
    nextRunAt: s === "demo" ? iso(Date.parse(first.startedAt) + 4 * 3600_000) : null,
    orders: s === "demo" ? demoOrders(now, Date.parse(first.finishedAt!)) : [],
    watch:
      s === "demo"
        ? { tokens: 11, mode: "stream", lastEventAt: iso(movedAt), lastEvent: "MOSSY +23% in 15 min" }
        : s === "decaying"
          ? { tokens: 11, mode: "poll", lastEventAt: iso(movedAt), lastEvent: "KELPY −31% in 1 h" }
          : { tokens: 0, mode: "off" },
  };
}

/**
 * Each example's headline findings (the shape core/topFinding.ts saves), strongest first, in plain sentences with their
 * dollar figures. Made up, but consistent with the sample holdings (mockPortfolio) and the cards.
 */
function mockFindings(s: Scenario, now: number): LiveState["findings"] {
  const at = iso(now - 20 * 60_000);
  const items: Record<Scenario, [FindingKind, string, number | null][]> = {
    // The demo: an active memecoin trader whose habits cost it.
    demo: [
      ["added_to_fallers", "In the last 30 days it put $2,174 into tokens after they had dropped. At today's prices those buys would be worth $219.", -1955],
      ["rebuy_after_loss", "49 times this wallet bought a token back within a day of selling it at a loss, putting $1,630 back in.", 1630],
      ["move_cause", "MOSSY is up 23% today (+$69). One wallet bought $1,648, 58% of the trading on its main market.", 69.4],
      ["hold_losers", "It held losing tokens 12 hours on average, and winners 2.6 hours.", null],
    ],
    // Dusty and thin.
    dusty: [
      ["housekeeping", "About 0.0632 SOL ($9.63) sits in 31 empty token accounts. Closing them gives it back.", 9.63],
      ["thin_market", "WIF is 4% of this wallet ($126), but all its trading pools (where it's bought and sold) together hold only $2,163: selling it would move its price a lot.", 126],
    ],
    // One big bet.
    approval: [
      ["paid_vs_now", "It paid $720 for its JUP. It is worth $629 now (−13%).", -91],
      ["one_token", "40% of what it holds outside SOL is one token: JUP ($629).", 629],
    ],
    // Bought higher than it's worth now.
    decaying: [
      ["paid_vs_now", "It paid $396 for its KELPY. It is worth $109 now (−72%).", -287],
      ["move_cause", "KELPY fell 31% in an hour (−$49). Its main trading pool lost most of its money.", -49],
    ],
    pasted: [],
  };
  const rule: Record<string, Finding["rule"]> = { thin_market: 1, paid_vs_now: 2, move_cause: 2, added_to_fallers: 2, rebuy_after_loss: 3, hold_losers: 3, one_token: 4, housekeeping: 6 };
  return { at, items: items[s].map(([kind, line, usd]) => ({ kind, rule: rule[kind] ?? 3, line, figures: [], at, ...(usd !== null ? { usd } : {}) })) };
}

/** What Chief caught on each example over the last days, newest first, in the shape the agent saves (sharp moves, then
 * its latest checks). The dusty example caught no move, so its strip stays hidden. */
function mockCaught(s: Scenario, now: number, movedAt: number): LiveState["caught"] {
  const h = 3600_000;
  const move = (at: number, symbol: string, mint: string, changePct: number, windowMinutes: number, usd: number | null, why: string | null, cause: boolean): CaughtItem => ({ kind: "move", at: iso(at), runId: `run-caught-${Math.floor(at / 1000) % 100000}`, mint, symbol, changePct, windowMinutes, usd, why, cause });
  const check = (at: number): CaughtItem => ({ kind: "check", at: iso(at), runId: `run-check-${Math.floor(at / 1000) % 100000}`, headline: "Watched 11 holdings", cards: 0 });
  const checks = [check(now - 2 * h), check(now - 6 * h), check(now - 10 * h)];
  if (s === "demo")
    return [
      move(movedAt, "MOSSY", MOSSY.mint, 23, 15, 69.4, "one wallet (EkQu…ma5S) bought $1,648, 58% of the trading on its main market in 15 minutes", true),
      move(now - 9 * h, "KELPY", KELPY_MINT, -18, 60, -24, "money was pulled out of its market: about 40% of the money in its main trading pool was removed in an hour", true),
      move(now - 26 * h, "BONK", "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", 9, 30, 19.5, null, false),
      ...checks,
    ];
  if (s === "decaying") return [move(movedAt, "KELPY", KELPY_MINT, -31, 60, -49, "money was pulled out of its market: about 60% of the money in its main trading pool was removed in an hour", true), ...checks];
  if (s === "approval") return [move(now - 5 * h, "JUP", "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", -12, 60, -86, "big sells outweighed big buys: $41,200 sold against $9,800 bought in an hour", true), ...checks];
  return checks;
}

/** A pasted wallet starts with no run at all: the page shows the first run arriving live. */
export function emptyState(wallet: string): LiveState {
  return { wallet, status: "idle", currentRun: null, lastRun: null, cards: [], memory: [], timeline: [], reclaimedLamports: 0, nextRunAt: null, orders: [] };
}
