// One shared price watcher for every Danger Zone desk (Breakout desks and plan desks): a single Durable Object that reads
// CoinGecko's batched token price endpoint for the union of the tokens all active desks need, at most once per
// PRICE_POLL_MS whoever asks, and counts each call against the daily Budget. Desks read their prices from it instead of
// calling CoinGecko themselves, so many desks cost one call a minute, not one each.
import { DurableObject } from "cloudflare:workers";
import { budgetStub } from "./agent";
import type { AppEnv } from "./env";
import { parseTokenPrices } from "./watcher.logic";

/** At most one CoinGecko call this often, for everyone. */
export const PRICE_POLL_MS = 55_000;
/** A price older than this is not given out. */
export const PRICE_MAX_AGE_MS = 3 * 60_000;
/** A desk that hasn't asked for this long is no longer polled for. */
const DESK_IDLE_MS = 10 * 60_000;
const BATCH = 100;
const MAX_TOKENS = 300;
/** The most tokens one desk registers (desks ask for their rules' tokens first, then open positions: desk.ts). */
export const PER_DESK_TOKENS = 20;

type State = { desks: Record<string, { mints: string[]; at: number }>; prices: Record<string, { usd: number; at: number }>; lastPollAt: number; calls: number; budgetOut: boolean };

export class PriceWatch extends DurableObject<AppEnv> {
  private busy: Promise<unknown> = Promise.resolve();

  private async load(): Promise<State> {
    return (await this.ctx.storage.get<State>("state")) ?? { desks: {}, prices: {}, lastPollAt: 0, calls: 0, budgetOut: false };
  }

  /** A desk's prices for `mints` (registered for the next polls too); polled now if one is missing and the last poll
   * is older than PRICE_POLL_MS. budgetOut: the day's CoinGecko budget is used up, so no prices came. */
  read(desk: string, mints: string[]): Promise<{ prices: Record<string, number>; budgetOut: boolean; at: Record<string, number> }> {
    const run = this.busy.then(async () => {
      const s = await this.load();
      const now = Date.now();
      s.desks[desk] = { mints: [...new Set(mints)].slice(0, PER_DESK_TOKENS), at: now };
      const missing = mints.some((m) => !(s.prices[m] && now - s.prices[m].at < PRICE_POLL_MS));
      if (missing && now - s.lastPollAt >= PRICE_POLL_MS) await this.poll(s, now);
      await this.ctx.storage.put("state", s);
      if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(now + PRICE_POLL_MS);
      // Each price with the time it was read: the same reading handed out twice is one check, not two (desk.ts).
      const prices: Record<string, number> = {};
      const at: Record<string, number> = {};
      for (const m of s.desks[desk].mints)
        if (s.prices[m] && now - s.prices[m].at < PRICE_MAX_AGE_MS) {
          prices[m] = s.prices[m].usd;
          at[m] = s.prices[m].at;
        }
      return { prices, budgetOut: s.budgetOut, at };
    });
    this.busy = run.catch(() => {});
    return run;
  }

  /** TEST-ONLY lever and status: how many CoinGecko calls were made, and which desks are being polled for. */
  async stats() {
    const s = await this.load();
    return { calls: s.calls, desks: Object.keys(s.desks).length, tokens: Object.keys(s.prices).length };
  }

  /** TEST-ONLY lever: forgets the prices and when it last polled (a changed fake world is then read on the next ask). */
  async forget() {
    const run = this.busy.then(async () => {
      const s = await this.load();
      s.prices = {};
      s.lastPollAt = 0;
      await this.ctx.storage.put("state", s);
    });
    this.busy = run.catch(() => {});
    await run;
  }

  /** TEST-ONLY lever: as if `ms` had passed (the last poll and every price that much older). */
  async age(ms: number) {
    const run = this.busy.then(async () => {
      const s = await this.load();
      s.lastPollAt -= ms;
      for (const p of Object.values(s.prices)) p.at -= ms;
      await this.ctx.storage.put("state", s);
    });
    this.busy = run.catch(() => {});
    await run;
  }

  async alarm() {
    const run = this.busy.then(async () => {
      const s = await this.load();
      const now = Date.now();
      for (const [d, v] of Object.entries(s.desks)) if (now - v.at > DESK_IDLE_MS) delete s.desks[d];
      if (now - s.lastPollAt >= PRICE_POLL_MS) await this.poll(s, now);
      await this.ctx.storage.put("state", s);
      if (Object.keys(s.desks).length) await this.ctx.storage.setAlarm(Date.now() + PRICE_POLL_MS);
    });
    this.busy = run.catch(() => {});
    await run;
  }

  private async poll(s: State, now: number) {
    s.lastPollAt = now;
    const all = [...new Set(Object.values(s.desks).flatMap((d) => d.mints))];
    const mints = all.slice(0, MAX_TOKENS);
    if (all.length > mints.length) console.warn(JSON.stringify({ event: "price_watch_over", tokens: all.length, kept: mints.length, desks: Object.keys(s.desks).length }));
    if (!mints.length) return;
    const budget = budgetStub(this.env);
    const usage = await budget.usage({ for: "price_watch" }); // its own reserve included
    s.budgetOut = usage.coingecko_credits.spent + usage.coingecko_credits.reserved >= usage.coingecko_credits.cap;
    if (s.budgetOut) return;
    for (let i = 0; i < mints.length; i += BATCH) {
      const batch = mints.slice(i, i + BATCH);
      try {
        s.calls += 1;
        const res = await fetch(`https://pro-api.coingecko.com/api/v3/onchain/simple/networks/solana/token_price/${batch.join(",")}`, {
          headers: { "x-cg-pro-api-key": this.env.COINGECKO_API_KEY, accept: "application/json" },
          signal: AbortSignal.timeout(15_000),
        });
        await budget.record("coingecko_credits", 1).catch(() => {});
        if (!res.ok) continue;
        for (const [m, usd] of Object.entries(parseTokenPrices(await res.json()))) s.prices[m] = { usd, at: now };
      } catch {
        /* a missed minute; the next poll tries again */
      }
    }
    for (const [m, p] of Object.entries(s.prices)) if (now - p.at > PRICE_MAX_AGE_MS) delete s.prices[m];
  }
}
