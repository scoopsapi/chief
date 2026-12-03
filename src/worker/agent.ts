// One ChiefAgent per wallet, named by the wallet address (read-only peeks use "peek:<wallet>"). It runs the loop
// look → detect → decide → build → remember every hour once its owner signs in, and streams each run live to the
// page through its state. Clients may watch the state but never change it: every action goes through Worker routes
// that check the signed-in wallet.
import { Agent } from "agents";
import { CallLog, type CallRecord, type JsonCache } from "../core/calls";
import { CoinGecko } from "../core/cg";
import { Helius } from "../core/helius";
import { look } from "../core/look";
import type { Card, Candidate, ChiefState, Detector, GuardrailBlock, MemoryRule, RunSummary, Thresholds, WalletSnapshot } from "../core/types";
import { DEFAULT_THRESHOLDS } from "../core/types";
import type { AppEnv } from "./env";

export type { ChiefState } from "../core/types";

const HOUR = 3600;
const TIMELINE_KEEP = 72;

/** Workers' shared cache, so popular tokens' info and pools cost one credit for everyone. */
function workersCache(): JsonCache {
  const cache = (globalThis as unknown as { caches?: { default: Cache } }).caches?.default;
  const keyUrl = (k: string) => `https://cache.chief.internal/${encodeURIComponent(k)}`;
  return {
    async get(k) {
      if (!cache) return null;
      const r = await cache.match(keyUrl(k));
      if (!r) return null;
      return { value: await r.json(), at: r.headers.get("x-at") ?? new Date().toISOString() };
    },
    async put(k, v, ttl) {
      if (!cache) return;
      await cache.put(keyUrl(k), new Response(JSON.stringify(v), { headers: { "content-type": "application/json", "cache-control": `max-age=${ttl}`, "x-at": new Date().toISOString() } }));
    },
  };
}

/** Pieces built in parallel and wired in by the lead. Until they land, the loop runs with none. */
export const pipeline: {
  detectors: Detector[];
  decide?: (args: { candidates: Candidate[]; memory: MemoryRule[]; snapshot: WalletSnapshot; log: CallLog; env: AppEnv }) => Promise<{ cards: Card[]; headline: string; costUsd: number }>;
  thresholdsFor?: (memory: MemoryRule[]) => Thresholds;
} = { detectors: [] };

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
  };

  /** Only the server changes state; a page's attempt to write it is refused. */
  validateStateChange(_next: ChiefState, source: unknown): void {
    if (source !== "server") throw new Error("read-only");
  }

  async onStart() {
    this.sql`CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, at TEXT NOT NULL, body TEXT NOT NULL)`;
  }

  /** Called when the owner signs in: remember the wallet and start the hourly loop (idempotent). */
  async enroll(wallet: string) {
    if (this.state.wallet && this.state.wallet !== wallet) throw new Error("this agent belongs to another wallet");
    if (!this.state.wallet) this.setState({ ...this.state, wallet });
    await this.scheduleEvery(HOUR, "tick");
    const next = new Date(Date.now() + HOUR * 1000).toISOString();
    this.setState({ ...this.state, nextRunAt: next });
    return { wallet, nextRunAt: next };
  }

  /** The hourly run. */
  async tick() {
    if (!this.state.wallet) return;
    await this.run("schedule");
    this.setState({ ...this.state, nextRunAt: new Date(Date.now() + HOUR * 1000).toISOString() });
  }

  async runNow(wallet: string, trigger: "run_now" | "peek" = "run_now") {
    if (this.state.status === "running") return { started: false, reason: "a run is already under way" };
    if (!this.state.wallet) this.setState({ ...this.state, wallet });
    await this.run(trigger);
    return { started: true, runId: this.state.lastRun?.id ?? null };
  }

  getRun(runId: string): RunSummary | null {
    const rows = this.sql<{ body: string }>`SELECT body FROM runs WHERE id = ${runId}`;
    return rows.length ? (JSON.parse(rows[0].body) as RunSummary) : null;
  }

  private async run(trigger: RunSummary["trigger"]) {
    const wallet = this.state.wallet!;
    const run: RunSummary = {
      id: `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`,
      wallet,
      trigger,
      startedAt: new Date().toISOString(),
      stage: "look",
      calls: [],
      blocks: [],
      cardIds: [],
      skipped: [],
      costUsd: 0,
      credits: { coingecko: 0, helius: 0 },
    };
    const push = (patch: Partial<RunSummary>) => {
      Object.assign(run, patch);
      this.setState({ ...this.state, status: "running", currentRun: { ...run, calls: [...run.calls] } });
    };
    const log = new CallLog(5, (r: CallRecord) => {
      run.calls.push(r);
      push({});
    });
    push({});

    try {
      const helius = new Helius(this.env.HELIUS_API_KEY, log, workersCache());
      const cg = new CoinGecko(this.env.COINGECKO_API_KEY, log, workersCache());

      // look
      const looked = await look(wallet, { helius, cg, log });
      const snapshot = looked.snapshot;
      if (looked.problems.length) run.skipped.push(...looked.problems.map((p) => ({ reason: p, count: 1 })));

      // detect
      push({ stage: "detect" });
      const thresholds = pipeline.thresholdsFor?.(this.state.memory) ?? DEFAULT_THRESHOLDS;
      const candidates: Candidate[] = [];
      const blocks: GuardrailBlock[] = [];
      for (const d of pipeline.detectors) {
        const r = d(snapshot, thresholds);
        candidates.push(...r.candidates);
        blocks.push(...r.blocks);
      }
      push({ blocks });

      // decide
      push({ stage: "decide" });
      let cards: Card[] = [];
      let headline = summarise(snapshot, candidates.length);
      if (pipeline.decide && candidates.length) {
        const d = await pipeline.decide({ candidates, memory: this.state.memory, snapshot, log, env: this.env });
        cards = d.cards;
        headline = d.headline || headline;
        run.costUsd += d.costUsd;
      }

      // build (transactions are built and simulated when the user taps; here only the cards are kept)
      push({ stage: "build" });

      // remember
      push({ stage: "remember" });
      run.cardIds = cards.map((c) => c.id);
      run.credits = { coingecko: log.credits("coingecko"), helius: log.credits("helius") };
      run.headline = headline;
      run.finishedAt = new Date().toISOString();
      run.stage = "done";
      run.logHash = await logHash(run);
      this.remember(run, cards);
    } catch (e) {
      run.stage = "failed";
      run.error = (e as Error).message;
      run.finishedAt = new Date().toISOString();
      this.remember(run, null); // a failed run never wipes the inbox
    }
  }

  private remember(run: RunSummary, cards: Card[] | null) {
    this.sql`INSERT OR REPLACE INTO runs (id, at, body) VALUES (${run.id}, ${run.startedAt}, ${JSON.stringify(run)})`;
    const keepOpen = cards === null;
    const merged = keepOpen ? this.state.cards : mergeCards(this.state.cards, cards);
    const timeline = [
      { runId: run.id, at: run.startedAt, headline: run.headline ?? run.error ?? "", cards: run.cardIds.length, trigger: run.trigger },
      ...this.state.timeline,
    ].slice(0, TIMELINE_KEEP);
    this.setState({ ...this.state, status: "idle", currentRun: null, lastRun: run, cards: merged, timeline });
  }
}

/** New open cards replace old open ones; signed, rejected and failed cards stay as history. */
function mergeCards(old: Card[], fresh: Card[]): Card[] {
  const history = old.filter((c) => c.status !== "open").slice(0, 50);
  return [...fresh, ...history];
}

function summarise(s: WalletSnapshot, candidates: number): string {
  const empty = s.accounts.filter((a) => a.amountRaw === 0n).length;
  const held = s.accounts.length - empty;
  return `${held} tokens held, ${empty} empty accounts; ${candidates} things worth a look`;
}

async function logHash(run: RunSummary): Promise<string> {
  const canonical = JSON.stringify({ id: run.id, wallet: run.wallet, startedAt: run.startedAt, calls: run.calls.map((c) => [c.id, c.path, c.status, c.at]), blocks: run.blocks, cardIds: run.cardIds, headline: run.headline });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
