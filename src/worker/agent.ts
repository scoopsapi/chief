// One ChiefAgent per wallet, named by the wallet address (read-only peeks use "peek-<wallet>"). It runs the loop
// look → detect → decide → build → remember every 4 hours once its owner signs in, and streams each run live to the
// page through its state. Clients may watch the state but never change it: every action goes through Worker routes
// that check the signed-in wallet before calling the methods below.
import Anthropic from "@anthropic-ai/sdk";
import { Agent } from "agents";
import { CallLog, type CallRecord, type JsonCache } from "../core/calls";
import { CoinGecko } from "../core/cg";
import type { ClaudeBudget } from "../core/costs";
import { decide, decideFingerprintText } from "../core/decide";
import { canRefresh, refreshCards } from "../core/cardRefresh";
import { runDetectors } from "../core/detectors";
import { Helius } from "../core/helius";
import { look } from "../core/look";
import { applyApproval, applyRejection, forgetRule, thresholdsFor, type RejectReason } from "../core/memory";
import { evaluateOrders, type OrderUpdate } from "../core/detectors/orders";
import { rwa as rwaDetector } from "../core/detectors/rwa";
import { parseOrder, type OrderHolding, type ParsedOrder } from "../core/orders";
import { rwaFor, type RwaDetail } from "../core/rwa";
import { investigate } from "../core/investigate";
import { templateCard } from "../core/templates";
import { movers, writeBrief, type BriefInput } from "../core/brief";
import { explainHolding, keepWhys, whyIsFresh, WHYS_PER_RUN } from "../core/why";
import { TRADING_VERSION, tradingIsCurrent } from "../core/tradingFresh";
import { whyIsSaved } from "../core/whyFresh";
import { readDesk, type DeskNote } from "../core/bumpwise";
import { readYourTrading } from "../core/yourTrading";
import { DEMO_WALLET, SAMPLE_WALLETS } from "../web/config";
import { checkInLine, materialKey, needsYouCount } from "../core/checkin";
import { buildPortfolio, comparableThenUsd, holdingRows, solChange24h, toStored, type StoredSnapshot } from "../core/portfolio";
import { withSales } from "../core/cardSale";
import { thinMarketReason } from "../core/spam";
import { caughtCheckOf, caughtMoveOf, compactLook, keepCaught, lookInput, topFindings, type FindingInput } from "../core/topFinding";
import type { Candidate, Card, CaughtItem, ChiefState, Findings, GuardrailBlock, HoldingRow, ReceiptCard, HoldingWhy, TradeRecord, InFlightCall, MemoryRule, OrderRule, Portfolio, RunSummary, StandingOrder, Thresholds, TradingAnalysis, WalletSnapshot } from "../core/types";
import type { BudgetKind } from "./budget";
import { isListedExample, RETIRED_EXAMPLES } from "./retired";
import type { SharedCache } from "./sharedCache";
import type { MoveEvent, Watcher } from "./watcher";
import type { Connection, ConnectionContext, Schedule } from "agents";
import type { AppEnv } from "./env";
import { CHECK_INTERVAL_MS, CHECK_INTERVAL_S, publicLookDue } from "./schedule";
import { budgetView, recordLookOthers, takeNewAgent, windowOf } from "./limits";

export type { ChiefState } from "../core/types";

const HOUR = 3600;
const TIMELINE_KEEP = 72;
const WALLET_CLAUDE_CAP_USD = 0.6; // per wallet per UTC day
const MIN_GAP_OWNER_S = 30;
const MIN_GAP_OTHERS_S = 120;
const SLEEP_AFTER_IDLE_DAYS = 7;
/** How long a built trade (a quote) can be signed; older ones are cleared when a new one is kept. */
const TRADE_QUOTE_TTL_MS = 10 * 60_000;
const STUCK_RUN_MS = 3 * 60_000; // a run never takes this long; one that "runs" longer died partway
const KEEP_DAYS = 30; // stored snapshots and runs
const SAME_VISIT_MS = 30 * 60_000; // page opens within this long of the last count as one visit (a reload keeps the brief)
const CLEANUP_MENTION_DAYS = 7; // the brief mentions housekeeping at most this often
const SENDING_HOLD_MS = 3 * 60_000; // a sent card can't be sent again this long (a blockhash lives about 1 to 2 minutes)
const MAX_ORDERS = 10;
/** "Your trading" is read at most once a day per wallet (our rule), on the owner's open (or a visit to an example
 * wallet); never hourly. */
const TRADING_EVERY_MS = 24 * 3600_000;
/** After CoinGecko failed to answer, the owner's next open may try again this much later (our rule). */
const TRADING_RETRY_MS = 3600_000;
/** An example wallet's failed readings a UTC day: its next try after these waits for the next UTC day, so anonymous
 * visits can't retry it hourly all day (the owner's own reading keeps its hourly retry). */
export const EXAMPLE_TRADING_TRIES_PER_DAY = 2;
/** The kv key counting an example's failed trading readings in one UTC day. */
const failedTriesKey = (now: number) => `tradingFails:${new Date(now).toISOString().slice(0, 10)}`;

/** Workers' shared cache, so popular tokens' info and pools cost one credit for everyone. */
/** Detectors that need more than the snapshot (outside reads, the person's orders, the move that woke the run). Wired as each lands. */
export type ExtraDetector = (args: { snapshot: WalletSnapshot; thresholds: Thresholds; state: ChiefState; cg: CoinGecko; event?: MoveEvent }) => Promise<{ candidates: Candidate[]; blocks: GuardrailBlock[] }>;
export const pipeline: { extraDetectors: ExtraDetector[] } = { extraDetectors: [] };

/**
 * The cache every wallet's runs share. Inside a Durable Object Cloudflare's Cache API stores nothing in production, so
 * answers live in the global SharedCache object. A cache failure never fails a call: it reads as a miss.
 */
export function workersCache(env: AppEnv): JsonCache {
  const ns = env.SharedCache as unknown as DurableObjectNamespace<SharedCache>;
  const stub = ns.get(ns.idFromName("global"));
  return {
    async get(k) {
      try {
        const hit = await stub.get(k);
        return hit ? { value: JSON.parse(hit.value), at: hit.at } : null;
      } catch {
        return null;
      }
    },
    async put(k, v, ttl) {
      try {
        await stub.put(k, JSON.stringify(v), ttl);
      } catch {
        /* not cached this time */
      }
    },
  };
}

export function watcherStub(env: AppEnv) {
  const ns = env.Watcher as unknown as DurableObjectNamespace<Watcher>;
  return ns.get(ns.idFromName("global"));
}

/** Stablecoins never move enough to be worth watching. */
const STABLE_SYMBOLS = new Set(["USDC", "USDT", "PYUSD", "USDS", "USDG", "FDUSD", "DAI", "USDE", "EURC"]);
const WATCH_MIN_USD = 5;
const WATCH_MAX = 10;

export function budgetStub(env: AppEnv) {
  const ns = env.Budget as unknown as DurableObjectNamespace<import("./budget").Budget>;
  return ns.get(ns.idFromName("global"));
}

const today = () => new Date().toISOString().slice(0, 10);
/** Whether a time (ms) falls on today's UTC day. */
const sameUtcDay = (ms: number, now = Date.now()) => new Date(ms).toISOString().slice(0, 10) === new Date(now).toISOString().slice(0, 10);

export class ChiefAgent extends Agent<AppEnv, ChiefState> {
  /**
   * No child agents, ever. The agents library forwards any request whose path holds "/sub/<class>/<name>" to a child
   * object, and by default lets every one through; the Worker already refuses such paths (index.ts agentRouteRefusal),
   * and this refuses them here too.
   */
  async onBeforeSubAgent(): Promise<Response> {
    return new Response("Not found", { status: 404 });
  }

  /** The owner signed out everywhere: every socket open to this agent closes (a page opens one again only signed in). */
  async closeConnections(reason: string) {
    for (const c of this.getConnections()) c.close(4401, reason);
  }

  initialState: ChiefState = {
    wallet: null,
    status: "idle",
    currentRun: null,
    lastRun: null,
    cards: [],
    memory: [],
    timeline: [],
    reclaimedLamports: 0,
    nextRunAt: null,
    inFlight: [],
  };

  private pendingOrderUpdates: OrderUpdate[] = [];

  private saveOrderUpdates() {
    const ups = this.pendingOrderUpdates;
    this.pendingOrderUpdates = [];
    if (!ups.length) return;
    const byId = new Map(ups.map((u) => [u.id, u]));
    this.setState({ ...this.state, orders: (this.state.orders ?? []).map((o) => (byId.has(o.id) ? { ...o, lastTrippedAt: byId.get(o.id)!.lastTrippedAt, lastTrip: byId.get(o.id)!.lastTrip } : o)) });
  }

  // ------------------------------------------------------------------------------------------------ standing orders

  /**
   * Understand an order in the person's words, against what the wallet held at its last look. Saves no order; the reading
   * itself is kept for the UTC day under its words (savedPreview), so the same words read again that day cost nothing.
   * A refusal after Claude read it is kept too; one before Claude was asked, an outage or a used-up budget is not.
   */
  async previewOrder(text: string): Promise<ParsedOrder & { previewId?: string; at?: string }> {
    const holdings = JSON.parse(this.kvGet("holdings") ?? "[]") as OrderHolding[];
    const parsed = await parseOrder(text, holdings, { anthropic: new Anthropic({ apiKey: this.env.ANTHROPIC_API_KEY }), budget: this.claudeBudget(), log: new CallLog(1) });
    const at = Date.now();
    if (!parsed.ok) {
      if (parsed.costUsd > 0) this.kvSet(`orderPreviewText:${text}`, JSON.stringify({ refusal: parsed.reason, at }));
      return parsed;
    }
    const previewId = crypto.randomUUID();
    this.kvSet(`orderPreview:${previewId}`, JSON.stringify({ text, rule: parsed.rule, understood: parsed.understood, at }));
    this.kvSet(`orderPreviewText:${text}`, JSON.stringify({ previewId, at }));
    return { ...parsed, previewId, at: new Date(at).toISOString() };
  }

  /** Today's (UTC) reading of these exact words, if there is one: shown again free. */
  savedPreview(text: string): { ok: true; understood: string; rule: OrderRule; previewId: string; at: string } | { ok: false; reason: string; at: string } | null {
    const raw = this.kvGet(`orderPreviewText:${text}`);
    if (!raw) return null;
    const s = JSON.parse(raw) as { previewId?: string; refusal?: string; at: number };
    if (!sameUtcDay(s.at)) return null;
    const at = new Date(s.at).toISOString();
    if (s.refusal !== undefined) return { ok: false, reason: s.refusal, at };
    const p = s.previewId ? this.storedPreview(s.previewId, text) : null;
    return p ? { ok: true, understood: p.understood, rule: p.rule, previewId: s.previewId!, at } : null;
  }

  /** A stored preview of these words made today (UTC), by its id. */
  private storedPreview(previewId: string | undefined, text: string): { rule: OrderRule; understood: string } | null {
    const raw = previewId ? this.kvGet(`orderPreview:${previewId}`) : null;
    if (!raw) return null;
    const p = JSON.parse(raw) as { text: string; rule: OrderRule; understood: string; at: number };
    return p.text === text && sameUtcDay(p.at) ? p : null;
  }

  /** Whether addOrder would use a stored preview for these words (so it reads nothing again and asks Claude nothing). */
  previewValid(text: string, previewId?: string): boolean {
    return this.storedPreview(previewId, text) !== null || this.savedPreview(text)?.ok === true;
  }

  /**
   * Save an order. The rule is never taken from the page: it comes from our own preview of these words today (by its id,
   * or by the words), or the text is read again.
   */
  async addOrder(text: string, previewId?: string): Promise<{ ok: true; order: StandingOrder } | { ok: false; reason: string }> {
    let rule: OrderRule | null = null;
    let understood = "";
    const stored = this.storedPreview(previewId, text);
    const saved = stored ? null : this.savedPreview(text);
    if (stored) ({ rule, understood } = stored);
    else if (saved?.ok) ({ rule, understood } = saved);
    if (!rule) {
      const parsed = await this.previewOrder(text);
      if (!parsed.ok) return { ok: false, reason: parsed.reason };
      ({ rule, understood } = parsed);
    }
    return this.saveOrder(text, understood, rule);
  }

  /** The one way an order is saved: from the person's words (addOrder) or from a suggestion they turned on. */
  private saveOrder(text: string, understood: string, rule: OrderRule, extra: Pick<StandingOrder, "suggestionId"> = {}): { ok: true; order: StandingOrder } | { ok: false; reason: string } {
    if ((this.state.orders ?? []).length >= MAX_ORDERS) return { ok: false, reason: `You can keep up to ${MAX_ORDERS} standing orders.` };
    const order: StandingOrder = { id: crypto.randomUUID().slice(0, 8), text: text.slice(0, 300), understood, rule, active: true, createdAt: new Date().toISOString(), ...extra };
    this.setState({ ...this.state, orders: [...(this.state.orders ?? []), order] });
    return { ok: true, order };
  }

  // ------------------------------------------------------------------------------------------------ your trading

  /** A wallet's own agent: not a read-only look ("peek-…") and not a public demo or sample wallet. Only it may act on
   * "Your trading"'s suggestions, and the same test says who reads its brief: the owner, or someone else ("this wallet"). */
  private isOwnAgent(): boolean {
    const w = this.state.wallet;
    return !!w && !this.name.startsWith("peek-") && this.kvGet("public") !== "1" && w !== DEMO_WALLET && !SAMPLE_WALLETS.some((s) => s.address === w);
  }

  /** One of the example wallets (the demo or a sample), in its own public agent: never a peek at any other address. */
  private isExampleAgent(): boolean {
    const w = this.state.wallet;
    return !!w && this.name === w && (w === DEMO_WALLET || SAMPLE_WALLETS.some((s) => s.address === w));
  }

  /** Who may have their trading read: the owner's own agent, and (read-only, as "this wallet") the example wallets. */
  private tradingReadAllowed(): boolean {
    return this.isOwnAgent() || this.isExampleAgent();
  }

  /**
   * Due when never read, a day after the last read, or an hour after a read that didn't succeed; for an example wallet,
   * not after EXAMPLE_TRADING_TRIES_PER_DAY such reads in the same UTC day (then the next UTC day).
   */
  private tradingDue(now = Date.now()): boolean {
    const last = this.kvGet("tradingAt");
    if (!last) return true;
    const failed = this.kvGet("tradingFailed") === "1";
    if (failed && !this.isOwnAgent() && Number(this.kvGet(failedTriesKey(now)) ?? "0") >= EXAMPLE_TRADING_TRIES_PER_DAY) return false;
    // A reading saved under older wording is due at once (after a failed try, the usual hour's wait still applies).
    if (!failed && this.state.trading && !tradingIsCurrent(this.state.trading)) return true;
    return now - Date.parse(last) >= (failed ? TRADING_RETRY_MS : TRADING_EVERY_MS);
  }

  /**
   * Reads the wallet's trading (see core/yourTrading.ts): its trades over the last 30 days and its profit and loss,
   * the patterns in them, one worded line per finding. Scheduled by the owner's open, or by a visit to an example
   * wallet; at most once a day. An example's reading is worded for "this wallet", has no suggestions, and is paid from
   * the looks-at-others share of the day's budget like the example's own looks (limits.ts OTHERS_SHARE): when that share
   * is used up, it says so and waits for the next day.
   */
  async analyzeTrading() {
    if (!this.tradingReadAllowed() || !this.tradingDue()) return;
    const example = !this.isOwnAgent();
    const whose = example ? "this wallet's" : "your";
    this.kvSet("tradingAt", new Date().toISOString()); // claimed before any await, so a second open can't start another
    const budget = budgetStub(this.env);
    const usage = await budget.usage().catch(() => null);
    const keep = (failed: TradingAnalysis) => {
      // A failed read never replaces a good one: the last reading stays, and the next open may try again in an hour
      // (an example: at most EXAMPLE_TRADING_TRIES_PER_DAY such reads a UTC day).
      this.kvSet("tradingFailed", "1");
      if (example) {
        const k = failedTriesKey(Date.now());
        this.kvSet(k, String(Number(this.kvGet(k) ?? "0") + 1));
      }
      if (!this.state.trading || this.state.trading.status === "unavailable" || !tradingIsCurrent(this.state.trading)) this.setState({ ...this.state, trading: failed });
    };
    if (!usage || usage.coingecko_credits.spent >= usage.coingecko_credits.cap) {
      keep({ v: TRADING_VERSION, at: new Date().toISOString(), status: "unavailable", reason: `The daily CoinGecko limit is used up; I'll read ${whose} trades after midnight UTC.`, window: null, trades: 0, tradesPerDay: null, sol: null, findings: [], wording: "template", calls: [] });
      return;
    }
    if (example && !(await budgetView(this.env).catch(() => null))?.lookOthers.open) {
      keep({ v: TRADING_VERSION, at: new Date().toISOString(), status: "unavailable", reason: "Looks at other wallets have used today's share of the budget; I'll read this wallet's trades after midnight UTC.", window: null, trades: 0, tradesPerDay: null, sol: null, findings: [], wording: "template", calls: [] });
      return;
    }
    const log = new CallLog(3);
    const cg = new CoinGecko(this.env.COINGECKO_API_KEY, log, workersCache(this.env));
    let r: Awaited<ReturnType<typeof readYourTrading>>;
    try {
      r = await readYourTrading(this.state.wallet!, { cg, anthropic: new Anthropic({ apiKey: this.env.ANTHROPIC_API_KEY }), budget: this.claudeBudget(), log, viewer: example ? "other" : "owner" });
    } catch {
      r = { analysis: { v: TRADING_VERSION, at: new Date().toISOString(), status: "unavailable", reason: `I couldn't read ${whose} trades this time; I'll try again later.`, window: null, trades: 0, tradesPerDay: null, sol: null, findings: [], wording: "template", calls: [...log.records] }, costUsd: 0 };
    }
    await budget.record("coingecko_credits", log.credits("coingecko")).catch(() => {});
    // An example's reading also counts against the looks-at-others share (the main ledger is recorded above for
    // CoinGecko, and by claudeBudget for Claude).
    if (example) await recordLookOthers(this.env, { coingecko_credits: log.credits("coingecko"), claude_usd: r.costUsd });
    if (r.analysis.status === "unavailable") return keep(r.analysis);
    this.kvSet("tradingFailed", "0");
    this.setState({ ...this.state, trading: r.analysis });
    this.refreshFindings();
  }

  /**
   * Turns on one of "Your trading"'s suggestions as a standing order. Only the id comes from the page: the rule is the
   * one stored with today's suggestion, saved through the same path and limit as any order. Turning it on twice keeps one.
   */
  turnOnSuggestion(id: string): { ok: true; order: StandingOrder } | { ok: false; reason: string } {
    if (!this.isOwnAgent()) return { ok: false, reason: "Suggestions are only for your own wallet." };
    const s = (this.state.trading?.findings ?? []).map((f) => f.suggestion).find((x) => x?.id === id);
    if (!s) return { ok: false, reason: "That suggestion isn't in today's reading of your trading." };
    const already = (this.state.orders ?? []).find((o) => o.suggestionId === s.id);
    if (already) return { ok: true, order: already };
    return this.saveOrder(s.text, s.understood, s.rule, { suggestionId: s.id });
  }

  deleteOrder(id: string) {
    this.setState({ ...this.state, orders: (this.state.orders ?? []).filter((o) => o.id !== id) });
    return { ok: true };
  }

  getOrders(): StandingOrder[] {
    return this.state.orders ?? [];
  }

  /** Only the server changes state; a page's attempt to write it is refused. */
  validateStateChange(_next: ChiefState, source: unknown): void {
    if (source !== "server") throw new Error("read-only");
  }

  async onStart() {
    this.sql`CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, at TEXT NOT NULL, body TEXT NOT NULL)`;
    this.sql`CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)`;
    this.sql`CREATE TABLE IF NOT EXISTS snapshots (at TEXT PRIMARY KEY, body TEXT NOT NULL)`;
    // A last sharp move saved before it was per wallet may name another wallet's token: drop it; the watcher's next
    // answer (on a visit or after the next run) gives this wallet's own, or none.
    const w = this.state?.watch;
    if (w && !w.own && (w.lastEvent || w.lastEventAt)) this.setState({ ...this.state, watch: { tokens: w.tokens, mode: w.mode } });
    // A retired example nobody owns: no regular check at all (and nothing re-arms one).
    if (this.retiredExample()) return void (await this.stopRetired().catch(() => {}));
    // An agent enrolled while checks were hourly still has that schedule (see armChecks): leave it exactly one, every
    // CHECK_INTERVAL_S. A failure here never stops the agent from waking; the next wake tries again.
    await this.tidyChecks().catch(() => {});
  }

  /**
   * The regular check: exactly one repeating "tick", every CHECK_INTERVAL_S. scheduleEvery is idempotent only for the
   * same callback, interval and payload; a different interval adds a row (agents 0.34). So every agent enrolled while
   * checks were hourly (before Dec 5, commit 5a2d675) kept its hourly row, alone or beside a 4-hour one, and was
   * checked 24 to 30 times a day instead of 6. This arms the schedule, then cancels every other repeating "tick". It
   * never touches one-off schedules (startHourly, the first tick, Check now's, analyzeTrading, refreshAfterTrade) or any
   * other callback, and never leaves the agent without its check: the kept row is armed first.
   */
  private async armChecks(): Promise<Schedule> {
    const kept = await this.scheduleEvery(CHECK_INTERVAL_S, "tick");
    for (const s of await this.listSchedules({ type: "interval" })) {
      if (s.callback === "tick" && s.id !== kept.id) await this.cancelSchedule(s.id);
    }
    return kept;
  }

  /**
   * On every wake: an agent whose repeating "tick" is not exactly one at CHECK_INTERVAL_S gets armChecks. An agent with
   * no repeating tick (a read-only peek, a deferred new agent, one never enrolled) is left as it is. The next check is
   * then the kept row's own time (an existing 4-hour row keeps its time; a new one is CHECK_INTERVAL_S from now), and
   * nextRunAt says so when the agent shows one.
   */
  private async tidyChecks() {
    const ticks = (await this.listSchedules({ type: "interval" })).filter((s) => s.callback === "tick");
    if (!ticks.length || (ticks.length === 1 && ticks[0].type === "interval" && ticks[0].intervalSeconds === CHECK_INTERVAL_S)) return;
    const kept = await this.armChecks();
    if (this.state?.nextRunAt) this.setState({ ...this.state, nextRunAt: new Date(kept.time * 1000).toISOString() });
  }

  /** The stored snapshot at or before `at` (the newest when `at` is omitted). */
  private snapshotAt(at?: string): StoredSnapshot | null {
    const rows = at ? this.sql<{ body: string }>`SELECT body FROM snapshots WHERE at <= ${at} ORDER BY at DESC LIMIT 1` : this.sql<{ body: string }>`SELECT body FROM snapshots ORDER BY at DESC LIMIT 1`;
    return rows.length ? (JSON.parse(rows[0].body) as StoredSnapshot) : null;
  }

  private kvGet(k: string): string | null {
    const rows = this.sql<{ v: string }>`SELECT v FROM kv WHERE k = ${k}`;
    return rows.length ? rows[0].v : null;
  }

  private kvSet(k: string, v: string) {
    this.sql`INSERT OR REPLACE INTO kv (k, v) VALUES (${k}, ${v})`;
  }

  // ------------------------------------------------------------------------------------------------ lifecycle

  /** Whether this wallet's own agent was ever enrolled (a sign-in for it is then not a new wallet). */
  enrolled(): boolean {
    return this.state.wallet !== null;
  }

  /** Claude dollars this agent spent today (limits.ts records a visitor's share from the change across a look). */
  claudeSpentToday(): number {
    return this.walletClaudeSpent();
  }

  /**
   * The owner's signed-in visit, for the watcher's ranking (whose tokens stay when its list is full). Moves at most once
   * an hour, and only from sign-in, the owner's page load (markSeen) or their own counted Run now; a socket connecting
   * or a public wallet's visit never moves it.
   */
  private noteOwnerVisit(now = Date.now()) {
    if (now - Number(this.kvGet("ownerVisitAt") ?? "0") >= HOUR * 1000) this.kvSet("ownerVisitAt", String(now));
  }

  /**
   * A retired example's own agent (named by its address) that its real owner never signed in to or opened: the owner's
   * visit (ownerVisitAt) is recorded only by sign-in, the owner's page load and their own Run now, never by a public
   * visit, so an example's agent has none. Such an agent does nothing on its own.
   */
  private retiredExample(): boolean {
    return RETIRED_EXAMPLES.has(this.name) && !isListedExample(this.name) && !this.kvGet("ownerVisitAt");
  }

  /** A retired example's agent stops: its repeating check is cancelled, it shows no next check, and its tokens are no
   * longer watched. One-off schedules are left: each lands on a method that checks retiredExample itself. */
  private async stopRetired() {
    for (const s of await this.listSchedules({ type: "interval" })) {
      if (s.callback === "tick") await this.cancelSchedule(s.id);
    }
    if (this.state?.nextRunAt) this.setState({ ...this.state, nextRunAt: null });
    if (this.state?.wallet) await watcherStub(this.env).track(this.state.wallet, []).catch(() => {});
  }

  /** When a new agent's hourly runs start (ms), while that is still ahead; null once they run (or always did). */
  private hourlyFromMs(now = Date.now()): number | null {
    const at = Number(this.kvGet("hourlyFrom") ?? "0");
    return at > now ? at : null;
  }

  /**
   * Called when the owner signs in: remember the wallet and start the hourly loop (idempotent). `deferHourlyUntil` (ms):
   * the day's new agents are all started, so this one's hourly runs begin then; until then it looks only when its owner
   * opens the page or taps Run now. A deferred agent stays deferred when its owner signs in again that day.
   */
  async enroll(wallet: string, deferHourlyUntil?: number) {
    if (this.state.wallet && this.state.wallet !== wallet) throw new Error("this agent belongs to another wallet");
    this.kvSet("lastVisit", new Date().toISOString());
    this.noteOwnerVisit();
    const deferred = deferHourlyUntil && deferHourlyUntil > Date.now() ? deferHourlyUntil : this.hourlyFromMs();
    let nextRunAt: string | null = null;
    let hourlyFrom: string | null = null;
    if (deferred) {
      hourlyFrom = new Date(deferred).toISOString();
      if (!this.hourlyFromMs()) {
        this.kvSet("hourlyFrom", String(deferred));
        await this.schedule(new Date(deferred), "startHourly");
      }
    } else {
      await this.armChecks();
      nextRunAt = new Date(Date.now() + CHECK_INTERVAL_MS).toISOString();
    }
    this.setState({ ...this.state, wallet, status: this.state.status === "sleeping" ? "idle" : this.state.status, nextRunAt, hourlyFrom });
    // A fresh look right away (without holding up sign-in) when there is none yet or the last is older than the check
    // interval; otherwise the page shows the saved look. Signing in again is never a way to get a free run.
    const last = this.state.lastRun?.startedAt;
    if (!last || Date.now() - Date.parse(last) > CHECK_INTERVAL_MS) await this.schedule(2, "tick");
    return { wallet, nextRunAt, hourlyFrom };
  }

  /**
   * A deferred new agent's day has come: its scheduled runs start now, if that day's new agents (NEW_AGENTS_PER_DAY,
   * for everyone) have room. If not, it waits again until the next 00:00 UTC, and the page keeps saying when.
   */
  async startHourly() {
    if (this.retiredExample()) return this.stopRetired();
    if (!this.state.wallet || this.hourlyFromMs()) return;
    if (!(await takeNewAgent(this.env)).ok) {
      const next = windowOf("day").end;
      this.kvSet("hourlyFrom", String(next));
      await this.schedule(new Date(next), "startHourly");
      this.setState({ ...this.state, nextRunAt: null, hourlyFrom: new Date(next).toISOString() });
      return;
    }
    this.kvSet("hourlyFrom", "0");
    await this.armChecks();
    this.setState({ ...this.state, status: this.state.status === "sleeping" ? "idle" : this.state.status, nextRunAt: new Date(Date.now() + CHECK_INTERVAL_MS).toISOString(), hourlyFrom: null });
  }

  /** The hourly run. A wallet nobody has visited for a week sleeps until its owner comes back. */
  async tick() {
    if (this.retiredExample()) return this.stopRetired();
    if (!this.state.wallet) return;
    const lastVisit = this.kvGet("lastVisit");
    if (lastVisit && Date.now() - Date.parse(lastVisit) > SLEEP_AFTER_IDLE_DAYS * 86400_000) {
      this.setState({ ...this.state, status: "sleeping", nextRunAt: null });
      await watcherStub(this.env).track(this.state.wallet, []).catch(() => {});
      return;
    }
    this.clearStuckRun();
    if (this.state.status === "running") return;
    await this.run("schedule");
    // A new agent waiting for its hourly runs (enroll's deferHourlyUntil) has no next hourly run to show yet.
    if (!this.hourlyFromMs()) this.setState({ ...this.state, nextRunAt: new Date(Date.now() + CHECK_INTERVAL_MS).toISOString() });
  }

  /** A run that died partway (an evicted object, a lost request) must not block every later run. */
  private clearStuckRun() {
    const started = this.state.currentRun?.startedAt;
    if (this.state.status === "running" && (!started || Date.now() - Date.parse(started) > STUCK_RUN_MS)) {
      this.setState({ ...this.state, status: "idle", currentRun: null, inFlight: [] });
    }
  }

  async runNow(wallet: string, trigger: "run_now" | "peek", byOwner: boolean) {
    if (this.state.wallet && this.state.wallet !== wallet) return { started: false, reason: "wrong wallet" };
    this.clearStuckRun();
    if (this.state.status === "running") return { started: false, reason: "a run is already under way" };
    const last = this.state.lastRun?.startedAt;
    const gap = byOwner ? MIN_GAP_OWNER_S : MIN_GAP_OTHERS_S;
    if (last && Date.now() - Date.parse(last) < gap * 1000) {
      return { started: false, reason: `ran ${Math.round((Date.now() - Date.parse(last)) / 1000)} s ago; try again shortly`, runId: this.state.lastRun?.id ?? null };
    }
    if (byOwner) {
      this.kvSet("lastVisit", new Date().toISOString());
      this.noteOwnerVisit();
    }
    if (!this.state.wallet) this.setState({ ...this.state, wallet });
    await this.run(trigger);
    return { started: true, runId: this.state.lastRun?.id ?? null };
  }

  /** The watcher saw one of this wallet's tokens move sharply: look again now, with that move in hand. */
  async onMove(event: MoveEvent) {
    if (this.retiredExample()) return this.stopRetired();
    if (!this.state.wallet || this.state.status === "sleeping") return;
    this.clearStuckRun();
    if (this.state.status === "running") return;
    // This wallet's own token (the watcher wakes only the wallets that hold it).
    this.setState({ ...this.state, watch: { ...(this.state.watch ?? { tokens: 0, mode: "poll" }), lastEventAt: event.at, lastEvent: `${event.symbol ?? event.mint.slice(0, 4)} ${event.changePct > 0 ? "+" : event.changePct < 0 ? "−" : ""}${Math.abs(event.changePct)}% in ${event.windowMinutes} min`, own: true } });
    await this.run("event", event);
  }

  /** Someone opened this inbox: ask the watcher to stream this wallet's tokens live while they look. */
  async onConnect(connection: Connection, ctx: ConnectionContext) {
    await super.onConnect?.(connection, ctx);
    if (!this.state.wallet || this.name.startsWith("peek-") || !this.state.nextRunAt) return;
    try {
      const w = await watcherStub(this.env).viewing(this.state.wallet);
      this.setState({ ...this.state, watch: { tokens: w.tokens, mode: w.mode, lastEventAt: w.lastEventAt, lastEvent: w.lastEvent, own: true } });
    } catch {
      /* watching is a bonus; the inbox works without it */
    }
  }

  /** After a run of an enrolled wallet: tell the watcher the largest holdings worth watching between runs. */
  private async reportHoldings(rows: HoldingRow[]) {
    if (this.name.startsWith("peek-") || !this.state.nextRunAt) return;
    // SOL itself is watched too (by the wrapped SOL mint's price), usually the largest holding. A holding priced by a
    // market with almost no money in it is not watched: Chief does not count it, so its moves are not the wallet's.
    const tokens = rows
      .filter((r) => thinMarketReason(r) === null)
      .map((r) => ({ mint: r.mint, symbol: r.native ? "SOL" : (r.symbol ?? undefined), usd: r.valueUsd ?? 0 }))
      .filter((t) => t.usd >= WATCH_MIN_USD && !STABLE_SYMBOLS.has((t.symbol ?? "").toUpperCase()))
      .sort((x, y) => y.usd - x.usd)
      .slice(0, WATCH_MAX)
      .map(({ mint, symbol }) => ({ mint, symbol }));
    // The owner's signed-in visit lets the watcher keep the tokens of people who come back when its list is full; the
    // public demo and sample wallets share a few slots of their own, below every owner.
    const isPublic = this.kvGet("public") === "1";
    const visited = isPublic ? 0 : Number(this.kvGet("ownerVisitAt") ?? "0");
    const w = await watcherStub(this.env).track(this.state.wallet!, tokens, visited, isPublic);
    this.setState({ ...this.state, watch: { tokens: w.tokens, mode: w.mode, lastEventAt: w.lastEventAt, lastEvent: w.lastEvent, own: true } });
  }

  /** What the card signed with this transaction did, for the receipt's headline (display only; see ReceiptCard). */
  receiptCard(signature: string): ReceiptCard | null {
    const card = this.state.cards.find((c) => c.signature === signature);
    if (!card) return null;
    const snap = this.snapshotAt(card.updatedAt);
    const row = (mint: string) => snap?.rows.find((r) => r.mint === mint);
    const a = card.action;
    const out: ReceiptCard = { kind: card.kind, title: card.title, at: card.updatedAt, symbol: null, amount: null, solLamports: null, usd: null };
    if (a.type === "swap_to_usdc") {
      const r = row(a.mint);
      out.amount = Number(a.amountRaw) / 10 ** a.decimals;
      out.symbol = r?.symbol ?? null;
      out.usd = r?.priceUsd != null ? out.amount * r.priceUsd : null;
    } else if (a.type === "revoke" && a.accounts[0]) {
      const first = a.accounts[0];
      const r = row(first.mint);
      const listed = a.accounts.filter((x) => x.mint === first.mint).reduce((n, x) => n + Number(x.amountRaw) / 10 ** x.decimals, 0);
      out.amount = listed > 0 ? listed : (r?.amount ?? null);
      out.symbol = first.symbol ?? r?.symbol ?? null;
      out.usd = r?.priceUsd != null && out.amount !== null ? out.amount * r.priceUsd : null;
    } else if (a.type === "close_accounts") {
      out.solLamports = card.simulation?.solChangeLamports ?? a.accounts.reduce((n, x) => n + x.lamports, 0);
      const solUsd = row("So11111111111111111111111111111111111111112")?.priceUsd;
      out.usd = solUsd != null ? (out.solLamports / 1e9) * solUsd : null;
    }
    return out;
  }

  getRun(runId: string): RunSummary | null {
    const rows = this.sql<{ body: string }>`SELECT body FROM runs WHERE id = ${runId}`;
    return rows.length ? (JSON.parse(rows[0].body) as RunSummary) : null;
  }

  // ------------------------------------------------------------------------------------------------ cards

  getCard(cardId: string): { card: Card; wallet: string | null; memory: MemoryRule[]; receipt: { runId: string; hash16: string } | null } | null {
    const card = this.state.cards.find((c) => c.id === cardId);
    if (!card) return null;
    const run = this.state.lastRun;
    return { card, wallet: this.state.wallet, memory: this.state.memory, receipt: run?.logHash ? { runId: run.id, hash16: run.logHash.slice(0, 16) } : null };
  }

  /** The exact transaction last built for a card (and a swap's checking context), so the signed one can be compared. */
  rememberBuild(cardId: string, wire: string, context: string | null) {
    this.kvSet(`built:${cardId}`, JSON.stringify({ wire, context, at: Date.now() }));
  }

  builtFor(cardId: string): { wire: string; context: string | null } | null {
    const raw = this.kvGet(`built:${cardId}`);
    if (!raw) return null;
    const b = JSON.parse(raw) as { wire: string; context: string | null; at: number };
    return Date.now() - b.at < 10 * 60_000 ? { wire: b.wire, context: b.context ?? null } : null; // a blockhash dies within about 2 minutes anyway
  }

  cardSigned(cardId: string, signature: string, lamports: number) {
    const now = new Date().toISOString();
    const card = this.state.cards.find((c) => c.id === cardId);
    if (!card || card.status !== "open") return;
    this.setState({
      ...this.state,
      cards: this.state.cards.map((c) => (c.id === cardId ? { ...c, status: "signed", signature, updatedAt: now } : c)),
      reclaimedLamports: this.state.reclaimedLamports + Math.max(0, lamports),
      memory: applyApproval(this.state.memory, card.kind),
    });
  }

  // ------------------------------------------------------------------------------------------------ trades

  /**
   * A built trade, kept server-side until it is signed (the page only ever sends back its id and the signed bytes).
   * Quotes older than TRADE_QUOTE_TTL_MS (used ones included) can never be signed, so each new one clears them away.
   */
  rememberTrade(id: string, body: string) {
    const now = Date.now();
    for (const row of this.sql<{ k: string; v: string }>`SELECT k, v FROM kv WHERE k LIKE 'trade:%'`) {
      let at = 0;
      try {
        at = (JSON.parse(row.v) as { at?: number }).at ?? 0;
      } catch {
        /* unreadable: stale */
      }
      if (now - at >= TRADE_QUOTE_TTL_MS) this.sql`DELETE FROM kv WHERE k = ${row.k}`;
    }
    this.kvSet(`trade:${id}`, JSON.stringify({ body, at: now }));
  }

  tradeFor(id: string): string | null {
    const raw = this.kvGet(`trade:${id}`);
    if (!raw) return null;
    const t = JSON.parse(raw) as { body: string; at: number };
    return Date.now() - t.at < TRADE_QUOTE_TTL_MS ? t.body : null;
  }

  /**
   * Takes a built trade for sending, once: the first caller gets it and the quote is used up, so two taps (or a retry
   * while the first is still on its way) can never send the same trade twice. Atomic: no await between read and write.
   */
  claimTrade(id: string): string | null {
    const body = this.tradeFor(id);
    if (!body || body === "{}") return null;
    this.kvSet(`trade:${id}`, JSON.stringify({ body: "{}", at: 0 }));
    return body;
  }

  /**
   * Marks a card as being sent, once: a second send of the same card is refused for SENDING_HOLD_MS, by which time the
   * first transaction's blockhash has expired (it either landed or never will). Atomic like claimTrade.
   */
  claimCardSend(cardId: string): boolean {
    const card = this.state.cards.find((c) => c.id === cardId);
    if (!card || card.status !== "open") return false;
    const at = Number(this.kvGet(`sending:${cardId}`) ?? "0");
    if (Date.now() - at < SENDING_HOLD_MS) return false;
    this.kvSet(`sending:${cardId}`, String(Date.now()));
    return true;
  }

  /** Solana refused the card's transaction outright (nothing was sent): it may be signed again. */
  releaseCardSend(cardId: string) {
    this.kvSet(`sending:${cardId}`, "0");
  }

  /** A trade went out: keep it in your history (newest first) and in the check-ins. */
  async tradeDone(record: TradeRecord) {
    this.kvSet(`trade:${record.id}`, JSON.stringify({ body: "{}", at: 0 })); // a built trade is used once
    const verb = record.side === "sell" ? "Sold" : "Bought";
    const what = record.side === "sell" ? `${fmtUi(record.inUi)} ${record.symbol ?? "tokens"} for about ${fmtUi(record.outUi)} ${record.quote}` : `about ${fmtUi(record.outUi)} ${record.symbol ?? "tokens"} with ${fmtUi(record.inUi)} ${record.quote}`;
    const headline = record.status === "failed" ? `Your trade landed on Solana but failed; nothing changed hands` : `${verb} ${what} (you signed it)`;
    this.setState({
      ...this.state,
      trades: [record, ...(this.state.trades ?? [])].slice(0, 20),
      timeline: [{ runId: `trade-${record.id}`, at: record.at, headline, cards: 0, trigger: "trade" as const }, ...this.state.timeline].slice(0, TIMELINE_KEEP),
    });
    // Your holdings changed: look again in a few seconds so the page shows the wallet as it is now.
    if (record.status !== "failed") await this.schedule(4, "refreshAfterTrade");
  }

  async refreshAfterTrade() {
    this.clearStuckRun();
    if (this.state.status === "running" || !this.state.wallet) return;
    await this.run("run_now");
  }

  cardFailed(cardId: string, reason: string) {
    const now = new Date().toISOString();
    this.setState({ ...this.state, cards: this.state.cards.map((c) => (c.id === cardId ? { ...c, status: "failed", body: `${c.body} (${reason})`, updatedAt: now } : c)) });
  }

  rejectCard(cardId: string, reason: RejectReason) {
    const card = this.state.cards.find((c) => c.id === cardId);
    if (!card || card.status !== "open") return { ok: false };
    const now = new Date();
    const { memory, changed } = applyRejection(this.state.memory, { kind: card.kind, subjectMint: card.action.type === "swap_to_usdc" ? card.action.mint : undefined, symbol: undefined }, reason, now);
    this.setState({
      ...this.state,
      memory,
      cards: this.state.cards.map((c) => (c.id === cardId ? { ...c, status: "rejected", updatedAt: now.toISOString() } : c)),
    });
    return { ok: true, rule: changed };
  }

  /** "Got it" on an information-only card: done, without teaching the memory anything. */
  dismissCard(cardId: string) {
    const card = this.state.cards.find((c) => c.id === cardId);
    if (!card || card.status !== "open") return { ok: false };
    const now = new Date().toISOString();
    // Remembered against what the card said, so the same card stays away until something material changes.
    this.kvSet(`ack:${card.candidateId}`, materialKey(card.candidateId, card.facts));
    this.setState({ ...this.state, cards: this.state.cards.map((c) => (c.id === cardId ? { ...c, status: "rejected", updatedAt: now } : c)) });
    return { ok: true };
  }

  forget(key: string) {
    this.setState({ ...this.state, memory: forgetRule(this.state.memory, key) });
    return { ok: true };
  }

  // ------------------------------------------------------------------------------------------------ the loop

  private walletClaudeSpent(): number {
    return Number(this.kvGet(`claude:${today()}`) ?? "0");
  }

  private claudeBudget(): ClaudeBudget<string> {
    const stub = budgetStub(this.env);
    return {
      reserve: async (usd) => {
        if (this.walletClaudeSpent() + usd > WALLET_CLAUDE_CAP_USD) return null;
        const r = await stub.reserve("claude_usd", usd);
        return r.ok ? r.ticket : null;
      },
      settle: async (ticket, usd) => {
        await stub.settle(ticket, usd);
        this.kvSet(`claude:${today()}`, String(this.walletClaudeSpent() + usd));
      },
    };
  }

  private async run(trigger: RunSummary["trigger"], event?: MoveEvent) {
    const wallet = this.state.wallet!;
    const run: RunSummary = {
      id: `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`,
      wallet,
      trigger,
      ...(event ? { event: { mint: event.mint, symbol: event.symbol, changePct: event.changePct, windowMinutes: event.windowMinutes } } : {}),
      startedAt: new Date().toISOString(),
      stage: "look",
      calls: [],
      blocks: [],
      cardIds: [],
      skipped: [],
      costUsd: 0,
      credits: { coingecko: 0, helius: 0 },
    };
    let inFlight: InFlightCall[] = [];
    const push = (patch: Partial<RunSummary> = {}) => {
      Object.assign(run, patch);
      this.setState({ ...this.state, status: "running", currentRun: { ...run, calls: [...run.calls] }, inFlight: [...inFlight] });
    };
    const log = new CallLog(
      5,
      (r: CallRecord) => {
        run.calls.push(r);
        push();
      },
      (e) => {
        if (e.started) inFlight = [...inFlight, e.started];
        if (e.finished) inFlight = inFlight.filter((c) => c.id !== e.finished);
        push();
      },
    );
    push();

    const budget = budgetStub(this.env);
    try {
      // Stop before spending if the shared daily data limits are used up.
      const usage = await budget.usage();
      const full = (["coingecko_credits", "helius_credits"] as BudgetKind[]).find((k) => usage[k].spent >= usage[k].cap);
      if (full) throw new Error(`paused until midnight UTC: the daily ${full === "helius_credits" ? "Helius" : "CoinGecko"} limit is used up`);

      const cache = workersCache(this.env);
      const helius = new Helius(this.env.HELIUS_API_KEY, log, cache);
      const cg = new CoinGecko(this.env.COINGECKO_API_KEY, log, cache);

      // look
      const thresholdsNow = thresholdsFor(this.state.memory);
      const looked = await look(wallet, { helius, cg, log }, {
        // Safety details for the largest holdings that could deserve an exit card (at most 6 lookups, cached for an hour).
        infoForMints: (accounts, markets) =>
          accounts
            .filter((a) => a.amountRaw > 0n && markets[a.mint]?.priceUsd != null)
            .map((a) => ({ mint: a.mint, usd: Math.max(a.uiAmount, Number(a.amountRaw) / 10 ** a.decimals) * (markets[a.mint]!.priceUsd as number) }))
            .filter((x) => x.usd >= thresholdsNow.exitMinPositionUsd && x.mint !== "So11111111111111111111111111111111111111112")
            .sort((x, y) => y.usd - x.usd)
            .map((x) => x.mint),
        maxInfo: 6,
      });
      const snapshot = looked.snapshot;
      for (const p of looked.problems) run.skipped.push({ reason: p, count: 1 });
      const rows = holdingRows(snapshot);
      const portfolio = buildPortfolio(snapshot);
      const previous = this.snapshotAt();
      // Bumpwise Traders' public desk: today's market read, and their notes on tokens this wallet holds. Optional.
      let deskNotes: Record<string, DeskNote> = {};
      try {
        const desk = await readDesk(log, cache);
        const held = new Set(rows.map((r) => r.mint));
        deskNotes = Object.fromEntries(Object.entries(desk.notes).filter(([m]) => held.has(m)));
        this.kvSet("deskNotes", JSON.stringify(deskNotes));
        this.setState({ ...this.state, market: desk.market ? { ...desk.market, callId: desk.call.id } : null });
      } catch {
        run.skipped.push({ reason: "Bumpwise Traders' desk did not answer; the brief goes without its market read", count: 1 });
      }

      // detect
      push({ stage: "detect" });
      // Whose wallet the cards talk about: the owner's ("your"), or for an example or a read-only look, "this wallet".
      const viewer = this.isOwnAgent() ? "owner" : "other";
      // Tokenized stocks and other real-world assets among the holdings, read before the detectors so they know which
      // holdings are tokenized stocks (policy.ts: a live mint authority is normal for one, never an exit sign). The
      // same calls as before, only earlier; a failure leaves snapshot.rwa unset and nothing is treated as a stock.
      try {
        const held = [...new Set(snapshot.accounts.filter((a) => a.amountRaw > 0n).map((a) => a.mint))];
        if (held.length) snapshot.rwa = (await rwaFor(held, snapshot, cg)).rwa;
      } catch (e) {
        run.skipped.push({ reason: `real-world assets: ${(e as Error).message}`, count: 1 });
      }
      const detected = runDetectors(snapshot, thresholdsNow, viewer);
      // Woken by a move: open a case file on that token (at most 8 CoinGecko calls).
      let eventCaseFile: Candidate | undefined;
      if (event) {
        try {
          const c = await investigate(
            { mint: event.mint, snapshot, trigger: { kind: "move", changePct: event.changePct, windowMinutes: event.windowMinutes, fromUsd: event.fromUsd, toUsd: event.toUsd, at: event.at } },
            { cg },
          );
          detected.candidates.push(c);
          eventCaseFile = c;
        } catch (e) {
          run.skipped.push({ reason: `case file: ${(e as Error).message}`, count: 1 });
        }
      }

      // The person's standing orders, checked against this snapshot.
      let orderUpdates: OrderUpdate[] = [];
      const activeOrders = (this.state.orders ?? []).filter((o) => o.active);
      if (activeOrders.length) {
        const ev = evaluateOrders(snapshot, activeOrders);
        detected.candidates.push(...ev.candidates);
        orderUpdates = ev.updates;
      }
      // The tokenized-stock cards, from the real-world assets read above (none when that read failed).
      if (snapshot.rwa) {
        try {
          const found = rwaDetector(snapshot, thresholdsNow, viewer);
          detected.candidates.push(...found.candidates);
          detected.blocks.push(...found.blocks);
        } catch (e) {
          run.skipped.push({ reason: `real-world assets: ${(e as Error).message}`, count: 1 });
        }
      }
      this.kvSet("holdings", JSON.stringify(holdingsOf(snapshot)));
      this.pendingOrderUpdates = orderUpdates;
      for (const extra of pipeline.extraDetectors) {
        const r = await extra({ snapshot, thresholds: thresholdsNow, state: this.state, cg, event });
        detected.candidates.push(...r.candidates);
        detected.blocks.push(...r.blocks);
      }
      push({ blocks: detected.blocks });

      // decide (skipped when nothing changed since the last decision: quiet hours cost no Claude tokens)
      push({ stage: "decide" });
      // "Got it" on a card holds until something material on it changes.
      const acked = detected.candidates.filter((c) => this.kvGet(`ack:${c.id}`) === materialKey(c.id, c.facts));
      if (acked.length) {
        detected.candidates = detected.candidates.filter((c) => !acked.includes(c));
        run.skipped.push({ reason: "you said Got it and nothing material changed", count: acked.length });
      }
      // Dollar figures drift with prices every hour; only a material change asks Claude again. On someone else's wallet
      // the version of the cards' words is part of it, so cards saved before those words changed are written again once;
      // an owner's fingerprint is exactly what it was.
      const fingerprint = await sha256(decideFingerprintText(detected.candidates, this.state.memory, viewer));
      const openCards = this.state.cards.filter((c) => c.status === "open");
      let cards: Card[];
      // Cards worded by Claude before their blanks were kept (Card.fill, Dec 15) can't follow a look's figures: they are
      // decided once more, and from then on a kept card is filled again from each look (core/cardRefresh.ts).
      if (fingerprint === this.kvGet("decideFingerprint") && this.state.lastRun?.stage === "done" && canRefresh(openCards)) {
        cards = refreshCards(openCards, detected.candidates, viewer);
        run.skipped.push({ reason: "nothing changed since the last decision, so Claude was not asked", count: 1 });
      } else if (!detected.candidates.length) {
        cards = [];
        this.kvSet("decideFingerprint", fingerprint);
      } else {
        const d = await decide({
          candidates: detected.candidates,
          memory: this.state.memory,
          portfolio: { valueUsd: portfolio.valueUsd, tokens: portfolio.holdings.length + portfolio.more.count + portfolio.unpriced, skipped: 0, callIds: portfolio.callIds.slice(0, 4), asOf: portfolio.asOf },
          markets: snapshot.markets,
          viewer,
          deps: { anthropic: new Anthropic({ apiKey: this.env.ANTHROPIC_API_KEY }), cg, budget: this.claudeBudget(), log },
        });
        cards = d.cards;
        run.costUsd += d.costUsd;
        for (const lo of d.leftOut) run.skipped.push({ reason: `left out: ${lo.why}`, count: 1 });
        if (d.fallbackReason) run.skipped.push({ reason: `plain wording (${d.fallbackReason.replace(/_/g, " ")})`, count: 1 });
        this.kvSet("decideFingerprint", fingerprint);
      }

      // A move the watcher really saw always reaches the person: its case file gets a card even if Claude left it out.
      if (event) {
        const insight = detected.candidates.find((c) => c.kind === "insight" && c.caseFile?.subject.mint === event.mint);
        if (insight && !cards.some((c) => c.candidateId === insight.id)) {
          const t = templateCard(insight, viewer);
          const at = new Date().toISOString();
          cards = [{ id: crypto.randomUUID(), candidateId: insight.id, kind: "insight", title: t.title, body: t.body, facts: insight.facts, action: insight.action, severity: insight.severity, status: "open", wording: "template", createdAt: at, updatedAt: at, caseFile: insight.caseFile }, ...cards];
        }
      }

      // The figures each card's face shows in dollars, at this look's prices (display only).
      cards = withSales(cards, snapshot, rows);

      // Why the day's biggest movers moved: a look into each (trades, holders, news, sector, liquidity), reused for
      // WHY_FRESH_MS. A token the watcher woke us for already has its own case file.
      const fresh: HoldingWhy[] = [];
      for (const m of movers({ now: portfolio, rows, then: null }).slice(0, WHYS_PER_RUN)) {
        if (event && m.mint === event.mint) continue;
        if (whyIsFresh(this.state.whys?.[m.mint])) continue;
        const row = rows.find((r) => r.mint === m.mint);
        try {
          // SOL's own 24-hour change, the same figure as SOL's row (never the onchain call's figure for wrapped SOL).
          const solChangePct = solChange24h(snapshot);
          const w = await explainHolding(m.mint, snapshot, { changePct: row?.change24hPct ?? null, priceUsd: row?.priceUsd ?? null }, { cg }, snapshot.rwa?.[m.mint] as RwaDetail | undefined, { solChangePct });
          const n = deskNotes[m.mint];
          fresh.push(n ? { ...w, desk: { trader: n.trader, at: n.at, outcome: n.outcome, pnlPct: n.pnlPct, note: n.note } } : w);
        } catch (e) {
          run.skipped.push({ reason: `why ${m.symbol} moved: ${(e as Error).message}`, count: 1 });
        }
      }
      if (fresh.length) this.setState({ ...this.state, whys: keepWhys(this.state.whys ?? {}, fresh) });
      this.kvSet("marketsNow", JSON.stringify(Object.fromEntries(Object.entries(snapshot.markets).slice(0, 300))));
      this.kvSet("rwaNow", JSON.stringify(snapshot.rwa ?? {}));

      // build: each card's transaction is built and simulated when the person taps it, with a fresh blockhash
      push({ stage: "build" });

      // remember
      push({ stage: "remember" });
      run.cardIds = cards.map((c) => c.id);
      run.credits = { coingecko: log.credits("coingecko"), helius: log.credits("helius") };
      run.headline = checkInLine({
        portfolio,
        // The last check's total counted the way this one is (comparableThenUsd): what Chief stopped counting is no loss.
        previousValueUsd: previous ? comparableThenUsd(previous, portfolio) : null,
        needsYou: needsYouCount(cards),
        event: event ? { mint: event.mint, symbol: event.symbol, changePct: event.changePct, windowMinutes: event.windowMinutes } : undefined,
        ordersTripped: this.pendingOrderUpdates.map((u) => (this.state.orders ?? []).find((o) => o.id === u.id)?.text ?? "").filter(Boolean),
        viewer,
      });
      // What the agent caught (a sharp move it was woken for, or its own check) and the wallet's strongest findings,
      // from what this run read: no call of their own.
      const caughtNow = [
        ...(event ? [caughtMoveOf(run, event.at, eventCaseFile, rows.find((r) => r.mint === event.mint)?.valueUsd)] : []),
        ...(trigger === "schedule" ? [caughtCheckOf(run)] : []),
      ].filter((c): c is CaughtItem => c !== null);
      const caught = keepCaught(this.state.caught ?? this.caughtFromRuns(), caughtNow, Date.now());
      const lookParts: Omit<FindingInput, "trading" | "whys" | "caught"> = { ...lookInput(snapshot, rows, portfolio), at: snapshot.asOf, viewer };
      // Kept for refreshFindings (a trading reading or a "Why?" after this look), cut to the largest holdings and hidden
      // ones. Never fails the run: without it, the findings simply wait for the next look.
      try {
        this.kvSet("findingsLook", JSON.stringify(compactLook(lookParts)));
      } catch {
        run.skipped.push({ reason: "the findings could not keep this look's holdings for later", count: 1 });
      }
      const findings = this.findingsFrom(lookParts, caught);
      run.finishedAt = new Date().toISOString();
      run.stage = "done";
      run.logHash = await logHash(run);
      await Promise.all([budget.record("coingecko_credits", run.credits.coingecko), budget.record("helius_credits", run.credits.helius)]);
      this.keepSnapshot(portfolio, rows);
      this.remember(run, cards, portfolio, { caught, ...(findings ? { findings } : {}) });
      this.saveOrderUpdates();
      await this.reportHoldings(rows).catch(() => {});
      await this.briefAfterRun(trigger).catch(() => {});
    } catch (e) {
      run.stage = "failed";
      run.error = (e as Error).message;
      run.finishedAt = new Date().toISOString();
      run.credits = { coingecko: log.credits("coingecko"), helius: log.credits("helius") };
      await Promise.allSettled([budget.record("coingecko_credits", run.credits.coingecko), budget.record("helius_credits", run.credits.helius)]);
      this.remember(run, null); // a failed run never wipes the inbox
    }
  }

  private remember(run: RunSummary, cards: Card[] | null, portfolio?: Portfolio, seen: Pick<ChiefState, "findings" | "caught"> = {}) {
    this.sql`INSERT OR REPLACE INTO runs (id, at, body) VALUES (${run.id}, ${run.startedAt}, ${JSON.stringify(run)})`;
    const merged = cards === null ? this.state.cards : mergeCards(this.state.cards, cards);
    const timeline = [
      { runId: run.id, at: run.startedAt, headline: run.headline ?? run.error ?? "", cards: run.cardIds.length, trigger: run.trigger },
      ...this.state.timeline,
    ].slice(0, TIMELINE_KEEP);
    this.setState({ ...this.state, status: "idle", currentRun: null, lastRun: run, cards: merged, timeline, inFlight: [], ...(portfolio ? { portfolio } : {}), ...seen });
  }

  // ------------------------------------------------------------------------------------------------ findings

  /**
   * The wallet's strongest findings (core/topFinding.ts) from a look's holdings and today's trading reading, whys and
   * caught moves, all already in hand. Never fails a run: on any error the last findings stay.
   */
  private findingsFrom(look: Omit<FindingInput, "trading" | "whys" | "caught">, caught: CaughtItem[]): Findings | null {
    try {
      return { at: look.at, items: topFindings({ ...look, trading: this.state.trading ?? null, whys: this.state.whys ?? {}, caught }) };
    } catch {
      return this.state.findings ?? null;
    }
  }

  /** The findings again, from the last look, after something they read changed since (a trading reading, a "Why?"). */
  private refreshFindings() {
    const raw = this.kvGet("findingsLook");
    if (!raw) return;
    try {
      const look = JSON.parse(raw) as Omit<FindingInput, "trading" | "whys" | "caught">;
      const findings = this.findingsFrom(look, this.state.caught ?? []);
      if (findings) this.setState({ ...this.state, findings });
    } catch {
      /* the last findings stay */
    }
  }

  /**
   * For an agent from before the strip: its sharp moves and checks from the runs it kept (KEEP_DAYS), each move with
   * its case file's finding when the card made from it is still here.
   */
  private caughtFromRuns(): CaughtItem[] {
    const out: CaughtItem[] = [];
    try {
      for (const r of this.sql<{ body: string }>`SELECT body FROM runs ORDER BY at DESC LIMIT 200`) {
        const run = JSON.parse(r.body) as RunSummary;
        if (run.stage !== "done") continue;
        if (run.trigger === "event" && run.event) {
          const card = this.state.cards.find((c) => c.kind === "insight" && c.caseFile?.subject.mint === run.event!.mint && run.cardIds.includes(c.id));
          const value = this.snapshotAt(run.finishedAt ?? run.startedAt)?.rows.find((x) => x.mint === run.event!.mint)?.valueUsd;
          const m = caughtMoveOf(run, run.startedAt, card, value);
          if (m) out.push(m);
        } else if (run.trigger === "schedule") out.push(caughtCheckOf(run));
      }
    } catch {
      /* none */
    }
    return keepCaught([], out, Date.now());
  }

  // ------------------------------------------------------------------------------------------------ holdings and the brief

  /** Store this run's holdings for later comparisons, and let go of anything older than KEEP_DAYS. */
  private keepSnapshot(portfolio: Portfolio, rows: HoldingRow[]) {
    this.sql`INSERT OR REPLACE INTO snapshots (at, body) VALUES (${portfolio.asOf}, ${JSON.stringify(toStored(portfolio, rows))})`;
    this.kvSet("rowsNow", JSON.stringify(rows.slice(0, 300)));
    const cutoff = new Date(Date.now() - KEEP_DAYS * 86400_000).toISOString();
    this.sql`DELETE FROM snapshots WHERE at < ${cutoff}`;
    this.sql`DELETE FROM runs WHERE at < ${cutoff}`;
  }

  /**
   * The signed-in owner opened the page. Opens within SAME_VISIT_MS of the last count as one visit, so a reload keeps
   * the brief. A new visit writes "since you last looked", after a fresh look when the last run is old.
   */
  async markSeen() {
    if (!this.state.wallet) return { ok: false };
    const now = Date.now();
    const last = this.kvGet("lastSeen");
    const newVisit = !last || now - Date.parse(last) > SAME_VISIT_MS;
    if (newVisit) this.kvSet("visitSince", last ?? "");
    this.kvSet("lastSeen", new Date(now).toISOString());
    this.kvSet("lastVisit", new Date(now).toISOString()); // keeps the agent awake
    this.noteOwnerVisit(now);
    if (this.state.status === "sleeping" && !this.hourlyFromMs(now)) {
      await this.armChecks();
      this.setState({ ...this.state, status: "idle", nextRunAt: new Date(now + CHECK_INTERVAL_MS).toISOString() });
    }
    const since = this.kvGet("visitSince") || null;
    this.setState({ ...this.state, lastSeenAt: since });
    // "Your trading", when a day has passed since the last read: a few seconds later, without holding up the page.
    if (this.isOwnAgent() && this.tradingDue(now)) await this.schedule(3, "analyzeTrading");
    const briefIsCurrent = this.state.brief && !newVisit && now - Date.parse(this.state.brief.at) < SAME_VISIT_MS;
    if (briefIsCurrent) return { ok: true, since };
    const lastRunAt = this.state.lastRun?.finishedAt ?? this.state.lastRun?.startedAt;
    if (this.state.status === "running" || !lastRunAt || now - Date.parse(lastRunAt) > CHECK_INTERVAL_MS) {
      // The next run writes the brief: the one under way, the first one sign-in scheduled, or one started now.
      this.kvSet("briefPending", "1");
      if (this.state.status !== "running" && lastRunAt) await this.schedule(1, "tick");
    } else {
      await this.writeBriefNow();
    }
    return { ok: true, since };
  }

  /**
   * A visit to one of the public demo or sample wallets: keeps its hourly loop going while people look (it sleeps after
   * a week without visits, like any agent) and starts a look only when the last one began CHECK_INTERVAL ago or more
   * (publicLookDue): visits never start looks faster than that, however many there are; one that slept is due at once.
   */
  async visitPublic(wallet: string) {
    if (this.state.wallet && this.state.wallet !== wallet) return { started: false, reason: "wrong wallet" };
    if (this.retiredExample()) {
      await this.stopRetired();
      return { started: false, reason: "this example is no longer shown", runId: this.state.lastRun?.id ?? null };
    }
    const now = Date.now();
    this.kvSet("public", "1");
    this.kvSet("lastVisit", new Date(now).toISOString());
    if (!this.state.wallet) this.setState({ ...this.state, wallet });
    if (!this.state.nextRunAt || this.state.status === "sleeping") {
      await this.armChecks();
      this.setState({ ...this.state, status: this.state.status === "sleeping" ? "idle" : this.state.status, nextRunAt: new Date(now + CHECK_INTERVAL_MS).toISOString() });
    }
    this.clearStuckRun();
    // Checked and started with no await between them (run() marks itself running before its first await), so two visits
    // at once can't both start a look.
    if (!publicLookDue(this.state.lastRun?.startedAt, this.state.status === "running", now)) {
      // While a look is running, the visit that started it schedules the reading after its look; scheduling it here
      // would land inside that look's measured Claude spend (exampleLook) and count the reading twice in the share.
      if (this.state.status !== "running") await this.tradingAfterVisit(now);
      return { started: false, reason: `Chief looked at this example in the last ${CHECK_INTERVAL_S / 3600} hours; this is that look`, runId: this.state.lastRun?.id ?? null };
    }
    await this.run("peek");
    // After the look, a few seconds later: exampleLook measures the look's Claude spend right after this returns, so
    // the reading (a separate, later run of analyzeTrading) is recorded once, by itself.
    await this.tradingAfterVisit(Date.now());
    return { started: true, runId: this.state.lastRun?.id ?? null };
  }

  /** An example wallet's trading, read-only, when a day has passed since the last read: a few seconds after the visit. */
  private async tradingAfterVisit(now: number) {
    if (this.isExampleAgent() && this.tradingDue(now)) await this.schedule(3, "analyzeTrading");
  }

  /** A visit to an example that started no look because the looks-at-others share is used up: the trading reading
   * still gets its turn, which then says plainly that the share is used up (reading nothing and spending nothing). An
   * example nobody opened before learns its address here, as a visit would, so its panel can say so too. */
  async visitPublicTrading(wallet: string) {
    if (this.state.wallet && this.state.wallet !== wallet) return;
    if (this.name !== wallet) return; // only an example's own public agent
    if (!this.state.wallet) {
      this.kvSet("public", "1");
      this.setState({ ...this.state, wallet });
    }
    await this.tradingAfterVisit(Date.now());
  }

  /** After a run: write the brief the owner's visit asked for, or a first one, or one for a read-only look. */
  private async briefAfterRun(trigger: RunSummary["trigger"]) {
    const isPublic = this.kvGet("public") === "1";
    const publicStale = isPublic && (trigger !== "schedule" || !this.state.brief || Date.now() - Date.parse(this.state.brief.at) > HOUR * 1000);
    if (this.kvGet("briefPending") === "1" || trigger === "peek" || !this.state.brief || publicStale) {
      this.kvSet("briefPending", "0");
      await this.writeBriefNow();
    }
  }

  /**
   * "Why?" on one holding: look into why it moved over the last day. Only for a token this wallet holds, reused for
   * three hours, and at most one fresh look every 20 seconds per wallet (each costs up to 8 CoinGecko calls).
   */
  /** Today's saved answer to "Why?" on this holding (or a fresh one), shown again free; null when a new look is due. */
  whySaved(mint: string): HoldingWhy | null {
    const known = this.state.whys?.[mint];
    return whyIsSaved(known) ? known : null;
  }

  /** Whether the last look shows this wallet holding this token (listed or hidden). Read only: the Trade tab's price route asks. */
  heldInLastLook(mint: string): boolean {
    const p = this.state.portfolio;
    return !!p && [...p.holdings, ...(p.hidden ?? [])].some((h) => !h.native && h.mint === mint);
  }

  /** The look the page shows now: the last run's id and when it started. */
  lastLook(): { runId: string; at: string } | null {
    const r = this.state.lastRun;
    return r ? { runId: r.id, at: r.startedAt } : null;
  }

  async explainNow(mint: string): Promise<{ ok: true; why: HoldingWhy; fresh: boolean; credits: number } | { ok: false; reason: string }> {
    const rows = JSON.parse(this.kvGet("rowsNow") ?? "[]") as HoldingRow[];
    const row = rows.find((r) => r.mint === mint);
    if (!row) return { ok: false, reason: "this wallet doesn't hold that token" };
    const known = this.state.whys?.[mint];
    if (whyIsSaved(known)) return { ok: true, why: known, fresh: false, credits: 0 };
    const last = Number(this.kvGet("whyAt") ?? "0");
    if (Date.now() - last < 20_000) return { ok: false, reason: "one look at a time; try again in a few seconds" };
    this.kvSet("whyAt", String(Date.now()));
    const budget = budgetStub(this.env);
    const usage = await budget.usage();
    if (usage.coingecko_credits.spent >= usage.coingecko_credits.cap) return { ok: false, reason: "the daily CoinGecko limit is used up; try again after midnight UTC" };
    const log = new CallLog(5);
    const cg = new CoinGecko(this.env.COINGECKO_API_KEY, log, workersCache(this.env));
    const markets = JSON.parse(this.kvGet("marketsNow") ?? "{}") as WalletSnapshot["markets"];
    const snapshot: WalletSnapshot = {
      wallet: this.state.wallet ?? "",
      asOf: new Date().toISOString(),
      solLamports: 0,
      solUsd: null,
      accounts: [],
      markets,
      pnl: {},
      info: {},
      pools: {},
      callIds: { accounts: [], sol: null, solUsd: null, markets: {}, pnl: null, info: {}, pools: {} },
      unpriced: [],
    };
    const rwaNow = JSON.parse(this.kvGet("rwaNow") ?? "{}") as Record<string, RwaDetail>;
    const found = await explainHolding(mint, snapshot, { changePct: row.change24hPct, priceUsd: row.priceUsd }, { cg }, rwaNow[mint], { solChangePct: rows.find((r) => r.native)?.change24hPct ?? null });
    const n = (JSON.parse(this.kvGet("deskNotes") ?? "{}") as Record<string, DeskNote>)[mint];
    const why = n ? { ...found, desk: { trader: n.trader, at: n.at, outcome: n.outcome, pnlPct: n.pnlPct, note: n.note } } : found;
    await budget.record("coingecko_credits", log.credits("coingecko")).catch(() => {});
    this.setState({ ...this.state, whys: keepWhys(this.state.whys ?? {}, [why]) });
    this.refreshFindings();
    return { ok: true, why, fresh: true, credits: log.credits("coingecko") };
  }

  private async writeBriefNow() {
    const portfolio = this.state.portfolio;
    if (!portfolio) return;
    const rows = JSON.parse(this.kvGet("rowsNow") ?? "[]") as HoldingRow[];
    const since = this.name.startsWith("peek-") ? null : this.kvGet("visitSince") || null;
    const then = since ? this.snapshotAt(since) : null;
    const open = this.state.cards.filter((c) => c.status === "open");
    // Housekeeping gets a line at most once a week, and only when it is worth a dollar or something new turned up.
    // Only the owner can act on housekeeping, so read-only looks and the public wallets never mention it.
    const ownAgent = !this.name.startsWith("peek-") && this.kvGet("public") !== "1";
    const cleanupCard = ownAgent ? open.find((c) => c.kind === "reclaim") : undefined;
    let cleanup: BriefInput["cleanup"] = null;
    if (cleanupCard && cleanupCard.action.type === "close_accounts") {
      // What sits in the empty accounts: the card's first SOL fact (the reclaim detector's total of every account that
      // can be closed; until that lands, the same as this transaction's batch), else the batch's own accounts.
      const solFact = cleanupCard.facts.find((f) => f.unit === "sol" && typeof f.value === "number" && Number.isFinite(f.value));
      const lamports = solFact ? Math.round((solFact.value as number) * 1e9) : cleanupCard.action.accounts.reduce((n, a) => n + a.lamports, 0);
      const solPrice = portfolio.holdings.find((h) => h.native)?.priceUsd ?? null;
      const usd = solPrice !== null ? (lamports / 1e9) * solPrice : null;
      const lastMention = this.kvGet("cleanupMentioned");
      const [mentionedAt, mentionedId] = lastMention ? (JSON.parse(lastMention) as [string, string]) : ["", ""];
      const due = !mentionedAt || Date.now() - Date.parse(mentionedAt) > CLEANUP_MENTION_DAYS * 86400_000 || mentionedId !== cleanupCard.candidateId;
      if (due && (usd ?? 0) >= 1) {
        cleanup = { lamports, usd };
        this.kvSet("cleanupMentioned", JSON.stringify([new Date().toISOString(), cleanupCard.candidateId]));
      }
    }
    const ordersTripped = (this.state.orders ?? []).filter((o) => o.lastTrippedAt && (!since || o.lastTrippedAt > since)).map((o) => o.text);
    const input: BriefInput = { now: portfolio, rows, then, since, ordersTripped, cleanup, at: new Date().toISOString(), whys: this.state.whys ?? {}, viewer: this.isOwnAgent() ? "owner" : "other", market: this.state.market && Date.now() - Date.parse(this.state.market.at) < 3 * 3600_000 ? this.state.market : null, deskNotes: JSON.parse(this.kvGet("deskNotes") ?? "{}") as Record<string, DeskNote> };
    const log = new CallLog(1);
    const r = await writeBrief(input, { anthropic: new Anthropic({ apiKey: this.env.ANTHROPIC_API_KEY }), budget: this.claudeBudget(), log });
    this.setState({ ...this.state, brief: r.brief, lastSeenAt: since });
  }
}

/**
 * New open cards replace old open ones; signed, rejected and failed cards stay as history. A fresh card for the same
 * candidate as an open one keeps that card's id, so a run finishing while the person is signing never pulls the card
 * out from under them (their signature lands on the card they tapped).
 */
export function mergeCards(old: Card[], fresh: Card[]): Card[] {
  const openByCandidate = new Map(old.filter((c) => c.status === "open").map((c) => [c.candidateId, c]));
  const kept = fresh.map((c) => {
    const was = openByCandidate.get(c.candidateId);
    return was ? { ...c, id: was.id, createdAt: was.createdAt } : c;
  });
  const freshIds = new Set(kept.map((c) => c.id));
  const history = old.filter((c) => c.status !== "open" && !freshIds.has(c.id)).slice(0, 50);
  return [...kept, ...history];
}

const fmtUi = (n: number) => (n >= 1000 ? Math.round(n).toLocaleString("en-US") : n >= 1 ? n.toLocaleString("en-US", { maximumFractionDigits: 2 }) : n.toPrecision(3));

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function logHash(run: RunSummary): Promise<string> {
  return sha256(JSON.stringify({ id: run.id, wallet: run.wallet, startedAt: run.startedAt, calls: run.calls.map((c) => [c.id, c.path, c.status, c.at]), blocks: run.blocks, cardIds: run.cardIds, headline: run.headline }));
}

/** What the wallet holds, in the shape the order reader needs (symbols, names, CoinGecko categories). */
function holdingsOf(s: WalletSnapshot): OrderHolding[] {
  const mints = [...new Set(s.accounts.filter((a) => a.amountRaw > 0n).map((a) => a.mint))];
  return mints.slice(0, 200).map((mint) => ({ mint, symbol: s.markets[mint]?.symbol ?? null, name: s.markets[mint]?.name ?? null, categories: s.categories?.[mint] ?? [] }));
}
