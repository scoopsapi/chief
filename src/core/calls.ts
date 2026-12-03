// Every outside call in a run goes through here, so the page can show each one (source, what it was for, how long it
// took, how old its answer is, whether it came from cache) and every number on a card can point back to its call.
// Keys never appear in a record: only the source, a label and a key-free path are kept.

export type Source = "coingecko" | "helius" | "jupiter" | "claude" | "bumpwise";

export type CallRecord = {
  id: string; // short id shown in the page and cited by cards, e.g. "cg-3"
  source: Source;
  label: string; // plain words: "your token accounts", "prices for 34 tokens"
  path: string; // endpoint without any key, e.g. "/onchain/wallets/{address}/pnl"
  status: number | "timeout" | "error" | "skipped";
  ms: number;
  at: string; // when the answer was received (or read from cache)
  cached: boolean;
  credits: number; // provider credits this call spent (0 when cached)
  note?: string;
};

export interface JsonCache {
  get(key: string): Promise<{ value: unknown; at: string } | null>;
  put(key: string, value: unknown, ttlSeconds: number): Promise<void>;
}

/** A cache that holds nothing: used in tests and where no shared cache is wanted. */
export const noCache: JsonCache = { get: async () => null, put: async () => {} };

export class CallLog {
  readonly records: CallRecord[] = [];
  private counters: Record<string, number> = {};
  private active = 0;
  private queue: Array<() => void> = [];
  constructor(
    private readonly maxConcurrent = 5,
    private readonly onRecord?: (r: CallRecord) => void,
    private readonly onFlight?: (event: { started?: { id: string; source: Source; label: string; path: string; startedAt: string }; finished?: string }) => void,
  ) {}

  started(id: string, source: Source, label: string, path: string) {
    this.onFlight?.({ started: { id, source, label, path, startedAt: new Date().toISOString() } });
  }

  finished(id: string) {
    this.onFlight?.({ finished: id });
  }

  nextId(source: Source): string {
    const prefix = ({ coingecko: "cg", helius: "hel", jupiter: "jup", claude: "ai", bumpwise: "bw" } as const)[source];
    this.counters[prefix] = (this.counters[prefix] ?? 0) + 1;
    return `${prefix}-${this.counters[prefix]}`;
  }

  add(r: CallRecord) {
    this.records.push(r);
    this.onRecord?.(r);
  }

  /** At most `maxConcurrent` outside requests at once (Workers allow only 6 waiting for headers). */
  async slot<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) await new Promise<void>((r) => this.queue.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }

  credits(source: Source): number {
    return this.records.filter((r) => r.source === source).reduce((s, r) => s + r.credits, 0);
  }
}

export class CallError extends Error {
  constructor(
    message: string,
    readonly record: CallRecord,
  ) {
    super(message);
  }
}

export type FetchSpec = {
  source: Source;
  label: string;
  path: string; // key-free, shown to users
  url: string; // may carry a key; never logged
  init?: RequestInit;
  timeoutMs?: number;
  retries?: number; // extra tries on 429 / 5xx / network errors
  credits?: number; // credits per attempt that reached the provider
  cacheKey?: string;
  cacheTtl?: number;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Fetches JSON with a timeout, bounded retries with backoff, the concurrency limit and an optional shared cache, and
 * records exactly one call record. Throws CallError when it finally fails, so each step can soft-fail on its own.
 */
export async function fetchJson<T>(log: CallLog, cache: JsonCache, spec: FetchSpec, fetchImpl: typeof fetch = fetch): Promise<{ data: T; call: CallRecord }> {
  const id = log.nextId(spec.source);
  if (spec.cacheKey) {
    const hit = await cache.get(spec.cacheKey);
    if (hit) {
      const call: CallRecord = { id, source: spec.source, label: spec.label, path: spec.path, status: 200, ms: 0, at: hit.at, cached: true, credits: 0 };
      log.add(call);
      return { data: hit.value as T, call };
    }
  }
  const retries = spec.retries ?? 2;
  const started = Date.now();
  log.started(id, spec.source, spec.label, spec.path);
  try {
    return await attempts();
  } finally {
    log.finished(id);
  }

  async function attempts(): Promise<{ data: T; call: CallRecord }> {
  let credits = 0;
  let lastStatus: CallRecord["status"] = "error";
  let lastNote = "";
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await sleep(Math.min(8000, 1000 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 300));
    try {
      const res = await log.slot(() => fetchImpl(spec.url, { ...spec.init, signal: AbortSignal.timeout(spec.timeoutMs ?? 15_000) }));
      credits += spec.credits ?? 1;
      lastStatus = res.status;
      if (res.ok) {
        const data = (await res.json()) as T;
        const call: CallRecord = { id, source: spec.source, label: spec.label, path: spec.path, status: res.status, ms: Date.now() - started, at: new Date().toISOString(), cached: false, credits };
        log.add(call);
        if (spec.cacheKey) await cache.put(spec.cacheKey, data, spec.cacheTtl ?? 300);
        return { data, call };
      }
      lastNote = (await res.text()).slice(0, 160);
      if (res.status !== 429 && res.status < 500) break; // a 4xx other than rate limiting will not change on retry
    } catch (e) {
      const name = (e as Error).name;
      lastStatus = name === "TimeoutError" || name === "AbortError" ? "timeout" : "error";
      lastNote = (e as Error).message.slice(0, 160);
    }
  }
  const call: CallRecord = { id, source: spec.source, label: spec.label, path: spec.path, status: lastStatus, ms: Date.now() - started, at: new Date().toISOString(), cached: false, credits, note: lastNote };
  log.add(call);
  throw new CallError(`${spec.label}: ${lastStatus}`, call);
  }
}
