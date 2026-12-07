// GET /api/public/plans: the plans' public facts for anyone, signed in or not (contract PlansPublic): whether new plans
// are open to every signed-in wallet, the plan account cap the Worker uses, and how many seats are held. Read from the
// Worker's own settings (PLAN_OPEN, PLAN_ACCOUNT_CAP, PLAN_KEY_WRAP being set) and the plan seats object; nothing about
// any owner. Reused for PLANS_PUBLIC_TTL_S for everyone in the shared cache. Each network (an IP address, or an IPv6
// /64: limits.ts networkKeys, the visitor key) may ask PUBLIC_RECORD_PER_NETWORK_HOUR times an hour, cached answers included, as for Breakout's record.
import { PLAN_ACCOUNT_CAP_DEFAULT, PLANS_PUBLIC_TTL_S, type PlansPublic } from "../core/follow/contract";
import { planAccountCap, planOpenToAll } from "../core/follow/planOpen";
import { wrapKeyFrom } from "../core/follow/planKey";
import { PUBLIC_RECORD_PER_NETWORK_HOUR } from "../core/follow/publicRecord";
import { workersCache } from "./agent";
import type { AppEnv } from "./env";
import { planSeats } from "./followDesk";
import { shardName, windowOf } from "./limits";
import type { SharedCache } from "./sharedCache";

const KEY = "public:plans";

/** The facts as they are now (not cached): only the fields PlansPublic names. */
export async function plansPublicNow(env: AppEnv, now = Date.now()): Promise<PlansPublic> {
  const configured = (await wrapKeyFrom(env.PLAN_KEY_WRAP)) !== null;
  const taken = await planSeats(env)
    .seatCount()
    .then((c) => c.held)
    .catch(() => null);
  return { open: configured && planOpenToAll(env.PLAN_OPEN), cap: planAccountCap(env.PLAN_ACCOUNT_CAP, PLAN_ACCOUNT_CAP_DEFAULT), taken, readAt: new Date(now).toISOString() };
}

export async function publicPlans(env: AppEnv, network: string, now = Date.now()): Promise<Response> {
  const ns = env.SharedCache as unknown as DurableObjectNamespace<SharedCache>;
  const { start, end } = windowOf("hour", now);
  const asked = await ns.get(ns.idFromName(shardName(network))).countTake(`public-plans:${network}:${start}`, PUBLIC_RECORD_PER_NETWORK_HOUR, end);
  if (!asked.ok)
    return new Response(JSON.stringify({ error: "Too many asks from your network this hour. Try again later." }), {
      status: 429,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "retry-after": String(Math.max(1, Math.ceil((end - now) / 1000))) },
    });
  const cache = workersCache(env);
  let body = (await cache.get(KEY))?.value as PlansPublic | undefined;
  if (!body) {
    body = await plansPublicNow(env, now);
    // A count that failed is not kept: the next ask tries again.
    if (body.taken !== null) await cache.put(KEY, body, PLANS_PUBLIC_TTL_S);
  }
  const age = Math.max(0, Math.floor((now - Date.parse(body.readAt)) / 1000));
  const out: PlansPublic = { open: body.open, cap: body.cap, taken: body.taken, readAt: body.readAt };
  return new Response(JSON.stringify(out), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": `public, max-age=${Math.max(5, PLANS_PUBLIC_TTL_S - age)}` } });
}
