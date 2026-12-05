// How much one person may use Chief, and the one table of those numbers. A person is the signed-in wallet when there is
// one; otherwise the network they come from (the IP Cloudflare reports, IPv6 grouped by /64). Uses are counted in fixed
// windows: an hour ends on the hour (UTC) and a day at 00:00 UTC, and the page shows each reset in the person's own time.
// A use that was refused, or that found a fresh answer already there, is given back: only work that spends counts.
// The counters live in the SharedCache object (src/worker/sharedCache.ts), so they expire and are pruned like its
// entries. These counters sit in front of the agent's own per-wallet gaps (agent.ts), which still hold.
import type { AppEnv } from "./env";
import type { SharedCache } from "./sharedCache";
import type { Budget, BudgetKind } from "./budget";
import { sessionAddress } from "./session";

export type LimitKey = "looks" | "run_now" | "why" | "order_preview" | "receipt" | "trade_quote" | "card_build" | "new_wallets";
export type LimitWindow = "hour" | "day";
export type Who = "wallet" | "visitor";
type Rule = { limit: number; window: LimitWindow };

/**
 * THE NUMBERS. The owner tunes them here; the page and README show what this table says. A key a person has no line for
 * is not open to them at all (the route asks them to sign in).
 */
export const LIMITS: Record<Who, Partial<Record<LimitKey, Rule>>> = {
  wallet: {
    looks: { limit: 20, window: "hour" }, // runs on any wallet but your own (a pasted wallet, the demo and sample wallets)
    run_now: { limit: 10, window: "hour" }, // Run now on your own wallet
    why: { limit: 30, window: "hour" },
    order_preview: { limit: 20, window: "day" }, // standing orders read by Claude
    receipt: { limit: 60, window: "hour" },
    trade_quote: { limit: 30, window: "hour" },
    card_build: { limit: 30, window: "hour" }, // building a card's transaction to sign
  },
  visitor: {
    looks: { limit: 5, window: "hour" },
    why: { limit: 10, window: "hour" },
    receipt: { limit: 30, window: "hour" },
  },
};

/** Sign-in: new wallets (an agent that never ran for that wallet before) per network a day, and for everyone a day. */
export const NEW_WALLETS_PER_NETWORK: Rule = { limit: 5, window: "day" };
export const NEW_AGENTS_PER_DAY = 50;
/** People who are not signed in may spend at most this share of each daily cap (budget.ts DAILY_CAPS). */
export const VISITOR_SHARE = 0.4;
/** The shared kinds a visitor's look spends; plan_checks belong to signed-in plans only. */
export const VISITOR_KINDS: BudgetKind[] = ["claude_usd", "coingecko_credits", "helius_credits"];
/** Helius credits a trade quote or card build spends on Solana RPC outside its call log (lookup tables, blockhash, simulation, fee estimate). An estimate. */
export const TX_BUILD_RPC_CREDITS = 4;

export const LABELS: Record<LimitKey, string> = {
  looks: "Looks at other wallets",
  run_now: "Run now on your wallet",
  why: "Why? looks",
  order_preview: "Standing orders read",
  receipt: "Receipt checks",
  trade_quote: "Trade quotes",
  card_build: "Cards built to sign",
  new_wallets: "New wallets signed in from your network",
};

export type Person = { who: Who; id: string; network: string; wallet: string | null };
export type LimitStatus = { key: LimitKey; label: string; used: number; limit: number; window: LimitWindow; resetsAt: string };

const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;

/** The start and end (ms) of the fixed window `now` falls in: the UTC hour, or the UTC day. */
export function windowOf(window: LimitWindow, now = Date.now()): { start: number; end: number } {
  const size = window === "hour" ? HOUR_MS : DAY_MS;
  const start = Math.floor(now / size) * size;
  return { start, end: start + size };
}

/** The eight groups of an IPv6 address, "::" filled in; null when it is not one. */
function ipv6Groups(ip: string): string[] | null {
  if (!ip.includes(":") || !/^[0-9a-f:.]+$/i.test(ip)) return null;
  let s = ip.toLowerCase();
  // An IPv4 tail (::ffff:1.2.3.4) is two groups.
  const v4 = s.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const n = v4.slice(1).map(Number);
    if (n.some((x) => x > 255)) return null;
    s = s.slice(0, -v4[0].length) + `${((n[0] << 8) | n[1]).toString(16)}:${((n[2] << 8) | n[3]).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const groups = [...head, ...Array(fill).fill("0"), ...tail];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => g.replace(/^0+(?=.)/, ""));
}

/**
 * The network a request comes from, as the key its counters use: an IPv4 address as is, an IPv6 address cut to its /64
 * (one home or phone gets a whole /64, so counting single addresses would let one person look endlessly). Without
 * Cloudflare's header (local tests and `vite dev` that do not set it) every request is the one network "no-ip".
 */
export function networkOf(raw: string | null): string {
  const ip = (raw ?? "").trim();
  if (!ip) return "no-ip";
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && ip.split(".").every((x) => Number(x) <= 255)) return `v4:${ip}`;
  const g = ipv6Groups(ip);
  if (!g) return "no-ip";
  // An IPv4 address written as IPv6 (::ffff:a.b.c.d) is that IPv4 address.
  if (g.slice(0, 5).every((x) => x === "0") && g[5] === "ffff") {
    const a = parseInt(g[6], 16);
    const b = parseInt(g[7], 16);
    return `v4:${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
  }
  return `v6:${g.slice(0, 4).join(":")}::/64`;
}

export async function personFor(env: AppEnv, request: Request): Promise<Person> {
  const wallet = await sessionAddress(env.SESSION_SECRET, request);
  const network = networkOf(request.headers.get("cf-connecting-ip"));
  return wallet ? { who: "wallet", id: `w:${wallet}`, network, wallet } : { who: "visitor", id: network, network, wallet: null };
}

function cache(env: AppEnv) {
  const ns = env.SharedCache as unknown as DurableObjectNamespace<SharedCache>;
  return ns.get(ns.idFromName("global"));
}

export const counterKey = (key: LimitKey, id: string, start: number) => `limit:${key}:${id}:${start}`;

function status(key: LimitKey, rule: Rule, used: number, end: number): LimitStatus {
  return { key, label: LABELS[key], used: Math.min(used, rule.limit), limit: rule.limit, window: rule.window, resetsAt: new Date(end).toISOString() };
}

export type Taken = { ok: true; status: LimitStatus; giveBack: () => Promise<void> } | { ok: false; status: LimitStatus };

/** Takes one use of `key` for this id under `rule`; refused (nothing taken) when the window's uses are all gone. */
async function takeRule(env: AppEnv, key: LimitKey, rule: Rule, id: string, now = Date.now()): Promise<Taken> {
  const { start, end } = windowOf(rule.window, now);
  const k = counterKey(key, id, start);
  const c = cache(env);
  const r = await c.countTake(k, rule.limit, end);
  if (!r.ok) return { ok: false, status: status(key, rule, r.used, end) };
  let given = false;
  return {
    ok: true,
    status: status(key, rule, r.used, end),
    giveBack: async () => {
      if (given) return;
      given = true;
      await c.countGiveBack(k).catch(() => {});
    },
  };
}

/** One use of a limited action for this person. A key with no line for their kind (visitor or wallet) is never taken. */
export async function take(env: AppEnv, person: Person, key: LimitKey, now = Date.now()): Promise<Taken | null> {
  const rule = LIMITS[person.who][key];
  if (!rule) return null;
  return takeRule(env, key, rule, person.id, now);
}

/** One new wallet from this network today (signing in a wallet that never had an agent). */
export function takeNewWallet(env: AppEnv, network: string, now = Date.now()): Promise<Taken> {
  return takeRule(env, "new_wallets", NEW_WALLETS_PER_NETWORK, network, now);
}

/** One new hourly agent today, for everyone together. */
export function takeNewAgent(env: AppEnv, now = Date.now()): Promise<Taken> {
  return takeRule(env, "new_wallets", { limit: NEW_AGENTS_PER_DAY, window: "day" }, "everyone", now);
}

/** Every limit that applies to this person, with what they used in the current window. */
export async function statusFor(env: AppEnv, person: Person, now = Date.now()): Promise<LimitStatus[]> {
  const rules = Object.entries(LIMITS[person.who]) as [LimitKey, Rule][];
  const all: [LimitKey, Rule, string][] = [...rules.map(([k, r]) => [k, r, person.id] as [LimitKey, Rule, string]), ["new_wallets", NEW_WALLETS_PER_NETWORK, person.network]];
  const keys = all.map(([k, r, id]) => counterKey(k, id, windowOf(r.window, now).start));
  const used = await cache(env).countRead(keys);
  return all.map(([k, r], i) => status(k, r, used[i] ?? 0, windowOf(r.window, now).end));
}

/** New agents left today for everyone, and when that count starts again. */
export async function newAgentsLeft(env: AppEnv, now = Date.now()): Promise<{ left: number; limit: number; resetsAt: string }> {
  const { start, end } = windowOf("day", now);
  const [used] = await cache(env).countRead([counterKey("new_wallets", "everyone", start)]);
  return { left: Math.max(0, NEW_AGENTS_PER_DAY - (used ?? 0)), limit: NEW_AGENTS_PER_DAY, resetsAt: new Date(end).toISOString() };
}

const WINDOW_WORD: Record<LimitWindow, string> = { hour: "this hour", day: "today" };

/** The 429 answer: Retry-After in seconds and the limit in the same shape /api/limits uses. */
export function limitRefusal(s: LimitStatus, now = Date.now(), extra: Record<string, unknown> = {}): Response {
  const wait = Math.max(1, Math.ceil((Date.parse(s.resetsAt) - now) / 1000));
  // No clock time here: the page shows the reset in the reader's own time, from resetsAt.
  const error = `${s.label}: all ${s.limit} used ${WINDOW_WORD[s.window]}.`;
  return new Response(JSON.stringify({ error, limit: s, ...extra }), {
    status: 429,
    headers: { "content-type": "application/json", "cache-control": "no-store", "retry-after": String(wait) },
  });
}

// ------------------------------------------------------------------------------------------------ the shared budget

function budget(env: AppEnv) {
  const ns = env.Budget as unknown as DurableObjectNamespace<Budget>;
  return ns.get(ns.idFromName("global"));
}

/** When the day's caps start again: 00:00 UTC next. */
export const budgetResetsAt = (now = Date.now()) => new Date(windowOf("day", now).end).toISOString();

export type BudgetView = {
  /** The caps that are used up today (runs, Why? and trades need CoinGecko and Helius; Claude only words things). */
  usedUp: BudgetKind[];
  resetsAt: string;
  /** What people who are not signed in have spent of their share, as the largest part of any cap (0 to 1). */
  visitors: { usedShare: number; share: number; open: boolean };
  newAgents: { left: number; limit: number; resetsAt: string };
};

export async function budgetView(env: AppEnv, now = Date.now()): Promise<BudgetView> {
  const b = budget(env);
  const [usage, visitor, newAgents] = await Promise.all([b.usage(), b.usageFor("visitor"), newAgentsLeft(env, now)]);
  const usedUp = (Object.keys(usage) as BudgetKind[]).filter((k) => usage[k].spent >= usage[k].cap);
  const usedShare = Math.max(...VISITOR_KINDS.map((k) => (usage[k].cap > 0 ? (visitor[k] ?? 0) / usage[k].cap : 1)));
  return { usedUp, resetsAt: budgetResetsAt(now), visitors: { usedShare: Math.round(usedShare * 1000) / 1000, share: VISITOR_SHARE, open: usedShare < VISITOR_SHARE }, newAgents };
}

/** Null when visitors may still spend; otherwise the 429 that says their share of today's budget is used up. */
export async function visitorShareRefusal(env: AppEnv, now = Date.now()): Promise<Response | null> {
  const view = await budgetView(env, now);
  if (view.visitors.open) return null;
  const wait = Math.max(1, Math.ceil((Date.parse(view.resetsAt) - now) / 1000));
  const error = `Looks without signing in have used their share of today's budget (${Math.round(VISITOR_SHARE * 100)}%). Sign in with your wallet, or come back after ${view.resetsAt.slice(11, 16)} UTC.`;
  return new Response(JSON.stringify({ error, budget: view }), { status: 429, headers: { "content-type": "application/json", "cache-control": "no-store", "retry-after": String(wait) } });
}

/** Records what a visitor's request spent against the visitors' share (the main ledger is recorded where it is spent). */
export async function recordVisitorSpend(env: AppEnv, spend: Partial<Record<BudgetKind, number>>): Promise<void> {
  const b = budget(env);
  await Promise.all(
    (Object.entries(spend) as [BudgetKind, number][]).filter(([, n]) => n > 0).map(([k, n]) => b.recordFor("visitor", k, n)),
  ).catch(() => {});
}

/**
 * Null when CoinGecko and Helius still have budget today; otherwise a plain 503 saying when it starts again. Used before
 * a request spends outside of an agent run (trade quotes, card builds), which the agent's own check does not cover.
 */
export async function dataBudgetRefusal(env: AppEnv, now = Date.now()): Promise<Response | null> {
  const usage = await budget(env).usage();
  const full = (["coingecko_credits", "helius_credits"] as BudgetKind[]).find((k) => usage[k].spent >= usage[k].cap);
  if (!full) return null;
  return budgetRefusal(full === "helius_credits" ? "Helius" : "CoinGecko", now);
}

export function budgetRefusal(name: string, now = Date.now()): Response {
  const resetsAt = budgetResetsAt(now);
  const wait = Math.max(1, Math.ceil((Date.parse(resetsAt) - now) / 1000));
  return new Response(JSON.stringify({ error: `Chief has used today's ${name} budget, shared by everyone. It starts again at 00:00 UTC.`, budget: { usedUp: true, resetsAt } }), {
    status: 503,
    headers: { "content-type": "application/json", "cache-control": "no-store", "retry-after": String(wait) },
  });
}
