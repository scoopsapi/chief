// The shared contract between the pieces of Chief of Staff: the wallet snapshot the detectors read, the candidates they
// propose, the cards the inbox shows, and the live state the page subscribes to. Everything here must stay
// JSON-serialisable (Durable Object state and WebSocket messages), so token amounts are strings, never bigint.
import type { CallRecord } from "./calls";
import type { PnlEntry, PoolStats, TokenInfo, TokenMarket } from "./cg";
import type { TokenAccount } from "./helius";

export type CardKind = "reclaim" | "revoke" | "exit" | "trim";

/** One number or fact on a card, always tied to the calls that produced it. Code makes facts; Claude only cites them. */
export type Fact = {
  id: string; // "f1", "f2": what Claude writes as {f1} in its wording
  label: string; // plain words: "SOL held as rent in 13 empty accounts"
  value: number | string;
  unit: "usd" | "sol" | "pct" | "count" | "tokens" | "x" | "text" | "date";
  display: string; // how the page shows it, formatted by code: "0.0267 SOL", "$1.81", "46%"
  callIds: string[]; // e.g. ["hel-1", "cg-3"]
  asOf: string; // ISO time of the newest data behind it
  ours?: boolean; // true when the value is our own rule or computation, not a provider field (the page says so)
};

export type AccountRef = {
  account: string;
  mint: string;
  program: "token" | "token-2022";
  amountRaw: string; // to burn first ("0" for an empty account)
  decimals: number;
  lamports: number;
  symbol?: string;
};

export type CandidateAction =
  | { type: "close_accounts"; accounts: AccountRef[] } // burn any dust listed, then close; refunds go to the owner
  | { type: "revoke"; accounts: AccountRef[] }
  | { type: "swap_to_usdc"; mint: string; amountRaw: string; decimals: number; maxSlippageBps: number };

export type Candidate = {
  id: string; // stable for the same situation across runs, e.g. "reclaim:<hash of accounts>", so memory can match it
  kind: CardKind;
  subject: { mint?: string; symbol?: string; name?: string };
  severity: "low" | "medium" | "high";
  facts: Fact[];
  action: CandidateAction;
  reasonCodes: string[]; // machine reasons: "empty_accounts", "dust_under_1usd", "delegate_set", "reserve_down_40pct"
  remainder?: number; // e.g. accounts left for the next run when one transaction cannot hold them all
};

/** Something the safety rules refused to propose, shown in the run console in red. */
export type GuardrailBlock = {
  kind?: CardKind;
  mint?: string;
  symbol?: string;
  rule: string; // short id: "burn_value_over_1usd", "frozen_account", "confidential_balance", "withheld_fees"
  detail: string; // plain words: "Blocked: burn of POPCAT $3.20 (above our $1 dust rule)"
};

export type CardStatus = "open" | "signed" | "rejected" | "expired" | "failed";

export type Card = {
  id: string;
  candidateId: string;
  kind: CardKind;
  title: string; // final text, numbers already filled in by code
  body: string; // final text, numbers already filled in by code
  facts: Fact[];
  action: CandidateAction;
  severity: Candidate["severity"];
  status: CardStatus;
  wording: "claude" | "template"; // the page labels template wording
  simulation?: { ok: boolean; unitsConsumed: number | null; at: string; solChangeLamports?: number };
  signature?: string;
  createdAt: string;
  updatedAt: string;
};

export type RunStage = "look" | "detect" | "decide" | "build" | "remember" | "done" | "failed";

export type RunSummary = {
  id: string;
  wallet: string;
  trigger: "schedule" | "run_now" | "peek";
  startedAt: string;
  finishedAt?: string;
  stage: RunStage;
  headline?: string; // one line: "4 things worth your time; 30 tokens skipped"
  calls: CallRecord[];
  blocks: GuardrailBlock[];
  cardIds: string[];
  skipped: { reason: string; count: number }[];
  costUsd: number; // Claude spend for this run
  credits: { coingecko: number; helius: number };
  logHash?: string; // sha256 of the canonical run log, written into the receipt memo
  error?: string;
};

export type MemoryRule = {
  key: string; // "bar:reclaim", "mute:exit:<mint>", "snooze:<cardKind>"
  kind?: CardKind;
  mint?: string;
  text: string; // shown in the memory panel: "Reclaim cards only when at least 0.0075 SOL comes back"
  why: string; // "you rejected two reclaim cards as too small"
  value?: number;
  until?: string;
  createdAt: string;
};

/** A call that has started and not answered yet, so a slow call visibly waits in the run console. */
export type InFlightCall = { id: string; source: CallRecord["source"]; label: string; path: string; startedAt: string; note?: string };

/** The live state one wallet's agent pushes to the page. */
export type ChiefState = {
  wallet: string | null;
  status: "idle" | "running" | "sleeping";
  currentRun: RunSummary | null;
  lastRun: RunSummary | null;
  cards: Card[];
  memory: MemoryRule[];
  timeline: { runId: string; at: string; headline: string; cards: number; trigger: RunSummary["trigger"] }[];
  reclaimedLamports: number; // SOL returned to the wallet by signed cards, for the counter
  nextRunAt: string | null;
  inFlight?: InFlightCall[];
};

/** Everything the detectors read, gathered in the look stage. Each part names the calls behind it. */
export type WalletSnapshot = {
  wallet: string;
  asOf: string;
  solLamports: number;
  solUsd: number | null;
  accounts: TokenAccount[];
  markets: Record<string, TokenMarket>; // by mint
  pnl: Record<string, PnlEntry>; // by mint
  info: Record<string, TokenInfo>; // by mint, only for tokens that needed it
  pools: Record<string, PoolStats>; // by pool address
  callIds: {
    accounts: string[];
    sol: string | null;
    solUsd: string | null;
    markets: Record<string, string>; // mint -> call id
    pnl: string | null;
    info: Record<string, string>; // mint -> call id
    pools: Record<string, string>; // pool -> call id
  };
  unpriced: string[]; // mints CoinGecko had no market for
};

/** Our own rules, labelled as ours in the page. Memory raises or lowers them per wallet. */
export type Thresholds = {
  dustUsd: number; // under this a holding may be burned and closed (default 1)
  burnPoolLiquidityUsd: number; // never burn an unpriced token with a pool at least this deep (default 10_000)
  reclaimMinSol: number; // only show a reclaim card when at least this much SOL comes back (default 0.005)
  exitMinPositionUsd: number; // default 5
  exitReserveDropPct: number; // default 40
  exitTop10Pct: number; // default 60
  exitLowGtScore: number; // default 30
  trimMinMultiple: number; // default 3
};

export const DEFAULT_THRESHOLDS: Thresholds = {
  dustUsd: 1,
  burnPoolLiquidityUsd: 10_000,
  reclaimMinSol: 0.005,
  exitMinPositionUsd: 5,
  exitReserveDropPct: 40,
  exitTop10Pct: 60,
  exitLowGtScore: 30,
  trimMinMultiple: 3,
};

export type DetectorResult = { candidates: Candidate[]; blocks: GuardrailBlock[] };
export type Detector = (snapshot: WalletSnapshot, thresholds: Thresholds) => DetectorResult;
