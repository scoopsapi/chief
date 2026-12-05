// GET /api/public/breakout: Breakout's published record for anyone, signed in or not (contract BreakoutPublic). Built
// only from bumpwise.dev's public site.json; nothing about any owner. Reused for BREAKOUT_PUBLIC_TTL_S: kept in the
// shared cache (one read of the site for everyone) and at Cloudflare's edge, so visitors never multiply outside reads.
// When the site can't be read, the last good record (up to a day old) is answered with its own readAt; with none, the
// failure itself is remembered for DOWN_TTL_S, so a site that is down is asked at most that often. Each network (an IP
// address, or an IPv6 /64) may ask PUBLIC_RECORD_PER_NETWORK_HOUR times an hour, cached answers included.
import { BREAKOUT_PUBLIC_TTL_S, type BreakoutPublic } from "../core/follow/contract";
import { siteUrlAt } from "../core/follow/feed";
import { breakoutPublic } from "../core/follow/publicRecord";
import { workersCache } from "./agent";
import type { AppEnv } from "./env";
import { shardName, windowOf } from "./limits";
import type { SharedCache } from "./sharedCache";

/** Asks one network may make an hour (about two a minute): plenty for people, nothing for a script. */
export const PUBLIC_RECORD_PER_NETWORK_HOUR = 120;
/** How long a failed read of the site (with no last good copy) is remembered. */
export const DOWN_TTL_S = 30;
const DOWN_KEY = "public:breakout:down";

const KEY = "public:breakout";
const LAST_KEY = "public:breakout:last";
const EDGE_KEY = "https://chief.internal/api/public/breakout";

function answer(body: BreakoutPublic, maxAge: number): Response {
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": `public, max-age=${maxAge}` } });
}

const refuse = (status: number, error: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });

export async function publicBreakout(env: AppEnv, ctx: { waitUntil(p: Promise<unknown>): void } | null, network: string, now = Date.now()): Promise<Response> {
  // This network's hourly asks (in its own counter shard), before anything else.
  const ns = env.SharedCache as unknown as DurableObjectNamespace<SharedCache>;
  const { start, end } = windowOf("hour", now);
  const asked = await ns.get(ns.idFromName(shardName(network))).countTake(`public-breakout:${network}:${start}`, PUBLIC_RECORD_PER_NETWORK_HOUR, end);
  if (!asked.ok) return refuse(429, "Too many asks for Breakout's record from your network this hour. Try again later.", { "retry-after": String(Math.max(1, Math.ceil((end - now) / 1000))) });
  const edge = typeof caches !== "undefined" ? ((caches as unknown as { default?: Cache }).default ?? null) : null;
  const atEdge = await edge?.match(EDGE_KEY).catch(() => undefined);
  if (atEdge) return atEdge;
  const cache = workersCache(env);
  const hit = await cache.get(KEY);
  let body = hit ? (hit.value as BreakoutPublic) : null;
  if (!body) {
    // The site failed a moment ago and there is no last good copy: say so without asking it again.
    if (await cache.get(DOWN_KEY)) return refuse(502, "Breakout's record couldn't be read just now. Try again in a minute.");
    try {
      const res = await fetch(siteUrlAt(now), { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8_000) });
      if (!res.ok) throw new Error(`site.json answered ${res.status}`);
      body = breakoutPublic(await res.json(), new Date(now).toISOString());
      await cache.put(KEY, body, BREAKOUT_PUBLIC_TTL_S);
      await cache.put(LAST_KEY, body, 86_400);
    } catch {
      const last = await cache.get(LAST_KEY);
      if (last) return answer(last.value as BreakoutPublic, 60);
      await cache.put(DOWN_KEY, { at: new Date(now).toISOString() }, DOWN_TTL_S);
      return refuse(502, "Breakout's record couldn't be read just now. Try again in a minute.");
    }
  }
  const age = Math.max(0, Math.floor((now - Date.parse(body.readAt)) / 1000));
  const maxAge = Math.max(10, BREAKOUT_PUBLIC_TTL_S - age);
  const out = answer(body, maxAge);
  const put = edge?.put(EDGE_KEY, out.clone()).catch(() => {});
  if (put) ctx ? ctx.waitUntil(put) : await put;
  return out;
}
