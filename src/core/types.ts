// The shared contract between the pieces of Chief of Staff: the wallet snapshot the detectors read, the candidates they
// propose, the cards the inbox shows, and the live state the page subscribes to. Everything here must stay
// JSON-serialisable (Durable Object state and WebSocket messages), so token amounts are strings, never bigint.
import type { CallRecord } from "./calls";
import type { PnlEntry, PoolStats, TokenInfo, TokenMarket, TokenPrice } from "./cg";
import type { TokenAccount } from "./helius";

// reclaim, revoke, exit, trim: cards that carry a transaction. insight: a "why did it move" case file (information, and
// sometimes an exit). order: one of the person's standing orders tripped. rwa: a tokenized stock or other real-world asset.
export type CardKind = "reclaim" | "revoke" | "exit" | "trim" | "insight" | "order" | "rwa";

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
  mint?: string; // the token a brief mover's finished line is about (the page leaves it out when the headline says it)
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
  | { type: "none" } // information only: the card has no transaction (the page shows "Got it" instead of Sign)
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
  caseFile?: CaseFile; // insight cards: the investigation behind it
  orderId?: string; // order cards: the standing order that tripped
  /** Dollars at stake, from code: an exit's holding value, a revoke's value a delegate can move (decide's always-shown rule). */
  exposureUsd?: number;
};

/**
 * A "why did it move" investigation of one token: what woke the agent, then one section per question it asked
 * (recent trades, holders, news, the token's sector), each with facts tied to their calls. Code writes the facts and
 * the plain findings; Claude only adds the one-line summary, citing facts as {fN} like every card.
 */
export type CaseFile = {
  /** tracks: the coin a wrapped or bridged copy stands for (its news is filed there), when this token is one. */
  subject: { mint: string; symbol?: string; name?: string; coinId?: string | null; tracks?: { coinId: string; name: string } };
  trigger: { kind: "move"; changePct: number; windowMinutes: number; fromUsd: number | null; toUsd: number | null; at: string } | { kind: "scheduled" };
  sections: { id: "trades" | "holders" | "news" | "sector" | "price" | "liquidity"; title: string; finding: string; facts: Fact[]; status: "ok" | "no_data" | "error" }[];
  summary?: string; // Claude's one line, numbers filled by code
};

/** One of the person's standing orders, written in their own words and understood as one rule of a fixed set. */
export type OrderRule =
  | { type: "max_share"; scope: OrderScope; maxPct: number } // e.g. memes at most 30% of the wallet
  | { type: "drawdown_from_cost"; scope: OrderScope; pct: number } // down this much from what I paid
  | { type: "gain_from_cost"; scope: OrderScope; pct: number } // up this much from what I paid
  | { type: "min_sol"; sol: number } // keep at least this much SOL for fees
  | { type: "price_below"; mint: string; usd: number }
  | { type: "price_above"; mint: string; usd: number };

export type OrderScope = { kind: "any_token" } | { kind: "token"; mint: string; symbol?: string } | { kind: "category"; id: string; label: string };

export type StandingOrder = {
  id: string;
  text: string; // the person's words
  understood: string; // our plain restatement, shown for confirmation
  rule: OrderRule;
  active: boolean;
  createdAt: string;
  lastTrippedAt?: string;
  lastTrip?: { level: number; mints: string[] }; // how far past its line it was, so it only trips again if worse
  suggestionId?: string; // set when it came from a "Your trading" suggestion the owner turned on
};

/** A tokenized stock, ETF or commodity held in the wallet, as CoinGecko's real-world-asset data describes it. */
export type RwaInfo = {
  mint: string;
  rwaId: string; // CoinGecko RWA id, e.g. "tesla"
  name: string; // "Tesla"
  kind?: string; // "stock", "etf", "commodity"
  issuer: string; // the issuer of this token, e.g. "xStocks"
  otherIssuers: { issuer: string; mint?: string; network?: string; priceUsd: number | null }[];
  priceUsd: number | null; // this token's price
  referenceUsd: number | null; // CoinGecko's price for the asset itself
  callIds: string[];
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

/** What a sale or a permission is about, in tokens and dollars, for the card's face. Never used to build anything. */
export type CardSale = { mint: string; symbol: string | null; amount: number; usd: number | null };

/**
 * A card's wording before its numbers were filled in, kept so each later look can fill it again with that look's
 * figures (core/cardRefresh.ts): the title and body with their {f1}-style blanks, and the values that are not facts
 * (the token's name, the memory rules' words).
 */
export type CardFill = { title: string; body: string; fixed: Record<string, string> };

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
  fill?: CardFill; // Claude's wording with its blanks, so a kept card shows each look's figures
  simulation?: { ok: boolean; unitsConsumed: number | null; at: string; solChangeLamports?: number };
  caseFile?: CaseFile; // insight cards
  orderId?: string; // order cards
  /** For the page only: the token, the amount and its dollars at the look's prices (sales and permissions). */
  sale?: CardSale;
  signature?: string;
  createdAt: string;
  updatedAt: string;
};

export type RunStage = "look" | "detect" | "decide" | "build" | "remember" | "done" | "failed";

export type RunSummary = {
  id: string;
  wallet: string;
  trigger: "schedule" | "run_now" | "peek" | "event";
  event?: { mint: string; symbol?: string; changePct: number; windowMinutes: number }; // what woke an "event" run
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

/** One holding as the page shows it and a snapshot stores it. Native SOL is listed under the wrapped SOL mint. */
export type HoldingRow = {
  mint: string;
  symbol: string | null;
  name: string | null;
  amount: number;
  priceUsd: number | null;
  valueUsd: number | null;
  change24hPct: number | null; // CoinGecko's 24-hour price change
  avgBuyUsd: number | null; // CoinGecko PnL: your average buy price, when it knows one
  vsBuyPct: number | null; // today's price against that average buy price
  native?: boolean;
  decimals?: number; // for the Trade tab: raw amounts
  maxSellRaw?: string; // the largest single account's raw balance (a sale comes from one account)
  uiScale?: number; // that account's raw-to-shown multiplier, only when above 1 (scaled or interest-bearing Token-2022)
  imageUrl?: string; // the token's logo (CoinGecko's or GeckoTerminal's own host), for the page only
  reserveUsd?: number; // CoinGecko's total reserve across the token's pools, when known (core/spam.ts thinMarketReason)
  coinListed?: boolean; // whether CoinGecko lists the token as a coin, when known (TokenMarket.coinListed; same use)
};

/** The wallet at the end of a run: what it holds and what that is worth. */
export type Portfolio = {
  asOf: string;
  valueUsd: number | null; // everything CoinGecko could price, SOL included
  change24hPct: number | null; // the priced holdings' value against 24 hours ago, from each one's 24-hour change
  /** The same change in dollars: the sum of each counted holding's own, so a holding without a 24-hour change adds
   * nothing (null when change24hPct is). Absent in looks stored before Dec 15. */
  change24hUsd?: number | null;
  /** How many counted holdings worth at least the dust rule's $1 (DEFAULT_THRESHOLDS.dustUsd) have no 24-hour change,
   * so are left out of the change; dust without one is left out too but not counted. Absent before Dec 15. */
  noChange24h?: number;
  holdings: HoldingRow[]; // priced holdings, largest first (at most PORTFOLIO_ROWS)
  more: { count: number; valueUsd: number }; // priced holdings past the list
  unpriced: number; // tokens held that CoinGecko has no price for
  /** Priced tokens Chief does not count (core/spam.ts hiddenReason: a name that looks like spam, or a market with almost
   * no money in it): never in the total, its change, the list or "more". */
  hidden?: HoldingRow[];
  callIds: string[];
};

/** Why a holding moved: what code found in CoinGecko's data about it (trades, holders, news, sector, liquidity). */
export type HoldingWhy = {
  v?: number; // the rules version it was made with; an older one is looked into again
  mint: string;
  symbol?: string;
  at: string;
  windowMinutes: number; // the window the verdict judges (1440 for a day's move)
  changePct: number | null; // the move it explains
  verdict: string; // the main finding, in plain words by our rules ("no clear cause" when nothing explains it)
  also: string[]; // other causes or context
  checked: { title: string; finding: string; status: "ok" | "no_data" | "error" }[]; // every question asked
  callIds: string[];
  desk?: { trader: string; at: string; outcome: string; pnlPct: number | null; note: string }; // Bumpwise Traders' note on this token, when they traded it
  basis?: WhyBasis; // what the answer was decided on, so it is shown only while today's move gives the same answer (whyFresh.ts)
};

/**
 * What a holding's answer was decided on, numbers only: the case file's measurements, the bigger price it was compared
 * with (a coin, or a tokenized stock's other versions) and SOL's day move, all as at the look. answerAt (whyFresh.ts)
 * gives the answer for any move of the token's own; `answer` is the one given at the look.
 */
export type WhyBasis = {
  evidence: import("./verdict").Evidence;
  other?: { kind: "coin" | "stock"; pct: number };
  sol: number | null;
  isSol: boolean;
  answer: string;
};

/** Bumpwise Traders' public read of the market today (bumpwise.dev), credited wherever it is shown. */
export type MarketMood = { at: string; label: string; fearGreed: number | null; fearGreedLabel: string; why: string; callId: string };

/** "Since you last looked": a few lines about what changed, numbers filled in by code. */
export type Brief = {
  at: string;
  since: string | null; // the owner's previous visit; null on the first
  lines: string[];
  facts: Fact[];
  wording: "claude" | "template";
  quiet: boolean; // little changed: one plain line
};

/** The live state one wallet's agent pushes to the page. */
/**
 * What a signed card did, for its receipt's headline (display only): the kind, the token and amount, and dollars at the
 * prices of the look it was signed from. Never used to build or check anything.
 */
export type ReceiptCard = {
  kind: CardKind;
  title: string;
  at: string;
  symbol: string | null;
  amount: number | null; // tokens sold, or at risk for a permission removed
  solLamports: number | null; // SOL back from a clean-up
  usd: number | null;
};

export type ChiefState = {
  wallet: string | null;
  status: "idle" | "running" | "sleeping";
  currentRun: RunSummary | null;
  lastRun: RunSummary | null;
  cards: Card[];
  memory: MemoryRule[];
  timeline: { runId: string; at: string; headline: string; cards: number; trigger: RunSummary["trigger"] | "trade" }[];
  reclaimedLamports: number; // SOL returned to the wallet by signed cards, for the counter
  nextRunAt: string | null;
  /** A new agent started past the day's new agents: its regular checks (every 4 hours) begin at this time (it looks when you open the page until then). */
  hourlyFrom?: string | null;
  inFlight?: InFlightCall[];
  orders?: StandingOrder[];
  watch?: { tokens: number; mode: "stream" | "poll" | "off"; lastEventAt?: string; lastEvent?: string; own?: boolean }; // own: the last move is this wallet's (set since it became per wallet)
  portfolio?: Portfolio | null;
  brief?: Brief | null;
  lastSeenAt?: string | null; // the owner's last visit (only the signed-in owner moves it)
  whys?: Record<string, HoldingWhy>; // by mint: the latest look into why each holding moved
  market?: MarketMood | null; // Bumpwise Traders' market read, when fresh
  trades?: TradeRecord[]; // your trades from the Trade tab, newest first
  trading?: TradingAnalysis | null; // "Your trading": the signed-in owner's own agent, and (read-only) the example wallets
  /** The wallet's strongest findings, strongest first (core/topFinding.ts), made at the end of every look and check. */
  findings?: Findings | null;
  /** What the agent caught over time, newest first: sharp moves the watcher woke it for (with the move and why), and its
   * own checks. For the page's "Chief caught this" strip. */
  caught?: CaughtItem[];
};

/** Which rule of the strongest-finding order made a finding (core/topFinding.ts). */
export type FindingKind =
  | "not_counted" // rule 1: Chief left a holding out of the total (spam, or a market with almost no money)
  | "thin_market" // rule 1: a counted holding worth a lot against all its pools' money
  | "paid_vs_now" // rule 2a: what it paid for what it holds, against what that is worth now
  | "move_cause" // rule 2b: the last day's move of a holding, with a real cause found
  | "caught_move" // rule 2b: a sharp move the watcher caught in the last day, with a real cause found
  | "added_to_fallers" // rule 2c: money put into tokens after they had dropped, against what it is worth now
  | "rebuy_after_loss" // rule 3: bought the same token again soon after selling it at a loss
  | "hold_losers" // rule 3: held losing tokens much longer than winners
  | "one_token" // rule 4: one token is at least half the wallet
  | "stock_moved" // rule 5: a tokenized stock held moved with its other versions
  | "housekeeping" // rule 6 (the owner's own wallet only): SOL sitting in empty token accounts
  | "quiet"; // nothing stands out: one line, with what the wallet holds

/**
 * One finding about the whole wallet, worded by code (never Claude), for whoever reads it: "you" for the wallet's owner,
 * "this wallet" for anyone else. Every number in the line is one of its figures, each tied to the calls behind it.
 */
export type Finding = {
  kind: FindingKind;
  rule: 0 | 1 | 2 | 3 | 4 | 5 | 6; // the rule that made it (0: quiet)
  line: string;
  figures: Fact[];
  mint?: string; // the token it is about, when it is about one
  at: string; // when the data behind it was read
  usd?: number; // the dollars at stake, our sum: what ranks findings within a rule
};

/** The findings of one look or check: at most three, strongest first; exactly one "quiet" finding when nothing fired. */
export type Findings = { at: string; items: Finding[] };

/** One thing the agent caught over time, for the page's "Chief caught this" strip. Display only. */
export type CaughtItem =
  | {
      kind: "move"; // the watcher saw one of this wallet's tokens move sharply, and the agent looked into it
      at: string; // when the move was seen
      runId: string;
      mint: string;
      symbol: string | null;
      changePct: number; // the move, over windowMinutes
      windowMinutes: number;
      usd: number | null; // about what the move did to the holding in dollars, at the look's price (our sum)
      why: string | null; // the case file's leading finding (code's words), when it named one
      cause: boolean; // whether that finding is a real cause, not "no clear cause" or context
    }
  | {
      kind: "check"; // one of the agent's own checks (every few hours)
      at: string;
      runId: string;
      headline: string; // the check's one line (checkin.ts), as the timeline shows it
      cards: number; // cards it left open
    };

/** A standing order "Your trading" suggests. The rule lives here, on the server; the page only ever sends the id. */
export type TradingSuggestion = { id: string; text: string; understood: string; rule: OrderRule };

/** One habit seen in the owner's own trades, as one line whose numbers code filled in. */
export type TradingFinding = {
  id: "win_rate" | "hold_losers" | "sold_early" | "rebuy_after_loss" | "added_to_fallers" | "concentration";
  line: string;
  facts: Fact[];
  suggestion?: TradingSuggestion;
};

/**
 * "Your trading": what code found in the wallet's own trades (CoinGecko's wallet trades and profit and loss), read at
 * most once a day: for the owner, and read-only (worded "this wallet", no suggestions) on the example wallets. ok: findings (possibly none); too_few: not enough trades yet; bot: the wallet trades like a bot, so
 * no reading of habits; unavailable: CoinGecko did not answer or the daily limit is used up.
 */
export type TradingAnalysis = {
  v: number; // TRADING_VERSION (tradingFresh.ts): the wording rules it was made with
  at: string;
  status: "ok" | "too_few" | "bot" | "unavailable";
  reason?: string; // plain words when status is not ok
  window: { from: string; to: string; days: number; complete: boolean } | null; // complete: every trade in it was read
  trades: number; // transactions read in the window (several pools in one swap count once)
  tradesPerDay: number | null;
  sol: { fromUsd: number; toUsd: number; changePct: number } | null; // SOL over the window, so a falling market is never the trader's fault
  pnlPartial?: boolean; // CoinGecko's profit and loss covered only part of the tokens (best first): no all-time line was made
  findings: TradingFinding[];
  wording: "claude" | "template";
  calls: CallRecord[]; // the calls behind it, for "Show the sources"
};

/** One trade from the Trade tab, as the page lists it. */
export type TradeRecord = {
  id: string;
  at: string;
  side: "sell" | "buy";
  mint: string;
  symbol: string | null;
  quote: "SOL" | "USDC";
  inUi: number; // what you gave
  outUi: number; // what the quote said you'd get (at least minOutUi)
  minOutUi: number;
  signature: string | null;
  status: "confirmed" | "failed" | "sent";
};

/** Everything the detectors read, gathered in the look stage. Each part names the calls behind it. */
export type WalletSnapshot = {
  wallet: string;
  asOf: string;
  solLamports: number;
  solUsd: number | null;
  /** SOL's 24-hour change from CoinGecko's main market data (the same call as solUsd); null or absent: unknown. Never
   * filled from `prices` (the onchain call's figure for wrapped SOL can be some pool's). */
  solChange24hPct?: number | null;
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
    /** The second profit and loss call (held tokens first), made only when the first page was partial and left held
     * tokens out (look.ts); absent when not made. */
    pnlHeld?: string | null;
    /** mint -> the profit and loss call its entry came from, when a second call was made (else every entry is `pnl`'s). */
    pnlByMint?: Record<string, string>;
    info: Record<string, string>; // mint -> call id
    pools: Record<string, string>; // pool -> call id
  };
  unpriced: string[]; // mints CoinGecko had no market for
  /** What the profit and loss covered: tokens CoinGecko counts for the wallet, tokens read (both calls, each once), and
   * whether some were left unread. Absent in snapshots made before Dec 12. */
  pnlCoverage?: { totalTokens: number | null; read: number; partial: boolean };
  rwa?: Record<string, RwaInfo>; // by mint, holdings CoinGecko knows as real-world assets
  categories?: Record<string, string[]>; // by mint, CoinGecko's category ids for the token (from token info)
  prices?: Record<string, TokenPrice>; // by mint: price and 24-hour change from the batched onchain call (never SOL's change: solChange24hPct)
  priceCallIds?: string[];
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
/** Who reads a card: the wallet's owner ("your"), or someone else looking at it read-only ("this wallet's"). */
export type CardViewer = "owner" | "other";
/** `viewer` words the fact labels: left out, the owner. */
export type Detector = (snapshot: WalletSnapshot, thresholds: Thresholds, viewer?: CardViewer) => DetectorResult;
