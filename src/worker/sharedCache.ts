// One global cache for answers every wallet can share (token info, pool stats, the tokenized-stock directory). The
// agents run inside Durable Objects, which are not served through our custom domain, and there Cloudflare's Cache API
// stores nothing; so cached answers live in this object's own storage instead. Entries expire by their TTL, and an
// hourly alarm clears the expired ones.
import { DurableObject } from "cloudflare:workers";

type Entry = { v: string; at: string; exp: number };
/** Answers larger than this are not cached (a Durable Object value holds at most 2 MB). */
export const MAX_CACHED_BYTES = 1_500_000;
const PRUNE_MS = 3600_000;

export class SharedCache extends DurableObject {
  async get(key: string): Promise<{ value: string; at: string } | null> {
    const e = await this.ctx.storage.get<Entry>(key);
    if (!e) return null;
    if (e.exp <= Date.now()) {
      await this.ctx.storage.delete(key);
      return null;
    }
    return { value: e.v, at: e.at };
  }

  async put(key: string, value: string, ttlSeconds: number): Promise<void> {
    if (value.length > MAX_CACHED_BYTES || !(ttlSeconds > 0)) return;
    await this.ctx.storage.put(key, { v: value, at: new Date().toISOString(), exp: Date.now() + ttlSeconds * 1000 } satisfies Entry);
    if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now() + PRUNE_MS);
  }

  /** Empties the cache. No route reaches it: for tests, and by hand if a bad answer was ever cached. */
  async clear(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }

  async alarm() {
    const now = Date.now();
    const all = await this.ctx.storage.list<Entry>();
    const expired = [...all].filter(([, e]) => e.exp <= now).map(([k]) => k);
    for (let i = 0; i < expired.length; i += 128) await this.ctx.storage.delete(expired.slice(i, i + 128));
    if (all.size > expired.length) await this.ctx.storage.setAlarm(now + PRUNE_MS);
  }
}
