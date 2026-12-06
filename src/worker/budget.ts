// One global ledger for everything the app spends: Claude dollars, CoinGecko credits and Helius credits. Every spend
// is reserved at its worst case before the call and settled with the real figure after, so a cap can never be crossed
// by calls running at the same time. Helius's cap protects the plan this key shares with another project.
import { DurableObject } from "cloudflare:workers";

export type BudgetKind = "claude_usd" | "coingecko_credits" | "helius_credits" | "helius_desk_credits" | "jupiter_calls" | "plan_checks";

export const DAILY_CAPS: Record<BudgetKind, number> = {
  claude_usd: 25, // dollars per UTC day across all users
  coingecko_credits: 15_000, // the 500k monthly plan is about 16k a day
  // The shared Helius plan's 10,000 a day, split so the hourly agents and the follow desks can't use up each other's
  // share: the agents check helius_credits before their runs; the desks only record into their own (a desk's sale is
  // never held back by any cap). A desk now reads the chain every 5 minutes while it watches something, every 30
  // otherwise (about 3 requests a read: ~860 a day while a position is open, ~150 idle).
  helius_credits: 7_000,
  helius_desk_credits: 3_000,
  // Jupiter has rate limits, not a daily allowance: counted to see what the desks, the Trade tab and exit cards use.
  jupiter_calls: 20_000,
  plan_checks: 300, // tokens checked for plans (token checks, setups, token changes) per UTC day across all wallets
};

/**
 * Part of a cap only the shared price watcher (priceWatch.ts) may spend: everyone else sees the cap less this, so the
 * price protections (stops, rules) keep their CoinGecko reads whatever else uses the day's credits. One read a minute
 * all day is 1,440 credits.
 */
export const PRICE_WATCH_RESERVE: Partial<Record<BudgetKind, number>> = { coingecko_credits: 2_000 };
export type Spender = { for?: "price_watch" };
const capFor = (kind: BudgetKind, o: Spender = {}) => DAILY_CAPS[kind] - (o.for === "price_watch" ? 0 : (PRICE_WATCH_RESERVE[kind] ?? 0));

type Day = { spent: number; reserved: number; tickets: Record<string, number> };

const today = () => new Date().toISOString().slice(0, 10);

export class Budget extends DurableObject {
  private async day(kind: BudgetKind, date = today()): Promise<Day> {
    return (await this.ctx.storage.get<Day>(`${date}:${kind}`)) ?? { spent: 0, reserved: 0, tickets: {} };
  }

  private async save(kind: BudgetKind, d: Day, date = today()) {
    await this.ctx.storage.put(`${date}:${kind}`, d);
  }

  /** Reserve `amount` against today's cap. Returns a ticket to settle, or ok=false when the cap would be crossed. */
  async reserve(kind: BudgetKind, amount: number, o: Spender = {}): Promise<{ ok: true; ticket: string } | { ok: false; left: number }> {
    const d = await this.day(kind);
    const left = capFor(kind, o) - d.spent - d.reserved;
    if (amount > left) return { ok: false, left: Math.max(0, left) };
    const ticket = `${today()}:${kind}:${crypto.randomUUID()}`;
    d.reserved += amount;
    d.tickets[ticket] = amount;
    await this.save(kind, d);
    return { ok: true, ticket };
  }

  /** Replace a reservation with what was really spent (0 if the call never reached the provider). */
  async settle(ticket: string, actual: number): Promise<void> {
    const [date, kind] = ticket.split(":") as [string, BudgetKind];
    const d = await this.day(kind, date);
    const held = d.tickets[ticket];
    if (held === undefined) return; // settled already
    delete d.tickets[ticket];
    d.reserved = Math.max(0, d.reserved - held);
    d.spent += Math.max(0, actual);
    await this.save(kind, d, date);
  }

  /** Record spend that needed no reservation (cheap reads counted after the fact). */
  async record(kind: BudgetKind, amount: number): Promise<void> {
    const d = await this.day(kind);
    d.spent += Math.max(0, amount);
    await this.save(kind, d);
  }

  /**
   * A second ledger for one group's part of what was spent (recorded as well as, never instead of, the main ledger):
   * "others" is every look at a wallet that isn't the caller's own, which may use only part of each cap (limits.ts
   * OTHERS_SHARE).
   */
  async recordFor(group: "others", kind: BudgetKind, amount: number): Promise<void> {
    const key = `${today()}:${kind}:${group}`;
    await this.ctx.storage.put(key, ((await this.ctx.storage.get<number>(key)) ?? 0) + Math.max(0, amount));
  }

  /** Today's spend per kind in one group's ledger. */
  async usageFor(group: "others"): Promise<Record<BudgetKind, number>> {
    const out = {} as Record<BudgetKind, number>;
    for (const kind of Object.keys(DAILY_CAPS) as BudgetKind[]) out[kind] = (await this.ctx.storage.get<number>(`${today()}:${kind}:${group}`)) ?? 0;
    return out;
  }

  /** The day's usage and one group's ledger in one call (the page's /api/limits and every look's check). */
  async usageWith(group: "others"): Promise<{ usage: Awaited<ReturnType<Budget["usage"]>>; group: Record<BudgetKind, number> }> {
    return { usage: await this.usage(), group: await this.usageFor(group) };
  }

  /** Today's spend per kind; `cap` is what the asker may use (the price watcher's reserve left out for everyone else). */
  /** Takes `n` from a named per-day share capped at `cap` (e.g. one network's plan token checks): false when it won't fit. */
  async takeShare(name: string, n: number, cap: number): Promise<boolean> {
    const k = `${today()}:share:${name}`;
    const used = (await this.ctx.storage.get<number>(k)) ?? 0;
    if (used + n > cap) return false;
    await this.ctx.storage.put(k, used + n);
    return true;
  }

  async usage(o: Spender = {}): Promise<Record<BudgetKind, { spent: number; reserved: number; cap: number }>> {
    const out = {} as Record<BudgetKind, { spent: number; reserved: number; cap: number }>;
    for (const kind of Object.keys(DAILY_CAPS) as BudgetKind[]) {
      const d = await this.day(kind);
      out[kind] = { spent: Math.round(d.spent * 1e4) / 1e4, reserved: d.reserved, cap: capFor(kind, o) };
    }
    return out;
  }
}
