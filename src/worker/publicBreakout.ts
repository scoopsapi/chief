// GET /api/public/breakout: Breakout's published record for anyone, signed in or not (contract BreakoutPublic). Built
// only from bumpwise.dev's public site.json; nothing about any owner. Reused for BREAKOUT_PUBLIC_TTL_S: kept in the
// shared cache (one read of the site for everyone) and at Cloudflare's edge, so visitors never multiply outside reads.
// When the site can't be read, the last good record (up to a day old) is answered with its own readAt.
import { BREAKOUT_PUBLIC_TTL_S, type BreakoutPublic } from "../core/follow/contract";
import { siteUrlAt } from "../core/follow/feed";
import { breakoutPublic } from "../core/follow/publicRecord";
import { workersCache } from "./agent";
import type { AppEnv } from "./env";

const KEY = "public:breakout";
const LAST_KEY = "public:breakout:last";
const EDGE_KEY = "https://chief.internal/api/public/breakout";

function answer(body: BreakoutPublic, maxAge: number): Response {
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": `public, max-age=${maxAge}` } });
}

export async function publicBreakout(env: AppEnv, ctx: { waitUntil(p: Promise<unknown>): void } | null, now = Date.now()): Promise<Response> {
  const edge = typeof caches !== "undefined" ? ((caches as unknown as { default?: Cache }).default ?? null) : null;
  const atEdge = await edge?.match(EDGE_KEY).catch(() => undefined);
  if (atEdge) return atEdge;
  const cache = workersCache(env);
  const hit = await cache.get(KEY);
  let body = hit ? (hit.value as BreakoutPublic) : null;
  if (!body) {
    try {
      const res = await fetch(siteUrlAt(now), { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8_000) });
      if (!res.ok) throw new Error(`site.json answered ${res.status}`);
      body = breakoutPublic(await res.json(), new Date(now).toISOString());
      await cache.put(KEY, body, BREAKOUT_PUBLIC_TTL_S);
      await cache.put(LAST_KEY, body, 86_400);
    } catch {
      const last = await cache.get(LAST_KEY);
      if (last) return answer(last.value as BreakoutPublic, 60);
      return new Response(JSON.stringify({ error: "Breakout's record couldn't be read just now. Try again in a minute." }), { status: 502, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
    }
  }
  const age = Math.max(0, Math.floor((now - Date.parse(body.readAt)) / 1000));
  const maxAge = Math.max(10, BREAKOUT_PUBLIC_TTL_S - age);
  const out = answer(body, maxAge);
  const put = edge?.put(EDGE_KEY, out.clone()).catch(() => {});
  if (put) ctx ? ctx.waitUntil(put) : await put;
  return out;
}
