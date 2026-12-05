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

  /**
   * Claims a key once: true the first time (the key is then held until its TTL runs out), false while it is held. Used
   * so a sign-in nonce works only once. The read and the write use the object's synchronous storage with no await
   * between them, so two claims racing for the same key can never both win. Claims expire and are pruned like entries.
   */
  async claimOnce(key: string, ttlSeconds: number): Promise<boolean> {
    const now = Date.now();
    const held = this.ctx.storage.kv.get<Entry>(key);
    if (held && held.exp > now) return false;
    this.ctx.storage.kv.put(key, { v: "claimed", at: new Date(now).toISOString(), exp: now + Math.max(1, ttlSeconds) * 1000 } satisfies Entry);
    if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(now + PRUNE_MS);
    return true;
  }

  /**
   * Counters for the per-person limits (limits.ts). Takes one use of `key` unless `limit` are used already; the counter
   * expires at `expMs` (the end of its window) and is pruned like any entry. Synchronous storage between the read and
   * the write, as in claimOnce, so two requests at once can never both take the last use.
   */
  async countTake(key: string, limit: number, expMs: number): Promise<{ ok: boolean; used: number }> {
    const now = Date.now();
    const held = this.ctx.storage.kv.get<Entry>(key);
    const used = held && held.exp > now ? Number(held.v) || 0 : 0;
    if (used >= limit) return { ok: false, used };
    this.ctx.storage.kv.put(key, { v: String(used + 1), at: new Date(now).toISOString(), exp: expMs } satisfies Entry);
    if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(now + PRUNE_MS);
    return { ok: true, used: used + 1 };
  }

  /** Gives back one use taken by countTake (the request was refused, or found a fresh answer and spent nothing). */
  async countGiveBack(key: string): Promise<void> {
    const held = this.ctx.storage.kv.get<Entry>(key);
    if (!held || held.exp <= Date.now()) return;
    this.ctx.storage.kv.put(key, { ...held, v: String(Math.max(0, (Number(held.v) || 0) - 1)) } satisfies Entry);
  }

  /** The current counts of these counters (0 for one not used in its window). */
  async countRead(keys: string[]): Promise<number[]> {
    const now = Date.now();
    return keys.map((k) => {
      const e = this.ctx.storage.kv.get<Entry>(k);
      return e && e.exp > now ? Number(e.v) || 0 : 0;
    });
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
