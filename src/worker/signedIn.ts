// Who is signed in, for every route: the session cookie (session.ts sessionClaim) and the wallet's own sign-out record.
// Signing out (POST /api/auth/logout) moves the wallet's "sessions valid after" time forward, so every session of that
// wallet issued before it ends everywhere, a copied cookie included. The record lives in the wallet's own counter shard
// (SharedCache, as limits.ts keeps per-person counts) for as long as a cookie can live, plus a day; after that every
// cookie it could refuse has expired anyway. Cost: one read of that shard per request that carries a valid cookie,
// once per request (kept on the request).
import type { AppEnv } from "./env";
import { shardName } from "./limits";
import { SESSION_TTL_MS, sessionClaim } from "./session";
import type { SharedCache } from "./sharedCache";

const seen = new WeakMap<Request, Promise<string | null>>();
const key = (address: string) => `sessions-valid-after:${address}`;

function shard(env: AppEnv, address: string) {
  const ns = env.SharedCache as unknown as DurableObjectNamespace<SharedCache>;
  return ns.get(ns.idFromName(shardName(`w:${address}`)));
}

/** When this wallet last signed out (ms): every session issued before it is over. Null: never. */
export async function sessionsValidAfter(env: AppEnv, address: string): Promise<number | null> {
  const hit = await shard(env, address).get(key(address));
  return hit ? Number(hit.value) : null;
}

/** Ends every session of this wallet issued until now, on every device. */
export async function endSessions(env: AppEnv, address: string, now = Date.now()): Promise<void> {
  await shard(env, address).put(key(address), String(now), SESSION_TTL_MS / 1000 + 86_400);
}

/** The signed-in wallet, or null: a valid cookie issued after the wallet's last sign-out. Read once per request. */
export function signedInAs(env: AppEnv, request: Request): Promise<string | null> {
  let p = seen.get(request);
  if (!p) {
    p = (async () => {
      const claim = await sessionClaim(env.SESSION_SECRET, request);
      if (!claim) return null;
      const after = await sessionsValidAfter(env, claim.address);
      return after !== null && claim.issuedAt < after ? null : claim.address;
    })();
    seen.set(request, p);
  }
  return p;
}
