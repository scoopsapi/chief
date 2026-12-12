// Runs the real, built Chief Worker (dist/chief, from `vite build`) with its ChiefAgent and Budget Durable Objects in
// workerd through Miniflare, the same runtime `wrangler dev` uses. Every outside fetch goes to the fake World. The
// harness only drives the Worker the way a page or wallet would (HTTP routes and the agent WebSocket); the few
// test-only levers (reading or back-dating an agent's stored state, the global budget) are marked as such.
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { unstable_getMiniflareWorkerOptions } from "wrangler";
import type { ChiefState } from "../../../src/core/types";
import { fallbackMessage, siwsMessage, signText, type Nonce, type TestKey } from "./keys";
import { KEYS, World } from "./world";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const BUILT = join(ROOT, "dist/chief");

export type Res<T = Record<string, unknown>> = { status: number; body: T; setCookie: string | null; headers: Headers };

let ipSeq = 0;
/**
 * A network address no other request in this run uses. The Worker counts people who aren't signed in, and new wallets
 * signing in, per network (CF-Connecting-IP, src/worker/limits.ts). Every request the harness sends comes from its own
 * network unless the test names one, so suites about other things never meet those limits; limits.e2e.ts names them.
 */
export const freshIp = () => {
  ipSeq++;
  return `10.${(ipSeq >> 16) & 255}.${(ipSeq >> 8) & 255}.${ipSeq & 255}`;
};

function modulesIn(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...modulesIn(p));
    else if (e.name.endsWith(".js") || e.name.endsWith(".mjs")) out.push(p);
  }
  return out;
}

export async function startChief(world = new World(), opts: { secrets?: Partial<Record<string, string>> } = {}): Promise<Chief> {
  if (!existsSync(join(BUILT, "wrangler.json"))) throw new Error("dist/chief is missing: run `npx vite build` (the e2e global setup does this)");
  const { workerOptions } = unstable_getMiniflareWorkerOptions(join(BUILT, "wrangler.json"));
  const entry = join(BUILT, "index.js");
  const modules = [entry, ...modulesIn(BUILT).filter((p) => p !== entry)].map((path) => ({ type: "ESModule" as const, path }));
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: "chief",
          compatibilityDate: workerOptions.compatibilityDate,
          compatibilityFlags: workerOptions.compatibilityFlags,
          modulesRoot: BUILT,
          modules,
          durableObjects: workerOptions.durableObjects,
          assets: workerOptions.assets,
          bindings: { SESSION_SECRET: "e2e-session-secret-0123456789abcdef", ...KEYS, ...opts.secrets },
          outboundService: (request: Request) => world.handle(request),
        },
      ],
      unsafeInspectDurableObjects: true,
    } as Parameters<typeof convertV4MiniflareOptions>[0]),
  );
  const url = await mf.ready;
  return new Chief(mf, url, world);
}

export class Chief {
  /** The agent sockets this harness opened, closed (if still open) before the Worker stops. */
  private sockets: AgentSocket[] = [];
  constructor(
    readonly mf: Miniflare,
    readonly url: URL,
    readonly world: World,
  ) {}

  get host() {
    return this.url.host;
  }

  async fetch(path: string, init: { method?: string; body?: unknown; cookie?: string | null; headers?: Record<string, string> } = {}): Promise<Response> {
    const headers: Record<string, string> = { ...init.headers };
    if (!Object.keys(headers).some((h) => h.toLowerCase() === "cf-connecting-ip")) headers["cf-connecting-ip"] = freshIp();
    if (init.body !== undefined) headers["content-type"] = "application/json";
    if (init.cookie) headers.cookie = init.cookie;
    return (await this.mf.dispatchFetch(new URL(path, this.url), {
      method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
      headers,
      body: init.body === undefined ? undefined : typeof init.body === "string" ? init.body : JSON.stringify(init.body),
    })) as unknown as Response;
  }

  async call<T = Record<string, unknown>>(path: string, init: Parameters<Chief["fetch"]>[1] = {}): Promise<Res<T>> {
    const r = await this.fetch(path, init);
    const text = await r.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: r.status, body: body as T, setCookie: r.headers.get("set-cookie"), headers: r.headers };
  }

  post<T = Record<string, unknown>>(path: string, body: unknown = {}, cookie?: string | null) {
    return this.call<T>(path, { method: "POST", body, cookie });
  }

  // ------------------------------------------------------------------------------------------------ sign-in

  /** The wallet's side of signing in: nonce, sign the message, verify. Returns the session cookie. */
  async signIn(key: TestKey, via: "siws" | "message" = "siws", ip?: string): Promise<{ cookie: string; res: Res<{ address: string; nextRunAt: string; error?: string }> }> {
    const res = await this.trySignIn(key, via, ip);
    if (res.status !== 200) throw new Error(`sign-in refused: ${res.status} ${JSON.stringify(res.body)}`);
    return { cookie: cookieFrom(res.setCookie), res };
  }

  /** The same sign-in, from network `ip` when given, returning the answer whatever it is (to see a refusal). */
  async trySignIn(key: TestKey, via: "siws" | "message" = "siws", ip?: string) {
    const headers = ip ? { "cf-connecting-ip": ip } : undefined;
    const n = (await this.call<Nonce>("/api/auth/nonce", { method: "POST", body: {}, headers })).body;
    const text = via === "siws" ? siwsMessage(n, key.address) : fallbackMessage(n, key.address);
    const signed = await signText(key, text);
    return this.call<{ address: string; nextRunAt: string; error?: string }>("/api/auth/verify", { method: "POST", body: { address: key.address, ...signed, nonceToken: n.nonceToken }, headers });
  }

  // ------------------------------------------------------------------------------------------------ the agent

  /** Opens the page's live connection to an agent (the same WebSocket useAgent opens). */
  async socket(name: string, cookie?: string, headers: Record<string, string> = {}): Promise<AgentSocket> {
    return this.socketAt(`/agents/chief-agent/${encodeURIComponent(name)}`, cookie, headers);
  }

  /**
   * The same connection opened at a path given as is (to try paths a hostile page might send). `headers` adds what a
   * browser would send with it, such as the Origin of the page that opened it.
   */
  async socketAt(path: string, cookie?: string, headers: Record<string, string> = {}): Promise<AgentSocket> {
    // A wallet's own agent is private: the page's connection carries the owner's session cookie, as a browser's would.
    const url = new URL(path, this.url.href.replace(/^http/, "ws"));
    const all = cookie ? { ...headers, cookie } : headers;
    const ws = Object.keys(all).length ? new WebSocket(url, { headers: all } as unknown as string[]) : new WebSocket(url);
    const s = new AgentSocket(ws);
    this.sockets.push(s);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error("agent socket failed to open")), { once: true });
    });
    return s;
  }

  /** TEST-ONLY: the agent's stored state, read from its SQLite storage (what the next connection would be sent). */
  async state(name: string): Promise<ChiefState> {
    const st = await this.mf.unsafeGetDurableObjectStorage("chief", "ChiefAgent", { name });
    const rows = await st.exec<{ state: string }>("SELECT state FROM cf_agents_state WHERE id = 'cf_state_row_id'");
    if (!rows.length) throw new Error(`agent ${name} has no state yet`);
    return JSON.parse(rows[0].state) as ChiefState;
  }

  /** Polls the stored state until `pred` holds. */
  async waitForState(name: string, pred: (s: ChiefState) => boolean, timeoutMs = 20_000): Promise<ChiefState> {
    const until = Date.now() + timeoutMs;
    let last: ChiefState | null = null;
    while (Date.now() < until) {
      try {
        last = await this.state(name);
        if (pred(last)) return last;
      } catch {
        /* no state yet */
      }
      await sleep(150);
    }
    throw new Error(`state of ${name} never matched; last: ${JSON.stringify(last)?.slice(0, 600)}`);
  }

  /**
   * TEST-ONLY: rewrites the agent's stored state and restarts the object so it loads it (time travel: the runtime's
   * clock can't be moved, so "a run started 4 minutes ago" is written into the state instead).
   */
  async patchState(name: string, patch: (s: ChiefState) => ChiefState) {
    // First let the object settle (stopping a busy agent can take many seconds), so that the times written below are
    // still true when the next request arrives; then write, and restart it once more so it loads what was written.
    await this.evict(name);
    const st = await this.mf.unsafeGetDurableObjectStorage("chief", "ChiefAgent", { name });
    const next = patch(await this.state(name));
    await st.exec("UPDATE cf_agents_state SET state = ? WHERE id = 'cf_state_row_id'", JSON.stringify(next));
    await this.evict(name);
  }

  private async evict(name: string) {
    try {
      await this.mf.unsafeEvictDurableObject("chief", "ChiefAgent", { name });
    } catch (e) {
      if (!/not currently running/.test((e as Error).message)) throw e;
    }
  }

  /** TEST-ONLY: lets the next Run now through the per-agent gap by dating the last run 10 minutes back. */
  async ageLastRun(name: string, seconds = 600) {
    await this.patchState(name, (s) => (s.lastRun ? { ...s, lastRun: { ...s.lastRun, startedAt: new Date(Date.now() - seconds * 1000).toISOString() } } : s));
  }

  /** TEST-ONLY: one row of the agent's own kv table. */
  async agentKv(name: string, k: string, v?: string): Promise<string | null> {
    const st = await this.mf.unsafeGetDurableObjectStorage("chief", "ChiefAgent", { name });
    if (v !== undefined) await st.exec("INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)", k, v);
    const rows = await st.exec<{ v: string }>("SELECT v FROM kv WHERE k = ?", k);
    return rows.length ? rows[0].v : null;
  }

  /** TEST-ONLY: the global Budget object (the daily caps), through its own RPC methods. */
  async budget() {
    const ns = (await this.mf.getDurableObjectNamespace("Budget")) as unknown as DurableObjectNamespace;
    return ns.get(ns.idFromName("global")) as unknown as {
      usage(): Promise<Record<string, { spent: number; reserved: number; cap: number }>>;
      record(kind: string, amount: number): Promise<void>;
      recordFor(group: "others", kind: string, amount: number): Promise<void>;
      usageFor(group: "others"): Promise<Record<string, number>>;
    };
  }

  /**
   * TEST-ONLY: uses up `n` of a limit in the current window, through the counter in the SharedCache object `shard`
   * (limits.ts shardName; "global" for the day's new agents), the same call a route makes, so a test can reach the last
   * use without making every request before it.
   */
  async useUp(shard: string, counterKey: string, limit: number, windowEndMs: number, n: number) {
    const stub = await this.sharedCache(shard);
    for (let i = 0; i < n; i++) await stub.countTake(counterKey, limit, windowEndMs);
  }

  /** TEST-ONLY: gives back one use of a counter (the same call a route makes when a request did no work). */
  async giveBackUse(shard: string, counterKey: string) {
    const ns = (await this.mf.getDurableObjectNamespace("SharedCache")) as unknown as DurableObjectNamespace;
    await (ns.get(ns.idFromName(shard)) as unknown as { countGiveBack(k: string): Promise<void> }).countGiveBack(counterKey);
  }

  /** TEST-ONLY: one counter's count as the SharedCache object `shard` holds it. */
  async counter(shard: string, counterKey: string): Promise<number> {
    return (await (await this.sharedCache(shard)).countRead([counterKey]))[0];
  }

  private async sharedCache(name: string) {
    const ns = (await this.mf.getDurableObjectNamespace("SharedCache")) as unknown as DurableObjectNamespace;
    return ns.get(ns.idFromName(name)) as unknown as { countTake(k: string, l: number, e: number): Promise<{ ok: boolean; used: number }>; countRead(k: string[]): Promise<number[]> };
  }

  /** TEST-ONLY: the global Watcher object, through its own RPC methods. */
  async watcher() {
    const ns = (await this.mf.getDurableObjectNamespace("Watcher")) as unknown as DurableObjectNamespace;
    return ns.get(ns.idFromName("global")) as unknown as {
      track(wallet: string, tokens: { mint: string; symbol?: string }[], visitedAt?: number, isPublic?: boolean): Promise<{ tokens: number; mode: string }>;
      status(wallet: string): Promise<{ tokens: number; mode: string; lastEventAt?: string; lastEvent?: string }>;
      simulateMove(mint: string, changePct: number): Promise<{ woke: number }>;
      ranking(wallet: string): Promise<{ visited: number | null; isPublic: boolean }>;
    };
  }

  /** Empties the Workers cache so a changed world is read fresh (the app caches prices and pools for minutes). */
  /** TEST-ONLY: empties the shared answer cache (the SharedCache object's storage) and Cloudflare's Cache API. */
  async purgeCache() {
    const ns = (await this.mf.getDurableObjectNamespace("SharedCache")) as unknown as DurableObjectNamespace;
    const stub = ns.get(ns.idFromName("global")) as unknown as { clear(): Promise<void> };
    await stub.clear();
    await (await this.priceWatch()).forget();
    return this.mf.purgeCache();
  }

  /** TEST-ONLY: the one shared price watcher (src/worker/priceWatch.ts), through its own RPC methods. */
  async priceWatch() {
    const ns = (await this.mf.getDurableObjectNamespace("PriceWatch")) as unknown as DurableObjectNamespace;
    return ns.get(ns.idFromName("global")) as unknown as {
      read(desk: string, mints: string[]): Promise<{ prices: Record<string, number>; budgetOut: boolean }>;
      stats(): Promise<{ calls: number; desks: number; tokens: number }>;
      forget(): Promise<void>;
      age(ms: number): Promise<void>;
    };
  }

  /** Stops the runtime. Fails the suite if the Worker tried to reach any host the fake world does not stand in for. */
  async close() {
    // Every agent socket a test left open closes first: one still closing when Miniflare goes is reset (read ECONNRESET).
    await Promise.all(this.sockets.map((s) => s.close()));
    await this.mf.dispose();
    const stray = this.world.requests.filter((r) => r.service === "unexpected");
    if (stray.length) throw new Error(`the Worker reached hosts outside the fake world: ${[...new Set(stray.map((r) => new URL(r.url).host))].join(", ")}`);
  }

  // ------------------------------------------------------------------------------------------------ owner helpers

  /** Signs in and waits for the first run that sign-in schedules (about 2 s later) to finish. */
  async signInAndFirstRun(key: TestKey, via: "siws" | "message" = "siws") {
    const { cookie, res } = await this.signIn(key, via);
    const state = await this.waitForState(key.address, (s) => s.status === "idle" && !!s.lastRun && (s.lastRun.stage === "done" || s.lastRun.stage === "failed"));
    return { cookie, res, state };
  }

  /**
   * The next hourly run, now: calls the agent's own `tick()` (what its hourly schedule calls) through the Durable
   * Object binding, without waiting an hour. Resolves when the run has ended.
   */
  async tick(name: string): Promise<ChiefState> {
    const ns = (await this.mf.getDurableObjectNamespace("ChiefAgent")) as unknown as DurableObjectNamespace;
    await (ns.get(ns.idFromName(name)) as unknown as { tick(): Promise<void> }).tick();
    return this.state(name);
  }

  /**
   * TEST-ONLY: calls one of an agent's own methods through the Durable Object binding, the way its schedule would (to
   * show a guard inside the method holds even when no route leads to it).
   */
  async callAgent<T = unknown>(name: string, method: string, ...args: unknown[]): Promise<T> {
    const ns = (await this.mf.getDurableObjectNamespace("ChiefAgent")) as unknown as DurableObjectNamespace;
    return (ns.get(ns.idFromName(name)) as unknown as Record<string, (...a: unknown[]) => Promise<T>>)[method](...args);
  }
}

export function cookieFrom(setCookie: string | null): string {
  const m = setCookie?.match(/chief_session=([^;]*)/);
  if (!m) throw new Error(`no session cookie in ${setCookie}`);
  return `chief_session=${m[1]}`;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Waits out the end of the UTC hour when it is less than `marginMs` away, so a test that fills a counter for this hour
 * and then asks the Worker never straddles two windows (the day ends on an hour too). Tests that use it need a time
 * limit of at least `marginMs` more than they take.
 */
export async function clearOfTheHour(marginMs = 60_000) {
  const left = 3600_000 - (Date.now() % 3600_000);
  if (left < marginMs) await sleep(left + 1_000);
}

type Frame = { type: string; state?: ChiefState; error?: string; id?: string; success?: boolean; result?: unknown };

/** One agent WebSocket: keeps every frame, and every state it was sent. */
export class AgentSocket {
  frames: Frame[] = [];
  states: ChiefState[] = [];
  private waiters: (() => void)[] = [];
  constructor(readonly ws: WebSocket) {
    ws.addEventListener("message", (e) => {
      const f = JSON.parse(String(e.data)) as Frame;
      this.frames.push(f);
      if (f.type === "cf_agent_state" && f.state) this.states.push(f.state);
      for (const w of this.waiters.splice(0)) w();
    });
  }
  send(frame: unknown) {
    this.ws.send(JSON.stringify(frame));
  }
  get latest(): ChiefState | undefined {
    return this.states.at(-1);
  }
  async waitFrame(pred: (f: Frame) => boolean, timeoutMs = 15_000): Promise<Frame> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const hit = this.frames.find(pred);
      if (hit) return hit;
      if (Date.now() > until) throw new Error(`no matching frame; got ${this.frames.map((f) => f.type).join(", ")}`);
      await new Promise<void>((r) => {
        this.waiters.push(r);
        setTimeout(r, 200);
      });
    }
  }
  async waitState(pred: (s: ChiefState) => boolean, timeoutMs = 20_000): Promise<ChiefState> {
    const f = await this.waitFrame((x) => x.type === "cf_agent_state" && !!x.state && pred(x.state), timeoutMs);
    return f.state!;
  }
  /**
   * Closes the socket and resolves once its closing handshake is over (the socket's own "close" event; at most 5 s).
   * Await it before the Worker is stopped: a socket still closing when Miniflare is disposed has its connection reset,
   * and Node reports that read ECONNRESET as an uncaught exception that no test can catch.
   */
  close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return Promise.resolve();
    const done = new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 5_000);
      this.ws.addEventListener(
        "close",
        () => {
          clearTimeout(t);
          resolve();
        },
        { once: true },
      );
    });
    this.ws.close();
    return done;
  }
}

export const rel = (p: string) => relative(ROOT, p);
