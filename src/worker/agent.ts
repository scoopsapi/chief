// One ChiefAgent per wallet, named by the wallet address (read-only peeks use "peek-<wallet>"). It runs the loop
// look → detect → decide → build → remember every hour once its owner signs in, and streams each run live to the
// page through its state. Clients may watch the state but never change it: every action goes through Worker routes
// that check the signed-in wallet before calling the methods below.
import Anthropic from "@anthropic-ai/sdk";
import { Agent } from "agents";
import { CallLog, type CallRecord, type JsonCache } from "../core/calls";
import { CoinGecko } from "../core/cg";
import type { ClaudeBudget } from "../core/costs";
import { decide } from "../core/decide";
import { runDetectors } from "../core/detectors";
import { Helius } from "../core/helius";
import { look } from "../core/look";
import { applyApproval, applyRejection, forgetRule, thresholdsFor, type RejectReason } from "../core/memory";
import { evaluateOrders, type OrderUpdate } from "../core/detectors/orders";
import { rwa as rwaDetector } from "../core/detectors/rwa";
import { parseOrder, type OrderHolding, type ParsedOrder } from "../core/orders";
import { rwaFor } from "../core/rwa";
import { investigate } from "../core/investigate";
import { templateCard } from "../core/templates";
import type { Candidate, Card, ChiefState, GuardrailBlock, InFlightCall, MemoryRule, OrderRule, RunSummary, StandingOrder, Thresholds, WalletSnapshot } from "../core/types";
import type { BudgetKind } from "./budget";
import type { SharedCache } from "./sharedCache";
import type { MoveEvent, Watcher } from "./watcher";
import type { Connection, ConnectionContext } from "agents";
import type { AppEnv } from "./env";

export type { ChiefState } from "../core/types";

const HOUR = 3600;
const TIMELINE_KEEP = 72;
const WALLET_CLAUDE_CAP_USD = 0.6; // per wallet per UTC day
const MIN_GAP_OWNER_S = 30;
const MIN_GAP_OTHERS_S = 120;
const SLEEP_AFTER_IDLE_DAYS = 7;
const STUCK_RUN_MS = 3 * 60_000; // a run never takes this long; one that "runs" longer died partway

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

export class ChiefAgent extends Agent<AppEnv, ChiefState> {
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

  /** Understand an order in the person's words, against what the wallet held at its last look. Saves nothing. */
  async previewOrder(text: string): Promise<ParsedOrder & { previewId?: string }> {
    const holdings = JSON.parse(this.kvGet("holdings") ?? "[]") as OrderHolding[];
    const parsed = await parseOrder(text, holdings, { anthropic: new Anthropic({ apiKey: this.env.ANTHROPIC_API_KEY }), budget: this.claudeBudget(), log: new CallLog(1) });
    if (!parsed.ok) return parsed;
    const previewId = crypto.randomUUID();
    this.kvSet(`orderPreview:${previewId}`, JSON.stringify({ text, rule: parsed.rule, understood: parsed.understood, at: Date.now() }));
    return { ...parsed, previewId };
  }

  /** Save an order. The rule is never taken from the page: it comes from our own preview, or the text is read again. */
  async addOrder(text: string, previewId?: string): Promise<{ ok: true; order: StandingOrder } | { ok: false; reason: string }> {
    let rule: OrderRule | null = null;
    let understood = "";
    const raw = previewId ? this.kvGet(`orderPreview:${previewId}`) : null;
    if (raw) {
      const p = JSON.parse(raw) as { text: string; rule: OrderRule; understood: string; at: number };
      if (p.text === text && Date.now() - p.at < 15 * 60_000) ({ rule, understood } = p);
    }
    if (!rule) {
      const parsed = await this.previewOrder(text);
      if (!parsed.ok) return { ok: false, reason: parsed.reason };
      ({ rule, understood } = parsed);
    }
    if ((this.state.orders ?? []).length >= 10) return { ok: false, reason: "You can keep up to 10 standing orders." };
    const order: StandingOrder = { id: crypto.randomUUID().slice(0, 8), text: text.slice(0, 300), understood, rule, active: true, createdAt: new Date().toISOString() };
    this.setState({ ...this.state, orders: [...(this.state.orders ?? []), order] });
    return { ok: true, order };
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
  }

  private kvGet(k: string): string | null {
    const rows = this.sql<{ v: string }>`SELECT v FROM kv WHERE k = ${k}`;
    return rows.length ? rows[0].v : null;
  }

  private kvSet(k: string, v: string) {
    this.sql`INSERT OR REPLACE INTO kv (k, v) VALUES (${k}, ${v})`;
  }

  // ------------------------------------------------------------------------------------------------ lifecycle

  /** Called when the owner signs in: remember the wallet and start the hourly loop (idempotent). */
  async enroll(wallet: string) {
    if (this.state.wallet && this.state.wallet !== wallet) throw new Error("this agent belongs to another wallet");
    this.kvSet("lastVisit", new Date().toISOString());
    await this.scheduleEvery(HOUR, "tick");
    const nextRunAt = new Date(Date.now() + HOUR * 1000).toISOString();
    this.setState({ ...this.state, wallet, status: this.state.status === "sleeping" ? "idle" : this.state.status, nextRunAt });
    // A fresh look right away (without holding up sign-in) when there is none yet or the last is over 2 minutes old,
    // so signing back in after a change in the wallet shows the wallet as it is now.
    const last = this.state.lastRun?.startedAt;
    if (!last || Date.now() - Date.parse(last) > 2 * 60_000) await this.schedule(2, "tick");
    return { wallet, nextRunAt };
  }

  /** The hourly run. A wallet nobody has visited for a week sleeps until its owner comes back. */
  async tick() {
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
    this.setState({ ...this.state, nextRunAt: new Date(Date.now() + HOUR * 1000).toISOString() });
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
    if (byOwner) this.kvSet("lastVisit", new Date().toISOString());
    if (!this.state.wallet) this.setState({ ...this.state, wallet });
    await this.run(trigger);
    return { started: true, runId: this.state.lastRun?.id ?? null };
  }

  /** The watcher saw one of this wallet's tokens move sharply: look again now, with that move in hand. */
  async onMove(event: MoveEvent) {
    if (!this.state.wallet || this.state.status === "sleeping") return;
    this.clearStuckRun();
    if (this.state.status === "running") return;
    this.setState({ ...this.state, watch: { ...(this.state.watch ?? { tokens: 0, mode: "poll" }), lastEventAt: event.at, lastEvent: `${event.symbol ?? event.mint.slice(0, 4)} ${event.changePct > 0 ? "+" : ""}${event.changePct}% in ${event.windowMinutes} min` } });
    await this.run("event", event);
  }

  /** Someone opened this inbox: ask the watcher to stream this wallet's tokens live while they look. */
  async onConnect(connection: Connection, ctx: ConnectionContext) {
    await super.onConnect?.(connection, ctx);
    if (!this.state.wallet || this.name.startsWith("peek-") || !this.state.nextRunAt) return;
    try {
      const w = await watcherStub(this.env).viewing(this.state.wallet);
      this.setState({ ...this.state, watch: { tokens: w.tokens, mode: w.mode, lastEventAt: w.lastEventAt ?? this.state.watch?.lastEventAt, lastEvent: w.lastEvent ?? this.state.watch?.lastEvent } });
    } catch {
      /* watching is a bonus; the inbox works without it */
    }
  }

  /** After a run of an enrolled wallet: tell the watcher the largest holdings worth watching between runs. */
  private async reportHoldings(snapshot: WalletSnapshot) {
    if (this.name.startsWith("peek-") || !this.state.nextRunAt) return;
    const tokens = snapshot.accounts
      .filter((a) => a.amountRaw > 0n && !a.isNative)
      .map((a) => {
        const m = snapshot.markets[a.mint];
        const usd = m?.priceUsd != null ? Math.max(a.uiAmount, Number(a.amountRaw) / 10 ** a.decimals) * m.priceUsd : 0;
        return { mint: a.mint, symbol: m?.symbol, usd };
      })
      .filter((t) => t.usd >= WATCH_MIN_USD && !STABLE_SYMBOLS.has((t.symbol ?? "").toUpperCase()))
      .sort((x, y) => y.usd - x.usd)
      .slice(0, WATCH_MAX)
      .map(({ mint, symbol }) => ({ mint, symbol }));
    const w = await watcherStub(this.env).track(this.state.wallet!, tokens);
    this.setState({ ...this.state, watch: { tokens: w.tokens, mode: w.mode, lastEventAt: w.lastEventAt ?? this.state.watch?.lastEventAt, lastEvent: w.lastEvent ?? this.state.watch?.lastEvent } });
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

      // detect
      push({ stage: "detect" });
      const detected = runDetectors(snapshot, thresholdsNow);
      // Woken by a move: open a case file on that token (at most 8 CoinGecko calls).
      if (event) {
        try {
          const c = await investigate(
            { mint: event.mint, snapshot, trigger: { kind: "move", changePct: event.changePct, windowMinutes: event.windowMinutes, fromUsd: event.fromUsd, toUsd: event.toUsd, at: event.at } },
            { cg },
          );
          detected.candidates.push(c);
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
      // Tokenized stocks and other real-world assets among the holdings.
      try {
        const held = [...new Set(snapshot.accounts.filter((a) => a.amountRaw > 0n).map((a) => a.mint))];
        if (held.length) {
          const r = await rwaFor(held, snapshot, cg);
          snapshot.rwa = r.rwa;
          const found = rwaDetector(snapshot, thresholdsNow);
          detected.candidates.push(...found.candidates);
          detected.blocks.push(...found.blocks);
        }
      } catch (e) {
        run.skipped.push({ reason: `real-world assets: ${(e as Error).message}`, count: 1 });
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
      const fingerprint = await sha256(JSON.stringify({ c: detected.candidates.map((c) => [c.id, c.facts.map((f) => f.display)]), m: this.state.memory.map((r) => [r.key, r.value ?? null]) }));
      const openCards = this.state.cards.filter((c) => c.status === "open");
      let cards: Card[];
      let headline: string;
      if (fingerprint === this.kvGet("decideFingerprint") && this.state.lastRun?.stage === "done") {
        cards = openCards;
        headline = this.state.lastRun?.headline ?? summarise(snapshot, cards.length);
        run.skipped.push({ reason: "nothing changed since the last decision, so Claude was not asked", count: 1 });
      } else if (!detected.candidates.length) {
        cards = [];
        headline = summarise(snapshot, 0);
        this.kvSet("decideFingerprint", fingerprint);
      } else {
        const d = await decide({
          candidates: detected.candidates,
          memory: this.state.memory,
          portfolio: portfolioOf(snapshot, detected.blocks.length),
          markets: snapshot.markets,
          deps: { anthropic: new Anthropic({ apiKey: this.env.ANTHROPIC_API_KEY }), cg, budget: this.claudeBudget(), log },
        });
        cards = d.cards;
        headline = d.headline;
        run.costUsd += d.costUsd;
        for (const lo of d.leftOut) run.skipped.push({ reason: `left out: ${lo.why}`, count: 1 });
        if (d.fallbackReason) run.skipped.push({ reason: `plain wording (${d.fallbackReason.replace(/_/g, " ")})`, count: 1 });
        this.kvSet("decideFingerprint", fingerprint);
      }

      // A move the watcher really saw always reaches the person: its case file gets a card even if Claude left it out.
      if (event) {
        const insight = detected.candidates.find((c) => c.kind === "insight" && c.caseFile?.subject.mint === event.mint);
        if (insight && !cards.some((c) => c.candidateId === insight.id)) {
          const t = templateCard(insight);
          const at = new Date().toISOString();
          cards = [{ id: crypto.randomUUID(), candidateId: insight.id, kind: "insight", title: t.title, body: t.body, facts: insight.facts, action: insight.action, severity: insight.severity, status: "open", wording: "template", createdAt: at, updatedAt: at, caseFile: insight.caseFile }, ...cards];
        }
      }

      // build: each card's transaction is built and simulated when the person taps it, with a fresh blockhash
      push({ stage: "build" });

      // remember
      push({ stage: "remember" });
      run.cardIds = cards.map((c) => c.id);
      run.credits = { coingecko: log.credits("coingecko"), helius: log.credits("helius") };
      run.headline = headline;
      run.finishedAt = new Date().toISOString();
      run.stage = "done";
      run.logHash = await logHash(run);
      await Promise.all([budget.record("coingecko_credits", run.credits.coingecko), budget.record("helius_credits", run.credits.helius)]);
      this.remember(run, cards);
      this.saveOrderUpdates();
      await this.reportHoldings(snapshot).catch(() => {});
    } catch (e) {
      run.stage = "failed";
      run.error = (e as Error).message;
      run.finishedAt = new Date().toISOString();
      run.credits = { coingecko: log.credits("coingecko"), helius: log.credits("helius") };
      await Promise.allSettled([budget.record("coingecko_credits", run.credits.coingecko), budget.record("helius_credits", run.credits.helius)]);
      this.remember(run, null); // a failed run never wipes the inbox
    }
  }

  private remember(run: RunSummary, cards: Card[] | null) {
    this.sql`INSERT OR REPLACE INTO runs (id, at, body) VALUES (${run.id}, ${run.startedAt}, ${JSON.stringify(run)})`;
    const merged = cards === null ? this.state.cards : mergeCards(this.state.cards, cards);
    const timeline = [
      { runId: run.id, at: run.startedAt, headline: run.headline ?? run.error ?? "", cards: run.cardIds.length, trigger: run.trigger },
      ...this.state.timeline,
    ].slice(0, TIMELINE_KEEP);
    this.setState({ ...this.state, status: "idle", currentRun: null, lastRun: run, cards: merged, timeline, inFlight: [] });
  }
}

/** New open cards replace old open ones; signed, rejected and failed cards stay as history. */
function mergeCards(old: Card[], fresh: Card[]): Card[] {
  const freshIds = new Set(fresh.map((c) => c.id));
  const history = old.filter((c) => c.status !== "open" && !freshIds.has(c.id)).slice(0, 50);
  return [...fresh, ...history];
}

function portfolioOf(s: WalletSnapshot, skipped: number) {
  let valueUsd = 0;
  let priced = false;
  for (const a of s.accounts) {
    const m = s.markets[a.mint];
    if (a.amountRaw > 0n && m?.priceUsd != null) {
      valueUsd += a.uiAmount * m.priceUsd;
      priced = true;
    }
  }
  if (s.solUsd != null) {
    valueUsd += (s.solLamports / 1e9) * s.solUsd;
    priced = true;
  }
  return {
    valueUsd: priced ? Math.round(valueUsd * 100) / 100 : null,
    tokens: s.accounts.filter((a) => a.amountRaw > 0n).length,
    skipped,
    callIds: [...s.callIds.accounts, ...Object.values(s.callIds.markets).slice(0, 3)],
    asOf: s.asOf,
  };
}

function summarise(s: WalletSnapshot, cards: number): string {
  const empty = s.accounts.filter((a) => a.amountRaw === 0n).length;
  const held = s.accounts.length - empty;
  return cards ? `${cards} thing${cards > 1 ? "s" : ""} worth your time` : `Nothing needs you right now: ${held} tokens held, ${empty} empty accounts checked`;
}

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
