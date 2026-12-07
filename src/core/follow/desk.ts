// THE FOLLOW DESK: one per allowlisted owner. Takes Breakout's trade events (the signed push, and the public site.json
// read every minute as a check), makes tickets, and carries each out for the owner's follow account with the Chief
// key: buy, buy more, sell all, sell part, store the plan, pause, resume. Runs the backstops from the stored plan, and
// keeps the journal: every transaction is claimed (written with its signature) before it is sent, and after a restart
// every claim whose end is not known is looked up on Solana, never blindly sent again.
//
// Adapted from the author's private follow build (bumpwise-follow, src/exec/executor.mjs and journal.mjs), copied with
// the author's permission. Kept: the buy checks (pauses, token rules, size and caps, the sell probe and depth test, the
// price rule, at most two tries inside 5 minutes and then "missed", never chased); sells never blocked by our own
// software (a fresh route each try, the slippage start and ceiling, the priority-fee ladder, crumbs, the strange-price
// hold of at most two tries, an urgent note after 5 minutes); the once-only journal. Changed: one account per desk, no
// co-signer (the on-chain swap guard and the two narrow permissions take its place), the backstops run here from
// CoinGecko's price, and a pass runs once a minute instead of a loop that never stops.
//
// Every outside thing comes in through `DeskIo` and `FollowChain`, and storage through `DeskStore`, so this runs the
// same in the Durable Object and in Node tests.
import { address, appendTransactionMessageInstructions, compileTransaction, createTransactionMessage, getBase64EncodedWireTransaction, getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder, pipe, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, type Blockhash } from "@solana/kit";
import { transferSolIx } from "../squads/instructions";
import { matchesBuilt } from "../compare";
import { MAX_PRICE_GAP } from "../policy";
import { USDC_MINT, type JupBuild } from "../jupiter";
import { inspectSigned } from "../solana";
import {
  ACCEPT_PHRASE,
  ACCEPT_VERSION,
  FOLLOW_DEFAULTS,
  SETUP_STEPS,
  PLAN_ACCEPT_PHRASE,
  PLAN_ACCEPT_VERSION,
  PLAN_GAS_LAMPORTS,
  PLAN_MAX_BUY_MINTS,
  PLAN_MAX_DEPOSIT_USD,
  BREAKOUT_MAX_PUT_IN_USD,
  PLANS_FULL,
  PLANS_FULL_NOT_SENT,
  limitsRefusal,
  type ChainLimits,
  type AccountMoney,
  type Transfer,
  type PlanState,
  type FollowSetupProgress,
  type FollowRule,
  type FollowAccount,
  type FollowChain,
  type FollowEvent,
  type FollowPlan,
  type FollowPosition,
  type FollowResultRow,
  type FollowSettings,
  type FollowState,
  type FollowTicket,
  type JournalEntry,
  type JournalState,
} from "./contract";
import { diffSite, emptySiteMemory, parseSiteTrades, type SiteMemory, type SiteTrade } from "./feed";
import type { DeskIo, TokenVerdict } from "./io";
import {
  BACKSTOP,
  BUY_MAX_AGE_MS,
  BUY_TRIES,
  buySlippageBps,
  clampSettings,
  BREAKOUT_BUY_SLIPPAGE_BPS,
  BREAKOUT_DEPTH_LIMIT_PCT,
  DEPTH_LIMIT_PCT,
  judgeBreakout,
  firstSellTry,
  isCrumbs,
  judgeToken,
  nextSellTry,
  pastTimeLimit,
  PRIORITY_LADDER,
  priceCheck,
  SELL_CEILING_BPS,
  SELL_TRIES_PER_PASS,
  SELL_URGENT_MS,
  sellStartBps,
  sizeBuy,
  STRANGE_SELL_HOLDS,
  strangeSell,
  underStop,
  type TokenClass,
} from "./rules";
import { checkChainTx, checkFollowSwap, microLamportsFor, vaultAccount } from "./swap";
import { FLAG_MISSING, JUPITER_BUILD_HINTS, JUPITER_RETRY_MAX_ACCOUNTS, OTHER_PERMISSION, permissionGone, UNREADABLE_PERMISSION } from "../squads/chain";
import { emptyTicketMemory, memoFor, ruleIdOf, ticketsFor, type TicketMemory } from "./tickets";
import type { ChiefSigner } from "./chief";
import { evaluateRule, freshMemory, isPriceBased, MAX_RULES, readRuleWords, RULE_HOLD_CHECKS, RULE_PREVIEW_TTL_MS, understoodRule, validateRule, type RuleHolding, type RuleMemory, type RuleShape, type RuleToken } from "./ownerRules";

/** Synchronous key-value storage (the Durable Object's SQLite; a Map in tests). Values are JSON text. */
export interface DeskStore {
  get(key: string): string | null;
  put(key: string, value: string): void;
}

/** A pass every minute while an account exists; every 5 minutes while its stop flag is raised (a push still wakes it). */
export const DESK_PASS_MS = 60_000;
export const STOPPED_PASS_MS = 5 * 60_000;
/** After a confirmed revoke nothing can trade: the desk only refreshes the vault's balances this often (so tokens that
 * arrive later show and can be withdrawn). */
export const REVOKED_PASS_MS = 60 * 60_000;
/** What the owner is told while the stop flag's account is missing. */
export const FLAG_HALTED =
  "Sales and stop-losses are halted: the stop flag's account was closed (a wallet's \"close empty accounts\" tool can do this), and every trade, sells included, fails until it is back. Put the stop flag back (the \"flag\" control) to resume.";
/** What the owner is told while the desks' daily Solana allowance is used up. */
export const HELIUS_OUT_WORDS =
  "The desks' daily Solana allowance is used up: no new buys, and the account is read only for sales, until 00:00 UTC. Sales, stop-losses and your controls (withdraw, stop, revoke) go on.";
/** Each network's share of the global daily plan_checks cap (every wallet on it together). */
export const PLAN_CHECKS_PER_NETWORK_DAY = 60;
/** Token checks wait while the desks' daily Solana allowance is used up. */
export const PLAN_CHECKS_HELIUS_OUT = "Token checks wait until 00:00 UTC: the desks' daily Solana allowance is used up.";
/** This network's daily share of token checks is used up. */
export const PLAN_CHECKS_NETWORK_FULL = "Token checks from your network are at today's limit; try again tomorrow.";
/** What the owner is told after a revoke landed. */
export const REVOKED_WORDS = "You revoked both permissions: nothing can trade from this account again. Withdraw what is left whenever you like.";
/** What the owner is told when a permission is still live after a revoke (or after part of one). */
export const REVOKE_LEFT_WORDS = "A permission is still in place on this account after your revoke: press Remove the key again to remove it. Nothing is bought meanwhile.";
/** How long a revoke the owner sent may go unconfirmed with a pass every minute; then the desk looks hourly. */
export const REVOKE_CONFIRM_MS = 30 * 60_000;
/** What the owner is told when a revoke can't be confirmed (after REVOKE_CONFIRM_MS), before the reasons. */
export const REVOKE_STUCK_WORDS = "Chief can't confirm that every permission of this account is gone, so it now looks once an hour. Nothing is bought. Press Remove the key again to remove what it can; a permission it can't remove has to be removed in Squads with the account named below. What the last read found:";
/** What the owner is told after a revoke was sent, until a read of the chain shows every permission gone. */
export const REVOKE_CHECKING_WORDS = "Your revoke was sent. Chief is checking on the blockchain that every permission is gone; until then nothing is bought, and you can press Remove the key again.";
/** With no revoke from this app, how long after a first empty read a second one may confirm the account revoked. */
export const REVOKE_SECOND_READ_MS = 50_000;
/** A desk with nothing to watch (no open position, no rule, nothing in the vault to act on) looks in this often. */
export const IDLE_PASS_MS = 30 * 60_000;
/** While a desk watches something (an open position, an active rule) it reads the chain this often; sales and buys
 * always read it fresh themselves, and owner actions refresh it at once. Idle, every IDLE_PASS_MS. */
export const CHAIN_WATCH_MS = 5 * 60_000;
/** Each wallet's share of the global daily plan_checks cap (token checks, setups, token changes), so one wallet can
 * never use up everyone's. */
export const PLAN_CHECKS_PER_WALLET_DAY = 30;
/** This wallet's daily share of token checks is used up. */
export const PLAN_CHECKS_WALLET_FULL = "You've used today's token checks for this wallet; try again tomorrow.";
/** The most tokens a desk asks the shared price watcher for (its active rules' tokens first, then open positions). */
export const DESK_PRICE_TOKENS = 20;
/** Breakout events a removed owner's desk still takes, for the trades it holds. */
const HELD_TRADE_EVENTS = new Set<FollowEvent["kind"]>(["plan_changed", "exit_started", "exit_partial", "closed"]);
/** The network fee the trading key keeps when its SOL is sent back (one signature, no priority fee). */
export const GAS_BACK_FEE_LAMPORTS = 5_000n;
/** "Set your plan": a buy needs at least this much SOL on the plan's trading key (fees and a new token account). */
export const PLAN_GAS_MIN_BUY_LAMPORTS = 5_000_000n;
/** A sale needs at least this much for its fee; under it the sale still tries, and a note says why it may not land. */
export const PLAN_GAS_MIN_SELL_LAMPORTS = 20_000n;
/** New plan setups a wallet may start in an hour. */
export const PLAN_SETUP_STARTS_PER_HOUR = 5;
/** Reading a rule in words: at most this many tokens are named by a new CoinGecko lookup per reading (then kept). */
export const WORD_NAME_LOOKUPS = 10;
/** How many token checks (POST /api/plan/tokens/preview) a wallet may ask for in an hour; each costs CoinGecko credits. */
export const PLAN_TOKEN_PREVIEWS_PER_HOUR = 20;
/** How long a token's refusal (made from complete reads) is kept for everyone before it is checked afresh. */
export const TOKEN_REFUSAL_KEEP_S = 600;
/** The most SOL the owner can send the trading key in one "gas" action. */
export const PLAN_MAX_GAS_TOPUP_LAMPORTS = 1_000_000_000n;
/** Every wallet's plan token checks for the day are used up (Budget kind plan_checks). */
export const PLAN_CHECKS_FULL = "Token checks are at today's limit for everyone; try again tomorrow.";
export const PLANS_NOT_CONFIGURED = "Plans aren't configured on this server yet.";
/** A plan's buy refused while the Worker has stopped new buys for every plan (PLAN_BUYS_STOPPED). */
export const PLAN_BUYS_STOPPED_WHY = "Chief has stopped new buys for every plan: no rule buys; rules that sell keep running";

/** What the desk says when the Worker has no on-chain part (FOLLOW_GUARD_PROGRAM unset). */
export const NO_CHAIN = "the on-chain part isn't configured on this server (FOLLOW_GUARD_PROGRAM is not set), so nothing can be set up or traded";

/**
 * What Jupiter is asked for on every desk call: its shared-accounts route, routes of at most 14 accounts (so the sell
 * probe's two permission calls fit one transaction), never Manifest; plus the DEXes the desk is avoiding just now.
 */
export function jupiterHints(maxAccounts: number = JUPITER_BUILD_HINTS.maxAccounts, avoid: readonly string[] = []) {
  return { sharedAccounts: true, maxAccounts, excludeDexes: [...new Set([...JUPITER_BUILD_HINTS.excludeDexes, ...avoid])] };
}
/** A buy's network fee: the ladder's second step (a missed buy is never chased, but a buy should land). */
export const BUY_PRIORITY_LAMPORTS = PRIORITY_LADDER[1];
/** The feed counts as "push" while a push arrived this recently. */
export const PUSH_FRESH_MS = 10 * 60_000;
/** A built setup or owner action is kept this long for its signed copy. */
export const BUILT_TTL_MS = 10 * 60_000;
const SIM_UNITS = 1_400_000;
const JOURNAL_MAX = 400;
const VALUE_MAX = 1_500;
const BREAKOUT_ROWS = 30;
const DONE_MAX = 1_000;

type Position = FollowPosition & { tokenProgram: string; cls: TokenClass; boughtRaw: string; underStopChecks: number };
type BuyOrder = { ticket: FollowTicket; firstTryAt: string | null; tries: number; noted?: boolean; rule?: { id: string; usd: number } };
type Ladder = { step: number; priorityLamports: number; slippageBps: number; quotedOut: string | null };
type SellOrder = {
  id: string;
  action: "SELL_ALL" | "SELL_PART";
  tradeSeq: number;
  mint: string;
  symbol: string | null;
  all: boolean;
  amountRaw: string | null;
  why: string;
  startedAt: string;
  tries: number;
  holds: number;
  ladder: Ladder;
  urgentNoted: boolean;
  avoid: string[];
  /** Set to 10 once the on-chain part said a sale was too large; Jupiter's routes stay that small for this sale. */
  maxAccounts?: number;
  /** Kinds of trouble already noted in the journal for this sale (each once). */
  noted?: string[];
};
/** A journal row, with what the desk needs to settle it later (never shown beyond the contract's fields). */
type Entry = JournalEntry & {
  blockhash?: string;
  preTokenRaw?: string;
  preUsdcRaw?: string;
  amountRaw?: string;
  applied?: boolean;
  order?: string;
  buy?: { decimals: number; tokenProgram: string; cls: TokenClass; traderEntryUsd: number | null; plan: FollowPlan | null };
};
type Built = { at: string; used: boolean; transactions: string[] };
/** The owner's money record: what was put in and taken out (landed only), the transfers for the chart, and any whose
 * end isn't known yet (each pass asks Solana). Kept apart from the journal, which drops old rows. */
type Money = { putInUsd: number; takenOutUsd: number; estimated: boolean; unpricedOut: boolean; transfers: Transfer[]; pending: (Transfer & { signature: string; usdPending: number })[] };
const TRANSFERS_MAX = 200;
/** What a buy-permission change ("tokens" or "limits") was built against: the buy permission on record then, and whether
 * it finishes a change half done. Checked again at the send: a change built for another state is never sent. */
type BuiltAgainst = { buyPolicy: string; finish: boolean };
type SetupAmounts = { depositUsd: number; usdcDailyCapUsd: number; perSwapMaxUsd: number; buyMints?: string[] };

/** Which Danger Zone feature a desk carries out: Breakout copies (no owner rules) or the owner's plan (rules only). */
export type DeskKind = "breakout" | "plan";
/** The key a desk trades with: Chief's for Breakout; for a plan, its own (made at setup start, kept encrypted). */
export type KeyRing = { current(): Promise<ChiefSigner | null>; ensure(): Promise<ChiefSigner> };
export type DeskOptions = {
  kind?: DeskKind;
  keys?: KeyRing;
  planOpen?: () => boolean;
  /** Plans: the Worker has stopped new buys for every plan (PLAN_BUYS_STOPPED); sells and money controls go on. */
  buysStopped?: () => boolean;
  following?: () => boolean;
  /** Plans: the plan account cap's seats. room: whether this owner could take one (reads only); claim: take one (true:
   * taken, or held already); confirm: the account is real, the seat is its for good; release: give back an unconfirmed one. */
  planSeat?: { room(): Promise<boolean>; claim(): Promise<boolean>; confirm(): Promise<void>; release(): Promise<void> };
};
type SetupRun = {
  id: string;
  startedAt: string;
  amounts: SetupAmounts;
  account: FollowAccount | null;
  /** Step numbers on chain (read from the chain, or confirmed by a send). */
  done: number[];
  /** Each step's signature, once sent. */
  signatures: Record<string, string>;
  /** The one step built and waiting for the wallet. Never rebuilt for a step already on chain. */
  built: { index: number; transaction: string; at: string; used: boolean } | null;
  /** A step was sent but its end isn't known: passes look at the chain until it is. */
  unknownAt: string | null;
};

type Data = {
  v: 1;
  owner: string;
  accepted: { at: string; version: number } | null;
  settings: FollowSettings;
  account: FollowAccount | null;
  /** A setup under way: one step built at a time, each sent and confirmed before the next is built. */
  setupRun?: SetupRun | null;
  chain: { ok: boolean; stopped: boolean; problems: string[]; checkedAt: string | null; balances: Record<string, string>; live?: number; complete?: boolean };
  traderPaused: boolean;
  site: SiteMemory;
  tickets: TicketMemory;
  feed: { lastPushAt: string | null; lastEventAt: string | null; lastCheckedAt: string | null; siteUpdatedAt: string | null; quietNoted: boolean; budgetNotedDay: string | null };
  inbox: FollowEvent[];
  buys: BuyOrder[];
  sells: SellOrder[];
  positions: Position[];
  breakout: SiteTrade[];
  actions: Record<string, Built & { kind: string; buyMints?: string[]; limits?: ChainLimits; account?: FollowAccount; more?: boolean; mint?: string; amountRaw?: string; against?: BuiltAgainst }>;
  /** Put in, taken out, the transfers (see Money). Absent on desks from before deposits were recorded. */
  money?: Money;
  /** When the setup's deposit was last looked for on Solana (for desks from before deposits were recorded). */
  moneyLookedAt?: string | null;
  done: string[];
  /** What the desk knows of each mint the vault holds (decimals from the mint account), and the latest prices. */
  known?: Record<string, { decimals: number; symbol: string | null }>;
  lastPrices?: Record<string, number>;
  /** "Your rules": the owner's rules, what each remembers between checks, the previews waiting to be saved, and the
   * trade numbers given to rule buys (negative, so no Breakout event ever names them). */
  rules?: FollowRule[];
  ruleMem?: Record<string, RuleMemory>;
  rulePreviews?: Record<string, { shape: RuleShape; text: string; understood: string; at: string }>;
  ruleSeq?: number;
  /** Plans: the trading key's SOL (read each pass), whether the owner was told it's low, and recent setup starts. */
  trader?: { address: string; lamports: string; at: string } | null;
  gasNoted?: { buy?: boolean; sell?: boolean };
  planStarts?: number[];
  /** Plans: a token change whose first step (the old buy permission's removal) landed and whose second (the new one)
   * hasn't: no buys meanwhile, and only the same list may finish it. */
  tokenChange?: { buyMints: string[]; removedAt: string } | null;
  /** Plans: a token change sent whose end wasn't known; each pass asks Solana until it is. */
  tokensPending?: { signature: string; buyMints: string[]; account: FollowAccount | null; more: boolean; at: string } | null;
  /** Both features: a limits change (owner action "limits") whose first step (the old buy permission's removal) landed
   * and whose second (the new one) hasn't: no buys meanwhile, and only the same numbers may finish it. */
  limitsChange?: (ChainLimits & { removedAt: string }) | null;
  /** A limits change sent whose end wasn't known; each pass asks Solana until it is. */
  limitsPending?: (ChainLimits & { signature: string; account: FollowAccount | null; more: boolean; at: string }) | null;
  /** Plans: recent token-check previews (rate limit). */
  tokenPreviews?: number[];
  /** Plans: token checks used today by this wallet (its share of the global cap). */
  checksDay?: { day: string; used: number };
  /** When a read of the chain first showed no permission that counts live (none naming the trading key, the two on
   * record included): the account is revoked, as a CHECKED fact. Only readChain sets it; a later read that finds one
   * live clears it. No more trading passes, only a slow balance refresh. */
  revokedAt?: string | null;
  /** When the owner's latest revoke sent FROM THIS APP landed (only then; also on desks stored by earlier code that
   * marked themselves revoked and are found live, which only their own revoke could have done... or a read: the safe
   * side). Nothing is bought, sent or changed after it, never cleared: passes every minute until a read confirms the
   * account revoked (revokedAt), hourly after REVOKE_CONFIRM_MS without confirmation. */
  revokeAsked?: string | null;
  /** revokedAt was set by reads alone, with no revoke from this app: a later read finding a permission live makes the
   * account healthy again (not "still in place"). */
  revokedByRead?: boolean | null;
  /** With no revoke from this app, the first complete read that found nothing live: a second one on a later pass (at
   * least REVOKE_SECOND_READ_MS later) is needed before the account is called revoked. */
  emptySeenAt?: string | null;
  /** The day the desks' Solana allowance was found used up (no new buys or scheduled reads; sales go on). */
  heliusOutDay?: string | null;
  /** A revoke sent whose end wasn't known: each pass asks Solana until it is. */
  revokePending?: { signature: string; at: string } | null;
  /** Per token, the time of the last price reading a hold check or backstop counted (each reading counts once). */
  priceAt?: Record<string, number>;
  /** The day the desk last said it asks for more tokens' prices than it may. */
  priceCapNotedDay?: string | null;
  /** Plans: what CoinGecko called each token the plan checked or lists (for reading rules in words). */
  tokenNames?: Record<string, { symbol: string | null; name: string | null }>;
};

export type RouteResult = { status: number; body: Record<string, unknown> };

const big = (s: string | null | undefined) => {
  try {
    return BigInt(s ?? "0");
  } catch {
    return 0n;
  }
};
const iso = (ms: number) => new Date(ms).toISOString();
const blockhashOf = (wire: string): string | undefined => {
  try {
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wire));
    return String(getCompiledTransactionMessageDecoder().decode(tx.messageBytes).lifetimeToken);
  } catch {
    return undefined;
  }
};

class Refused extends Error {
  constructor(
    readonly state: JournalState,
    readonly why: string,
  ) {
    super(why);
  }
}

export class Desk {
  private queue: Promise<unknown> = Promise.resolve();

  readonly kind: DeskKind;
  private readonly keys: KeyRing;
  private readonly planOpen: () => boolean;
  /** Plans: new buys stopped for every plan by the Worker (PLAN_BUYS_STOPPED). Never read for Breakout. */
  private readonly buysStopped: () => boolean;
  /** Breakout: the owner is still on the allowlist (taken off: no new copies; sells and backstops go on). */
  private readonly following: () => boolean;
  private readonly planSeat: DeskOptions["planSeat"] | null;
  /** This pass found the desks' Solana allowance used up: no new buys (sales go on). */
  private heliusOutNow = false;
  /** This pass's price readings that are new (L7): hold checks and backstops count only these. */
  private freshPrices: Set<string> | null = null;

  constructor(
    private readonly store: DeskStore,
    private readonly io: DeskIo,
    private readonly chain: FollowChain | null,
    readonly owner: string,
    opts: DeskOptions = {},
  ) {
    this.kind = opts.kind ?? "breakout";
    const chief: ChiefSigner = { address: io.chiefKey, sign: (w) => io.sign(w) };
    this.keys = opts.keys ?? { current: async () => chief, ensure: async () => chief };
    this.planOpen = opts.planOpen ?? (() => false);
    this.buysStopped = opts.buysStopped ?? (() => false);
    this.following = opts.following ?? (() => true);
    this.planSeat = opts.planSeat ?? null;
  }

  private get isPlan() {
    return this.kind === "plan";
  }
  private get acceptVersion() {
    return this.isPlan ? PLAN_ACCEPT_VERSION : ACCEPT_VERSION;
  }
  /** The key this desk trades with; a plan has none until its setup starts. */
  private async signer(): Promise<ChiefSigner> {
    const k = await this.keys.current();
    if (!k) throw new Error("this plan has no trading key yet");
    return k;
  }

  /** One thing at a time: a pass, a push, a route. Nothing interleaves across the awaits inside. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  // ---------------------------------------------------------------------------------------------- storage

  private load(): Data {
    const raw = this.store.get("desk");
    if (raw) {
      const d = JSON.parse(raw) as Data;
      // Owner rules belong to plans only: a Breakout desk drops any it kept (rule buys still waiting go too; a sale
      // already under way finishes, since a sale is never left half done).
      if (this.kind === "breakout" && (d.rules?.length || d.rulePreviews || d.buys.some((b) => b.rule))) {
        d.rules = [];
        d.ruleMem = {};
        delete d.rulePreviews;
        d.buys = d.buys.filter((b) => !b.rule);
      }
      return d;
    }
    return {
      v: 1,
      owner: this.owner,
      accepted: null,
      settings: { ...FOLLOW_DEFAULTS },
      account: null,
      setupRun: null,
      chain: { ok: true, stopped: false, problems: [], checkedAt: null, balances: {} },
      traderPaused: false,
      site: emptySiteMemory(),
      tickets: emptyTicketMemory(),
      feed: { lastPushAt: null, lastEventAt: null, lastCheckedAt: null, siteUpdatedAt: null, quietNoted: false, budgetNotedDay: null },
      inbox: [],
      buys: [],
      sells: [],
      positions: [],
      breakout: [],
      actions: {},
      done: [],
    };
  }
  private save(d: Data) {
    this.store.put("desk", JSON.stringify(d));
  }
  private journal(): Entry[] {
    return JSON.parse(this.store.get("journal") ?? "[]") as Entry[];
  }
  /** Adds a row (newest first) or replaces the row with the same signature; written at once. */
  private write(e: Entry) {
    const j = this.journal();
    const at = e.signature ? j.findIndex((x) => x.signature === e.signature) : -1;
    if (at >= 0) j[at] = e;
    else j.unshift(e);
    // Never drop a row whose end isn't known yet.
    const keep = j.slice(0, JOURNAL_MAX);
    for (const x of j.slice(JOURNAL_MAX)) if (x.signature && !x.applied && ["claimed", "sent", "unknown"].includes(x.state)) keep.push(x);
    this.store.put("journal", JSON.stringify(keep));
  }
  private row(t: { id: string; action: FollowTicket["action"]; tradeSeq: number; mint: string; symbol: string | null }, side: Entry["side"], state: JournalState, why: string | null, usdAmount: number | null = null): Entry {
    const ruleId = ruleIdOf(t.id);
    return { ticketId: t.id, tradeSeq: t.tradeSeq, action: t.action, side, state, at: iso(this.io.now()), mint: t.mint, symbol: t.symbol, usd: usdAmount, signature: null, why, ...(ruleId ? { source: "rule" as const, ruleId } : {}) };
  }
  private finish(d: Data, ticketId: string) {
    if (!d.done.includes(ticketId)) d.done = [...d.done, ticketId].slice(-DONE_MAX);
  }

  // ---------------------------------------------------------------------------------------------- the page

  state(): FollowState {
    const d = this.load();
    const flagMissing = d.chain.problems.includes(FLAG_MISSING);
    const heliusOut = d.heliusOutDay === iso(this.io.now()).slice(0, 10);
    // A closed stop flag reads as stopped on chain, but it is a problem to fix, not the owner's stop: said plainly.
    // Revoked only as a checked fact (revokedAt, set by a read). A revoke sent and not yet confirmed: a problem, never
    // "revoked", so the page keeps offering Remove the key; "still in place" once a read after it found one live.
    const revoking = !d.revokedAt && !!(d.revokeAsked || d.revokePending);
    const sawLive = revoking && !!d.revokeAsked && !!d.chain.checkedAt && d.chain.checkedAt >= d.revokeAsked && (d.chain.live ?? 0) > 0;
    const stuck = this.revokeStuck(d);
    const permissionWords = d.chain.problems.filter((x) => x.startsWith(OTHER_PERMISSION) || x.includes("Remove the key can't remove") || x.startsWith(UNREADABLE_PERMISSION));
    const status: FollowState["status"] = !d.account ? "not_set_up" : d.revokedAt || revoking || flagMissing ? "problem" : d.chain.stopped ? "stopped" : !d.chain.ok ? "problem" : d.settings.paused ? "paused" : "watching";
    const pushing = d.feed.lastPushAt !== null && this.io.now() - Date.parse(d.feed.lastPushAt) < PUSH_FRESH_MS;
    const strip = (e: Entry): JournalEntry => ({ ticketId: e.ticketId, tradeSeq: e.tradeSeq, action: e.action, side: e.side, state: e.state, at: e.at, mint: e.mint, symbol: e.symbol, usd: e.usd, signature: e.signature, why: e.why, ...(e.source ? { source: e.source, ruleId: e.ruleId ?? null } : {}), ...(e.transfer ? { transfer: e.transfer } : {}) });
    const journal = this.journal();
    return {
      allowed: true,
      accepted: d.accepted,
      status,
      problem: d.revokedAt ? REVOKED_WORDS : revoking ? (stuck ? [REVOKE_STUCK_WORDS, ...(d.chain.problems.length ? d.chain.problems : ["no answer from the blockchain yet"])].join(" ") : sawLive ? [REVOKE_LEFT_WORDS, ...permissionWords].join(" ") : REVOKE_CHECKING_WORDS) : flagMissing ? FLAG_HALTED : !d.chain.ok ? d.chain.problems.join(" ") || "the follow account could not be read" : heliusOut ? HELIUS_OUT_WORDS : null,
      revokedAt: d.revokedAt ?? null,
      revoked: !!d.revokedAt,
      revoking,
      // After a revoke nothing half done can be finished: never offered.
      limitsChange: this.revokeSent(d) ? null : (d.limitsChange ?? null),
      pendingChange: d.limitsPending ? "limits" : d.tokensPending ? "tokens" : null,
      account: d.account,
      settings: d.settings,
      feed: { source: pushing ? "push" : "site", lastEventAt: d.feed.lastEventAt, lastCheckedAt: d.feed.lastCheckedAt },
      positions: d.positions.map(({ tokenProgram: _a, cls: _b, boughtRaw: _c, underStopChecks: _d, ...p }) => p),
      journal: journal.slice(0, 200).map(strip),
      results: this.results(d, journal),
      vaultValue: JSON.parse(this.store.get("value") ?? "[]"),
      vaultBalances: this.vaultBalances(d),
      rules: [...(d.rules ?? [])].reverse(),
      setup: d.setupRun && !d.account ? (({ next: _n, ...p }) => p)(this.progress(d.setupRun)) : null,
      money: this.moneyView(d),
      transfers: d.account ? [...this.money(d).transfers, ...this.money(d).pending.map(({ usdPending: _u, ...t }) => t)] : [],
    };
  }

  // ---------------------------------------------------------------------------------------------- money in and out

  /**
   * The owner's money record. A desk from before deposits were recorded starts from the vault's first recorded value
   * (marked `estimated`): before any trade that is the setup's deposit.
   */
  private money(d: Data): Money {
    if (d.money) return d.money;
    const series = JSON.parse(this.store.get("value") ?? "[]") as { at: string; usd: number }[];
    const first = series[0] ?? null;
    return { putInUsd: first?.usd ?? 0, takenOutUsd: 0, estimated: d.account !== null, unpricedOut: false, transfers: [], pending: [] };
  }
  private moneyView(d: Data): AccountMoney | null {
    if (!d.account) return null;
    const m = this.money(d);
    const series = JSON.parse(this.store.get("value") ?? "[]") as { at: string; usd: number }[];
    const nowUsd = series.length ? series[series.length - 1].usd : null;
    const r2 = (n: number) => Math.round(n * 100) / 100;
    return { putInUsd: r2(m.putInUsd), takenOutUsd: r2(m.takenOutUsd), nowUsd, gainUsd: nowUsd === null ? null : r2(nowUsd - m.putInUsd + m.takenOutUsd), estimated: m.estimated, unpricedOut: m.unpricedOut };
  }
  /**
   * A desk set up before deposits were recorded: its setup's deposit, read from the setup's first transaction on Solana
   * (the vault's USDC after it, less before), so put in is exact. Looked for at most once an hour, never while the desks'
   * Solana allowance is used up; until found, put in stays "estimated" from the first value.
   */
  private async backfillMoney(d: Data) {
    if (d.money || !d.account || !this.io.setupDeposit || this.heliusOutNow) return;
    const sig = d.account.createdSignatures[0];
    if (!sig) return;
    if (d.moneyLookedAt && this.io.now() - Date.parse(d.moneyLookedAt) < 3_600_000) return;
    d.moneyLookedAt = iso(this.io.now());
    const raw = await this.io.setupDeposit(sig, d.account.vault).catch(() => null);
    if (raw === null || raw <= 0n) return;
    const usd = Math.round((Number(raw) / 1e6) * 100) / 100;
    // Withdrawals made before deposits were recorded aren't known: none were journaled; only those after count.
    d.money = { putInUsd: 0, takenOutUsd: 0, estimated: false, unpricedOut: false, transfers: [], pending: [] };
    this.settleTransfer(d, { at: d.account.createdAt, kind: "deposit", usd, mint: USDC_MINT, amountRaw: raw.toString(), signature: sig, state: "landed" }, true, false);
  }

  /** Everything put in so far, deposits sent but not yet confirmed included (for the limits). */
  private putInWithPending(d: Data): number {
    const m = this.money(d);
    return m.putInUsd + m.pending.filter((p) => p.kind === "deposit").reduce((n, p) => n + p.usdPending, 0);
  }
  /** Deposits built and not yet signed and sent (still fresh): they hold room too, so two tabs can't both build past
   * the limit. */
  private builtDeposits(d: Data): number {
    const now = this.io.now();
    return Object.values(d.actions)
      .filter((a) => a.kind === "deposit" && !a.used && a.amountRaw && now - Date.parse(a.at) < BUILT_TTL_MS)
      .reduce((n, a) => n + Number(big(a.amountRaw)) / 1e6, 0);
  }
  /** A deposit or withdrawal that landed (or failed): the record, the journal row and, once landed, a fresh value point. */
  private settleTransfer(d: Data, t: Transfer & { signature: string }, ok: boolean, journal = true) {
    const m = (d.money = this.money(d));
    m.pending = m.pending.filter((p) => p.signature !== t.signature);
    if (m.transfers.some((x) => x.signature === t.signature)) return;
    const done: Transfer = { ...t, state: ok ? "landed" : "failed" };
    if (ok) {
      if (t.kind === "deposit") m.putInUsd += t.usd ?? 0;
      else if (t.usd === null) m.unpricedOut = true;
      else m.takenOutUsd += t.usd;
    }
    m.transfers = [...m.transfers, done].slice(-TRANSFERS_MAX);
    if (journal) this.write(this.transferRow(d, done));
  }
  private transferRow(d: Data, t: Transfer): Entry {
    const k = t.mint === USDC_MINT ? { decimals: 6, symbol: "USDC" } : (d.known?.[t.mint] ?? null);
    const amount = k ? Number(big(t.amountRaw)) / 10 ** k.decimals : null;
    const what = t.mint === USDC_MINT ? `$${(amount ?? 0).toFixed(2)} of USDC` : `${amount === null ? "some" : amount.toLocaleString("en-US", { maximumFractionDigits: 6 })} ${k?.symbol ?? "tokens"}${t.usd === null ? "" : ` (about $${t.usd.toFixed(2)})`}`;
    const why = t.state === "failed" ? `It failed on Solana: nothing moved.` : t.kind === "deposit" ? (t.state === "sent" ? `Adding ${what}: sent, waiting for Solana to confirm.` : `You added ${what}.`) : t.state === "sent" ? `Withdrawing ${what}: sent, waiting for Solana to confirm.` : `You withdrew ${what} to your wallet.`;
    return { ticketId: `money:${t.kind}:${t.signature ?? t.at}`, tradeSeq: 0, action: "STORE", side: null, state: t.state === "sent" ? "unknown" : t.state, at: t.at, mint: t.mint, symbol: k?.symbol ?? null, usd: t.usd, signature: t.signature, why, transfer: t.kind, applied: true };
  }
  /** A raw amount's dollar value now: USDC exactly, a token at its last price (null when it has none). */
  private usdOf(d: Data, mint: string, amountRaw: string): number | null {
    if (mint === USDC_MINT) return Math.round((Number(big(amountRaw)) / 1e6) * 100) / 100;
    const k = d.known?.[mint];
    const price = d.lastPrices?.[mint];
    if (!k || price === undefined) return null;
    return Math.round((Number(big(amountRaw)) / 10 ** k.decimals) * price * 100) / 100;
  }
  /** Transfers sent whose end wasn't known: Solana says whether each landed (after 30 minutes unseen, it never did). */
  private async settlePending(d: Data) {
    for (const p of [...this.money(d).pending]) {
      try {
        const st = await this.io.status(p.signature);
        if (st.found) this.settleTransfer(d, p, st.ok);
        else if (this.io.now() - Date.parse(p.at) > 30 * 60_000) this.settleTransfer(d, p, false);
      } catch {
        /* the next pass asks again */
      }
    }
  }

  /** What the vault holds now (as last read from the chain), USDC first, each priced when a price is known. */
  private vaultBalances(d: Data): FollowState["vaultBalances"] {
    if (!d.account) return [];
    const known = d.known ?? {};
    const out: FollowState["vaultBalances"] = [];
    for (const [mint, raw] of Object.entries(d.chain.balances)) {
      if (mint !== USDC_MINT && big(raw) <= 0n) continue;
      const k = mint === USDC_MINT ? { decimals: 6, symbol: "USDC" } : (known[mint] ?? null);
      if (!k) continue; // its decimals aren't known yet: the next pass reads the mint
      const price = mint === USDC_MINT ? 1 : (d.lastPrices?.[mint] ?? null);
      out.push({ mint, symbol: k.symbol, decimals: k.decimals, amountRaw: big(raw).toString(), usd: price === null ? null : Math.round((Number(big(raw)) / 10 ** k.decimals) * price * 100) / 100 });
    }
    return out.sort((a, b) => (a.mint === USDC_MINT ? -1 : b.mint === USDC_MINT ? 1 : (b.usd ?? -1) - (a.usd ?? -1)));
  }

  private results(d: Data, journal: Entry[]): FollowResultRow[] {
    return d.breakout.slice(0, BREAKOUT_ROWS).map((t) => {
      const pos = d.positions.find((p) => p.tradeSeq === t.seq);
      const buyRows = journal.filter((e) => e.tradeSeq === t.seq && (e.action === "BUY" || e.action === "BUY_MORE"));
      const notBought = buyRows.find((e) => ["missed", "skipped", "refused", "failed"].includes(e.state));
      let mine: FollowResultRow["mine"] = null;
      if (pos) {
        const done = pos.status === "closed" && pos.realizedUsd !== null;
        mine = { costUsd: pos.costUsd, realizedUsd: pos.realizedUsd, pnlPct: done && pos.costUsd > 0 ? Math.round(((pos.realizedUsd! - pos.costUsd) / pos.costUsd) * 10_000) / 100 : null, missed: false, why: null, signatures: pos.signatures };
      } else if (notBought) mine = { costUsd: 0, realizedUsd: null, pnlPct: null, missed: true, why: notBought.why, signatures: [] };
      return { tradeSeq: t.seq, mint: t.mint, symbol: t.symbol, openedAt: t.openedAt, closedAt: t.closedAt, breakout: { inUsd: t.inUsd, pnlUsd: t.pnlUsd, pnlPct: t.pnlPct }, mine };
    });
  }

  /** Whether the desk wants a pass soon: an account exists and isn't stopped (or a setup is waiting to be seen). */
  wantsPasses(): boolean {
    const d = this.load();
    return d.account !== null || !!d.setupRun?.unknownAt;
  }

  /** A change of the buy permission under way: a plan's tokens or either feature's limits, sent with its end not known
   * yet, or half done (the old permission removed, the new one not in place). No buys meanwhile; sells go on. */
  private buyChanging(d: Data): boolean {
    return !!(d.tokenChange || d.tokensPending || d.limitsChange || d.limitsPending);
  }

  /** Something a pass every minute is for: an open position or a sale or buy under way, an active rule, a token change
   * under way, or (Breakout) a balance to copy with, or (plan) a token to act on. Otherwise passes are rare. */
  private somethingToWatch(d: Data): boolean {
    if (d.positions.some((p) => p.status !== "closed") || d.buys.length || d.sells.length || this.buyChanging(d) || d.setupRun?.unknownAt) return true;
    // A plan watches its active rules and the tokens it can act on (its listed tokens); a dust token sent to the vault
    // is not one of them. A Breakout desk with nothing open has only Breakout's next trade to wait for (the site, read
    // every minute for free, and pushes wake it).
    if (this.isPlan) return (d.rules ?? []).some((r) => r.active) || (d.account?.buyMints ?? []).some((m) => big(d.chain.balances[m]) > 0n);
    return false;
  }

  /** Whether this pass reads the chain: something to act on now, or the last read older than its cadence. */
  private chainDue(d: Data): boolean {
    // A raised (or missing) stop flag is looked at on every stopped pass (every STOPPED_PASS_MS), to see it come down.
    if (!d.chain.checkedAt || d.chain.stopped || d.inbox.length || d.buys.length || d.sells.length || d.tokensPending || d.limitsPending || d.revokePending || (d.revokeAsked && !d.revokedAt) || d.emptySeenAt || d.money?.pending.length || d.setupRun?.unknownAt) return true;
    const every = this.somethingToWatch(d) ? CHAIN_WATCH_MS : IDLE_PASS_MS;
    return this.io.now() - Date.parse(d.chain.checkedAt) >= every - 5_000;
  }

  // ---------------------------------------------------------------------------------------------- the owner's choices

  accept(version: unknown, typed: unknown): Promise<RouteResult> {
    return this.serial(async () => {
      const phrase = this.isPlan ? PLAN_ACCEPT_PHRASE : ACCEPT_PHRASE;
      if (version !== this.acceptVersion || typed !== phrase) return { status: 400, body: { ok: false, error: "type the sentence exactly as shown to go on" } };
      const d = this.load();
      d.accepted = { at: iso(this.io.now()), version: this.acceptVersion };
      this.save(d);
      return { status: 200, body: { ok: true } };
    });
  }

  setSettings(input: unknown): Promise<RouteResult> {
    return this.serial(async () => {
      const d = this.load();
      // A partial object (only `paused`, say) changes only what it names.
      const given = input && typeof input === "object" && !Array.isArray(input) ? (input as Partial<FollowSettings>) : {};
      d.settings = clampSettings({ ...d.settings, ...given }, { perSwapMaxUsd: d.account?.perSwapMaxUsd ?? null, usdcDailyCapUsd: d.account?.usdcDailyCapUsd ?? null });
      this.save(d);
      return { status: 200, body: { ok: true, settings: d.settings } };
    });
  }

  /**
   * Events from a verified push: kept for the next pass, which comes at once. Before the follow account exists they are
   * only noted as heard (never kept), so nothing Breakout did before setup is ever acted on.
   */
  onEvents(events: FollowEvent[]): Promise<{ accepted: number }> {
    return this.serial(async () => {
      if (this.isPlan) return { accepted: 0 }; // a plan never follows Breakout
      const d = this.load();
      // An owner taken off the list still gets Breakout's exits (and stop changes) for the trades it holds: its sales
      // go on; nothing else is taken in.
      if (!this.following()) events = events.filter((e) => HELD_TRADE_EVENTS.has(e.kind) && d.positions.some((p) => p.tradeSeq === e.tradeSeq && p.status !== "closed"));
      const now = iso(this.io.now());
      d.feed.lastPushAt = now;
      d.feed.lastEventAt = now;
      if (d.account) d.inbox = [...d.inbox, ...events].slice(-500);
      this.save(d);
      return { accepted: d.account ? events.length : 0 };
    });
  }

  // ---------------------------------------------------------------------------------------------- setup and owner actions

  /** The setup's amounts from a request, checked; null when none were given (a resume). */
  private setupAmounts(o: { depositUsd?: unknown; usdcDailyCapUsd?: unknown; perSwapMaxUsd?: unknown; buyMints?: unknown }): SetupAmounts | string | null {
    if (o.depositUsd === undefined && o.usdcDailyCapUsd === undefined && o.perSwapMaxUsd === undefined && o.buyMints === undefined) return null;
    if (this.isPlan) {
      const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : NaN);
      const depositUsd = n(o.depositUsd);
      const usdcDailyCapUsd = n(o.usdcDailyCapUsd);
      const perSwapMaxUsd = n(o.perSwapMaxUsd);
      if (!(depositUsd >= 1 && depositUsd <= PLAN_MAX_DEPOSIT_USD)) return `the deposit must be between $1 and $${PLAN_MAX_DEPOSIT_USD} while plans are in beta`;
      if (!(usdcDailyCapUsd >= 1 && usdcDailyCapUsd <= depositUsd)) return "the daily cap must be at least $1 and no more than the deposit";
      if (!(perSwapMaxUsd >= 1 && perSwapMaxUsd <= usdcDailyCapUsd)) return "the most per swap must be at least $1 and no more than the daily cap";
      const mints = Array.isArray(o.buyMints) ? [...new Set(o.buyMints.filter((m): m is string => typeof m === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(m) && m !== USDC_MINT))] : [];
      if (!Array.isArray(o.buyMints) || mints.length !== o.buyMints.length || mints.length < 1 || mints.length > PLAN_MAX_BUY_MINTS) return `name 1 to ${PLAN_MAX_BUY_MINTS} tokens the plan may buy, by address (not USDC, no repeats)`;
      return { depositUsd, usdcDailyCapUsd, perSwapMaxUsd, buyMints: mints };
    }
    const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : NaN);
    const depositUsd = n(o.depositUsd);
    const usdcDailyCapUsd = n(o.usdcDailyCapUsd);
    const perSwapMaxUsd = n(o.perSwapMaxUsd);
    if (!(depositUsd >= 1 && depositUsd <= 10_000)) return "the deposit must be between $1 and $10,000";
    if (!(usdcDailyCapUsd >= 1 && usdcDailyCapUsd <= 1_000)) return "the daily cap must be between $1 and $1,000";
    if (!(perSwapMaxUsd >= 1 && perSwapMaxUsd <= Math.min(250, usdcDailyCapUsd))) return "the most per swap must be between $1 and $250, and no more than the daily cap";
    return { depositUsd, usdcDailyCapUsd, perSwapMaxUsd };
  }

  private async setupParams(run: SetupRun) {
    const key = await this.signer();
    const plan = this.isPlan ? { feature: "plan" as const, buyMints: run.amounts.buyMints ?? [], gasLamports: PLAN_GAS_LAMPORTS } : {};
    return { owner: this.owner, chiefKey: key.address, depositUsdcRaw: BigInt(Math.floor(run.amounts.depositUsd * 100)) * 10_000n, usdcDailyCapUsd: run.amounts.usdcDailyCapUsd, perSwapMaxUsd: run.amounts.perSwapMaxUsd, ...plan };
  }

  /** Each token a plan may buy must pass the same token rules as any buy, now. A string says which and why not. */
  /** Takes `n` token checks from this wallet's daily share and the global cap: null, or the refusal. */
  private async takeChecks(d: Data, n: number, network?: string): Promise<string | null> {
    const day = iso(this.io.now()).slice(0, 10);
    const mine = d.checksDay?.day === day ? d.checksDay.used : 0;
    if (mine + n > PLAN_CHECKS_PER_WALLET_DAY) return PLAN_CHECKS_WALLET_FULL;
    // A token check reads Solana: it waits while the desks' allowance is used up (it protects no money).
    if (this.io.heliusRoom && !(await this.io.heliusRoom().catch(() => true))) return PLAN_CHECKS_HELIUS_OUT;
    // Then the network's share (every wallet on it together), then everyone's.
    const taken = this.io.planChecks ? await this.io.planChecks(n, network) : true;
    if (taken === "network") return PLAN_CHECKS_NETWORK_FULL;
    if (taken === "all") return PLAN_CHECKS_FULL;
    d.checksDay = { day, used: mine + n };
    return null;
  }
  /** A refused token check: what this wallet used is kept, and the refusal said (429 for a used-up cap). */
  private refusedChecks(d: Data, bad: string): RouteResult {
    this.save(d);
    return { status: [PLAN_CHECKS_FULL, PLAN_CHECKS_WALLET_FULL, PLAN_CHECKS_NETWORK_FULL, PLAN_CHECKS_HELIUS_OUT].includes(bad) ? 429 : 400, body: { error: bad } };
  }

  /** Today's verdicts on the tokens anyone already checked: reused for free (io.checkedToday). */
  private async knownVerdicts(mints: string[]): Promise<Map<string, TokenVerdict>> {
    const out = new Map<string, TokenVerdict>();
    if (!this.io.checkedToday) return out;
    for (const m of new Set(mints)) {
      const v = await this.io.checkedToday(m).catch(() => null);
      if (v) out.set(m, v);
    }
    return out;
  }

  /**
   * One fresh token check (Solana and CoinGecko); null when CoinGecko's budget is out. Kept for everyone only when its
   * reads were complete (the mint's account and the market facts both came back; a failed read comes back as missing
   * and would refuse the token for nothing): a pass until the end of the UTC day, a refusal for TOKEN_REFUSAL_KEEP_S
   * (a token too young now may qualify later today). Each buy judges the token again with fresh facts, so a kept pass
   * only lets the token be listed.
   */
  private async freshVerdict(mint: string, chainFacts?: Awaited<ReturnType<DeskIo["mintAccount"]>>): Promise<TokenVerdict | null> {
    const facts = chainFacts !== undefined ? chainFacts : await this.io.mintAccount(mint);
    const market = await this.io.marketFacts(mint);
    if (market.budgetOut) return null;
    const j = judgeToken(mint, facts, market.facts, this.io.now(), { plan: true });
    const v: TokenVerdict = { ok: j.ok, why: j.ok ? null : j.refusals.join("; "), symbol: market.symbol, name: market.name ?? null };
    const complete = facts !== null && market.facts !== null;
    if (complete) await this.io.rememberCheck?.(mint, v, v.ok ? "day" : TOKEN_REFUSAL_KEEP_S).catch(() => {});
    return v;
  }

  private async checkBuyMints(mints: string[], d?: Data, network?: string): Promise<string | null> {
    // A token anyone already checked today is free; only fresh checks take from the daily allowances.
    const known = await this.knownVerdicts(mints);
    const fresh = new Set(mints.filter((m) => !known.has(m))).size;
    if (fresh && d) {
      const full = await this.takeChecks(d, fresh, network);
      if (full) return full;
    }
    for (const mint of mints) {
      const v = known.get(mint) ?? (await this.freshVerdict(mint));
      if (!v) return "the day's CoinGecko budget is used up, so the tokens can't be checked; try again tomorrow";
      if (d && (v.symbol || v.name)) (d.tokenNames ??= {})[mint] = { symbol: v.symbol, name: v.name };
      if (!v.ok) return `${v.symbol ?? `${mint.slice(0, 4)}…${mint.slice(-4)}`} can't be bought by a plan: ${v.why}`;
    }
    return null;
  }

  /**
   * Names each token and runs the same token rules a buy would, before a setup or a token change; saves nothing.
   * Plans only; a few an hour per wallet (each costs CoinGecko credits, counted against the Budget by the io).
   */
  previewTokens(mints: unknown, network?: string): Promise<RouteResult> {
    return this.serial(async () => {
      if (!this.isPlan) return { status: 404, body: { error: "not found" } };
      // Only for a wallet plans are open to, after it accepted the plan's warning: checks cost outside reads.
      if (!this.planOpen()) return { status: 403, body: { error: "Plans are closed during the beta." } };
      const d = this.load();
      if (d.accepted?.version !== this.acceptVersion) return { status: 409, body: { error: "accept the plan's warning first" } };
      if (!Array.isArray(mints) || mints.length < 1 || mints.length > PLAN_MAX_BUY_MINTS) return { status: 400, body: { error: `name 1 to ${PLAN_MAX_BUY_MINTS} tokens` } };
      const now = this.io.now();
      d.tokenPreviews = (d.tokenPreviews ?? []).filter((t) => now - t < 3_600_000);
      if (d.tokenPreviews.length >= PLAN_TOKEN_PREVIEWS_PER_HOUR) return { status: 429, body: { error: "Too many token checks this hour; try again later." } };
      d.tokenPreviews.push(now);
      // This wallet's daily share, then the global daily cap (all wallets), for the addresses that will really be looked up:
      // a token anyone already checked today is free (its verdict is reused).
      const valid = [...new Set(mints.filter((m): m is string => typeof m === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(m.trim()) && m.trim() !== USDC_MINT).map((m) => m.trim()))];
      const known = await this.knownVerdicts(valid);
      const toCheck = valid.filter((m) => !known.has(m)).length;
      const full = toCheck ? await this.takeChecks(d, toCheck, network) : null;
      this.save(d);
      if (full) return { status: 429, body: { error: full } };
      const tokens: { mint: string; ok: boolean; symbol: string | null; name: string | null; why: string | null }[] = [];
      for (const raw of mints) {
        const mint = typeof raw === "string" ? raw.trim() : "";
        if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) {
          tokens.push({ mint: String(raw).slice(0, 64), ok: false, symbol: null, name: null, why: "not a token address" });
          continue;
        }
        if (mint === USDC_MINT) {
          tokens.push({ mint, ok: false, symbol: "USDC", name: "USD Coin", why: "USDC is what the plan pays with, not a token it buys" });
          continue;
        }
        if (tokens.some((t) => t.mint === mint)) {
          tokens.push({ mint, ok: false, symbol: null, name: null, why: "named twice" });
          continue;
        }
        const v = known.get(mint) ?? (await this.freshVerdict(mint, await this.io.mintAccount(mint).catch(() => null)));
        if (!v) {
          tokens.push({ mint, ok: false, symbol: null, name: null, why: "the day's CoinGecko budget is used up, so it can't be checked; try again tomorrow" });
          continue;
        }
        tokens.push({ mint, ok: v.ok, symbol: v.symbol, name: v.name, why: v.why });
        if (v.symbol || v.name) (d.tokenNames ??= {})[mint] = { symbol: v.symbol, name: v.name };
      }
      this.save(d);
      return { status: 200, body: { tokens } };
    });
  }

  private progress(run: SetupRun): FollowSetupProgress {
    const fresh = run.built && !run.built.used && this.io.now() - Date.parse(run.built.at) < BUILT_TTL_MS;
    return { setupId: run.id, steps: SETUP_STEPS, done: [...run.done].sort((a, b) => a - b), account: run.account, amounts: run.amounts, next: fresh ? { index: run.built!.index, transaction: run.built!.transaction } : null };
  }

  /** Reads from the chain which steps of the run's account are on it (never forgetting one a send confirmed). */
  private async readProgress(run: SetupRun) {
    if (!run.account || !this.chain) return;
    const { done } = await this.chain.setupProgress(run.account);
    run.done = [...new Set([...run.done, ...done.flatMap((ok, i) => (ok ? [i + 1] : []))])].sort((a, b) => a - b);
    if (run.done.length) run.unknownAt = null;
  }

  /** Builds the first step not on chain (fresh), or, with every step on chain, makes the account the desk's. */
  private async advance(d: Data, run: SetupRun): Promise<FollowSetupProgress> {
    // Once step 1 is on chain the owner has money in a plan account: its seat under the cap is kept for good.
    if (this.isPlan && run.done.includes(1)) await this.planSeat?.confirm().catch(() => {});
    const next = Array.from({ length: SETUP_STEPS }, (_, i) => i + 1).find((i) => !run.done.includes(i));
    if (next === undefined) {
      const signatures = Object.keys(run.signatures).sort().map((k) => run.signatures[k]);
      d.account = { ...run.account!, createdSignatures: signatures };
      // The setup's deposit is the first money put in (in the money record and the chart's marks; the setup's own
      // steps are its journal).
      if (!d.money) {
        d.money = { putInUsd: 0, takenOutUsd: 0, estimated: false, unpricedOut: false, transfers: [], pending: [] };
        this.settleTransfer(d, { at: iso(this.io.now()), kind: "deposit", usd: run.amounts.depositUsd, mint: USDC_MINT, amountRaw: (BigInt(Math.floor(run.amounts.depositUsd * 100)) * 10_000n).toString(), signature: run.signatures["1"] ?? `setup:${run.id}`, state: "landed" }, true, false);
      }
      d.settings = clampSettings(d.settings, { perSwapMaxUsd: d.account.perSwapMaxUsd, usdcDailyCapUsd: d.account.usdcDailyCapUsd });
      d.setupRun = null;
      this.save(d);
      return { ...this.progress(run), next: null };
    }
    const params = await this.setupParams(run);
    const built = await this.chain!.setupStep({ ...params, step: next, account: run.account });
    if (built.account.owner !== this.owner || built.account.chiefKey !== params.chiefKey) throw new Error("the on-chain part built a setup for someone else");
    if (run.done.includes(1) && run.account && built.account.settings !== run.account.settings) throw new Error("the on-chain part moved an account whose first step is on chain");
    run.account = built.account;
    run.built = { index: next, transaction: built.transaction, at: iso(this.io.now()), used: false };
    d.setupRun = run;
    this.save(d);
    return this.progress(run);
  }

  /**
   * Starts a setup, or resumes one under way: reads the chain for the steps already on it and builds the first one
   * that isn't. New amounts replace the old only while nothing is on chain; after step 1 the account is fixed.
   */
  startSetup(o: { depositUsd?: unknown; usdcDailyCapUsd?: unknown; perSwapMaxUsd?: unknown; buyMints?: unknown; network?: string }): Promise<RouteResult> {
    return this.serial(async () => {
      const d = this.load();
      if (d.accepted?.version !== this.acceptVersion) return { status: 409, body: { error: this.isPlan ? "accept the plan's warning first" : "accept the Danger Zone warning first" } };
      if (d.account) return { status: 409, body: { error: this.isPlan ? "the plan account is already set up" : "the follow account is already set up" } };
      if (!this.chain) return { status: 503, body: { error: NO_CHAIN } };
      const given = this.setupAmounts(o);
      if (typeof given === "string") return { status: 400, body: { error: given } };
      let run = d.setupRun ?? null;
      if (run) await this.readProgress(run);
      const fresh = given && !(run && run.done.length);
      if (this.isPlan && fresh) {
        // A new plan: only while plans are open, a few starts an hour per wallet, every token passing the token rules.
        if (!this.planOpen()) return { status: 403, body: { error: "Plans are closed during the beta. Plans already set up keep working." } };
        // The plan account cap, read only: "full" is said early, but nothing is taken until the signed first step is
        // about to be sent (submitSetupStep). A wallet whose setup already has a step on chain never gets here (`fresh`
        // is false), so existing owners are never affected.
        if (this.planSeat && !(await this.planSeat.room().catch(() => false))) return { status: 403, body: { error: PLANS_FULL, full: true } };
        const now = this.io.now();
        d.planStarts = (d.planStarts ?? []).filter((t) => now - t < 3_600_000);
        if (d.planStarts.length >= PLAN_SETUP_STARTS_PER_HOUR) return { status: 429, body: { error: "Too many setup starts this hour; try again later." } };
        d.planStarts.push(now);
        this.save(d);
        const bad = await this.checkBuyMints(given.buyMints ?? [], d, o.network);
        this.save(d);
        if (bad) return this.refusedChecks(d, bad);
        const key = await this.keys.ensure();
        if (!d.trader || d.trader.address !== key.address) d.trader = { address: key.address, lamports: "0", at: iso(this.io.now()) };
      }
      if (fresh) {
        run = { id: crypto.randomUUID(), startedAt: iso(this.io.now()), amounts: given!, account: run?.account ?? null, done: [], signatures: {}, built: null, unknownAt: null };
      }
      if (!run) return { status: 400, body: { error: "give the deposit and the limits to start" } };
      return { status: 200, body: await this.advance(d, run) };
    });
  }

  /**
   * Sends one step the owner signed: it must be exactly what was built for that step, signed by the owner. When it
   * lands, the next step is built fresh and comes back; when it fails, the same step is built fresh again (for step 1
   * with Squads' index as it is now) and comes back with the reason.
   */
  submitSetupStep(setupId: unknown, index: unknown, signed: unknown): Promise<RouteResult> {
    return this.serial(async () => {
      const d = this.load();
      const run = d.setupRun;
      if (!run || run.id !== setupId || d.account) return { status: 409, body: { error: "this setup is not under way: start it again", notSent: true } };
      const b = run.built;
      if (!b || b.index !== index || b.used || this.io.now() - Date.parse(b.at) > BUILT_TTL_MS) return { status: 409, body: { error: `step ${index} expired or was already sent: build it again`, notSent: true, ...this.progress(run) } };
      if (typeof signed !== "string") return { status: 400, body: { error: "bad request", notSent: true } };
      const tx = this.checkOwnerSigned(b.transaction, signed);
      if (typeof tx === "string") return { status: 403, body: { error: tx, notSent: true, failedStep: b.index, ...this.progress(run) } };
      // A plan's place under the account cap is taken here, at the last moment before the signed first step is sent
      // (one object keeps the seats, so two wallets can't both take the last one). Full: nothing is sent.
      const seatAtStake = this.isPlan && !!this.planSeat && b.index === 1 && !run.done.includes(1);
      if (seatAtStake && !(await this.planSeat!.claim().catch(() => false))) return { status: 403, body: { error: PLANS_FULL_NOT_SENT, notSent: true, full: true, failedStep: b.index, ...this.progress(run) } };
      b.used = true;
      this.save(d);
      const out = await this.io.send(tx.wire, tx.signature!);
      run.signatures[String(b.index)] = tx.signature!;
      // Step 1 refused or failed and not on chain: its seat goes back. (Sent with no known end: kept until Solana says.)
      const giveBackSeat = async () => {
        if (seatAtStake && !run.done.includes(1)) await this.planSeat!.release().catch(() => {});
      };
      if (out.kind === "landed" && out.ok) {
        run.done = [...new Set([...run.done, b.index])];
        await this.readProgress(run).catch(() => {});
        return { status: 200, body: { ok: true, signature: tx.signature, ...(await this.advance(d, run)) } };
      }
      if (out.kind === "sent" || out.kind === "unknown") {
        run.unknownAt = iso(this.io.now());
        this.save(d);
        return { status: 202, body: { ok: false, unknown: true, signature: tx.signature, failedStep: b.index, error: `step ${b.index} was sent but not confirmed yet: look again in a moment`, ...this.progress(run) } };
      }
      const why = out.kind === "refused" ? `Solana refused step ${b.index} before sending (${out.why})` : `step ${b.index} failed on Solana`;
      if (out.kind === "landed") delete run.signatures[String(b.index)];
      await this.readProgress(run).catch(() => {});
      await giveBackSeat();
      const again = await this.advance(d, run);
      return { status: 422, body: { ok: false, error: why, failedStep: b.index, ...(out.kind === "refused" ? { notSent: true } : {}), ...again } };
    });
  }

  // ---------------------------------------------------------------------------------------------- your rules

  private ruleLimits(d: Data) {
    return { settings: d.settings, perSwapMaxUsd: d.account?.perSwapMaxUsd ?? null, usdcDailyCapUsd: d.account?.usdcDailyCapUsd ?? null };
  }

  /**
   * Reads a rule (the owner's words, or a form's rule) into one checked shape and keeps it as a preview to be saved.
   * Saves nothing. Adding a rule needs the follow account and the current acceptance.
   */
  previewRule(o: { text?: unknown; rule?: unknown }): Promise<RouteResult> {
    return this.serial(async () => {
      const d = this.load();
      if (!this.isPlan) return { status: 404, body: { ok: false, error: "rules belong to plans", why: "Rules belong to plans." } };
      if (!d.account) return { status: 409, body: { ok: false, why: "Set up the follow account first: rules trade from it." } };
      if (d.accepted?.version !== this.acceptVersion) return { status: 409, body: { ok: false, why: "Accept the Danger Zone's warning first." } };
      if ((d.rules ?? []).length >= MAX_RULES) return { status: 409, body: { ok: false, why: `You can keep up to ${MAX_RULES} rules.` } };
      const limits = this.ruleLimits(d);
      let shape: RuleShape;
      let text: string;
      if (o.rule !== undefined) {
        const v = validateRule(o.rule, limits, this.io.now());
        if ("why" in v) return { status: 200, body: { ok: false, why: v.why } };
        shape = v.shape;
        text = understoodRule(shape);
      } else {
        if (!this.io.ruleReader) return { status: 200, body: { ok: false, why: "Rules in words can't be read here right now; use the form." } };
        const tokens = await this.wordTokens(d);
        this.save(d); // names looked up now are kept, whatever the words come to
        const r = await readRuleWords(typeof o.text === "string" ? o.text : "", tokens, limits, this.io.ruleReader, this.io.now(), { notBuyable: this.listedWords(d) });
        if (!r.ok) return { status: 200, body: { ok: false, why: r.why } };
        shape = r.shape;
        text = typeof o.text === "string" ? o.text.slice(0, 300) : "";
      }
      const notListed = this.notListed(d, shape);
      if (notListed) return { status: 200, body: { ok: false, why: notListed } };
      const previewId = crypto.randomUUID();
      const now = this.io.now();
      const understood = understoodRule(shape);
      d.rulePreviews = Object.fromEntries(Object.entries(d.rulePreviews ?? {}).filter(([, p]) => now - Date.parse(p.at) < RULE_PREVIEW_TTL_MS));
      d.rulePreviews[previewId] = { shape, text, understood, at: iso(now) };
      this.save(d);
      return { status: 200, body: { ok: true, previewId, understood, rule: this.ruleOf("preview", shape, text, understood, now) } };
    });
  }

  /** A plan buys only the tokens its account lists (on chain too): a buy rule for any other token is refused. */
  private notListed(d: Data, shape: RuleShape): string | null {
    if (shape.action.kind !== "buy" || shape.scope.kind !== "token") return null;
    const listed = d.account?.buyMints ?? [];
    return listed.includes(shape.scope.mint) ? null : this.listedWords(d);
  }

  /** The plain refusal for a buy of a token the plan doesn't list, naming the ones it does. */
  private listedWords(d: Data): string {
    const names = (d.account?.buyMints ?? []).map((m) => this.symbolOf(d, m) ?? `${m.slice(0, 4)}…${m.slice(-4)}`);
    return `Your plan can only buy the tokens it lists: ${names.join(", ")}. Add a token to the plan's list first.`;
  }
  private symbolOf(d: Data, mint: string): string | null {
    return d.tokenNames?.[mint]?.symbol ?? d.known?.[mint]?.symbol ?? d.positions.find((p) => p.mint === mint && p.symbol)?.symbol ?? null;
  }

  /**
   * The tokens the owner's words may name: what the account holds (open positions and the vault's balances) and every
   * token the plan lists (buyable), each with its symbol and name. A listed token with no name yet gets one CoinGecko
   * lookup (counted against the Budget), kept for next time.
   */
  private async wordTokens(d: Data): Promise<RuleToken[]> {
    const listed = d.account?.buyMints ?? [];
    const held = new Set([...d.positions.filter((p) => p.status !== "closed").map((p) => p.mint), ...Object.entries(d.chain.balances).filter(([, v]) => big(v) > 0n).map(([m]) => m)]);
    const all = [...new Set([...listed, ...held])].filter((m) => m !== USDC_MINT);
    // At most WORD_NAME_LOOKUPS new names per reading (listed tokens first), each kept.
    let lookups = 0;
    for (const mint of all) {
      if (d.tokenNames?.[mint] || (!listed.includes(mint) && this.symbolOf(d, mint)) || lookups >= WORD_NAME_LOOKUPS) continue;
      lookups++;
      const market = await this.io.marketFacts(mint).catch(() => null);
      if (market && !market.budgetOut && (market.symbol || market.name)) (d.tokenNames ??= {})[mint] = { symbol: market.symbol, name: market.name ?? null };
    }
    return all.map((mint) => ({ mint, symbol: this.symbolOf(d, mint), name: d.tokenNames?.[mint]?.name ?? null, held: held.has(mint), buyable: listed.includes(mint) }));
  }

  private ruleOf(id: string, shape: RuleShape, text: string, understood: string, now: number): FollowRule {
    return { id, text, understood, scope: shape.scope, trigger: shape.trigger, action: shape.action, active: true, once: shape.once, createdAt: iso(now), lastFiredAt: null, firedCount: 0 };
  }

  /** Saves exactly the stored preview (never a rule from the page), checked again against today's limits. */
  saveRule(previewId: unknown): Promise<RouteResult> {
    return this.serial(async () => {
      const d = this.load();
      if (!this.isPlan) return { status: 404, body: { ok: false, error: "rules belong to plans", why: "Rules belong to plans." } };
      if (!d.account) return { status: 409, body: { error: "Set up the follow account first: rules trade from it." } };
      if (d.accepted?.version !== this.acceptVersion) return { status: 409, body: { error: "accept the Danger Zone warning first" } };
      const p = typeof previewId === "string" ? d.rulePreviews?.[previewId] : undefined;
      if (!p || this.io.now() - Date.parse(p.at) > RULE_PREVIEW_TTL_MS) return { status: 409, body: { error: "this preview has expired or was already saved: read the rule again" } };
      if ((d.rules ?? []).length >= MAX_RULES) return { status: 409, body: { error: `You can keep up to ${MAX_RULES} rules.` } };
      const v = validateRule(p.shape, this.ruleLimits(d), this.io.now());
      if ("why" in v) return { status: 409, body: { error: v.why } };
      const notListed = this.notListed(d, v.shape);
      if (notListed) return { status: 409, body: { error: notListed } };
      const rule = this.ruleOf(crypto.randomUUID().slice(0, 12), v.shape, p.text, p.understood, this.io.now());
      d.rules = [...(d.rules ?? []), rule];
      d.ruleMem = { ...(d.ruleMem ?? {}), [rule.id]: freshMemory() };
      delete d.rulePreviews![previewId as string];
      this.save(d);
      return { status: 200, body: { rule } };
    });
  }

  /** Pause, resume or delete a rule. Resuming needs the current acceptance (and still fits today's limits); pausing
   * and deleting never need anything (they only stop things). */
  changeRule(id: unknown, kind: "pause" | "resume" | "delete"): Promise<RouteResult> {
    return this.serial(async () => {
      const d = this.load();
      if (!this.isPlan) return { status: 404, body: { ok: false, error: "rules belong to plans", why: "Rules belong to plans." } };
      const rule = (d.rules ?? []).find((r) => r.id === id);
      if (!rule) return { status: 404, body: { error: "no such rule" } };
      if (kind === "delete") {
        d.rules = (d.rules ?? []).filter((r) => r !== rule);
        delete d.ruleMem?.[rule.id];
      } else if (kind === "pause") rule.active = false;
      else {
        if (d.accepted?.version !== this.acceptVersion) return { status: 409, body: { error: "accept the Danger Zone warning first" } };
        const v = validateRule({ scope: rule.scope, trigger: rule.trigger, action: rule.action, once: rule.once }, this.ruleLimits(d), this.io.now());
        if ("why" in v) return { status: 409, body: { error: v.why } };
        const notListed = this.notListed(d, v.shape);
        if (notListed) return { status: 409, body: { error: notListed } };
        rule.active = true;
        d.ruleMem = { ...(d.ruleMem ?? {}), [rule.id]: { ...freshMemory(), fired: d.ruleMem?.[rule.id]?.fired ?? {}, week: d.ruleMem?.[rule.id]?.week ?? null } };
      }
      this.save(d);
      return { status: 200, body: { ok: true } };
    });
  }

  prepareOwnerAction(o: { kind: unknown; mint?: unknown; amountRaw?: unknown; buyMints?: unknown; usdcDailyCapUsd?: unknown; perSwapMaxUsd?: unknown; network?: string }): Promise<RouteResult> {
    return this.serial(async () => {
      const d = this.load();
      if (!d.account) return { status: 409, body: { error: this.isPlan ? "there is no plan account yet" : "there is no follow account yet" } };
      if (!this.chain) return { status: 503, body: { error: NO_CHAIN } };
      const kind = o.kind;
      if (kind === "gas_back") return this.isPlan ? this.gasBack(d) : { status: 400, body: { error: "unknown action" } };
      const planOnly = kind === "gas" || kind === "tokens";
      // "flag" (both kinds): puts a closed stop flag's account back, owner-signed, checked like every owner action.
      // "limits" (both kinds): a new buy permission with a new per-swap maximum and daily cap, owner-signed.
      if ((kind !== "withdraw" && kind !== "deposit" && kind !== "revoke" && kind !== "stop" && kind !== "resume" && kind !== "flag" && kind !== "limits" && !planOnly) || (planOnly && !this.isPlan)) return { status: 400, body: { error: "unknown action" } };
      let mint: string | undefined;
      let amountRaw: bigint | undefined;
      let buyMints: string[] | undefined;
      let limits: ChainLimits | undefined;
      if (kind === "withdraw" || kind === "gas" || kind === "deposit") {
        if (typeof o.amountRaw !== "string" || !/^\d{1,20}$/.test(o.amountRaw) || big(o.amountRaw) <= 0n) return { status: 400, body: { error: "give a whole-number amount (a decimal string)" } };
        amountRaw = big(o.amountRaw);
      }
      if (kind === "withdraw") {
        if (typeof o.mint !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(o.mint)) return { status: 400, body: { error: "a withdrawal needs a token and a whole-number amount" } };
        mint = o.mint;
      }
      if (kind === "deposit") {
        // Add money: only into an account that can still trade, with the current warning accepted, and (Breakout) while
        // the wallet is on the allowlist. Everything put in counts toward the limit, deposits under way included.
        const refused = this.depositRefusal(d, amountRaw!);
        if (refused) return refused;
        mint = USDC_MINT;
      }
      if (kind === "gas" && amountRaw! > PLAN_MAX_GAS_TOPUP_LAMPORTS) return { status: 400, body: { error: "send at most 1 SOL to the trading key at a time" } };
      if (kind === "tokens") {
        // A new list of tokens the plan may buy (a new buy permission, owner-signed): the same checks as at setup, and,
        // as every path that spends token checks, only while plans are open to this wallet and its warning is accepted
        // (the second step of a change already under way excepted: it spends none).
        if (!this.planOpen() && !d.tokenChange) return { status: 403, body: { error: "Plans are closed during the beta: the token list can't be changed now." } };
        if (d.accepted?.version !== this.acceptVersion && !d.tokenChange) return { status: 409, body: { error: "accept the plan's warning first" } };
        const v = this.setupAmounts({ depositUsd: PLAN_MAX_DEPOSIT_USD, usdcDailyCapUsd: d.account.usdcDailyCapUsd, perSwapMaxUsd: d.account.perSwapMaxUsd, buyMints: o.buyMints });
        if (typeof v === "string" || !v) return { status: 400, body: { error: typeof v === "string" ? v : "name the tokens" } };
        // Half done (the old permission removed, the new one not yet in place): only the same list may finish it.
        if (d.tokenChange && !sameList(d.tokenChange.buyMints, v.buyMints ?? [])) return { status: 409, body: { error: `a token change is half done: finish it first with the same tokens (${d.tokenChange.buyMints.join(", ")}); no buys until it is` } };
        if (d.tokensPending) return { status: 409, body: { error: "the last token change was sent and its end isn't known yet: try again in a minute" } };
        if (d.limitsChange || d.limitsPending) return { status: 409, body: { error: "a change of the plan's limits is under way: finish it first, then change the tokens" } };
        if (this.revokeSent(d)) return { status: 409, body: { error: "You removed the key: nothing can trade from this plan again, so its tokens can't be changed." } };
        if (!d.tokenChange) {
          const bad = await this.checkBuyMints(v.buyMints ?? [], d, o.network);
          if (bad) return this.refusedChecks(d, bad);
        }
        buyMints = v.buyMints;
      }
      if (kind === "limits") {
        const refused = this.limitsRefusalNow(d, d.account, { usdcDailyCapUsd: o.usdcDailyCapUsd, perSwapMaxUsd: o.perSwapMaxUsd });
        if (typeof refused !== "object" || "status" in refused) return refused as RouteResult;
        limits = refused;
      }
      // "gas" and "tokens" are the plan's owner actions. "tokens" comes with the account as it will be once it lands,
      // or, when the removal and the new permission don't fit one transaction, `more` (the removal alone first).
      let built: Awaited<ReturnType<FollowChain["ownerAction"]>>;
      try {
        built = await this.chain.ownerAction({ account: d.account, kind, mint: kind === "deposit" ? undefined : mint, amountRaw, ...(buyMints ? { buyMints } : {}), ...(limits ?? {}) });
      } catch (e) {
        // A deposit the chain can't build (the wallet holds too little USDC, say) is said plainly; nothing was sent.
        if (kind === "deposit") return { status: 400, body: { error: String((e as Error).message).slice(0, 200), notSent: true } };
        // A change of the buy permission the chain refuses to build (a newer permission than the one on record, the
        // account's signers, the bounds): its words, plainly; nothing was built.
        // A revoke the chain can't build (nothing left the owner can remove): its words too.
        if (kind === "limits" || kind === "tokens" || kind === "revoke") return { status: 409, body: { error: String((e as Error).message).slice(0, 300), notSent: true } };
        throw e;
      }
      const id = crypto.randomUUID();
      const now = this.io.now();
      d.actions = Object.fromEntries(Object.entries(d.actions).filter(([, a]) => now - Date.parse(a.at) < BUILT_TTL_MS));
      d.actions[id] = { at: iso(now), used: false, transactions: [built.transaction], kind, ...(buyMints ? { buyMints } : {}), ...(limits ? { limits } : {}), ...(kind === "limits" || kind === "tokens" ? { against: { buyPolicy: d.account.buyPolicy, finish: kind === "limits" ? !!d.limitsChange : !!d.tokenChange } } : {}), ...(built.account ? { account: built.account } : {}), ...(built.more ? { more: true } : {}), ...((kind === "withdraw" || kind === "deposit") && mint && amountRaw !== undefined ? { mint, amountRaw: amountRaw.toString() } : {}) };
      this.save(d);
      return { status: 200, body: { actionId: id, transaction: built.transaction, ...(built.more ? { more: true } : {}) } };
    });
  }

  /**
   * Owner action "limits": the numbers to build with, or the refusal. A change already half done (the old buy permission
   * removed) is finished only with the same numbers, whatever else holds now (finishing it is the way back to buying);
   * a new change needs an account that can still trade, the current warning accepted, (Breakout) the wallet on the
   * allowlist, no token change under way, and numbers within limitsRefusal's bounds that differ from today's. A raised
   * stop flag or a pause doesn't stop it: both are safe states, and the owner may set new limits before resuming.
   */
  private limitsRefusalNow(d: Data, account: FollowAccount, want: { usdcDailyCapUsd?: unknown; perSwapMaxUsd?: unknown }): ChainLimits | RouteResult {
    const money = (v: number) => `$${v.toFixed(2)}`;
    if (this.revokeSent(d)) return { status: 409, body: { error: "This account's permissions were revoked: nothing can trade from it again, so its limits can't be changed." } };
    if (d.tokenChange || d.tokensPending) return { status: 409, body: { error: "a change of the plan's tokens is under way: finish it first, then change the limits" } };
    if (d.limitsPending) return { status: 409, body: { error: "the last limits change was sent and its end isn't known yet: try again in a minute" } };
    const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) / 100 : NaN);
    if (d.limitsChange) {
      const c = d.limitsChange;
      if (n(want.usdcDailyCapUsd) !== c.usdcDailyCapUsd || n(want.perSwapMaxUsd) !== c.perSwapMaxUsd)
        return { status: 409, body: { error: `a limits change is half done: finish it first with the same numbers (${money(c.perSwapMaxUsd)} a swap, ${money(c.usdcDailyCapUsd)} a day); no buys until it is`, limitsChange: c } };
      return { usdcDailyCapUsd: c.usdcDailyCapUsd, perSwapMaxUsd: c.perSwapMaxUsd };
    }
    if (!this.isPlan && !this.following()) return { status: 403, body: { error: "Following Breakout is no longer open to this wallet, so its limits can't be changed. Your sales and withdrawals go on." } };
    if (d.accepted?.version !== this.acceptVersion) return { status: 409, body: { error: this.isPlan ? "accept the plan's warning first" : "accept the Danger Zone warning first" } };
    const why = limitsRefusal(account.feature, account, want);
    if (why) return { status: 400, body: { error: why } };
    return { usdcDailyCapUsd: n(want.usdcDailyCapUsd), perSwapMaxUsd: n(want.perSwapMaxUsd) };
  }

  /** Why a deposit of `amountRaw` USDC can't be added now (null: it can). */
  private depositRefusal(d: Data, amountRaw: bigint): RouteResult | null {
    if (this.revokeSent(d)) return { status: 409, body: { error: "This account's permissions were revoked: nothing can trade from it again, so money can't be added. Withdraw what is left instead." } };
    if (d.accepted?.version !== this.acceptVersion) return { status: 409, body: { error: this.isPlan ? "accept the plan's warning first" : "accept the Danger Zone warning first" } };
    if (!this.isPlan && !this.following()) return { status: 403, body: { error: "Following Breakout is no longer open to this wallet, so money can't be added. Your sales and withdrawals go on." } };
    const usd = Number(amountRaw) / 1e6;
    if (usd < 1) return { status: 400, body: { error: "add at least $1" } };
    const max = this.isPlan ? PLAN_MAX_DEPOSIT_USD : BREAKOUT_MAX_PUT_IN_USD;
    const room = Math.floor((max - this.putInWithPending(d) - this.builtDeposits(d)) * 100) / 100;
    if (usd > room + 1e-9)
      return { status: 400, body: { error: room <= 0 ? `This account already has the most it may: $${max.toLocaleString("en-US")} put in${this.isPlan ? " while plans are in beta" : ""}.` : `You can add at most $${room.toFixed(2)} more: everything put in counts toward the $${max.toLocaleString("en-US")} limit${this.isPlan ? " while plans are in beta" : ""}.`, roomUsd: Math.max(0, room) } };
    return null;
  }

  submitOwnerAction(actionId: unknown, signed: unknown): Promise<RouteResult> {
    return this.serial(async () => {
      const d = this.load();
      const a = typeof actionId === "string" ? d.actions[actionId] : undefined;
      if (!a || a.used || this.io.now() - Date.parse(a.at) > BUILT_TTL_MS) return { status: 409, body: { error: "this action has expired or was already used: start again", notSent: true } };
      if (typeof signed !== "string") return { status: 400, body: { error: "bad request", notSent: true } };
      const tx = this.checkOwnerSigned(a.transactions[0], signed);
      if (typeof tx === "string") return { status: 403, body: { error: tx, notSent: true } };
      if (a.kind === "limits" || a.kind === "tokens") {
        const refuse = (error: string): RouteResult => {
          a.used = true;
          this.save(d);
          return { status: 409, body: { error, notSent: true } };
        };
        // Never after a revoke (sent or landed): a new buy permission would be live on an account the owner closed.
        if (this.revokeSent(d)) return refuse("Not sent: you removed the key, so no new buy permission is put in place. Nothing left your wallet.");
        // Never two changes of the buy permission in flight: a limits change and a token change each replace it.
        if ((a.kind === "limits" && (d.tokenChange || d.tokensPending || d.limitsPending)) || (a.kind === "tokens" && (d.limitsChange || d.limitsPending || d.tokensPending)))
          return refuse("Not sent: another change of the buy permission is under way. Nothing left your wallet; start again once it is done.");
        // Only what it was built against: the same buy permission on record, and a finish only while that change is
        // still half done. A change built before another one landed (another tab, an older build) is never sent.
        const finishing = a.kind === "limits" ? !!d.limitsChange : !!d.tokenChange;
        if (!a.against || !d.account || a.against.buyPolicy !== d.account.buyPolicy || a.against.finish !== finishing)
          return refuse("Not sent: the account changed since this was built (another change landed first). Nothing left your wallet; start again.");
      }
      if (a.kind === "deposit" && a.amountRaw) {
        // Checked again as it is sent: what landed and what is on its way, with this one, within the limit.
        const max = this.isPlan ? PLAN_MAX_DEPOSIT_USD : BREAKOUT_MAX_PUT_IN_USD;
        if (this.putInWithPending(d) + Number(big(a.amountRaw)) / 1e6 > max + 1e-9) {
          a.used = true;
          this.save(d);
          return { status: 409, body: { error: `Not sent: with this, more than $${max.toLocaleString("en-US")} would be put in${this.isPlan ? " during the beta" : ""} (another deposit got there first). Nothing left your wallet.`, notSent: true } };
        }
      }
      a.used = true;
      this.save(d);
      const out = await this.io.send(tx.wire, tx.signature!);
      if (out.kind === "refused") return { status: 422, body: { error: `Solana refused it before sending (${out.why})`, notSent: true } };
      const tokens = a.kind === "tokens" && a.buyMints ? { signature: tx.signature!, buyMints: a.buyMints, account: a.account ?? null, more: a.more === true, at: iso(this.io.now()) } : null;
      const limits = a.kind === "limits" && a.limits ? { ...a.limits, signature: tx.signature!, account: a.account ?? null, more: a.more === true, at: iso(this.io.now()) } : null;
      // Money moved by the owner: valued now (USDC exactly; a token at its last price), recorded once its end is known.
      const transfer: (Transfer & { signature: string }) | null =
        (a.kind === "deposit" || a.kind === "withdraw") && a.mint && a.amountRaw ? { at: iso(this.io.now()), kind: a.kind === "deposit" ? "deposit" : "withdrawal", usd: this.usdOf(this.load(), a.mint, a.amountRaw), mint: a.mint, amountRaw: a.amountRaw, signature: tx.signature!, state: "sent" } : null;
      if (out.kind === "landed") {
        if (transfer) {
          const dd = this.load();
          this.settleTransfer(dd, transfer, out.ok);
          this.save(dd);
        }
        if (out.ok && a.kind === "revoke") {
          // Landed: the trigger for the read just below (refreshChain), which alone can call the account revoked.
          const dd = this.load();
          this.revokeLanded(dd);
          this.save(dd);
        }
        if (out.ok && tokens) {
          const dd = this.load();
          this.tokensLanded(dd, tokens);
          this.save(dd);
        }
        if (out.ok && limits) {
          const dd = this.load();
          this.limitsLanded(dd, limits);
          this.save(dd);
        }
        await this.refreshChain();
        if (transfer && out.ok) {
          // A fresh value point at once, so the money moved never shows as a gain or a loss in between.
          const dd = this.load();
          this.recordValue(dd, dd.lastPrices ?? {}, true);
          this.save(dd);
        }
        if (this.isPlan) {
          const dd = this.load();
          await this.readTrader(dd);
          this.save(dd);
        }
        return { status: 200, body: { ok: out.ok, signature: tx.signature, confirmed: true, ...(out.ok && (tokens?.more || limits?.more) ? { more: true } : {}) } };
      }
      if (transfer) {
        // Sent, end unknown: shown as under way; each pass asks Solana until it is known (counted only once landed).
        const dd = this.load();
        const m = (dd.money = this.money(dd));
        m.pending = [...m.pending, { ...transfer, usdPending: transfer.kind === "deposit" ? (transfer.usd ?? 0) : 0 }];
        this.write(this.transferRow(dd, transfer));
        this.save(dd);
      }
      if (tokens || limits || a.kind === "revoke") {
        // Sent, end unknown: each pass asks Solana until the end is known (a token or limits change: no buys meanwhile;
        // a revoke: the passes stop once it is confirmed).
        const dd = this.load();
        if (tokens) dd.tokensPending = tokens;
        else if (limits) dd.limitsPending = limits;
        else dd.revokePending = { signature: tx.signature!, at: iso(this.io.now()) };
        this.save(dd);
      }
      return { status: 202, body: { ok: false, signature: tx.signature, confirmed: false } };
    });
  }

  /**
   * A token change landed. With the account the chain gave (the new buy permission's address and the new list), the
   * desk stores it: rule buys and previews use the new list from now on, never before. With `more` (only the old
   * permission's removal landed), the change is half done: no buys until the same list's second step lands.
   */
  private tokensLanded(d: Data, t: NonNullable<Data["tokensPending"]>) {
    d.tokensPending = null;
    if (this.revokeSent(d)) return this.changeAfterRevoke(d, t.signature, "token");
    if (t.account) {
      d.account = t.account;
      d.tokenChange = null;
      this.write({ ticketId: `note:tokens:${t.signature}`, tradeSeq: 0, action: "STORE", side: "buy", state: "note", at: iso(this.io.now()), mint: USDC_MINT, symbol: null, usd: null, signature: t.signature, why: `Your plan's tokens are now: ${t.buyMints.join(", ")}.` });
    } else if (t.more) {
      d.tokenChange = { buyMints: t.buyMints, removedAt: iso(this.io.now()) };
      this.write({ ticketId: `note:tokens:${t.signature}`, tradeSeq: 0, action: "STORE", side: "buy", state: "note", at: iso(this.io.now()), mint: USDC_MINT, symbol: null, usd: null, signature: t.signature, why: "Step 1 of 2 of your token change landed (the old buy permission is removed). Sign step 2 with the same tokens to put the new one in place; no buys until then, sells go on." });
    }
  }

  /**
   * How soon a revoked desk looks again: hourly (balances only), but every minute while a change of the buy permission
   * sent before the revoke still has no known end. Such a change (a step 2 that creates a permission, say) can land
   * after the revoke; each pass settles it first and then reads the chain, so a permission it left live is reported
   * within minutes and the page asks for Remove the key again. Once it is settled (landed, failed, or not found for 30
   * minutes), back to hourly.
   */
  private revokedPassMs(d: Data): number {
    return d.tokensPending || d.limitsPending || !d.revokedAt ? DESK_PASS_MS : REVOKED_PASS_MS;
  }

  /** A revoke was sent (its end not known yet), landed, or the account is confirmed revoked. */
  private revokeSent(d: Data): boolean {
    return !!(d.revokedAt || d.revokePending || d.revokeAsked);
  }

  /**
   * A buy-permission change that landed after the owner revoked (it was sent before, or its end was learnt after): never
   * recorded, so the desk never names a buy permission again. If it left a permission live, read() reports it and the
   * page asks for Remove the key again.
   */
  private changeAfterRevoke(d: Data, signature: string, what: "token" | "limits") {
    d.tokenChange = null;
    d.limitsChange = null;
    this.write({ ticketId: `note:${what === "token" ? "tokens" : "limits"}:${signature}`, tradeSeq: 0, action: "STORE", side: null, state: "note", at: iso(this.io.now()), mint: USDC_MINT, symbol: null, usd: null, signature, why: `Your ${what} change landed after you removed the key: it isn't used. If it left a permission in place, the page asks you to remove the key again.` });
  }

  /**
   * A revoke the owner sent landed. It is not taken as the account being revoked: it removed what was live when it was
   * BUILT, and a permission may have landed since (another tab, a change whose end wasn't known). From now on nothing is
   * bought, sent or recorded; a change half done can never be finished; and the account is revoked only once a read of
   * the chain shows no permission that counts live (readChain, confirmRevoked).
   */
  private revokeLanded(d: Data) {
    d.revokePending = null;
    // The latest one: a new press after a stuck one looks every minute again for REVOKE_CONFIRM_MS.
    d.revokeAsked = iso(this.io.now());
    d.tokenChange = null;
    d.limitsChange = null;
  }

  /**
   * The one place an account becomes revoked, or stops being: a read of the chain. A read that looked at only part
   * (`complete` false) changes nothing.
   *  - Nothing live, every permission looked at: with a revoke sent from this app and landed (revokeAsked), revoked at
   *    once. Without one (a revoke made elsewhere, or a misleading read), only on a second such read on a later pass,
   *    at least REVOKE_SECOND_READ_MS after the first; passes, sells and backstops go on in between.
   *  - Something live: the pair of empty reads starts over. A revoked account becomes healthy again if reads alone had
   *    called it revoked (no revoke from this app): said in the journal. Otherwise (this app's revoke, or a desk stored
   *    by earlier code, which marked itself revoked only after its own revoke or a read: the safe side) it is "still in
   *    place": nothing bought, Remove the key offered.
   */
  private confirmRevoked(d: Data, p: { live: string[]; complete: boolean }) {
    const now = this.io.now();
    // A revoke sent from here whose end isn't known yet (revokePending) counts as this app's revoke for what a later live
    // read means ("still in place", never "running again"), but takes two reads to confirm: it may yet be reported failed,
    // and then one misleading read would have marked a healthy account. Once Solana says it landed (revokeAsked), one.
    if (p.live.length === 0 && p.complete) {
      if (d.revokedAt) return;
      if (!d.revokeAsked) {
        if (!d.emptySeenAt) {
          d.emptySeenAt = iso(now);
          return;
        }
        if (now - Date.parse(d.emptySeenAt) < REVOKE_SECOND_READ_MS) return;
      }
      d.revokedAt = iso(now);
      d.revokedByRead = !d.revokeAsked && !d.revokePending;
      d.emptySeenAt = null;
      // revokePending stays: its settle still says whether this app's revoke landed (or failed: then reads alone).
      d.tokenChange = null;
      d.limitsChange = null;
    } else if (p.live.length > 0) {
      d.emptySeenAt = null;
      if (!d.revokedAt) return;
      if (d.revokedByRead && !d.revokeAsked && !d.revokePending) {
        this.write({ ticketId: `note:unrevoked:${iso(now)}`, tradeSeq: 0, action: "STORE", side: null, state: "note", at: iso(now), mint: USDC_MINT, symbol: null, usd: null, signature: null, why: "Chief had read this account as revoked, but a later read found its permissions in place, so it is running again as before. No revoke from here took effect." });
      } else d.revokeAsked = iso(now); // found live again: a new window of minute passes, "still in place" first
      d.revokedAt = null;
      d.revokedByRead = null;
    }
  }

  /** A revoke sent from here that a read hasn't confirmed for REVOKE_CONFIRM_MS, with nothing of its own still unknown
   * (its own end, a change sent before it): the desk looks hourly instead of every minute, and says why. */
  private revokeStuck(d: Data): boolean {
    return !!d.revokeAsked && !d.revokedAt && !d.revokePending && !d.tokensPending && !d.limitsPending && this.io.now() - Date.parse(d.revokeAsked) >= REVOKE_CONFIRM_MS;
  }

  /**
   * A limits change landed. With the account the chain gave (the new buy permission's address and limits), the desk
   * stores it and re-clamps the owner's own settings to the new limits: lowering the limits lowers any setting above
   * them; raising them raises nothing (the owner does that in Settings). With `more` (only the old permission's removal
   * landed), the change is half done: no buys until the same numbers' second step lands. The desk's own count of the
   * last 24 hours' buys is the journal's, so it is not reset by the new permission's fresh on-chain day.
   */
  private limitsLanded(d: Data, t: NonNullable<Data["limitsPending"]>) {
    d.limitsPending = null;
    if (this.revokeSent(d)) return this.changeAfterRevoke(d, t.signature, "limits");
    const money = (v: number) => `$${v.toFixed(2)}`;
    const note = (why: string) => this.write({ ticketId: `note:limits:${t.signature}`, tradeSeq: 0, action: "STORE", side: null, state: "note", at: iso(this.io.now()), mint: USDC_MINT, symbol: null, usd: null, signature: t.signature, why });
    if (t.account) {
      const was = d.account;
      d.account = t.account;
      d.limitsChange = null;
      const before = d.settings;
      d.settings = clampSettings(d.settings, { perSwapMaxUsd: t.account.perSwapMaxUsd, usdcDailyCapUsd: t.account.usdcDailyCapUsd });
      const names: [keyof FollowSettings, string][] = [["perTradeUsd", "each buy"], ["minUsd", "the smallest buy"], ["maxOpenUsd", "the most held at once"], ["perDayUsd", "the most bought a day"]];
      const lowered = names.filter(([k]) => before[k] !== d.settings[k]).map(([k, label]) => `${label} ${money(before[k] as number)} to ${money(d.settings[k] as number)}`);
      note(
        `Your account's limits on chain are now ${money(t.account.perSwapMaxUsd)} a swap and ${money(t.account.usdcDailyCapUsd)} a day${was ? ` (they were ${money(was.perSwapMaxUsd)} and ${money(was.usdcDailyCapUsd)})` : ""}. ` +
          (lowered.length ? `Your own settings were lowered to fit: ${lowered.join(", ")}.` : "Your own settings were not changed: raise them in Settings for bigger buys."),
      );
    } else if (t.more) {
      d.limitsChange = { usdcDailyCapUsd: t.usdcDailyCapUsd, perSwapMaxUsd: t.perSwapMaxUsd, removedAt: iso(this.io.now()) };
      note("Step 1 of 2 of your limits change landed (the old buy permission is removed). Sign step 2 with the same numbers to put the new one in place; no buys until then, sells go on.");
    }
  }

  /**
   * "gas_back" (plans): the plan's trading key sends all its SOL above the fee for this one transfer back to the owner's
   * wallet, and only there (the destination is the account's owner, fixed here; no owner signature is needed). Signed
   * by the plan's own key, checked before signing: one System transfer, from the key, to the owner.
   */
  private async gasBack(d: Data): Promise<RouteResult> {
    // Everything before the send is refused as "not sent" (4xx, notSent): never anything the page reads as maybe sent.
    const notSent = (error: string, status = 409): RouteResult => ({ status, body: { error, notSent: true } });
    const key = await this.keys.current();
    if (!key || !d.account) return notSent("this plan has no trading key");
    if (!this.io.solBalance || !this.io.latestBlockhash) return notSent("Solana can't be reached here right now; nothing was sent");
    const balance = await this.io.solBalance(key.address).catch(() => null);
    if (balance === null) return notSent("the trading key's SOL could not be read; nothing was sent, try again");
    const lamports = balance - GAS_BACK_FEE_LAMPORTS;
    if (lamports <= 0n) return notSent("the trading key has no SOL to send back", 400);
    const owner = d.account.owner;
    const hash = await this.io.latestBlockhash().catch(() => null);
    if (!hash) return notSent("Solana didn't give a recent blockhash; nothing was sent, try again");
    const { blockhash, lastValidBlockHeight } = hash;
    const msg = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(address(key.address), m),
      (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash as Blockhash, lastValidBlockHeight }, m),
      (m) => appendTransactionMessageInstructions([transferSolIx({ from: address(key.address), to: address(owner), lamports })], m),
    );
    const wire = getBase64EncodedWireTransaction(compileTransaction(msg));
    const ok = gasBackOnly(wire, key.address, owner);
    if (ok !== true) return notSent(`refused to sign (${ok}); nothing was sent`);
    const signed = await key.sign(wire);
    const out = await this.io.send(signed.wire, signed.signature);
    const dd = this.load();
    await this.readTrader(dd);
    this.save(dd);
    if (out.kind === "refused") return { status: 422, body: { error: `Solana refused it before sending (${out.why})`, notSent: true } };
    if (out.kind === "landed") return { status: 200, body: { ok: out.ok, signature: signed.signature, confirmed: true, lamports: lamports.toString() } };
    return { status: 202, body: { ok: false, signature: signed.signature, confirmed: false, lamports: lamports.toString() } };
  }

  /** The signed copy must be the owner's, fully signed, and exactly what was built. A string says why not. */
  private checkOwnerSigned(builtWire: string, signedWire: string) {
    let tx;
    try {
      tx = inspectSigned(signedWire);
    } catch {
      return "not a transaction";
    }
    if (!tx.signed || !tx.signature) return "the transaction is not signed";
    if (tx.feePayer !== this.owner) return "the transaction is not paid by your wallet";
    const mismatch = matchesBuilt(builtWire, signedWire, {});
    if (mismatch) return `your wallet changed the transaction (${mismatch}), so we didn't send it`;
    return tx;
  }

  // ---------------------------------------------------------------------------------------------- a pass

  /** A plan's trading key and its SOL for fees, read from the chain. Topped up enough, the low-gas notes may come again. */
  private async readTrader(d: Data) {
    const key = await this.keys.current();
    if (!key) return;
    const lamports = (await this.io.solBalance?.(key.address).catch(() => null)) ?? null;
    if (lamports === null) {
      d.trader ??= { address: key.address, lamports: "0", at: iso(this.io.now()) };
      return;
    }
    d.trader = { address: key.address, lamports: lamports.toString(), at: iso(this.io.now()) };
    d.gasNoted ??= {};
    if (lamports >= PLAN_GAS_MIN_BUY_LAMPORTS) d.gasNoted.buy = false;
    if (lamports >= PLAN_GAS_MIN_SELL_LAMPORTS) d.gasNoted.sell = false;
  }

  /** The low-gas note, once until the key is topped up: buys stop; a sale still tries. */
  private gasNote(d: Data, kind: "buy" | "sell") {
    d.gasNoted ??= {};
    if (d.gasNoted[kind]) return;
    d.gasNoted[kind] = true;
    const sol = (Number(big(d.trader?.lamports)) / 1e9).toFixed(4);
    const why =
      kind === "buy"
        ? `Note: your plan's trading key has ${sol} SOL, too little for fees: no buys until you top it up from your wallet (the "gas" control). Sales still try.`
        : `Note: your plan's trading key has ${sol} SOL, maybe too little to pay a sale's fee: sales keep trying, but one may be blocked by gas until you top it up from your wallet (the "gas" control).`;
    this.write({ ticketId: `note:gas:${kind}:${iso(this.io.now())}`, tradeSeq: 0, action: "STORE", side: kind, state: "note", at: iso(this.io.now()), mint: USDC_MINT, symbol: null, usd: null, signature: null, why });
  }

  /** Everything the plan page shows (contract PlanState). `open`: new plan setups are open. */
  planState(open: boolean, problem: string | null = null, full = false): PlanState {
    const s = this.state();
    return {
      open,
      buysStopped: this.buysStopped(),
      accepted: s.accepted,
      status: s.status === "watching" ? "running" : s.status,
      problem: problem ?? s.problem,
      account: s.account,
      settings: s.settings,
      setup: s.setup,
      rules: s.rules,
      positions: s.positions,
      journal: s.journal,
      vaultValue: s.vaultValue,
      vaultBalances: s.vaultBalances,
      buyTokens: (() => {
        // The plan's tokens with the names kept from token checks and reads (symbolOf): the page names a token the plan
        // may buy whether or not it holds it, without any new CoinGecko read.
        const d = this.load();
        const mints = [...new Set([...(d.account?.buyMints ?? []), ...(d.tokenChange?.buyMints ?? [])])];
        return mints.map((mint) => ({ mint, symbol: this.symbolOf(d, mint), name: d.tokenNames?.[mint]?.name ?? null }));
      })(),
      trader: this.load().trader ? { address: this.load().trader!.address, solLamports: this.load().trader!.lamports } : null,
      revokedAt: s.revokedAt ?? null,
      revoked: s.revoked,
      revoking: s.revoking,
      money: s.money ?? null,
      transfers: s.transfers ?? [],
      tokenChange: (() => {
        const d = this.load();
        return this.revokeSent(d) ? null : (d.tokenChange ?? null);
      })(),
      limitsChange: s.limitsChange ?? null,
      pendingChange: s.pendingChange ?? null,
      full,
    };
  }

  /** One pass: settle claims, read the account, read the feed, carry out tickets, run the backstops, value the vault. */
  tick(): Promise<{ next: number | null }> {
    return this.serial(async () => {
      const d = this.load();
      if (d.revokedAt && d.account) {
        // Revoked: nothing can trade. A sale already sent is still settled (journal, held amounts); the vault's
        // balances are refreshed, slowly, for withdrawals.
        await this.recover(d);
        await this.readChain(d);
        await this.learnDecimals(d);
        this.save(d);
        return { next: this.io.now() + this.revokedPassMs(d) };
      }
      await this.recover(d);
      // The desks' Solana allowance: when it is used up, no scheduled reads and no new buys; what protects money
      // (sales, stop-losses and backstops, the reads they need, the owner's controls) never asks.
      const day = iso(this.io.now()).slice(0, 10);
      const heliusOut = this.io.heliusRoom ? !(await this.io.heliusRoom().catch(() => true)) : false;
      this.heliusOutNow = heliusOut;
      if (heliusOut && d.heliusOutDay !== day) {
        d.heliusOutDay = day;
        this.write({ ticketId: `note:helius:${day}`, tradeSeq: 0, action: "STORE", side: null, state: "note", at: iso(this.io.now()), mint: USDC_MINT, symbol: null, usd: null, signature: null, why: `Note: ${HELIUS_OUT_WORDS}` });
      } else if (!heliusOut && d.heliusOutDay) d.heliusOutDay = null;
      // The chain is read when due (counted Helius credits); the site is read every pass (free).
      const chainRead = heliusOut ? d.sells.length > 0 || d.inbox.length > 0 || !d.chain.checkedAt : this.chainDue(d);
      if (chainRead) await this.readChain(d);
      // A plan has no Breakout feed: only the owner's rules act on it.
      if (!this.isPlan) await this.readFeed(d);
      else if (chainRead) await this.readTrader(d);
      // Something to do came in (Breakout's site): read the account first (for a sale whatever the allowance).
      if (!chainRead && (d.sells.length || (d.buys.length && !heliusOut))) await this.readChain(d);
      if (d.revokedAt) {
        // This read found both permissions gone (a revoke made elsewhere, or one sent here never found): from now on
        // only the slow balance reads.
        await this.learnDecimals(d);
        this.save(d);
        return { next: this.io.now() + this.revokedPassMs(d) };
      }
      if (heliusOut) {
        // No new buys today: each is told so at once.
        for (const o of d.buys) {
          this.write(this.row(this.refOf(o.ticket), "buy", "skipped", "the desks' daily Solana allowance is used up: no new buys until 00:00 UTC; sales and stop-losses go on"));
          this.finish(d, o.ticket.id);
        }
        d.buys = [];
      }
      if (d.account && !d.chain.stopped) {
        await this.runSells(d);
        await this.runBuys(d);
        // One price read for the minute: the owner's rules, the backstops and the vault's value share it.
        const prices = await this.readPrices(d);
        if (this.isPlan) await this.runRules(d, prices);
        await this.backstops(d, prices);
      } else if (d.account) {
        // The stop flag freezes both permissions: no buy is tried, and each is told so at once rather than missed later.
        // Sales wait for the flag to come down.
        for (const o of d.buys) {
          this.write(this.row(this.refOf(o.ticket), "buy", "skipped", "the stop flag is raised: no buys"));
          this.finish(d, o.ticket.id);
        }
        d.buys = [];
      }
      this.save(d);
      if (!this.wantsPasses()) return { next: null };
      // A Breakout desk passes every minute (its site read is free; its chain reads follow chainDue); a plan with
      // nothing to watch rarely.
      // A revoke sent and not yet confirmed by a read: every minute until it is (a failed read never confirms it).
      if (d.revokeAsked || d.revokePending) return { next: this.io.now() + (this.revokeStuck(d) ? REVOKED_PASS_MS : DESK_PASS_MS) };
      // A first empty read with no revoke from here: the second one comes on the next pass, a minute later.
      if (d.emptySeenAt) return { next: this.io.now() + DESK_PASS_MS };
      return { next: this.io.now() + (d.chain.stopped ? STOPPED_PASS_MS : !this.isPlan || this.somethingToWatch(d) ? DESK_PASS_MS : IDLE_PASS_MS) };
    });
  }

  private async refreshChain() {
    const d = this.load();
    await this.readChain(d);
    this.save(d);
  }

  /** The account as the chain has it: balances, the stop flag, both permissions. A setup sent but unconfirmed is checked here. */
  private async readChain(d: Data) {
    if (d.setupRun && !d.account && this.chain && d.setupRun.unknownAt) {
      // A step was sent and its end wasn't known: once the chain shows every step, the account is the desk's.
      try {
        await this.readProgress(d.setupRun);
        if (d.setupRun.done.length === SETUP_STEPS) await this.advance(d, d.setupRun);
        else if (this.isPlan && d.setupRun.done.includes(1)) await this.planSeat?.confirm().catch(() => {}); // step 1 found: the seat is the account's
        else if (this.io.now() - Date.parse(d.setupRun.unknownAt ?? d.setupRun.startedAt) > 30 * 60_000) {
          // Never found: the step didn't land (its blockhash has long expired). Its seat goes back.
          d.setupRun.unknownAt = null;
          if (this.isPlan) await this.planSeat?.release().catch(() => {});
        }
      } catch {
        /* the next pass looks again */
      }
    }
    if (!d.account) return;
    if (!this.chain) {
      d.chain = { ...d.chain, ok: false, problems: [NO_CHAIN], checkedAt: iso(this.io.now()) };
      return;
    }
    if (d.revokePending) {
      // A revoke sent with no known end: Solana says whether it landed.
      try {
        const st = await this.io.status(d.revokePending.signature);
        if (st.found && st.ok) this.revokeLanded(d);
        else if (st.found) {
          // Solana says it failed: it was no revoke. If reads had called the account revoked meanwhile, that rests on
          // reads alone (a later live read makes it healthy again).
          if (d.revokedAt && !d.revokeAsked) d.revokedByRead = true;
          d.revokePending = null;
        } else if (this.io.now() - Date.parse(d.revokePending.at) > 30 * 60_000) {
          // Never found: it may have landed. Still this app's revoke, never undone by a later live read.
          d.revokeAsked ??= d.revokePending.at;
          d.revokePending = null;
        }
      } catch {
        /* the next pass asks again */
      }
    }
    if (d.money?.pending.length) await this.settlePending(d);
    if (!d.money) await this.backfillMoney(d);
    if (d.tokensPending) {
      // A token change sent with no known end: Solana says whether it landed.
      try {
        const st = await this.io.status(d.tokensPending.signature);
        if (st.found && st.ok) this.tokensLanded(d, d.tokensPending);
        else if (st.found) d.tokensPending = null;
        else if (this.io.now() - Date.parse(d.tokensPending.at) > 30 * 60_000) d.tokensPending = null;
      } catch {
        /* the next pass asks again */
      }
    }
    if (d.limitsPending) {
      // A limits change sent with no known end: Solana says whether it landed.
      try {
        const st = await this.io.status(d.limitsPending.signature);
        if (st.found && st.ok) this.limitsLanded(d, d.limitsPending);
        else if (st.found) d.limitsPending = null;
        else if (this.io.now() - Date.parse(d.limitsPending.at) > 30 * 60_000) d.limitsPending = null;
      } catch {
        /* the next pass asks again */
      }
    }
    try {
      const r = await this.chain.read(d.account);
      // Half way through a token or limits change the old buy permission is gone by design, and while one is sent with
      // no known end the new one may already be live under an address not recorded yet: neither is a problem to show.
      // (After a revoke nothing is filtered: every live permission is shown.)
      const halfDone = !!(d.tokenChange || d.limitsChange);
      const coming = [d.tokensPending?.account?.buyPolicy, d.limitsPending?.account?.buyPolicy].filter((x): x is string => !!x);
      const changing = !this.revokeSent(d) && (halfDone || !!d.tokensPending || !!d.limitsPending);
      // Only the recorded buy permission's absence, and the coming one's notice: any other buy permission problem (rules
      // or hooks that differ, a spending limit, signers) is always shown.
      const problems = (changing ? r.problems.filter((x) => x !== permissionGone("buy permission") && !coming.some((c) => x.startsWith(OTHER_PERMISSION) && x.includes(c))) : r.problems).sort((x, y) => Number(y.startsWith(OTHER_PERMISSION)) - Number(x.startsWith(OTHER_PERMISSION)));
      // Revoked, or no longer: only from what this read saw (every permission that counts, the two on record included).
      this.confirmRevoked(d, r.permissions);
      d.chain = { ok: problems.length === 0, stopped: r.stopped, problems: problems.slice(0, 5), checkedAt: iso(this.io.now()), balances: r.balancesRaw, live: r.permissions.live.length, complete: r.permissions.complete };
    } catch (e) {
      // A failed read proves nothing about the permissions: what an earlier read saw is dropped, never reused.
      d.chain = { ...d.chain, ok: false, problems: [`the follow account could not be read (${String((e as Error).message).slice(0, 80)})`], checkedAt: iso(this.io.now()), live: undefined, complete: false };
    }
  }

  private async balances(d: Data): Promise<Record<string, string> | null> {
    if (!d.account || !this.chain) return null;
    try {
      const r = await this.chain.read(d.account);
      d.chain.balances = r.balancesRaw;
      return r.balancesRaw;
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------------------------------------- the feed

  private async readFeed(d: Data) {
    const now = this.io.now();
    const events: FollowEvent[] = [...d.inbox];
    d.inbox = [];
    try {
      const body = await this.io.fetchSite();
      const { trades, updatedAt } = parseSiteTrades(body);
      const diff = diffSite(d.site, trades, iso(now), updatedAt);
      d.site = diff.memory;
      d.breakout = trades.slice(0, BREAKOUT_ROWS);
      d.feed.lastCheckedAt = iso(now);
      if (updatedAt && updatedAt !== d.feed.siteUpdatedAt) {
        d.feed.siteUpdatedAt = updatedAt;
        if (!d.feed.lastEventAt || Date.parse(updatedAt) > Date.parse(d.feed.lastEventAt)) d.feed.lastEventAt = updatedAt;
      }
      events.push(...diff.events);
    } catch {
      /* the site could not be read: the push and the backstops still run */
    }
    if (!d.account) return; // events before an account exists are seen (so never acted on later) but make no tickets
    const { tickets, memory } = ticketsFor(d.tickets, events);
    d.tickets = memory;
    for (const t of tickets) this.take(d, t);
  }

  /** A ticket's first step: stored at once (STORE, PAUSE, RESUME), or queued as a buy or a sell. */
  private take(d: Data, t: FollowTicket) {
    if (d.done.includes(t.id)) return;
    const e = t.event;
    const ref = { id: t.id, action: t.action, tradeSeq: e.tradeSeq, mint: e.mint, symbol: e.symbol };
    const pos = d.positions.find((p) => p.tradeSeq === e.tradeSeq && p.status !== "closed");
    switch (t.action) {
      case "STORE":
        if (pos && e.plan) pos.plan = e.plan;
        this.finish(d, t.id);
        return;
      case "PAUSE":
      case "RESUME":
        d.traderPaused = t.action === "PAUSE";
        this.write(this.row(ref, null, "note", t.action === "PAUSE" ? "Breakout's desk paused: no new buys; sells and backstops go on" : "Breakout's desk resumed"));
        this.finish(d, t.id);
        return;
      case "BUY":
      case "BUY_MORE":
        d.buys.push({ ticket: t, firstTryAt: null, tries: 0 });
        return;
      case "SELL_ALL":
      case "SELL_PART": {
        if (t.continues || (t.action === "SELL_PART" && pos?.status === "exiting")) {
          // Part of an exit already started: that SELL ALL sells everything. Only if nothing is selling and something
          // is still held does this one take over.
          if (!pos || d.sells.some((o) => o.tradeSeq === e.tradeSeq)) {
            this.finish(d, t.id);
            return;
          }
        }
        if (!pos) {
          this.write(this.row(ref, "sell", "skipped", "nothing held: this account did not buy this trade (or already sold it)"));
          this.finish(d, t.id);
          // An exit that starts before a buy lands means the buy, if it still waits, is missed.
          return;
        }
        const all = t.action === "SELL_ALL";
        if (!all && !(e.sharePct && e.sharePct > 0)) {
          this.write(this.row(ref, "sell", "skipped", "a part sale with no share given"));
          this.finish(d, t.id);
          return;
        }
        this.openSell(d, { id: t.id, action: t.action, tradeSeq: e.tradeSeq, mint: pos.mint, symbol: pos.symbol, all, amountRaw: all ? null : ((big(pos.heldRaw) * BigInt(Math.round(e.sharePct! * 100))) / 10_000n).toString(), why: all ? `Breakout's exit (${e.exitReason ?? e.kind})` : `Breakout sold ${e.sharePct}% at a check-in` });
        return;
      }
    }
  }

  private openSell(d: Data, o: Pick<SellOrder, "id" | "action" | "tradeSeq" | "mint" | "symbol" | "all" | "amountRaw" | "why">) {
    const pos = d.positions.find((p) => p.tradeSeq === o.tradeSeq && p.status !== "closed");
    if (!pos) return;
    if (o.all) {
      // One exit per position: a SELL ALL replaces any part sale still trying.
      d.sells = d.sells.filter((x) => x.tradeSeq !== o.tradeSeq || x.all);
      if (d.sells.some((x) => x.tradeSeq === o.tradeSeq)) return;
      pos.status = "exiting";
    } else if (d.sells.some((x) => x.tradeSeq === o.tradeSeq)) {
      return; // a sale for this position is already under way
    }
    const l = firstSellTry(pos.cls);
    d.sells.push({ ...o, startedAt: iso(this.io.now()), tries: 0, holds: 0, ladder: { ...l, quotedOut: null }, urgentNoted: false, avoid: [] });
  }

  // ---------------------------------------------------------------------------------------------- the journal after a restart

  /** Every claim whose end isn't known is looked up on Solana: landed, failed, or (blockhash expired) never landed. */
  private async recover(d: Data) {
    // Deposits and withdrawals are the owner's, not trades: settled by settlePending, never here.
    for (const e of this.journal().filter((x) => x.signature && !x.transfer && ["claimed", "sent", "unknown"].includes(x.state))) {
      let st;
      try {
        st = await this.io.status(e.signature!);
      } catch {
        continue;
      }
      if (st.found) {
        if (st.ok) await this.landed(d, { ...e, state: "landed" });
        else this.write({ ...e, state: "failed", why: "it failed on Solana" });
        continue;
      }
      const valid = e.blockhash ? await this.io.blockhashValid(e.blockhash).catch(() => null) : null;
      if (valid === false || (!e.blockhash && this.io.now() - Date.parse(e.at) > 10 * 60_000)) this.write({ ...e, state: "failed", why: "it never landed (its blockhash expired); nothing was resent" });
    }
    // Landed rows whose effect wasn't recorded yet (a restart between landing and reading the balances).
    for (const e of this.journal().filter((x) => x.state === "landed" && x.signature && !x.applied && !x.transfer)) await this.landed(d, e);
  }

  /** Records what a landed swap did to the account, from the balances on chain. */
  private async landed(d: Data, e: Entry) {
    const bal = await this.balances(d);
    if (!bal) {
      this.write({ ...e, state: "landed", applied: false });
      return;
    }
    const tokenDelta = big(bal[e.mint]) - big(e.preTokenRaw);
    const usdcDelta = big(bal[USDC_MINT]) - big(e.preUsdcRaw);
    if (e.side === "buy") {
      const got = tokenDelta > 0n ? tokenDelta : 0n;
      const spentUsd = usdcDelta < 0n ? Number(-usdcDelta) / 1e6 : (e.usd ?? 0);
      let pos = d.positions.find((p) => p.tradeSeq === e.tradeSeq && p.status !== "closed");
      if (!pos) {
        const b = e.buy!;
        pos = { tradeSeq: e.tradeSeq, mint: e.mint, symbol: e.symbol, decimals: b.decimals, heldRaw: "0", costUsd: 0, openedAt: e.at, traderEntryUsd: b.traderEntryUsd, plan: b.plan, status: "open", realizedUsd: null, signatures: [], tokenProgram: b.tokenProgram, cls: b.cls, boughtRaw: "0", underStopChecks: 0 };
        d.positions.unshift(pos);
      }
      pos.heldRaw = (big(pos.heldRaw) + got).toString();
      pos.boughtRaw = (big(pos.boughtRaw) + got).toString();
      pos.costUsd = Math.round((pos.costUsd + spentUsd) * 1e6) / 1e6;
      if (!pos.signatures.includes(e.signature!)) pos.signatures.push(e.signature!);
      this.write({ ...e, state: "landed", applied: true, usd: Math.round(spentUsd * 100) / 100, why: null });
      this.finish(d, e.ticketId);
      d.buys = d.buys.filter((b) => b.ticket.id !== e.ticketId);
      return;
    }
    const pos = d.positions.find((p) => p.tradeSeq === e.tradeSeq && p.status !== "closed");
    const sold = tokenDelta < 0n ? -tokenDelta : 0n;
    const back = usdcDelta > 0n ? Number(usdcDelta) / 1e6 : 0;
    this.write({ ...e, state: "landed", applied: true, usd: Math.round(back * 100) / 100, why: null });
    const order = d.sells.find((o) => o.id === e.order);
    if (pos) {
      const left = big(pos.heldRaw) - sold;
      pos.heldRaw = (left > 0n ? left : 0n).toString();
      pos.realizedUsd = Math.round(((pos.realizedUsd ?? 0) + back) * 1e6) / 1e6;
      if (!pos.signatures.includes(e.signature!)) pos.signatures.push(e.signature!);
      const onChain = big(bal[pos.mint]);
      if (order?.all || isCrumbs(onChain, big(pos.boughtRaw))) {
        pos.status = "closed";
        pos.heldRaw = "0";
      }
    }
    if (order) {
      d.sells = d.sells.filter((o) => o.id !== order.id);
      this.finish(d, order.id);
    }
  }

  // ---------------------------------------------------------------------------------------------- buys

  private async runBuys(d: Data) {
    for (const o of [...d.buys]) {
      if (!d.buys.includes(o)) continue;
      try {
        // A try refused by Solana before sending gets its one more try at once.
        let r = await this.buy(d, o);
        if (r === "retry") r = await this.buy(d, o);
        if (r === "done") d.buys = d.buys.filter((b) => b !== o);
      } catch (err) {
        const ref = this.refOf(o.ticket);
        if (err instanceof Refused) {
          this.write(this.row(ref, "buy", err.state, err.why));
          d.buys = d.buys.filter((b) => b !== o);
          this.finish(d, o.ticket.id);
        } else {
          // An outside service failed or didn't answer in time (every call has a limit): the buy stays queued and is
          // tried again on the next pass, until its 5 minutes run out. Each try first looks for a claim of its own in
          // flight, so nothing is ever bought twice.
          if (!o.noted) this.write(this.row(ref, "buy", "note", `an outside service failed (${String((err as Error).message).slice(0, 100)}); trying again on the next pass`));
          o.noted = true;
        }
      }
      this.save(d);
    }
  }

  private refOf(t: FollowTicket) {
    return { id: t.id, action: t.action, tradeSeq: t.event.tradeSeq, mint: t.event.mint, symbol: t.event.symbol };
  }

  /** One buy try (or none, with the reason). "done" when the ticket has its outcome; "again" to try next pass. */
  private async buy(d: Data, o: BuyOrder): Promise<"done" | "again" | "retry"> {
    const t = o.ticket;
    const e = t.event;
    const account = d.account!;
    const now = this.io.now();
    // A claim of this ticket still in flight: never a second buy until it is settled.
    const j = this.journal();
    if (j.some((x) => x.ticketId === t.id && x.side === "buy" && ["claimed", "sent", "unknown"].includes(x.state))) return "again";
    if (j.some((x) => x.ticketId === t.id && x.side === "buy" && x.state === "landed")) return "done";
    const failedTries = j.filter((x) => x.ticketId === t.id && x.side === "buy" && x.signature && x.state === "failed").length;
    o.tries = Math.max(o.tries, failedTries);
    // Why not to go on, looked at before every try.
    if (d.tickets.trades[String(e.tradeSeq)]?.exitTicket) throw new Refused("missed", "Breakout's exit had already started");
    if (d.accepted?.version !== this.acceptVersion) throw new Refused("skipped", this.isPlan ? "the plan's warning has new wording to accept: no new buys until you accept it; sells go on" : "the Danger Zone's warning has new wording to accept: no new buys until you accept it; sells and backstops go on");
    if (d.settings.paused) throw new Refused("skipped", this.isPlan ? "you paused the plan: no rule buys; rules that sell keep running" : "you paused following: no new buys; sells and backstops go on");
    if (this.isPlan && this.buysStopped()) throw new Refused("skipped", PLAN_BUYS_STOPPED_WHY);
    if (d.traderPaused && !o.rule) throw new Refused("skipped", "Breakout's desk is paused: no new buys");
    if (this.heliusOutNow) throw new Refused("skipped", "the desks' daily Solana allowance is used up: no new buys until 00:00 UTC; sales and stop-losses go on");
    if (!this.isPlan && !o.rule && !this.following()) throw new Refused("skipped", "this wallet is no longer on the Danger Zone list: no new copies; sells and backstops go on");
    // A limits change replaces the buy permission: between its two steps there is none, and while one is sent its end
    // decides which permission a buy goes through. No buys until it is settled.
    if (d.revokePending || d.revokeAsked) throw new Refused("skipped", "you are removing the key: no buys; sells go on until it is done");
    if (d.limitsChange || d.limitsPending) throw new Refused("skipped", this.isPlan ? "the plan's limits are being changed: no buys until the new buy permission is in place; sells go on" : "your account's limits are being changed: no buys until the new buy permission is in place; sells and backstops go on");
    if (this.isPlan) {
      if (d.tokenChange || d.tokensPending) throw new Refused("skipped", "the plan's token list is being changed: no buys until the change is in place; sells go on");
      if (!(d.account?.buyMints ?? []).includes(e.mint)) throw new Refused("refused", "this plan can only buy the tokens it lists");
      await this.readTrader(d); // the trading key's SOL, read fresh before a buy (passes read it only with the chain)
      const lamports = big(d.trader?.lamports);
      if (lamports < PLAN_GAS_MIN_BUY_LAMPORTS) {
        this.gasNote(d, "buy");
        throw new Refused("skipped", "the plan's trading key has too little SOL for fees: no buys until you top it up");
      }
    }
    if (now - Date.parse(e.at) > BUY_MAX_AGE_MS) throw new Refused("missed", `over 5 minutes old (${Math.round((now - Date.parse(e.at)) / 1000)} s); never chased`);
    if (o.tries >= BUY_TRIES || (o.firstTryAt && now - Date.parse(o.firstTryAt) > BUY_MAX_AGE_MS)) throw new Refused("missed", "did not land, and one more try inside 5 minutes did not land either; never chased");
    const held = d.positions.find((p) => p.tradeSeq === e.tradeSeq && p.status !== "closed");
    if (t.action === "BUY_MORE" && !held) throw new Refused("skipped", "nothing held for this trade, so nothing to add to");
    if (held && held.status === "exiting") throw new Refused("missed", "this position is being sold");

    // Token rules, from Solana and CoinGecko. A Breakout copy trusts Breakout's pick (no market tests; missing market
    // facts never refuse it) and keeps the mint's own rules; a plan's rule buy keeps the full token rules.
    const chainFacts = await this.io.mintAccount(e.mint);
    const market = await this.io.marketFacts(e.mint);
    if (market.budgetOut) throw new Refused("skipped", "the day's CoinGecko budget is used up, so the token can't be checked");
    const verdict = this.isPlan ? judgeToken(e.mint, chainFacts, market.facts, now, { plan: true }) : judgeBreakout(e.mint, chainFacts, market.facts, now);
    if (!verdict.ok) throw new Refused("refused", `token rules: ${verdict.refusals.join("; ")}`);
    const decimals = chainFacts!.decimals;
    const tokenProgram = chainFacts!.program;

    // Size and caps.
    const journalNow = this.journal();
    const inFlight = journalNow.filter((x) => x.side === "buy" && ["claimed", "sent", "unknown"].includes(x.state)).reduce((n, x) => n + Math.round((x.usd ?? 0) * 100), 0);
    const openCents = d.positions.filter((p) => p.status !== "closed").reduce((n, p) => n + Math.round(p.costUsd * 100 * (big(p.boughtRaw) > 0n ? Number(big(p.heldRaw)) / Number(big(p.boughtRaw)) : 1)), 0) + inFlight;
    const dayBuys = journalNow.filter((x) => x.side === "buy" && x.signature && x.state !== "failed" && now - Date.parse(x.at) < 24 * 3600_000).map((x) => ({ atMs: Date.parse(x.at), cents: Math.round((x.usd ?? 0) * 100) }));
    const dayCents = dayBuys.reduce((n, x) => n + x.cents, 0);
    // A rule's buy is its own amount, within the same limits (each rule buy is a new position, so nothing is held yet).
    const size = o.rule
      ? sizeBuy({ ...d.settings, perTradeUsd: Math.min(o.rule.usd, d.settings.perTradeUsd), sharePct: null }, null, { openCents, dayCents, heldCents: 0, dayBuys, now }, { perSwapMaxUsd: account.perSwapMaxUsd, usdcDailyCapUsd: account.usdcDailyCapUsd })
      : sizeBuy(d.settings, e.traderPaidUsd, { openCents, dayCents, heldCents: held ? Math.round(held.costUsd * 100) : 0, dayBuys, now }, { perSwapMaxUsd: account.perSwapMaxUsd, usdcDailyCapUsd: account.usdcDailyCapUsd });
    if (size.skip) throw new Refused("skipped", size.reason);

    o.tries += 1;
    o.firstTryAt ??= iso(now);
    this.save(d);

    // The buy's route, checked; the price rule; the sell probe and the depth test.
    const vaultUsdc = await vaultAccount(account.vault, USDC_MINT, "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
    const vaultToken = await vaultAccount(account.vault, e.mint, tokenProgram);
    // A Breakout copy's buy: at most 1% slippage (sales keep their own ladder, untouched).
    const buySlip = this.isPlan ? buySlippageBps(verdict.cls) : BREAKOUT_BUY_SLIPPAGE_BPS;
    const plan = held?.plan ?? e.plan;
    const memo = memoFor(t);
    let buyR!: JupBuild;
    let tx!: { wire: string; signature: string };
    // Routes of at most 14 accounts first; if the on-chain part says the swap or the probe is too large, once more at 10.
    for (const maxAccounts of [JUPITER_BUILD_HINTS.maxAccounts, JUPITER_RETRY_MAX_ACCOUNTS]) {
      try {
        try {
          buyR = await this.io.jupiter({ inputMint: USDC_MINT, outputMint: e.mint, amount: size.usdcRaw.toString(), taker: account.vault, slippageBps: buySlip, ...jupiterHints(maxAccounts) });
        } catch (err) {
          throw new Refused("refused", `Jupiter found no buy route (${String((err as Error).message).slice(0, 80)})`);
        }
        const buyCheck = checkFollowSwap(buyR, { side: "buy", vault: account.vault, inputMint: USDC_MINT, outputMint: e.mint, amountRaw: size.usdcRaw, slippageCapBps: buySlip, inputAccount: vaultUsdc, outputAccount: vaultToken, prices: market.priceUsd ? { inputUsd: 1, outputUsd: market.priceUsd, inputDecimals: 6, outputDecimals: decimals } : undefined });
        if (buyCheck.length) throw new Refused("refused", `the buy route failed our checks: ${buyCheck.join(" ")}`);
        // The price vs Breakout's fill: 1.5% for every Breakout copy (the old deep limit, now that there are no tiers).
        const price = priceCheck({ usdcRaw: size.usdcRaw, outRaw: big(buyR.outAmount), decimals, traderPrice: e.priceUsd, stop: plan?.stopUsd ?? null, cls: this.isPlan ? verdict.cls : "deep", ...(o.rule ? { against: "the market price (CoinGecko)" } : {}) });
        if (!price.ok) throw new Refused("refused", `price rule: ${price.fails.join("; ")}`);
        await this.probe(account, e.mint, buyR, verdict.cls, size.usdcRaw, vaultToken, vaultUsdc, memo, maxAccounts, this.isPlan ? DEPTH_LIMIT_PCT(verdict.cls) : BREAKOUT_DEPTH_LIMIT_PCT);
        // Build through the buy permission, size the compute, check what the on-chain part built, sign.
        tx = await this.buildSigned(account, "buy", buyR, memo, BUY_PRIORITY_LAMPORTS);
        break;
      } catch (err) {
        if (err instanceof TooLarge && maxAccounts !== JUPITER_RETRY_MAX_ACCOUNTS) continue;
        if (err instanceof TooLarge) throw new Refused("refused", `the swap does not fit one transaction, even with Jupiter's routes of at most ${JUPITER_RETRY_MAX_ACCOUNTS} accounts (${err.message.slice(0, 80)})`);
        if (err instanceof SimFail) throw new Refused("refused", `the buy would fail right now (Solana's simulation: ${err.message.slice(0, 100)})`);
        throw err;
      }
    }
    const bal = (await this.balances(d)) ?? {};
    const claim: Entry = {
      ...this.row(this.refOf(t), "buy", "claimed", null, size.cents / 100),
      signature: tx.signature,
      blockhash: blockhashOf(tx.wire),
      preTokenRaw: bal[e.mint] ?? "0",
      preUsdcRaw: bal[USDC_MINT] ?? "0",
      amountRaw: size.usdcRaw.toString(),
      buy: { decimals, tokenProgram, cls: verdict.cls, traderEntryUsd: e.priceUsd, plan: e.plan },
    };
    this.write(claim);
    const out = await this.io.send(tx.wire, tx.signature);
    if (out.kind === "refused") {
      this.write({ ...claim, state: "failed", why: `Solana refused it before sending (${out.why}); nothing left the account` });
      return "retry";
    }
    if (out.kind === "landed") {
      if (!out.ok) {
        this.write({ ...claim, state: "failed", why: "the buy failed on Solana" });
        this.finish(d, t.id);
        return "done";
      }
      await this.landed(d, { ...claim, state: "landed" });
      return "done";
    }
    this.write({ ...claim, state: out.kind === "sent" ? "sent" : "unknown", why: out.kind === "unknown" ? "sent, but Solana's answer was lost: looked up on the next pass" : null });
    return "again";
  }

  /** The sell probe: a simulated buy then sale of the buy's minimum, through both permissions. No working sell, no buy. */
  private async probe(account: FollowAccount, mint: string, buyR: JupBuild, cls: TokenClass, usdcRaw: bigint, vaultToken: string, vaultUsdc: string, memo: string, maxAccounts: number, depthLimitPct: number) {
    const sellSlip = sellStartBps(cls);
    let sellR: JupBuild;
    try {
      sellR = await this.io.jupiter({ inputMint: mint, outputMint: USDC_MINT, amount: buyR.otherAmountThreshold, taker: account.vault, slippageBps: sellSlip, ...jupiterHints(maxAccounts) });
    } catch (err) {
      throw new Refused("refused", `sell probe failed: Jupiter found no sell route (${String((err as Error).message).slice(0, 80)})`);
    }
    const sellCheck = checkFollowSwap(sellR, { side: "sell", vault: account.vault, inputMint: mint, outputMint: USDC_MINT, amountRaw: big(buyR.otherAmountThreshold), slippageCapBps: sellSlip, inputAccount: vaultToken, outputAccount: vaultUsdc });
    if (sellCheck.length) throw new Refused("refused", `sell probe failed: the sell route failed our checks: ${sellCheck.join(" ")}`);
    // A plan: the sale of the buy's minimum against what the buy spends (as before). A Breakout copy: the round trip on
    // Jupiter's quotes (the test sale scaled back up to the quoted buy), so the buy's own slippage room isn't counted
    // as a loss.
    const threshold = big(buyR.otherAmountThreshold);
    const backUsdc = this.isPlan || threshold <= 0n ? Number(big(sellR.outAmount)) : (Number(big(sellR.outAmount)) * Number(big(buyR.outAmount))) / Number(threshold);
    const lossPct = ((Number(usdcRaw) - backUsdc) / Number(usdcRaw)) * 100;
    if (lossPct > depthLimitPct) throw new Refused("refused", `depth test: buying and selling back at our size would lose ${lossPct.toFixed(2)}%, more than the ${depthLimitPct}% allowed`);
    let probeTx: string;
    try {
      probeTx = (await this.chain!.policyProbe({ account, buy: buyR, sell: sellR, memo, computeUnits: SIM_UNITS })).transaction;
    } catch (err) {
      if (isTooLarge(err)) throw new TooLarge(`the sell probe: ${(err as Error).message}`);
      throw new Refused("refused", `sell probe failed: it could not be built (${String((err as Error).message).slice(0, 80)})`);
    }
    const sim = await this.io.simulate(probeTx);
    if (!sim.ok) throw new Refused("refused", `sell probe failed: selling it back through the sell permission would fail (${sim.why ?? "simulation refused"})`);
  }

  /** Builds through the permission, simulates for the compute, rebuilds with the fee, checks it, and signs with the Chief key. */
  private async buildSigned(account: FollowAccount, side: "buy" | "sell", swap: JupBuild, memo: string, priorityLamports: number) {
    const draft = await this.chain!.policySwap({ account, side, swap, memo, computeUnits: SIM_UNITS, microLamports: 0 }).catch(tooLarge);
    const key = await this.signer();
    const draftCheck = checkChainTx(draft.transaction, key.address, memo);
    if (draftCheck.length) throw new Refused("refused", `the on-chain part's transaction failed our checks: ${draftCheck.join(" ")}`);
    const sim = await this.io.simulate(draft.transaction);
    if (!sim.ok) throw new SimFail(sim.why ?? "simulation refused");
    const units = Math.min(SIM_UNITS, Math.ceil((sim.unitsConsumed ?? 200_000) * 1.2) + 20_000);
    const built = await this.chain!.policySwap({ account, side, swap, memo, computeUnits: units, microLamports: microLamportsFor(priorityLamports, units) }).catch(tooLarge);
    const check = checkChainTx(built.transaction, key.address, memo);
    if (check.length) throw new Refused("refused", `the on-chain part's transaction failed our checks: ${check.join(" ")}`);
    return key.sign(built.transaction);
  }

  // ---------------------------------------------------------------------------------------------- sells

  private async runSells(d: Data) {
    for (const o of [...d.sells]) {
      if (!d.sells.includes(o)) continue;
      for (let n = 0; n < SELL_TRIES_PER_PASS && d.sells.includes(o); n++) {
        let r: "done" | "again" | "wait";
        try {
          r = await this.sellTry(d, o);
        } catch (err) {
          // An error while building, asking or sending is another try, never the end of a sell (the try was counted
          // when it started). Each kind of trouble is noted once per sale.
          const kind = err instanceof TooLarge ? "too-large" : err instanceof SimFail ? "simulation" : "error";
          const why = err instanceof TooLarge ? `the sale did not fit one transaction; asking Jupiter for routes of at most ${JUPITER_RETRY_MAX_ACCOUNTS} accounts` : err instanceof SimFail ? `the sale would fail right now (${err.message.slice(0, 100)}); a fresh route next try` : `an error while selling (${String((err as Error).message).slice(0, 100)}); trying again`;
          if (!(o.noted ?? []).includes(kind)) {
            o.noted = [...(o.noted ?? []), kind];
            this.write({ ...this.row(this.sellRef(o), "sell", "note", why) });
          }
          r = "again";
        }
        this.save(d);
        if (r !== "again") break;
      }
    }
  }

  private sellRef(o: SellOrder) {
    return { id: o.id, action: o.action, tradeSeq: o.tradeSeq, mint: o.mint, symbol: o.symbol };
  }

  private async sellTry(d: Data, o: SellOrder): Promise<"done" | "again" | "wait"> {
    const account = d.account!;
    const now = this.io.now();
    const j = this.journal();
    if (j.some((x) => x.order === o.id && ["claimed", "sent", "unknown"].includes(x.state) && x.signature)) return "wait"; // never two sells in flight
    const pos = d.positions.find((p) => p.tradeSeq === o.tradeSeq && p.status !== "closed");
    if (!pos) {
      d.sells = d.sells.filter((x) => x !== o);
      this.finish(d, o.id);
      return "done";
    }
    if (!o.urgentNoted && now - Date.parse(o.startedAt) > SELL_URGENT_MS) {
      o.urgentNoted = true;
      this.write(this.row(this.sellRef(o), "sell", "note", `URGENT: this sale has not landed in ${Math.round((now - Date.parse(o.startedAt)) / 60_000)} minutes; still trying`));
    }
    if (this.isPlan) await this.readTrader(d); // the trading key's SOL, fresh before a sale
    if (this.isPlan && big(d.trader?.lamports) < PLAN_GAS_MIN_SELL_LAMPORTS) this.gasNote(d, "sell");
    const bal = await this.balances(d);
    if (!bal) throw new Error("the account's balances could not be read");
    const onChain = big(bal[pos.mint]);
    let amount = o.all ? big(pos.heldRaw) : big(o.amountRaw);
    if (amount > onChain) amount = onChain;
    if (amount <= 0n || isCrumbs(onChain, big(pos.boughtRaw))) {
      pos.status = "closed";
      pos.heldRaw = "0";
      this.write(this.row(this.sellRef(o), "sell", "skipped", "nothing left to sell"));
      d.sells = d.sells.filter((x) => x !== o);
      this.finish(d, o.id);
      return "done";
    }
    o.tries += 1;
    const vaultUsdc = await vaultAccount(account.vault, USDC_MINT, "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
    const vaultToken = await vaultAccount(account.vault, pos.mint, pos.tokenProgram);
    const slip = Math.min(o.ladder.slippageBps, SELL_CEILING_BPS);
    const r = await this.io.jupiter({ inputMint: pos.mint, outputMint: USDC_MINT, amount: amount.toString(), taker: account.vault, slippageBps: slip, ...jupiterHints(o.maxAccounts, o.avoid) });
    const problems = checkFollowSwap(r, { side: "sell", vault: account.vault, inputMint: pos.mint, outputMint: USDC_MINT, amountRaw: amount, slippageCapBps: slip, inputAccount: vaultToken, outputAccount: vaultUsdc });
    if (problems.length) {
      o.avoid = [...new Set([...o.avoid, ...r.routeLabels])].slice(-6);
      return "again";
    }
    // A strange price: held (not signed) for at most two tries, with a note; then sold anyway.
    const odd = strangeSell({ quotedOutRaw: big(r.outAmount), amountRaw: amount, costUsd: pos.costUsd, heldRaw: big(pos.boughtRaw), stopUsd: pos.plan?.stopUsd ?? null, decimals: pos.decimals });
    if (odd.strange && o.holds < STRANGE_SELL_HOLDS) {
      o.holds += 1;
      o.avoid = [];
      if (o.holds === 1) this.write(this.row(this.sellRef(o), "sell", "note", `held: the quote is ${Math.round(odd.underOursPct!)}% under our buy price and the stop; held for at most two tries, then sold anyway`));
      return "again";
    }
    let tx;
    try {
      tx = await this.buildSigned(account, "sell", r, memoFor({ id: o.id, event: { tradeSeq: o.tradeSeq } as FollowEvent }), o.ladder.priorityLamports);
    } catch (err) {
      if (err instanceof SimFail) o.avoid = [...new Set([...o.avoid, ...r.routeLabels])].slice(-6);
      if (err instanceof TooLarge) o.maxAccounts = JUPITER_RETRY_MAX_ACCOUNTS;
      throw err;
    }
    const claim: Entry = {
      ...this.row(this.sellRef(o), "sell", "claimed", null, null),
      signature: tx.signature,
      blockhash: blockhashOf(tx.wire),
      preTokenRaw: bal[pos.mint] ?? "0",
      preUsdcRaw: bal[USDC_MINT] ?? "0",
      amountRaw: amount.toString(),
      order: o.id,
      why: o.why,
    };
    this.write(claim);
    const out = await this.io.send(tx.wire, tx.signature);
    const next = nextSellTry({ ...o.ladder, quotedOut: o.ladder.quotedOut === null ? null : big(o.ladder.quotedOut) }, big(r.outAmount));
    o.ladder = { ...next, quotedOut: next.quotedOut === null ? null : next.quotedOut.toString() };
    if (out.kind === "landed" && out.ok) {
      await this.landed(d, { ...claim, state: "landed" });
      return "done";
    }
    if (out.kind === "landed") this.write({ ...claim, state: "failed", why: "the sale failed on Solana; trying again with a fresh route" });
    else if (out.kind === "refused") this.write({ ...claim, state: "failed", why: `Solana refused it before sending (${out.why}); trying again` });
    else {
      this.write({ ...claim, state: out.kind === "sent" ? "sent" : "unknown", why: "sent, not confirmed yet: looked up before any other try" });
      return "wait";
    }
    return "again";
  }

  // ---------------------------------------------------------------------------------------------- backstops

  /**
   * The owner's rules, checked once a minute after Breakout's tickets: each rule is evaluated on what the account holds
   * (ownerRules.ts evaluateRule), and what fires goes through the same sell and buy paths as everything else, journaled
   * with source "rule" before anything is sent. A price-based sale also needs Jupiter's quote within the usual 10% of
   * CoinGecko's price, so one odd price can't set it off; otherwise the rule waits.
   */
  private async runRules(d: Data, prices: Record<string, number>) {
    const rules = (d.rules ?? []).filter((r) => r.active);
    if (!rules.length) return;
    const now = this.io.now();
    const bal = d.chain.balances;
    const known = d.known ?? {};
    const open = d.positions.filter((p) => p.status !== "closed");
    let accountValue: number | null = Number(big(bal[USDC_MINT])) / 1e6;
    const holdings: RuleHolding[] = [];
    for (const [mint, raw] of Object.entries(bal)) {
      if (mint === USDC_MINT || big(raw) <= 0n) continue;
      const mine = open.filter((p) => p.mint === mint);
      // What a closed copy left behind (crumbs) is not a holding: the rule counts it as sold out.
      if (!mine.length && d.positions.some((p) => p.mint === mint)) continue;
      const decimals = mine[0]?.decimals ?? known[mint]?.decimals;
      const price = prices[mint];
      // A bought token is the desk's own amount (its positions' held, never more than the vault has): anything sent in
      // from outside (an airdrop, a top-up) is left out, so it can't hide the cost and stop a cost rule from firing.
      const heldByPositions = mine.reduce((n, p) => n + big(p.heldRaw), 0n);
      const amount = mine.length ? (heldByPositions < big(raw) ? heldByPositions : big(raw)) : big(raw);
      const valueUsd = price !== undefined && decimals !== undefined ? (Number(amount) / 10 ** decimals) * price : null;
      // A never-bought token with no price is left out of the account's value (so max_share keeps working); a bought
      // one with no price leaves the value unknown.
      if (valueUsd === null) {
        if (mine.length) accountValue = null;
      } else if (accountValue !== null) accountValue += valueUsd;
      // What the account's own buys cost, for what they still hold.
      const cost = mine.length ? mine.reduce((n, p) => n + p.costUsd * (big(p.boughtRaw) > 0n ? Number(big(p.heldRaw)) / Number(big(p.boughtRaw)) : 1), 0) * (heldByPositions > 0n && amount < heldByPositions ? Number(amount) / Number(heldByPositions) : 1) : null;
      holdings.push({ mint, symbol: mine[0]?.symbol ?? known[mint]?.symbol ?? null, valueUsd, priceUsd: price ?? null, costUsd: cost, bought: mine.length > 0 });
    }
    d.ruleMem ??= {};
    for (const rule of rules) {
      const fresh = this.freshPrices;
      const r = evaluateRule(rule, d.ruleMem[rule.id] ?? freshMemory(), { holdings, accountValueUsd: accountValue, prices, now, ...(fresh ? { fresh: (m: string) => fresh.has(m) } : {}) });
      d.ruleMem[rule.id] = r.mem;
      for (const n of r.notes) this.write(this.row({ id: `rule:${rule.id}:note:${n.key}`, action: "STORE", tradeSeq: 0, mint: n.mint, symbol: holdings.find((h) => h.mint === n.mint)?.symbol ?? null }, null, "note", n.why));
      let fired = false;
      for (const f of r.firings) {
        const n = rule.firedCount + 1;
        if (f.kind === "buy") {
          const seq = (d.ruleSeq ?? 0) - 1;
          d.ruleSeq = seq;
          const event: FollowEvent = { v: 1, id: `rule:${rule.id}:${n}`, source: "site", ledgerSeq: null, trader: "breakout", tradeSeq: seq, kind: "opened", at: iso(now), mint: f.mint, symbol: f.symbol, priceUsd: f.priceUsd, traderPaidUsd: null, sharePct: null, plan: null, exitReason: null };
          d.buys.push({ ticket: { id: `rule:${rule.id}:${n}:buy`, action: "BUY", event, continues: null }, firstTryAt: null, tries: 0, rule: { id: rule.id, usd: (rule.action as { usd: number }).usd } });
          fired = true;
          continue;
        }
        // A sale: of every open position in that token (Breakout's copies and rule buys alike), the same share of each.
        const positions = open.filter((p) => p.mint === f.mint && p.status === "open");
        if (isPriceBased(rule.trigger) && !(await this.quoteNearPrice(d, positions, f.sharePct, prices[f.mint]))) {
          // Not confirmed by the market: the rule waits (it fires on the next check if the price still holds).
          delete d.ruleMem[rule.id].fired[f.mint];
          d.ruleMem[rule.id].hold[f.mint] = RULE_HOLD_CHECKS - 1;
          this.write(this.row({ id: `rule:${rule.id}:note:quote:${f.mint}:${n}`, action: "STORE", tradeSeq: 0, mint: f.mint, symbol: f.symbol }, "sell", "note", "rule waiting: Jupiter's price for this sale is more than 10% away from CoinGecko's; it fires once they agree"));
          continue;
        }
        for (const p of positions) {
          const all = f.sharePct >= 100;
          const amountRaw = all ? null : ((big(p.heldRaw) * BigInt(Math.round(f.sharePct * 100))) / 10_000n).toString();
          this.openSell(d, { id: `rule:${rule.id}:${n}:${p.tradeSeq}`, action: all ? "SELL_ALL" : "SELL_PART", tradeSeq: p.tradeSeq, mint: p.mint, symbol: p.symbol, all, amountRaw, why: `your rule: ${rule.understood}` });
        }
        fired = true;
      }
      if (fired) {
        rule.firedCount += 1;
        rule.lastFiredAt = iso(now);
        if (rule.once || rule.trigger.kind === "at_time") rule.active = false;
      }
    }
    this.save(d);
    // What fired goes now, in this pass: sales first, then buys.
    await this.runSells(d);
    await this.runBuys(d);
  }

  /** Whether Jupiter's quote for a rule's sale is within the usual 10% of CoinGecko's price (a check, never a sale). */
  private async quoteNearPrice(d: Data, positions: Position[], sharePct: number, price: number | undefined): Promise<boolean> {
    const p = positions[0];
    if (!p || price === undefined || !d.account) return false;
    const amount = (big(p.heldRaw) * BigInt(Math.round(Math.min(100, sharePct) * 100))) / 10_000n;
    if (amount <= 0n) return false;
    try {
      const q = await this.io.jupiter({ inputMint: p.mint, outputMint: USDC_MINT, amount: amount.toString(), taker: d.account.vault, slippageBps: SELL_CEILING_BPS, ...jupiterHints() });
      const valueIn = (Number(amount) / 10 ** p.decimals) * price;
      const valueOut = Number(big(q.outAmount)) / 1e6;
      return valueIn > 0 && Math.abs(valueOut - valueIn) / valueIn <= MAX_PRICE_GAP;
    } catch {
      return false;
    }
  }

  /** CoinGecko's prices for everything the minute needs: open positions, the vault's tokens, the rules' tokens. */
  private async readPrices(d: Data): Promise<Record<string, number>> {
    const now = this.io.now();
    const bal = d.chain.balances;
    // Only what the desk acts on: its active rules' tokens first, then its open positions; never every vault balance.
    const ruleMints = (d.rules ?? []).filter((r) => r.active && r.scope.kind === "token").map((r) => (r.scope as { mint: string }).mint);
    const wanted = [...new Set([...ruleMints, ...d.positions.filter((p) => p.status !== "closed").map((p) => p.mint)])].filter((m) => m !== USDC_MINT);
    const mints = wanted.slice(0, DESK_PRICE_TOKENS);
    const day = iso(now).slice(0, 10);
    if (wanted.length > mints.length && d.priceCapNotedDay !== day) {
      d.priceCapNotedDay = day;
      console.warn(JSON.stringify({ event: "desk_price_tokens_over", wanted: wanted.length, kept: mints.length }));
      this.write({ ticketId: `note:prices:${day}`, tradeSeq: 0, action: "STORE", side: null, state: "note", at: iso(now), mint: USDC_MINT, symbol: null, usd: null, signature: null, why: `Note: prices are read for ${DESK_PRICE_TOKENS} tokens at most (your rules' tokens first); ${wanted.length - mints.length} more wait without a price, so rules and backstops on them don't act.` });
    }
    this.freshPrices = new Set();
    if (!mints.length && !Object.keys(bal).length) return {};
    const r = await this.io.prices(mints).catch(() => ({ prices: {} as Record<string, number>, budgetOut: false, at: undefined }));
    // Each reading counts once: a reading the watcher gave out before (same time) isn't a new check.
    d.priceAt ??= {};
    for (const m of Object.keys(r.prices)) {
      const at = r.at?.[m];
      if (at === undefined) this.freshPrices.add(m);
      else if (at > (d.priceAt[m] ?? 0)) {
        this.freshPrices.add(m);
        d.priceAt[m] = at;
      }
    }
    d.lastPrices = { ...(d.lastPrices ?? {}), ...r.prices };
    if (r.budgetOut && d.feed.budgetNotedDay !== day) {
      d.feed.budgetNotedDay = day;
      this.write({ ticketId: `note:budget:${day}`, tradeSeq: 0, action: "STORE", side: null, state: "note", at: iso(now), mint: USDC_MINT, symbol: null, usd: null, signature: null, why: "Note: the day's CoinGecko budget is used up: the price backstop, your price-based rules and the vault's value wait; sells and the time backstop go on." });
    }
    return r.prices;
  }

  /** Decimals of anything the vault holds that the desk didn't buy itself (sent in by the owner, say), from its mint. */
  private async learnDecimals(d: Data) {
    const known = (d.known ??= {});
    for (const p of d.positions) known[p.mint] ??= { decimals: p.decimals, symbol: p.symbol };
    for (const [mint, raw] of Object.entries(d.chain.balances)) {
      if (mint === USDC_MINT || known[mint] || big(raw) <= 0n) continue;
      const facts = await this.io.mintAccount(mint).catch(() => null);
      if (facts) known[mint] = { decimals: facts.decimals, symbol: null };
    }
  }

  private async backstops(d: Data, prices: Record<string, number>) {
    const now = this.io.now();
    const open = d.positions.filter((p) => p.status !== "closed");
    const bal = d.chain.balances;
    for (const p of open) {
      if (d.sells.some((o) => o.tradeSeq === p.tradeSeq)) continue;
      const price = prices[p.mint];
      const fresh = !this.freshPrices || this.freshPrices.has(p.mint);
      if (price !== undefined && underStop(price, p.plan)) {
        if (fresh) p.underStopChecks += 1; // the same reading again is not another check
      } else if (price !== undefined) p.underStopChecks = 0;
      const exitSeen = !!d.tickets.trades[String(p.tradeSeq)]?.exitTicket;
      let why: string | null = null;
      let kind: "stop" | "time" = "stop";
      if (p.underStopChecks >= BACKSTOP.stopChecks) why = `backstop: the price was ${BACKSTOP.stopGapPct}% or more under Breakout's stop for ${p.underStopChecks} checks in a row`;
      else if (!exitSeen && pastTimeLimit(now, p.plan)) {
        why = "backstop: 60 minutes past Breakout's time limit with no exit seen";
        kind = "time";
      }
      if (why) {
        const id = `bs:${p.tradeSeq}:${kind}`;
        this.write(this.row({ id, action: "SELL_ALL", tradeSeq: p.tradeSeq, mint: p.mint, symbol: p.symbol }, "sell", "note", `${why}: selling everything`));
        this.openSell(d, { id, action: "SELL_ALL", tradeSeq: p.tradeSeq, mint: p.mint, symbol: p.symbol, all: true, amountRaw: null, why });
        await this.runSells(d);
      }
    }
    await this.learnDecimals(d);
    // The feed's silence is a note only.
    const last = Math.max(d.feed.lastEventAt ? Date.parse(d.feed.lastEventAt) : 0, d.feed.lastPushAt ? Date.parse(d.feed.lastPushAt) : 0);
    const quiet = last > 0 && now - last > BACKSTOP.silenceMs;
    if (quiet && open.length && !d.feed.quietNoted) {
      d.feed.quietNoted = true;
      this.write({ ticketId: `note:quiet:${iso(now)}`, tradeSeq: open[0].tradeSeq, action: "STORE", side: null, state: "note", at: iso(now), mint: open[0].mint, symbol: open[0].symbol, usd: null, signature: null, why: "Note: no word from Breakout's feed for 90 minutes; the backstops keep watching. Nothing was sold." });
    } else if (!quiet) d.feed.quietNoted = false;
    this.recordValue(d, prices);
  }

  /**
   * The vault's value: USDC plus each token at CoinGecko's price, one point a minute at most (or at once when `now` is
   * set, after the owner moved money). The desk's own amounts only (as the rules value them): open positions, never more
   * than the vault holds; crumbs of closed ones and tokens sent in from outside are left out. A position with no price
   * this minute is valued at its last price, else at its cost, so one unpriced token never stops the chart.
   */
  private recordValue(d: Data, prices: Record<string, number>, force = false) {
    const bal = d.chain.balances;
    if (!Object.keys(bal).length) return;
    const now = this.io.now();
    const open = d.positions.filter((p) => p.status !== "closed");
    let value = Number(big(bal[USDC_MINT])) / 1e6;
    for (const mint of new Set(open.map((p) => p.mint))) {
      const mine = open.filter((p) => p.mint === mint);
      const held = mine.reduce((n, p) => n + big(p.heldRaw), 0n);
      const amount = held < big(bal[mint]) ? held : big(bal[mint]);
      if (amount <= 0n) continue;
      const pr = prices[mint] ?? d.lastPrices?.[mint];
      if (pr !== undefined) value += (Number(amount) / 10 ** mine[0].decimals) * pr;
      else value += mine.reduce((n, p) => n + p.costUsd * (big(p.boughtRaw) > 0n ? Number(big(p.heldRaw)) / Number(big(p.boughtRaw)) : 1), 0) * (held > 0n ? Number(amount) / Number(held) : 0);
    }
    const series = JSON.parse(this.store.get("value") ?? "[]") as { at: string; usd: number }[];
    const lastAt = series.length ? Date.parse(series[series.length - 1].at) : 0;
    if (force || now - lastAt >= 55_000) {
      series.push({ at: iso(now), usd: Math.round(value * 100) / 100 });
      this.store.put("value", JSON.stringify(series.slice(-VALUE_MAX)));
    }
  }
}

/** The swap would fail in simulation now (a pool error, usually): another try with a fresh route. */
class SimFail extends Error {}

/** The on-chain part could not fit the swap (or the probe) in one transaction: worth asking Jupiter for a smaller route. */
class TooLarge extends Error {}
const isTooLarge = (err: unknown) => /too large/i.test(String((err as Error)?.message ?? ""));
const tooLarge = (err: unknown): never => {
  throw isTooLarge(err) ? new TooLarge((err as Error).message) : err;
};

/** The same tokens, in any order. */
function sameList(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && [...a].sort().join(",") === [...b].sort().join(",");
}

/** A gas_back transaction is exactly one System transfer, paid by and from the trading key, to the owner: true, or why not. */
export function gasBackOnly(wire: string, key: string, owner: string): true | string {
  const m = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(getBase64Encoder().encode(wire)).messageBytes);
  if (m.version !== 0 || m.staticAccounts[0] !== key) return "not paid by the trading key";
  if (m.instructions.length !== 1) return "more than one instruction";
  const ix = m.instructions[0];
  if (m.staticAccounts[ix.programAddressIndex] !== "11111111111111111111111111111111") return "not a SOL transfer";
  const data = ix.data ?? new Uint8Array();
  if (data.length !== 12 || new DataView(data.buffer, data.byteOffset).getUint32(0, true) !== 2) return "not a SOL transfer";
  const accs = (ix.accountIndices ?? []).map((i) => m.staticAccounts[i]);
  if (accs[0] !== key || accs[1] !== owner || accs.length !== 2) return "not from the trading key to the owner";
  return true;
}
