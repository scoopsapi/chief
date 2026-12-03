// Realistic sample content for mock mode (?mock=1, or whenever the agent connection is not available). Everything is
// built relative to "now" so ages and the overnight timeline read correctly. Numbers are consistent with each other:
// rent per token account is 0.00203928 SOL, so 20 closed accounts return 0.0408 SOL.
import type { Card, Fact, GuardrailBlock, MemoryRule, RunStage, RunSummary } from "../../core/types";
import type { CallRecord } from "../../core/calls";
import type { LiveState } from "../live/types";
import { DEMO_WALLET, SAMPLE_WALLETS } from "../config";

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
    action: { type: "close_accounts", accounts: [] },
    severity: "medium",
    status: "open",
    wording: "claude",
    simulation: { ok: true, unitsConsumed: 61_420, at: iso(at), solChangeLamports: lamports - 17_000 },
    createdAt: iso(at),
    updatedAt: iso(at),
  };
}

function revokeCard(wallet: string, at: number, symbol = "BONK", amount = "2.14M", usd = 41.73, wording: Card["wording"] = "template"): Card {
  return {
    id: `card-revoke-${symbol.toLowerCase()}-${wallet.slice(0, 4)}`,
    candidateId: `revoke:${symbol.toLowerCase()}`,
    kind: "revoke",
    title: `Revoke a forgotten approval on ${symbol}`,
    body: `A delegate, 4Nd1…kq9P, can still move up to ${amount} ${symbol} from your wallet, worth $${usd.toFixed(2)} today. Revoking takes that right back and costs under a cent.`,
    facts: [
      fact("f1", "a delegate set on your token account", "4Nd1…kq9P", "text", "4Nd1…kq9P", ["hel-1"], at),
      fact("f2", "how much the delegate may move", 2_140_000, "tokens", `${amount} ${symbol}`, ["hel-1"], at),
      fact("f3", "what that is worth today", usd, "usd", `$${usd.toFixed(2)}`, ["hel-1", "cg-2"], at),
    ],
    action: { type: "revoke", accounts: [] },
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
    candidateId: "exit:KeLPy",
    kind: "exit",
    title: "Exit KELPY while its pool drains: $6.12 to USDC",
    body: "KELPY's main pool lost 46% of its liquidity in 24 hours, and its mint authority is still open. Your $6.12 position can exit to USDC now with at most 1% slippage; Jupiter quotes 0.4% price impact.",
    facts: [
      fact("f1", "pool liquidity lost in 24 hours", -46, "pct", "46%", ["cg-6", "cg-8"], at),
      fact("f2", "mint authority", "still open", "text", "still open", ["cg-7"], at),
      fact("f3", "your position", 6.12, "usd", "$6.12", ["cg-4", "cg-2"], at),
      fact("f4", "our slippage cap", 1, "pct", "1%", [], at, true),
      fact("f5", "price impact Jupiter quotes", 0.4, "pct", "0.4%", ["jup-1"], at),
      fact("f6", "held by the top 10 wallets", 71, "pct", "71%", ["cg-7"], at),
    ],
    action: { type: "swap_to_usdc", mint: "KeLPy", amountRaw: "0", decimals: 6, maxSlippageBps: 100 },
    severity: "high",
    status: "open",
    wording: "claude",
    simulation: { ok: true, unitsConsumed: 182_300, at: iso(at), solChangeLamports: -14_000 },
    createdAt: iso(at),
    updatedAt: iso(at),
  };
}

export function cardsFor(s: Scenario, wallet: string, at: number): Card[] {
  switch (s) {
    case "demo":
      return [reclaimCard(wallet, at, 15, 5, 0.41), exitCard(wallet, at), revokeCard(wallet, at)];
    case "dusty":
      return [reclaimCard(wallet, at, 24, 7, 0.88)];
    case "approval":
      return [revokeCard(wallet, at, "JUP", "1,250", 1312.5, "claude"), revokeCard(wallet, at)];
    case "decaying":
      return [exitCard(wallet, at)];
    case "pasted":
      return [reclaimCard(wallet, at, 6, 2, 0.12)];
  }
}

export function blocksFor(s: Scenario): GuardrailBlock[] {
  const all: GuardrailBlock[] = [
    { kind: "reclaim", symbol: "POPCAT", rule: "burn_value_over_1usd", detail: "Blocked: burn of POPCAT $3.20 (above our $1 dust rule)" },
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

export function runFor(s: Scenario, wallet: string, startedAt: number, trigger: RunSummary["trigger"], id: string): RunSummary {
  const script = scriptFor(s);
  const cards = cardsFor(s, wallet, startedAt + script.end);
  return {
    id,
    wallet,
    trigger,
    startedAt: iso(startedAt),
    finishedAt: iso(startedAt + script.end),
    stage: "done",
    headline: HEADLINES[s],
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

const NIGHT: [string, number][] = [
  ["Quiet hour: nothing changed, no Claude call", 0],
  ["Quiet hour: nothing changed, no Claude call", 0],
  ["2 more empty accounts after an airdrop sweep", 1],
  ["Quiet hour: nothing changed, no Claude call", 0],
  ["KELPY's pool down 31%; watching, below our 40% rule", 1],
  ["Quiet hour: nothing changed, no Claude call", 0],
  ["BONK approval still open", 2],
  ["Quiet hour: nothing changed, no Claude call", 0],
  ["KELPY's pool down 46%: exit card added", 3],
  ["Quiet hour: nothing changed, no Claude call", 0],
  ["Quiet hour: nothing changed, no Claude call", 0],
];

function timeline(now: number, lastRun: RunSummary, scheduled: boolean): LiveState["timeline"] {
  const runs: LiveState["timeline"] = [];
  if (scheduled) {
    // An hourly loop that started at 23:12 the night before (agents start at sign-in, so runs spread across the hour).
    NIGHT.forEach(([headline, cards], i) => {
      runs.push({ runId: `run-${1000 + i}`, at: iso(now - (NIGHT.length - i) * 3600_000 - 13 * 60_000), headline, cards, trigger: "schedule" });
    });
  }
  runs.push({ runId: lastRun.id, at: lastRun.finishedAt ?? lastRun.startedAt, headline: lastRun.headline ?? "", cards: lastRun.cardIds.length, trigger: lastRun.trigger });
  return runs;
}

// --- whole states -----------------------------------------------------------------------------------------------------

export function scenarioFor(wallet: string): Scenario {
  if (wallet === DEMO_WALLET) return "demo";
  return SAMPLE_WALLETS.find((w) => w.address === wallet)?.scenario ?? "pasted";
}

export function initialState(wallet: string, now = Date.now()): LiveState {
  const s = scenarioFor(wallet);
  const minutesAgo = { demo: 13, dusty: 22, approval: 38, decaying: 47, pasted: 0 }[s];
  const startedAt = now - minutesAgo * 60_000 - scriptFor(s).end;
  const lastRun = runFor(s, wallet, startedAt, s === "demo" ? "schedule" : "peek", `run-${s}-${Math.floor(startedAt / 1000) % 100000}`);
  return {
    wallet,
    status: "idle",
    currentRun: null,
    lastRun,
    cards: cardsFor(s, wallet, Date.parse(lastRun.finishedAt!)),
    memory: s === "demo" ? demoMemory(now) : [],
    timeline: timeline(now, lastRun, s === "demo"),
    reclaimedLamports: 0,
    nextRunAt: s === "demo" ? iso(Date.parse(lastRun.startedAt) + 3600_000) : null,
  };
}

/** A pasted wallet starts with no run at all: the page shows the first run arriving live. */
export function emptyState(wallet: string): LiveState {
  return { wallet, status: "idle", currentRun: null, lastRun: null, cards: [], memory: [], timeline: [], reclaimedLamports: 0, nextRunAt: null };
}
