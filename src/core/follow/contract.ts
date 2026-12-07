// The Danger Zone contract: the shapes shared by its three parts, so each can be built on its own.
//
//   on chain ... programs/swap-guard/ (the swap guard) and src/core/squads/ (the Squads smart account, its two
//                permissions and the stop flag). Implements `FollowChain` below.
//   the desk ... src/core/follow/ and src/worker/followDesk.ts: Breakout's trade events in (public site.json now, a
//                signed push from Bumpwise later), tickets, sizing, buy rules, sells, backstops, the journal.
//   the page ... src/web/ui/danger/: the gate, setup, controls and results. Talks only to the routes below.
//
// What it does: a wallet on the owner's allowlist owns a Squads smart account it funded with USDC. It grants one Chief
// key two narrow permissions (buy: Jupiter's shared-accounts swap only, USDC in, everything lands in the account,
// a daily cap; sell: the same swap back into the account's USDC, never capped). A swap guard checks each swap on chain
// before and after. Chief copies Breakout's trades with that key. The owner can pause, stop, withdraw or revoke at any
// time from the same wallet. Nothing here is advice; the page says so before anything else.

/** The one trader followed: Bumpwise Traders' "Breakout" (profile "momentum" in Bumpwise's own data). */
export const FOLLOW_TRADER = "breakout" as const;
export const FOLLOW_TRADER_PROFILE = "momentum" as const;

/** The wording version of the Danger Zone warning. Raising it asks the owner to accept again. 2 (Dec 5): the five short
 * lines people read now say what a stolen key could do (it could drain the account by buying a thin token). */
export const ACCEPT_VERSION = 2;

// ------------------------------------------------------------------------------------------------ events in

export type FollowEventKind = "opened" | "entry_added" | "plan_changed" | "exit_started" | "exit_partial" | "closed" | "paused" | "resumed";

export type FollowPlan = { stopUsd: number | null; targetUsd: number | null; exitBy: string | null; trailBps: number | null };

/** One of Breakout's trade events, from the signed push or worked out from the public site.json. */
export type FollowEvent = {
  v: 1;
  /** Unique and stable. Push: `push:<ledgerSeq>`. Site: `site:<tradeSeq>:<kind>:<n>` (n counts partials and plan changes). */
  id: string;
  source: "push" | "site";
  /** Push only: Bumpwise's ledger number, strictly increasing. Null from the site. */
  ledgerSeq: number | null;
  trader: typeof FOLLOW_TRADER;
  /** The trade's own id: the buy's ledger number (site.json `seq`). */
  tradeSeq: number;
  kind: FollowEventKind;
  /** When it happened on the desk (ISO). */
  at: string;
  mint: string;
  symbol: string | null;
  /** The trader's fill for this event: entry on opened / entry_added, exit on exit_partial / closed. */
  priceUsd: number | null;
  /** opened / entry_added: what the trader has paid in total so far, in dollars. */
  traderPaidUsd: number | null;
  /** exit_partial: the share of the position sold, 0 to 100. */
  sharePct: number | null;
  /** The plan as of this event (stop, target, time limit, trailing stop), when known. */
  plan: FollowPlan | null;
  exitReason: string | null;
};

/**
 * A push from Bumpwise: `POST /api/follow/events`, body exactly this JSON, header `x-chief-signature` = base64 of an
 * Ed25519 signature by Bumpwise's publishing key over the UTF-8 bytes of `PUSH_DOMAIN` followed by the raw body.
 * Only the public key lives in Chief (Worker variable FOLLOW_PUSH_PUBKEY, keyed by `keyId`).
 * Accepted only when: the signature verifies; `sentAt` is within PUSH_MAX_AGE_S of now; every event is Breakout's and
 * has a `ledgerSeq` above the last one accepted; the body is at most PUSH_MAX_BYTES and holds at most PUSH_MAX_EVENTS.
 * Anything else is refused and changes nothing. A valid push is still only a trade idea: every buy passes all of
 * Chief's own checks before any swap.
 */
export type SignedPush = { v: 1; keyId: string; sentAt: string; events: FollowEvent[] };
export const PUSH_DOMAIN = "chief-follow/v1\n";
export const PUSH_MAX_AGE_S = 120;
export const PUSH_MAX_BYTES = 64 * 1024;
export const PUSH_MAX_EVENTS = 50;

// ------------------------------------------------------------------------------------------------ tickets

/** What the desk does about an event (the follow build's mapping). */
export type FollowAction = "BUY" | "BUY_MORE" | "STORE" | "SELL_ALL" | "SELL_PART" | "PAUSE" | "RESUME";

/** opened → BUY, entry_added → BUY_MORE, plan_changed → STORE, exit_started / closed → SELL_ALL (closed continues an
 * exit already started, or starts one), exit_partial → SELL_PART, paused → PAUSE, resumed → RESUME. */
export const ACTION_FOR: Record<FollowEventKind, FollowAction> = {
  opened: "BUY",
  entry_added: "BUY_MORE",
  plan_changed: "STORE",
  exit_started: "SELL_ALL",
  closed: "SELL_ALL",
  exit_partial: "SELL_PART",
  paused: "PAUSE",
  resumed: "RESUME",
};

export type FollowTicket = { id: string; action: FollowAction; event: FollowEvent; continues: string | null };

// ------------------------------------------------------------------------------------------------ the owner's choices

/** Sizing and limits, all in dollars. Chief's own limits; the account's on-chain caps (set at setup, changed by owner
 * action "limits") bound them. */
export type FollowSettings = {
  /** Each copied buy, in dollars, when `sharePct` is null. */
  perTradeUsd: number;
  /** Or: this share (0 to 100) of what Breakout paid, capped by perTradeUsd. Null: always perTradeUsd. */
  sharePct: number | null;
  /** A buy smaller than this is skipped, never rounded up. */
  minUsd: number;
  /** The most held across open copies at once. */
  maxOpenUsd: number;
  /** The most bought in any 24 hours. */
  perDayUsd: number;
  /** The owner paused following: no new buys; sells and backstops still run. */
  paused: boolean;
};

export const FOLLOW_DEFAULTS: FollowSettings = { perTradeUsd: 5, sharePct: null, minUsd: 1, maxOpenUsd: 15, perDayUsd: 15, paused: false };

// ------------------------------------------------------------------------------------------------ on chain

/** The owner's follow account and what was granted, as created at setup. All addresses base58. */
export type FollowAccount = {
  /** Which Danger Zone feature this account belongs to. Absent on accounts made before plans existed: "breakout". */
  feature?: DangerFeature;
  /** The wallet that owns it (the signed-in owner; for "breakout", an allowlisted address). */
  owner: string;
  /** Squads smart account settings address, and its vault (the address that holds the funds; track it on Solscan). */
  settings: string;
  vault: string;
  /** The trading key the permissions name (its public address only): Chief's key for "breakout"; the plan account's own
   * trading key for "plan" (one key per plan account, made by Chief, its fees paid from SOL the owner sends it). */
  chiefKey: string;
  /** "plan" only: the tokens the buy permission allows, enforced on chain (the destination mint must be one of them). */
  buyMints?: string[];
  buyPolicy: string;
  sellPolicy: string;
  guardProgram: string;
  /** The guard's stop flag (a token account that must hold 0; the owner can raise it to freeze both permissions). */
  stopFlag: string;
  /** The owner-created address lookup table of the account's fixed addresses (vault, its USDC account, both
   * permissions, the guard's accounts, the stop flag), which every swap through a permission uses to fit in one
   * transaction. Its authority is the owner wallet, so the Chief key can never change or close it. */
  lookupTable: string;
  /** On-chain limits: chosen at setup, changed only by owner action "limits" (which also gives a new buyPolicy). */
  usdcDailyCapUsd: number;
  perSwapMaxUsd: number;
  createdAt: string;
  createdSignatures: string[];
};

/**
 * Setup takes SETUP_STEPS transactions, signed, sent and confirmed one at a time in this order (a wallet that simulates
 * as it signs, as Phantom does, refuses steps 2 and 3 before step 1 is on chain):
 *   1. the smart account, the vault's USDC account, the deposit, the guard's scratch account and the stop flag;
 *   2. the buy permission;  3. the sell permission;  4. the account's lookup table.
 */
export const SETUP_STEPS = 4;
export type SetupParams = {
  owner: string;
  /** The trading key the permissions name (Chief's key, or the plan account's own key). */
  chiefKey: string;
  depositUsdcRaw: bigint;
  usdcDailyCapUsd: number;
  perSwapMaxUsd: number;
  /** "plan": also restrict buys to these tokens on chain (1 to PLAN_MAX_BUY_MINTS), and have the owner send `gasLamports`
   * of SOL to the plan's trading key in the setup, for its fees and new token accounts. */
  feature?: DangerFeature;
  buyMints?: string[];
  gasLamports?: bigint;
};

/** The owner-signed actions (see FollowChain.ownerAction). */
export type OwnerActionKind = "withdraw" | "deposit" | "revoke" | "stop" | "resume" | "gas" | "tokens" | "flag" | "limits";

/**
 * What read() found of the permissions that count: every live one naming the account's trading key, plus the two on
 * record (addresses). `complete` false: the scan couldn't look at every permission (the settings unreadable, or more
 * numbers than it looks through), so an empty `live` proves nothing. The desk calls an account revoked only on a read
 * with `complete` true and `live` empty.
 */
export type LivePermissions = { live: string[]; complete: boolean };

/** The account's on-chain limits: the most one buy may spend and the most all buys may spend a day, in dollars. */
export type ChainLimits = { usdcDailyCapUsd: number; perSwapMaxUsd: number };

/**
 * The bounds on the on-chain limits, the same at setup and for owner action "limits": per swap at least $1 and no more
 * than the daily cap; Breakout: a daily cap of $1 to $1,000 and at most $250 a swap; a plan: a daily cap of at most
 * PLAN_MAX_DEPOSIT_USD. Whole cents only.
 */
export function limitBounds(feature: DangerFeature | undefined): { minUsd: number; maxDailyCapUsd: number; maxPerSwapUsd: number } {
  return feature === "plan" ? { minUsd: 1, maxDailyCapUsd: PLAN_MAX_DEPOSIT_USD, maxPerSwapUsd: PLAN_MAX_DEPOSIT_USD } : { minUsd: 1, maxDailyCapUsd: 1_000, maxPerSwapUsd: 250 };
}

/**
 * Why `want` can't be an account's new on-chain limits (plain words), or null when it can. `current` is what the account
 * has now: the same numbers are "nothing to change". Checked by the desk before building and by the chain code again.
 */
export function limitsRefusal(feature: DangerFeature | undefined, current: ChainLimits | null, want: { usdcDailyCapUsd?: unknown; perSwapMaxUsd?: unknown }): string | null {
  const b = limitBounds(feature);
  const cap = want.usdcDailyCapUsd;
  const swap = want.perSwapMaxUsd;
  const money = (v: number) => `$${v.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 })}`;
  if (typeof cap !== "number" || typeof swap !== "number" || !Number.isFinite(cap) || !Number.isFinite(swap)) return "give the new daily cap and the most per swap, in dollars";
  const cents = (v: number) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;
  if (!cents(cap) || !cents(swap)) return "use whole cents (at most two digits after the point)";
  if (cap < b.minUsd || cap > b.maxDailyCapUsd) return `the daily cap must be between ${money(b.minUsd)} and ${money(b.maxDailyCapUsd)}${feature === "plan" ? " while plans are in beta" : ""}`;
  if (swap < b.minUsd || swap > b.maxPerSwapUsd) return `the most per swap must be between ${money(b.minUsd)} and ${money(b.maxPerSwapUsd)}`;
  if (swap > cap) return "the most per swap can't be more than the daily cap";
  if (current && Math.round(current.usdcDailyCapUsd * 100) === Math.round(cap * 100) && Math.round(current.perSwapMaxUsd * 100) === Math.round(swap * 100)) return "these are already the account's limits: nothing to change";
  return null;
}

/** What the on-chain part offers the desk and the routes. Implemented in src/core/squads/; faked in tests. */
export interface FollowChain {
  /** All the setup transactions at once (base64 wire, in order), with the addresses. For scripts and tests only: the
   * page uses setupStep, one step at a time. */
  setup(o: SetupParams): Promise<{ account: FollowAccount; transactions: string[] }>;
  /** One setup step (1 to SETUP_STEPS), built now: a fresh blockhash; step 1 reads Squads' next account index now
   * (so it may come back with new addresses, but only while nothing of `account` is on chain: once step 1 landed, the
   * account is fixed); step 4 uses a recent slot read now (so `lookupTable` may change). `account` is null for a first
   * step 1, else the account the earlier steps used. Changes nothing on chain; never changes what is granted. */
  setupStep(o: SetupParams & { step: number; account: FollowAccount | null }): Promise<{ account: FollowAccount; transaction: string }>;
  /** Which setup steps are on chain, read from the chain alone (in step order): the account with the owner as its only
   * signer and its USDC account, stop flag and scratch account (the deposit came in the same transaction); each
   * permission in place exactly as granted; the lookup table the owner's with exactly the account's addresses. */
  setupProgress(account: FollowAccount): Promise<{ done: boolean[] }>;
  /** A swap for the Chief key to sign: Jupiter's shared-accounts swap with the vault as taker, called through the buy
   * or sell permission with the guard before and after, plus a memo naming the copied trade. Unsigned base64 wire.
   * `swap` is Jupiter's /swap/v2/build answer as parsed by src/core/jupiter.ts (`JupBuild`), already checked by the
   * desk. The Chief key is the fee payer and the only signer; the memo appears exactly once. */
  policySwap(o: { account: FollowAccount; side: "buy" | "sell"; swap: unknown; memo: string; computeUnits: number; microLamports: number }): Promise<{ transaction: string; lookupTables: Record<string, readonly string[]> }>;
  /** The sell probe, for simulation only (never signed or sent): `buy` through the buy permission, then `sell` (a sale
   * of the buy's guaranteed minimum back to USDC) through the sell permission, each inside the guard, in one
   * transaction paid by the Chief key. A lone sell can't be simulated before the vault holds the token, so the desk
   * simulates this before every buy of a token the account doesn't hold: no working sell, no buy. Both are `JupBuild`s.
   * May throw when the two swaps don't fit one transaction (the desk then refuses the buy). */
  policyProbe(o: { account: FollowAccount; buy: unknown; sell: unknown; memo: string; computeUnits: number }): Promise<{ transaction: string; lookupTables: Record<string, readonly string[]> }>;
  /** Owner-signed actions: withdraw a token to the owner's wallet, add money ("deposit": `amountRaw` of USDC from the
   * owner's own USDC account into the vault's USDC account, nothing else), revoke both permissions, raise or lower the stop flag.
   * Plans only: "gas" sends `amountRaw` lamports of SOL from the owner to the plan's trading key; "tokens" replaces the
   * buy permission with one allowing `buyMints` (1 to PLAN_MAX_BUY_MINTS). A new buy permission has a new address, so
   * "tokens" returns `account`, the account as it is once that transaction lands (the desk stores it then). When the
   * removal and the new permission don't fit one transaction, the first call returns the removal with `more: true`;
   * once it lands, the same call (same buyMints) returns the new permission with `account`.
   * Both features: "limits" replaces the buy permission the same way, with one whose per-swap maximum and daily cap
   * are `perSwapMaxUsd` and `usdcDailyCapUsd` (within limitsRefusal's bounds) and nothing else changed (a plan keeps its
   * tokens); the returned `account` carries the new buy permission and the new limits. The sell permission, the guard,
   * the stop flag, the vault, the account's signers and its lookup table are never touched. */
  ownerAction(o: { account: FollowAccount; kind: OwnerActionKind; mint?: string; amountRaw?: bigint; buyMints?: string[]; usdcDailyCapUsd?: number; perSwapMaxUsd?: number }): Promise<{ transaction: string; account?: FollowAccount; more?: boolean }>;
  /** Reads the account from the chain: both permissions in place and as granted, the stop flag, the vault's balances
   * (`balancesRaw`: mint address → raw amount as a decimal string, USDC included, a mint the vault has no account for
   * left out). */
  read(account: FollowAccount): Promise<{ ok: boolean; stopped: boolean; balancesRaw: Record<string, string>; problems: string[]; permissions: LivePermissions }>;
}

// ------------------------------------------------------------------------------------------------ the desk's record

/** "unknown" means a transaction may or may not have gone out (check Solscan); "note" is the desk telling the owner
 * something (a quiet feed, a used-up budget, an urgent sale), never a transaction outcome. */
export type JournalState = "claimed" | "sent" | "landed" | "failed" | "unknown" | "missed" | "refused" | "skipped" | "note";

/** One thing the desk did or chose not to do, newest first on the page. Claimed before anything is sent. */
export type JournalEntry = {
  ticketId: string;
  tradeSeq: number;
  action: FollowAction;
  side: "buy" | "sell" | null;
  state: JournalState;
  at: string;
  mint: string;
  symbol: string | null;
  usd: number | null;
  signature: string | null;
  /** Plain words: why skipped, refused, missed or failed. */
  why: string | null;
  /** Which feature acted: Breakout's trade (the default when absent) or one of the owner's own rules. */
  source?: "breakout" | "rule";
  /** source "rule": the rule that fired (FollowRule.id). */
  ruleId?: string | null;
  /** Money the owner moved (action "STORE", side null): "deposit" (Add money, or the setup's deposit) or "withdrawal".
   * `usd` is its dollar value then (USDC exactly; a token at its last price, null when it had none). Never a gain or a loss. */
  transfer?: "deposit" | "withdrawal";
};

export type FollowPosition = {
  tradeSeq: number;
  mint: string;
  symbol: string | null;
  decimals: number;
  heldRaw: string;
  costUsd: number;
  openedAt: string;
  traderEntryUsd: number | null;
  plan: FollowPlan | null;
  status: "open" | "exiting" | "closed";
  /** USDC that came back from this copy's sales so far: proceeds, not profit (profit = realizedUsd − costUsd). */
  realizedUsd: number | null;
  signatures: string[];
};

/** Breakout's published result for one trade, and the owner's copy of it, side by side. */
export type FollowResultRow = {
  tradeSeq: number;
  mint: string;
  symbol: string | null;
  openedAt: string;
  closedAt: string | null;
  breakout: { inUsd: number | null; pnlUsd: number | null; pnlPct: number | null };
  /** realizedUsd: USDC back from the copy's sales (proceeds, not profit); pnlPct: (realizedUsd − costUsd) / costUsd,
   * only once closed. */
  mine: { costUsd: number; realizedUsd: number | null; pnlPct: number | null; missed: boolean; why: string | null; signatures: string[] } | null;
};

// ------------------------------------------------------------------------------------------------ the page

/** Everything the Danger Zone page shows. `GET /api/follow/state`, owner only. */
export type FollowState = {
  /** The signed-in wallet is on the allowlist. False: the page shows nothing else. */
  allowed: boolean;
  accepted: { at: string; version: number } | null;
  status: "not_set_up" | "watching" | "paused" | "stopped" | "problem";
  problem: string | null;
  /** When the owner's revoke landed (both permissions removed: nothing can trade from the account again; withdrawals
   * still work). Null otherwise. Lets the page tell a revoke apart from a raised (or missing) stop flag. */
  revokedAt?: string | null;
  /** The account is revoked, as a fact a read of the chain checked: no permission naming its trading key is live, the
   * two on record included. The page hides Remove the key (and treats the account as revoked) on this alone. */
  revoked?: boolean;
  /** A revoke was sent (or landed) and no read has confirmed it yet, or a revoked account was found with a permission
   * live again: a problem, nothing is bought, and Remove the key stays offered. */
  revoking?: boolean;
  /** A change of the on-chain limits half done: the old buy permission's removal landed and the new one isn't in place
   * yet (no buys until it is; sells go on). The same numbers finish it (owner action "limits"). Null otherwise. */
  limitsChange?: (ChainLimits & { removedAt: string }) | null;
  /** A change of the buy permission sent whose end isn't known yet ("tokens" for a plan's list, "limits"): no new change
   * is offered until Solana says. Null otherwise. */
  pendingChange?: "tokens" | "limits" | null;
  account: FollowAccount | null;
  settings: FollowSettings;
  feed: { source: "push" | "site"; lastEventAt: string | null; lastCheckedAt: string | null };
  positions: FollowPosition[];
  journal: JournalEntry[];
  results: FollowResultRow[];
  /** The vault's value over time (snapshots), for the chart. */
  vaultValue: { at: string; usd: number }[];
  /** A setup under way (some steps confirmed, or built and waiting), so a new visit carries on from the first step not
   * yet on chain. Null when none. */
  setup: Omit<FollowSetupProgress, "next"> | null;
  /** What the vault holds now, from the chain (USDC first), for withdrawing: raw amounts as decimal strings. */
  vaultBalances: { mint: string; symbol: string | null; decimals: number; amountRaw: string; usd: number | null }[];
  /** The owner's own rules ("Your rules"), newest first. */
  rules: FollowRule[];
  /** Put in, taken out and now worth (see AccountMoney). Absent before the account exists. */
  money?: AccountMoney | null;
  /** The owner's deposits and withdrawals, oldest first, for the chart's marks (never counted as gains). */
  transfers?: Transfer[];
};

/**
 * What the owner put in and took out, and what the account is worth now: the gain is nowUsd − putInUsd + takenOutUsd,
 * so money added or withdrawn never shows as a gain or a loss. putInUsd counts the setup's deposit and every Add money
 * that landed. `estimated`: the account was set up before deposits were recorded, so putInUsd is the vault's first
 * recorded value and withdrawals before then are unknown. `unpricedOut`: a token withdrawn had no price (not counted).
 */
export type AccountMoney = { putInUsd: number; takenOutUsd: number; nowUsd: number | null; gainUsd: number | null; estimated: boolean; unpricedOut: boolean };
export type Transfer = { at: string; kind: "deposit" | "withdrawal"; usd: number | null; mint: string; amountRaw: string; signature: string | null; state: "sent" | "landed" | "failed" };

/** The most a Breakout account may have put in, all deposits together (the setup's included). */
export const BREAKOUT_MAX_PUT_IN_USD = 10_000;

/** Where a setup stands: the step numbers on chain, and the next step's transaction for the wallet (null when done). */
export type FollowSetupProgress = {
  setupId: string;
  steps: number;
  done: number[];
  account: FollowAccount | null;
  amounts: { depositUsd: number; usdcDailyCapUsd: number; perSwapMaxUsd: number };
  next: { index: number; transaction: string } | null;
};

/**
 * Routes (all POST unless noted; every one owner only, allowlisted, and under the existing cross-site check, except
 * the signed push which carries its own proof):
 *   GET  /api/follow/state                      → FollowState
 *   POST /api/follow/accept       { version, typed }                     → { ok }  (typed must equal ACCEPT_PHRASE)
 *   POST /api/follow/settings     { settings: FollowSettings }           → { ok, settings }  (clamped server-side)
 *   POST /api/follow/setup        { depositUsd, usdcDailyCapUsd, perSwapMaxUsd } → FollowSetupProgress  (starts; {} resumes
 *                                  a setup under way from the first step not on chain, read from the chain)
 *   POST /api/follow/setup/step   { setupId, index, signedTransaction } → FollowSetupProgress & { ok, signature }
 *                                  (checked against what was built for that step, sent and confirmed; `next` is the
 *                                  following step, built fresh. A failed step answers { error, failedStep, notSent?,
 *                                  ...FollowSetupProgress } with that step built fresh again in `next`.)
 *   POST /api/follow/owner        { kind, mint?, amountRaw? }            → { actionId, transaction }
 *                                  kind "limits" { usdcDailyCapUsd, perSwapMaxUsd } (both features; /api/plan/owner too):
 *                                  a new buy permission with these on-chain limits, owner-signed, answered as "tokens" is
 *                                  ({ actionId, transaction, more? }: with more, the first transaction only removes the old
 *                                  buy permission and the same call once it landed gives the new one; a different pair
 *                                  mid-change is refused, 409). Refused after a revoke, while a token change is under way,
 *                                  before the current warning is accepted (a half-done change excepted), (Breakout) off the
 *                                  allowlist, outside limitsRefusal's bounds, or equal to today's limits. Once it lands the
 *                                  owner's settings are clamped to the new limits (never raised) and the journal says so.
 *   POST /api/follow/owner/submit { actionId, signedTransaction }       → { ok, signature }
 *   POST /api/follow/events       SignedPush + x-chief-signature          → { accepted, ignored }
 */
// The controls that protect money (pause, stop flag, withdraw, revoke) are never behind the gate: when a new wording
// version asks the owner to accept again, they stay reachable; only setup and new following wait for acceptance.
export const ACCEPT_PHRASE = "I understand this is not financial advice and I may lose everything in this account";

// ------------------------------------------------------------------------------------------------ your rules

// "Your rules": the owner's own rules, carried out automatically from the same Danger Zone account (one account per
// person; the features are switched on inside it). They trade through the same two permissions and the same guard as
// the Breakout copies, within the same on-chain caps and Chief's own limits, and they act on everything the account
// holds, Breakout's copies included (a stop-loss rule can sell a copy before Breakout's own exit; the page says so).
// Pause, the stop flag, withdraw and revoke stop them like everything else. A rule is only ever one of these fixed
// shapes, chosen in a form or read from the owner's words; it goes live only after the owner confirms its restatement.

/** At most this many rules per account. */
export const MAX_RULES = 10;

/** Which holdings a rule watches. Buy rules and price triggers name one token; other sell rules may watch every token. */
export type RuleScope = { kind: "any_token" } | { kind: "token"; mint: string; symbol: string | null };

/** What makes a rule fire. Costs are what the account paid (its own buys); prices are CoinGecko's. */
export type RuleTrigger =
  | { kind: "drawdown_from_cost"; pct: number } // the holding is down at least pct% from what was paid
  | { kind: "gain_from_cost"; pct: number } // up at least pct% from what was paid
  | { kind: "price_below"; usd: number } // the token's price is at or under usd
  | { kind: "price_above"; usd: number } // at or over usd
  | { kind: "max_share"; pct: number } // one holding is more than pct% of the account's value
  | { kind: "at_time"; at: string } // at or after this time (ISO), e.g. "sell by Friday"
  | { kind: "weekly"; weekday: number; hourUtc: number }; // every week, weekday 0 (Sunday) to 6, at this UTC hour

/** What a rule does when it fires. Buys spend USDC from the account; sells go back into its USDC. */
export type RuleAction =
  | { kind: "sell"; sharePct: number } // sell this share (1 to 100) of the holding
  | { kind: "trim_to"; pct: number } // max_share only: sell down until the holding is pct% of the account
  | { kind: "buy"; usd: number }; // buy this many dollars of the token

/**
 * Valid combinations (anything else is refused by the server, whatever the page sent):
 *   sell or trim:  drawdown_from_cost | gain_from_cost | max_share (with trim_to) | at_time, any_token or one token;
 *                  price_below | price_above, one token only.
 *   buy:           price_below | weekly, one token only; the usd within the account's per-trade and per-day limits;
 *                  every buy passes the same token checks, price check and sell probe as a Breakout copy.
 * When a rule fires (our rules):
 *   - a price-based trigger must hold for RULE_HOLD_CHECKS one-minute checks in a row, and the swap's quote must be
 *     within the usual 10% of CoinGecko's price, so one odd price can't set it off;
 *   - a sell rule fires once per holding: it re-arms for that token only after the holding was sold out and bought
 *     again; an at_time rule fires once;
 *   - a price_below buy re-arms only after the price has gone back above its line by RULE_REARM_PCT%; a weekly buy fires
 *     once per week;
 *   - `once` true: the rule switches itself off after its first firing.
 * Every firing is journaled (source "rule", ruleId) before anything is sent, like every other trade.
 */
export type FollowRule = {
  id: string;
  /** The owner's words, or the form's summary. */
  text: string;
  /** Chief's plain restatement, confirmed by the owner before it went live. */
  understood: string;
  scope: RuleScope;
  trigger: RuleTrigger;
  action: RuleAction;
  active: boolean;
  once: boolean;
  createdAt: string;
  lastFiredAt: string | null;
  firedCount: number;
};

export const RULE_HOLD_CHECKS = 2;
export const RULE_REARM_PCT = 5;

/**
 * Routes for rules (owner only, allowlisted, under the cross-site check). Adding or resuming a rule needs the current
 * acceptance; pausing and deleting never do (they only stop things).
 *   POST /api/follow/rules/preview { text } | { rule: { scope, trigger, action, once } }
 *        → { ok: true, previewId, rule: FollowRule (not saved), understood } | { ok: false, why }
 *        Words are read into exactly one valid shape (Claude may help read them; code validates every field); a form's
 *        rule is validated the same way. Nothing is saved.
 *   POST /api/follow/rules { previewId }       → { rule }   saves exactly the stored preview (never a rule from the page)
 *   POST /api/follow/rules/:id/pause | /resume | /delete → { ok }
 */

// ------------------------------------------------------------------------------------------------ set your plan

// The Danger Zone has two separate features, each with its own Squads account for the same owner:
//   "breakout": follow Bumpwise Traders' Breakout. Allowlisted wallets only. Chief's key trades it. No owner rules.
//   "plan":     "Set your plan": the owner's own rules (the "your rules" shapes above), carried out automatically.
//               Open to any signed-in wallet. Its own account, deposit, caps, page and journal; it never touches the
//               Breakout account or its tokens, and Breakout never touches it.
// The plan account's contract (Squads permissions + the same guard) controls it on chain: Jupiter swaps only, output
// stays in the account, the daily cap and per-swap maximum, the stop flag, and the tokens it may buy (buyMints). Chief
// decides when, from the owner's rules, inside those limits. Each plan account has its own trading key: Chief makes it
// at setup, keeps its secret only encrypted (Worker secret PLAN_KEY_WRAP) in that plan's own desk, never returns it,
// and the owner funds it with gas SOL in the setup, so Chief never pays a stranger's fees and one key never reaches
// another account. Rules on a plan act only on what that plan's account bought.

export type DangerFeature = "breakout" | "plan";

/** Beta limits for plans (our rules), checked on the server and, where possible, written on chain. */
export const PLAN_MAX_DEPOSIT_USD = 100;
export const PLAN_MAX_BUY_MINTS = 7; // the buy permission grows 32 bytes per token: 7 fit in one setup transaction (1,216 bytes), 8 do not
export const PLAN_GAS_LAMPORTS = 20_000_000n; // 0.02 SOL to the plan's trading key at setup
export const PLAN_DEFAULTS = { depositUsd: 20, usdcDailyCapUsd: 10, perSwapMaxUsd: 5 } as const;

/** The plan's own warning (no Breakout in it). Raising the version asks again; money controls stay reachable. */
export const PLAN_ACCEPT_VERSION = 2; // 2 (Dec 5): the five short lines say what a stolen trading key could do
export const PLAN_ACCEPT_PHRASE = "I understand this is not financial advice and I may lose everything in this plan account";

/** Everything the plan page shows. `GET /api/plan/state`, for the signed-in owner (any wallet). */
export type PlanState = {
  /** New plan setups are open for THIS signed-in wallet. Worker variable PLAN_OPEN: "1" opens plans to every signed-in
   * wallet; a comma-separated list of wallet addresses opens them only to those (spaces allowed; entries that aren't
   * addresses are ignored, never read as "open to all"); unset or anything else: closed to everyone. Closed: existing
   * plans keep working, sells are never blocked, but no new plan can be set up ("Plans are closed during the beta"). */
  open: boolean;
  /** New buys are stopped for every plan (Worker variable PLAN_BUYS_STOPPED exactly "1"): no rule buys; rules that sell,
   * withdrawals and every money control go on. False (or absent) otherwise. */
  buysStopped?: boolean;
  accepted: { at: string; version: number } | null;
  status: "not_set_up" | "running" | "paused" | "stopped" | "problem";
  problem: string | null;
  account: FollowAccount | null;
  settings: FollowSettings;
  setup: Omit<FollowSetupProgress, "next"> | null;
  rules: FollowRule[];
  positions: FollowPosition[];
  journal: JournalEntry[];
  vaultValue: { at: string; usd: number }[];
  vaultBalances: { mint: string; symbol: string | null; decimals: number; amountRaw: string; usd: number | null }[];
  /** The tokens the plan may buy (and, during a token change, the new list), with the names the desk kept from its
   * token checks and earlier reads: no new read. A token CoinGecko has no name for has nulls. */
  buyTokens?: { mint: string; symbol: string | null; name: string | null }[];
  /** The plan's trading key: its address and its SOL for fees (the owner tops it up from their wallet). */
  trader: { address: string; solLamports: string } | null;
  /** As FollowState.revokedAt, .revoked and .revoking. */
  revokedAt?: string | null;
  revoked?: boolean;
  revoking?: boolean;
  /** As FollowState.money and .transfers. The plan's beta limit (PLAN_MAX_DEPOSIT_USD) counts everything put in. */
  money?: AccountMoney | null;
  transfers?: Transfer[];
  /** A token change half done: the old buy permission's removal landed and the new list isn't in place yet (no buys
   * until it is; sells go on). The same list finishes it (owner action "tokens" with these buyMints). Null otherwise. */
  tokenChange?: { buyMints: string[]; removedAt: string } | null;
  /** As FollowState.limitsChange and .pendingChange. */
  limitsChange?: (ChainLimits & { removedAt: string }) | null;
  pendingChange?: "tokens" | "limits" | null;
  /** Plans are full: PLAN_ACCOUNT_CAP plan accounts exist (or are being set up), and this wallet holds none of them.
   * New setups are refused with PLANS_FULL; a wallet that already has a plan (or one under way) is never affected. */
  full?: boolean;
};

/** How many plan accounts may exist, unless the Worker variable PLAN_ACCOUNT_CAP says otherwise (a whole number;
 * changing it needs no deploy). Starting a setup only reads whether there is room; a seat is taken when the owner's
 * signed first step is about to be sent (desk.ts submitSetupStep), and kept for good once it lands. A step sent whose end
 * isn't known keeps its seat until Solana says; the desk releases it when the step fails or is never found (30 minutes),
 * and PLAN_SEAT_HOLD_MS is the backstop if the desk never looks again. */
export const PLAN_ACCOUNT_CAP_DEFAULT = 25;
export const PLAN_SEAT_HOLD_MS = 3600_000;
export const PLANS_FULL = "Plans are full for now, check back soon.";
/** The last place went to someone else between the start and the signed first step: nothing was sent. */
export const PLANS_FULL_NOT_SENT = "Plans filled up just now, so step 1 was not sent and nothing left your wallet. Check back soon.";

/**
 * Plan routes (owner only, any signed-in wallet, under the cross-site check). Shapes as the follow routes unless said:
 *   GET  /api/plan/state                     → PlanState (401 when signed out)
 *   POST /api/plan/accept      { version, typed }                      typed must equal PLAN_ACCEPT_PHRASE
 *   POST /api/plan/settings    { settings }                            clamped; pause/resume here
 *   POST /api/plan/setup       { depositUsd, usdcDailyCapUsd, perSwapMaxUsd, buyMints } (or {} to resume)
 *        → FollowSetupProgress; refused (403) when PLAN_OPEN doesn't open plans to this wallet, over PLAN_MAX_DEPOSIT_USD, or a mint fails the token
 *          checks (each buyMint must pass the same token rules as any buy)
 *   POST /api/plan/setup/step  { setupId, index, signedTransaction }   as /api/follow/setup/step
 *   POST /api/plan/owner, /api/plan/owner/submit                       as the follow owner actions (withdraw, revoke,
 *        stop, resume), plus kind "gas" (owner sends SOL to the plan's trading key) and "tokens" (replace buyMints:
 *        a new buy permission, owner-signed)
 *   POST /api/plan/tokens/preview { mints: string[] }  → { tokens: [{ mint, ok, symbol, name, why }] }  names each token
 *        and runs the same token rules a buy would, before setup or a token change; saves nothing; at most
 *        PLAN_TOKEN_PREVIEWS_PER_HOUR (20) per wallet, then 429
 *   Owner action "tokens" { kind: "tokens", buyMints } answers { actionId, transaction, more? }: with more true, the
 *        first transaction only removes the old buy permission; once it lands, the same call (the same list, any order)
 *        returns the second, which creates the new one. Between them the plan buys nothing and sells as usual; a
 *        different list mid-change is refused (409). The new list is used only once its transaction has landed.
 *   POST /api/plan/rules/preview, /api/plan/rules, /api/plan/rules/:id/(pause|resume|delete)   the "your rules" routes,
 *        moved here: rules exist only on plan accounts. The /api/follow/rules routes are removed.
 * The Breakout routes (/api/follow/*) stay allowlisted, unchanged.
 */

// ------------------------------------------------------------------------------------------------ additions of Dec 5

// Additions of Dec 5:
//   Owner action "flag" (owner-signed): recreates the stop flag's token account when it was closed (e.g. by a wallet's
//     "close empty accounts" tool), at the same address, empty (trading resumes only if the owner wants it lowered).
//     read() reports a missing flag as a problem, in plain words, with this as the fix.
//   Owner request "gas_back" (plans only; POST /api/plan/owner { kind: "gas_back" }): the plan desk signs, with the plan's
//     own trading key, one plain SOL transfer of everything above the fee for it from the trading key to the OWNER wallet
//     (never anywhere else). No owner signature is needed: the destination is fixed to the owner. After a revoke this is
//     how the gas comes back.
//   Budgets: every outside call a desk makes (CoinGecko, Helius RPC through the chain, Jupiter) is counted; token checks
//     and setups need PLAN_OPEN for the wallet plus the current acceptance, and share a global daily cap; the shared
//     price watcher keeps an allowance only it may use, so previews can never starve the price protections.
//   Desks pass every minute only while there is something to watch (open positions, active rules, a vault balance);
//     otherwise rarely; never after a revoke.

// ------------------------------------------------------------------------------------------------ the redesign (Dec 5)

// Add money: owner action "deposit" on both features (POST /api/follow/owner and /api/plan/owner { kind: "deposit",
//   amountRaw }, USDC raw as a decimal string), signed by the owner and checked with matchesBuilt like every owner action.
//   Only for an account that can still trade (not revoked), with the current warning accepted; for Breakout, only while
//   the wallet is on the allowlist. Everything put in counts toward the limit (PLAN_MAX_DEPOSIT_USD for a plan,
//   BREAKOUT_MAX_PUT_IN_USD for Breakout), deposits under way included. Adding money leaves the on-chain caps as they are (owner action "limits" changes them).
//   The journal gets a row with `transfer: "deposit"` (withdrawals get `transfer: "withdrawal"`).
//
// The public Breakout record: GET /api/public/breakout, no session, cached. Built only from bumpwise.dev's public
//   site.json: Breakout's published trades and their totals. Nothing about any owner, account or follow result.
export type BreakoutPublicTrade = {
  seq: number;
  mint: string;
  symbol: string | null;
  open: boolean;
  openedAt: string;
  closedAt: string | null;
  inUsd: number | null;
  pnlUsd: number | null;
  pnlPct: number | null;
  exitReason: string | null;
  plan: FollowPlan;
};
export type BreakoutPublic = {
  updatedAt: string | null;
  /** When Chief read the site (the answer is cached). */
  readAt: string;
  trades: BreakoutPublicTrade[];
  /** Closed trades only. winRatePct null when none closed. pnlUsd is the sum of the closed trades' published dollars. */
  totals: { closed: number; open: number; wins: number; winRatePct: number | null; pnlUsd: number; inUsd: number };
  /** The builder's own Breakout follow account (the Worker variable BUILDER_FOLLOW_OWNER names its owner), shown to
   * anyone as proof it follows live with real money. Absent when the variable is unset or that desk has no account. */
  builder?: BreakoutBuilder;
};
/**
 * The builder's follow account, public: exactly these fields and no others (no journal, settings, rules, keys or owner
 * wallet). Addresses are on chain anyway; the dollars are what the owner's own page shows (AccountMoney).
 */
export type BreakoutBuilder = {
  /** The vault (holds the funds: every trade is on Solscan) and the Squads smart account settings address. */
  vault: string;
  smartAccount: string;
  status: Exclude<FollowState["status"], "not_set_up">;
  /** When the account was set up. */
  since: string;
  putInUsd: number;
  takenOutUsd: number;
  nowUsd: number | null;
  /** The account's value, oldest first: at most the last BUILDER_SERIES_DAYS, thinned to BUILDER_SERIES_MAX points. */
  series: { at: string; usd: number }[];
  /** Breakout trades copied and still open. */
  openCopies: number;
};
export const BUILDER_SERIES_DAYS = 30;
export const BUILDER_SERIES_MAX = 120;
/** How long a public record is reused before site.json is read again. */
export const BREAKOUT_PUBLIC_TTL_S = 300;

// GET /api/public/plans: the plans' public facts for anyone, signed in or not, so the Danger Zone can say before a
//   sign-in whether new plans are open. Only these fields, from the Worker's own settings; nothing about any owner.
//   Reused for PLANS_PUBLIC_TTL_S for everyone; each network may ask PUBLIC_RECORD_PER_NETWORK_HOUR times an hour.
export type PlansPublic = {
  /** New plans are open to every signed-in wallet: plans are configured and PLAN_OPEN is exactly "1". A list of wallets
   * (the owner trying a plan alone) reads as closed here; those wallets see their own `PlanState.open` once signed in. */
  open: boolean;
  /** The plan account cap the Worker uses (PLAN_ACCOUNT_CAP, or PLAN_ACCOUNT_CAP_DEFAULT). */
  cap: number;
  /** Seats held now (plan accounts, and setups under way), or null when they couldn't be counted. */
  taken: number | null;
  readAt: string;
};
export const PLANS_PUBLIC_TTL_S = 60;

// The rule form's market panel: GET /api/plan/market?mint=<address>, signed in. One token's name, logo, price, 24-hour
//   and 7-day change and a 7-day hourly chart from CoinGecko. Saved for MARKET_PANEL_TTL_S per token for everyone (a
//   saved answer is free); a new one is counted against the day's CoinGecko budget and the wallet's hourly allowance
//   (MARKET_PANELS_PER_HOUR), and refused (429/503) in plain words past either. How far a rule's trigger is from today's
//   price is worked out on the page from `priceUsd`.
export type MarketPanel = {
  mint: string;
  symbol: string | null;
  name: string | null;
  logoUrl: string | null;
  priceUsd: number | null;
  change24hPct: number | null;
  change7dPct: number | null;
  /** Hourly closes, oldest first (at most 7 days). */
  chart: { at: string; usd: number }[];
  /** When this answer was made; `saved` when it was reused. */
  at: string;
  saved: boolean;
};
export const MARKET_PANEL_TTL_S = 600;
export const MARKET_PANELS_PER_HOUR = 30;
