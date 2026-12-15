// How much one person may use Chief, and the one table of those numbers. A person is the signed-in wallet when there is
// one; otherwise the network they come from (the IP Cloudflare reports, IPv6 by its /64; networkKeys). Uses are counted in fixed
// windows: an hour ends on the hour (UTC) and a day at 00:00 UTC, and the page shows each reset in the person's own time.
// A use that was refused, or that found a fresh answer already there, is given back: only work that spends counts.
// The per-person counters live in SharedCache objects sharded by the person's key (16 of them), so they expire and are
// pruned like cache entries and no one object sees every request. The truly global counts stay global: the day's new
// agents (the "global" SharedCache) and the budget ledgers (Budget). These counters sit in front of the agent's own
// per-wallet gaps (agent.ts), which still hold.
import type { AppEnv } from "./env";
import type { SharedCache } from "./sharedCache";
import type { Budget, BudgetKind } from "./budget";
import { signedInAs } from "./signedIn";

export type LimitKey = "looks" | "looked" | "network_looks" | "sign_ins" | "wallet_sign_ins" | "run_now" | "why" | "order_preview" | "receipt" | "trade_quote" | "card_build" | "new_wallets" | "trade_price";
export type LimitWindow = "hour" | "day";
export type Who = "wallet" | "visitor";
export type Rule = { limit: number; window: LimitWindow };

/**
 * THE NUMBERS. The owner tunes them here; the page and README show what this table says. A key a person has no line for
 * is not open to them at all (the route asks them to sign in).
 *
 * Expensive work (a look at a wallet, Run now, Why?, Claude reading an order) happens about once a day per person and
 * its result is saved: opening it again that UTC day shows the saved result, free and uncounted. So a look counts once
 * per wallet a day, a Why? once per holding a day, an order read once per order text a day; the numbers below cap how
 * many different ones a day. Trade quotes, card builds and receipt checks are not runs: they keep hourly limits so a
 * trade never gets stuck. Chief's automatic check of your own wallet (every 4 hours) is never counted, and neither is
 * opening an example wallet (the demo or a sample: index.ts exampleLook).
 */
export const LIMITS: Record<Who, Partial<Record<LimitKey, Rule>>> = {
  wallet: {
    looks: { limit: 5, window: "day" }, // different pasted wallets other than your own, once each a day (example wallets are free)
    run_now: { limit: 1, window: "day" }, // Run now on your own wallet
    why: { limit: 30, window: "day" }, // different holdings; each once a day (its answer is saved for the day)
    order_preview: { limit: 20, window: "day" }, // different order texts read by Claude; each once a day (saved)
    receipt: { limit: 60, window: "hour" },
    trade_quote: { limit: 30, window: "hour" },
    card_build: { limit: 30, window: "hour" }, // building a card's transaction to sign
  },
  visitor: {
    looks: { limit: 3, window: "day" }, // different pasted wallets a day, once each (example wallets are free)
    why: { limit: 10, window: "day" }, // different holdings of the wallet looked at; each once a day
    receipt: { limit: 30, window: "hour" },
  },
};

/**
 * Looks at other wallets from one network a day, everyone on it together: room for 15 signed-in wallets' 5 looks each
 * (visitors on one network already share its 3).
 */
export const NETWORK_LOOKS: Rule = { limit: 75, window: "day" };
/** A person's own look at one wallet: once a UTC day; after that the saved look is shown. */
const LOOKED: Rule = { limit: 1, window: "day" };
/**
 * Sign-ins: from one network an hour, and of one wallet a day. A sign-in never starts a run of its own unless the last one
 * is older than the check interval (schedule.ts), so these only stop scripts signing in over and over.
 */
export const SIGN_INS_PER_NETWORK: Rule = { limit: 20, window: "hour" };
export const SIGN_INS_PER_WALLET: Rule = { limit: 10, window: "day" };
/** Sign-in: new wallets (an agent that never ran for that wallet before) per network a day. Above it, sign-in is refused. */
export const NEW_WALLETS_PER_NETWORK: Rule = { limit: 25, window: "day" };
/**
 * New agents a day, for everyone. Past it a new wallet still signs in, but its agent starts its regular checks (every
 * 4 hours) only at the next 00:00 UTC; until then it looks when its owner opens the page or taps Run now.
 */
export const NEW_AGENTS_PER_DAY = 50;
/**
 * Every look at a wallet that isn't the caller's own (a read-only look, the demo and sample wallets; Why? on them too),
 * signed in or not, shares one ledger that may spend at most this share of each daily cap (budget.ts DAILY_CAPS). Own
 * wallets' runs, the regular checks, cards, trades and the Danger Zone keep the rest.
 */
export const OTHERS_SHARE = 0.4;
/** The shared kinds a look spends; plan_checks belong to signed-in plans only. */
export const OTHERS_KINDS: BudgetKind[] = ["claude_usd", "coingecko_credits", "helius_credits"];
/** Helius credits a trade quote or card build spends on Solana RPC outside its call log (lookup tables, blockhash, simulation, fee estimate). An estimate. */
export const TX_BUILD_RPC_CREDITS = 4;
/** How many SharedCache objects hold the per-person counters. */
export const COUNTER_SHARDS = 16;

export const LABELS: Record<LimitKey, string> = {
  looks: "Wallets looked at (not your own)",
  looked: "This wallet, looked at today",
  network_looks: "Looks from your network, everyone on it",
  sign_ins: "Sign-ins from your network, everyone on it",
  wallet_sign_ins: "Sign-ins of your wallet",
  run_now: "Run now on your wallet",
  why: "Why? on different holdings",
  order_preview: "Different alerts read",
  receipt: "Receipt checks",
  trade_quote: "Trade quotes",
  card_build: "Cards built to sign",
  new_wallets: "New wallets signed in from your network",
  trade_price: "Trade tab prices",
};

/** network: the visitor key (an IPv6 /64); creation: the creation key (an IPv6 /48). See networkKeys. */
export type Person = { who: Who; id: string; network: string; creation: string; wallet: string | null };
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
 * The network a request comes from, as the keys its counters use, two of them from the same address. An IPv4 address is
 * the same in both. For IPv6:
 * - visitor: its /64 (one home or phone gets a whole /64). What an ordinary visitor uses is counted here: looks, the
 *   network's looks ceiling, Why?, receipt checks, the plan market panel's network share and the public routes' hourly
 *   asks. Mobile carriers give each phone a /64 out of shared /48s, so unrelated visitors on one carrier never share
 *   these.
 * - creation: its /48 (a free tunnel or a small hosting plan gives a whole /48: 65,536 /64s). What would let one person
 *   make things in bulk is counted here: sign-ins and new wallets per network, and plans' token checks per network.
 * Without Cloudflare's header (local tests and `vite dev` that do not set it) every request is the one network "no-ip".
 */
export function networkKeys(raw: string | null): { visitor: string; creation: string } {
  const ip = (raw ?? "").trim();
  const same = (k: string) => ({ visitor: k, creation: k });
  if (!ip) return same("no-ip");
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && ip.split(".").every((x) => Number(x) <= 255)) return same(`v4:${ip}`);
  const g = ipv6Groups(ip);
  if (!g) return same("no-ip");
  // An IPv4 address written as IPv6 (::ffff:a.b.c.d) is that IPv4 address.
  if (g.slice(0, 5).every((x) => x === "0") && g[5] === "ffff") {
    const a = parseInt(g[6], 16);
    const b = parseInt(g[7], 16);
    return same(`v4:${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`);
  }
  return { visitor: `v6:${g.slice(0, 4).join(":")}::/64`, creation: `v6:${g.slice(0, 3).join(":")}::/48` };
}

/** The visitor key (networkKeys): what an ordinary visitor's own uses are counted by. */
export const networkOf = (raw: string | null): string => networkKeys(raw).visitor;

export async function personFor(env: AppEnv, request: Request): Promise<Person> {
  const wallet = await signedInAs(env, request);
  const { visitor: network, creation } = networkKeys(request.headers.get("cf-connecting-ip"));
  return wallet ? { who: "wallet", id: `w:${wallet}`, network, creation, wallet } : { who: "visitor", id: network, network, creation, wallet: null };
}

/** The SharedCache shard that holds a person key's counters: FNV-1a of the key, modulo COUNTER_SHARDS. */
export function shardName(id: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `limits-${h % COUNTER_SHARDS}`;
}

function sharedCache(env: AppEnv, name: string) {
  const ns = env.SharedCache as unknown as DurableObjectNamespace<SharedCache>;
  return ns.get(ns.idFromName(name));
}

export const counterKey = (key: LimitKey, id: string, start: number) => `limit:${key}:${id}:${start}`;

function status(key: LimitKey, rule: Rule, used: number, end: number): LimitStatus {
  return { key, label: LABELS[key], used: Math.min(used, rule.limit), limit: rule.limit, window: rule.window, resetsAt: new Date(end).toISOString() };
}

export type Taken = { ok: true; status: LimitStatus; giveBack: () => Promise<void> } | { ok: false; status: LimitStatus };

/** Takes one use of `key` for this id under `rule`, in the object `where` names; refused (nothing taken) when the window's uses are gone. */
async function takeRule(env: AppEnv, key: LimitKey, rule: Rule, id: string, where = shardName(id), now = Date.now()): Promise<Taken> {
  const { start, end } = windowOf(rule.window, now);
  const k = counterKey(key, id, start);
  const c = sharedCache(env, where);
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
  return takeRule(env, key, rule, person.id, shardName(person.id), now);
}

/**
 * One look at another wallet. A wallet this person already looked at today is "saved": nothing is taken and the saved
 * look is shown. Otherwise it takes this wallet's once-a-day mark, one of the person's different wallets for the day,
 * and one of their network's looks (everyone on it together). Any refusal gives back what was taken before it.
 */
export async function takeLook(env: AppEnv, person: Person, wallet: string, now = Date.now()): Promise<Taken | { saved: true }> {
  const mark = await takeRule(env, "looked", LOOKED, `${person.id}:${wallet}`, shardName(person.id), now);
  if (!mark.ok) return { saved: true };
  const mine = (await take(env, person, "looks", now))!;
  if (!mine.ok) {
    await mark.giveBack();
    return mine;
  }
  const net = await takeRule(env, "network_looks", NETWORK_LOOKS, person.network, shardName(person.network), now);
  if (!net.ok) {
    await Promise.all([mine.giveBack(), mark.giveBack()]);
    return net;
  }
  return {
    ok: true,
    status: mine.status,
    giveBack: async () => {
      await Promise.all([mark.giveBack(), mine.giveBack(), net.giveBack()]);
    },
  };
}

/** One sign-in: one of the network's for the hour, then one of the wallet's for the day (the first given back if refused). */
export async function takeSignIn(env: AppEnv, network: string, walletId: string, now = Date.now()): Promise<Taken> {
  const net = await takeRule(env, "sign_ins", SIGN_INS_PER_NETWORK, network, shardName(network), now);
  if (!net.ok) return net;
  const mine = await takeRule(env, "wallet_sign_ins", SIGN_INS_PER_WALLET, walletId, shardName(walletId), now);
  if (!mine.ok) {
    await net.giveBack();
    return mine;
  }
  return {
    ok: true,
    status: mine.status,
    giveBack: async () => {
      await Promise.all([net.giveBack(), mine.giveBack()]);
    },
  };
}

/** One new wallet from this network today (signing in a wallet that never had an agent). */
export function takeNewWallet(env: AppEnv, network: string, now = Date.now()): Promise<Taken> {
  return takeRule(env, "new_wallets", NEW_WALLETS_PER_NETWORK, network, shardName(network), now);
}

/**
 * The Trade tab's fresh price (GET /api/trade/price), per signed-in wallet an hour. Not in LIMITS: nobody needs to see
 * it, since the tab asks once when it opens and after a refusal shows the last look's price. It only stops a script
 * reading prices over and over: each ask can cost one CoinGecko credit from the day's shared budget, so it is kept at
 * the Trade quote's own hourly number.
 */
export const TRADE_PRICES_PER_WALLET: Rule = { limit: 30, window: "hour" };
export function takeTradePrice(env: AppEnv, walletId: string, now = Date.now()): Promise<Taken> {
  return takeRule(env, "trade_price", TRADE_PRICES_PER_WALLET, walletId, shardName(walletId), now);
}

/** One new hourly agent today, for everyone together (in the global object). Not shown to anyone. */
export function takeNewAgent(env: AppEnv, now = Date.now()): Promise<Taken> {
  return takeRule(env, "new_wallets", { limit: NEW_AGENTS_PER_DAY, window: "day" }, "everyone", "global", now);
}

/**
 * Every limit that applies to this person, with what they used in the current window. One call to each shard that
 * holds them: one for a visitor (every counter is the network's), two for a signed-in wallet (its own, and its network's).
 */
export async function statusFor(env: AppEnv, person: Person, now = Date.now()): Promise<LimitStatus[]> {
  const rules = Object.entries(LIMITS[person.who]) as [LimitKey, Rule][];
  const all: [LimitKey, Rule, string][] = [
    ...rules.map(([k, r]) => [k, r, person.id] as [LimitKey, Rule, string]),
    ["network_looks", NETWORK_LOOKS, person.network],
    ["new_wallets", NEW_WALLETS_PER_NETWORK, person.creation],
    ["sign_ins", SIGN_INS_PER_NETWORK, person.creation],
    ...(person.who === "wallet" ? [["wallet_sign_ins", SIGN_INS_PER_WALLET, person.id] as [LimitKey, Rule, string]] : []),
  ];
  const byShard = new Map<string, number[]>();
  all.forEach(([, , id], i) => byShard.set(shardName(id), [...(byShard.get(shardName(id)) ?? []), i]));
  const used: number[] = [];
  await Promise.all(
    [...byShard].map(async ([shard, idx]) => {
      const counts = await sharedCache(env, shard).countRead(idx.map((i) => counterKey(all[i][0], all[i][2], windowOf(all[i][1].window, now).start)));
      idx.forEach((i, j) => (used[i] = counts[j] ?? 0));
    }),
  );
  return all.map(([k, r], i) => status(k, r, used[i] ?? 0, windowOf(r.window, now).end));
}

const WINDOW_WORD: Record<LimitWindow, string> = { hour: "this hour", day: "today" };

/** The 429 answer: Retry-After in seconds and the limit in the same shape /api/limits uses. */
export function limitRefusal(s: LimitStatus, now = Date.now(), extra: Record<string, unknown> = {}): Response {
  const wait = Math.max(1, Math.ceil((Date.parse(s.resetsAt) - now) / 1000));
  // No clock time here: the page shows the reset in the reader's own time, from resetsAt.
  const error = s.limit === 1 ? `${s.label}: used ${WINDOW_WORD[s.window]}.` : `${s.label}: all ${s.limit} used ${WINDOW_WORD[s.window]}.`;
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
  /** What looks at other wallets have spent of their share, as the largest part of any cap (0 to 1). */
  lookOthers: { usedShare: number; share: number; open: boolean };
};

/** The day's budget as the page shows it, from one call to the Budget object. */
export async function budgetView(env: AppEnv, now = Date.now()): Promise<BudgetView> {
  const { usage, group } = await budget(env).usageWith("others");
  const usedUp = (Object.keys(usage) as BudgetKind[]).filter((k) => usage[k].spent >= usage[k].cap);
  const usedShare = Math.max(...OTHERS_KINDS.map((k) => (usage[k].cap > 0 ? (group[k] ?? 0) / usage[k].cap : 1)));
  return { usedUp, resetsAt: budgetResetsAt(now), lookOthers: { usedShare: Math.round(usedShare * 1000) / 1000, share: OTHERS_SHARE, open: usedShare < OTHERS_SHARE } };
}

/** Null while looks at other wallets may still spend today; otherwise the 429 that says their share is used up. */
export async function lookOthersRefusal(env: AppEnv, now = Date.now()): Promise<Response | null> {
  const view = await budgetView(env, now);
  if (view.lookOthers.open) return null;
  const wait = Math.max(1, Math.ceil((Date.parse(view.resetsAt) - now) / 1000));
  const error = `Looks at wallets other than your own have used their share of today's budget (${Math.round(OTHERS_SHARE * 100)}%). Your own wallet keeps working; looks at others start again at 00:00 UTC.`;
  return new Response(JSON.stringify({ error, budget: view }), { status: 429, headers: { "content-type": "application/json", "cache-control": "no-store", "retry-after": String(wait) } });
}

/** Records what a look at another wallet spent against the looks-at-others ledger (the main ledger is recorded where it is spent). */
export async function recordLookOthers(env: AppEnv, spend: Partial<Record<BudgetKind, number>>): Promise<void> {
  const b = budget(env);
  await Promise.all(
    (Object.entries(spend) as [BudgetKind, number][]).filter(([, n]) => n > 0).map(([k, n]) => b.recordFor("others", k, n)),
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
