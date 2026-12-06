// The Danger Zone's routes. Every one is for the signed-in owner only, and only for a wallet on the allowlist (the
// Worker variable FOLLOW_WALLETS, comma-separated, never in the repository): no session is 401, anyone else is 403,
// and `GET /api/follow/state` answers `{ allowed: false }` and nothing more. The signed push from Bumpwise carries its
// own proof instead (src/core/follow/push.ts) and is the one route without a session. POSTs from another site are
// already refused before this is reached (index.ts, isCrossSite).
import { ACCEPT_PHRASE, ACCEPT_VERSION, PUSH_MAX_BYTES, type FollowEvent } from "../core/follow/contract";
import { IP_PUSHES_PER_MIN } from "../core/follow/push";
import { sessionAddress } from "./session";
import type { AppEnv } from "./env";
import type { FollowDesk } from "./followDesk";

type Json = (body: unknown, status?: number) => Response;
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** The allowlist from the Worker variable. Empty (nobody) when unset. */
export function followAllowlist(env: AppEnv): Set<string> {
  return new Set((env.FOLLOW_WALLETS ?? "").split(",").map((s) => s.trim()).filter((s) => ADDRESS.test(s)));
}

function deskStub(env: AppEnv, name: string) {
  const ns = env.FollowDesk as unknown as DurableObjectNamespace<FollowDesk>;
  return ns.get(ns.idFromName(name));
}
export const deskFor = (env: AppEnv, owner: string) => deskStub(env, `follow-${owner}`);
export const feedDesk = (env: AppEnv) => deskStub(env, "follow-feed");

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const v = await request.json();
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Handles /api/follow/*; null for any other path. */
export async function handleFollow(request: Request, env: AppEnv, url: URL, json: Json): Promise<Response | null> {
  const path = url.pathname;
  if (!path.startsWith("/api/follow/")) return null;

  if (path === "/api/follow/events" && request.method === "POST") return push(request, env, json);

  const owner = await sessionAddress(env.SESSION_SECRET, request);
  if (!owner) return json({ error: "sign in first" }, 401);
  const allowed = followAllowlist(env).has(owner);
  // A wallet taken off the list keeps its account's state and money controls (withdraw, revoke, stop); the desk makes
  // no new copies for it (desk.ts), while sales and backstops go on. With no account, nothing is open to it.
  const kept = !allowed && (await deskFor(env, owner).hasAccount(owner));
  if (path === "/api/follow/state" && request.method === "GET") {
    if (!allowed && !kept) return json({ allowed: false });
    return json(await deskFor(env, owner).state(owner));
  }
  if (!allowed && !(kept && request.method === "POST" && (path === "/api/follow/owner" || path === "/api/follow/owner/submit"))) return json({ error: "the Danger Zone is not open to this wallet" }, 403);
  if (request.method !== "POST") return json({ error: "not found" }, 404);
  const body = (await readJson(request)) ?? {};
  const desk = deskFor(env, owner);
  let r: { status: number; body: Record<string, unknown> };
  switch (path) {
    case "/api/follow/accept":
      if (body.version !== ACCEPT_VERSION || body.typed !== ACCEPT_PHRASE) return json({ ok: false, error: "type the sentence exactly as shown to go on" }, 400);
      r = await desk.accept(owner, body.version, body.typed);
      break;
    case "/api/follow/settings":
      r = await desk.settings(owner, body.settings);
      break;
    case "/api/follow/setup":
      r = await desk.startSetup(owner, { depositUsd: body.depositUsd, usdcDailyCapUsd: body.usdcDailyCapUsd, perSwapMaxUsd: body.perSwapMaxUsd });
      break;
    case "/api/follow/setup/step":
      r = await desk.submitSetupStep(owner, body.setupId, body.index, body.signedTransaction);
      break;
    case "/api/follow/owner":
      r = await desk.prepareOwnerAction(owner, { kind: body.kind, mint: body.mint, amountRaw: body.amountRaw, usdcDailyCapUsd: body.usdcDailyCapUsd, perSwapMaxUsd: body.perSwapMaxUsd });
      break;
    case "/api/follow/owner/submit":
      r = await desk.submitOwnerAction(owner, body.actionId, body.signedTransaction);
      break;
    default:
      return json({ error: "not found" }, 404);
  }
  return json(r.body, r.status);
}

/** `POST /api/follow/events`: a signed push. Checked and recorded once on the feed ledger, then given to every desk. */
// Pushes one address may send a minute (IP_PUSHES_PER_MIN, push.ts) are counted per Worker instance: a first line,
// cut cheaply before any signature is verified; the Durable Object's limits come after.
const ipPushes = new Map<string, number[]>();
function ipAllowed(ip: string, now = Date.now()): boolean {
  const recent = (ipPushes.get(ip) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  ipPushes.set(ip, recent);
  if (ipPushes.size > 10_000) for (const [k, v] of ipPushes) if (!v.some((t) => now - t < 60_000)) ipPushes.delete(k);
  return recent.length <= IP_PUSHES_PER_MIN;
}

async function push(request: Request, env: AppEnv, json: Json): Promise<Response> {
  if (!ipAllowed(request.headers.get("cf-connecting-ip") ?? "unknown")) return json({ accepted: 0, ignored: 0, error: "too many pushes from this address" }, 429);
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > PUSH_MAX_BYTES) return json({ accepted: 0, ignored: 0, error: "the push is too large" }, 413);
  const raw = await request.arrayBuffer();
  if (raw.byteLength > PUSH_MAX_BYTES) return json({ accepted: 0, ignored: 0, error: "the push is too large" }, 413);
  const v = await feedDesk(env).acceptPush(raw, request.headers.get("x-chief-signature"));
  if (!v.ok) {
    console.warn(JSON.stringify({ event: "follow_push_refused", status: v.status, why: v.why }));
    return json({ accepted: 0, ignored: 0, error: v.why }, v.status);
  }
  const events = v.events as FollowEvent[];
  // Every allowlisted owner's desk gets them (a desk with no follow account only notes them as seen); so does every
  // owner with an account who was taken off the list, whose desk keeps only the exits of trades it holds (desk.ts).
  const owners = new Set([...followAllowlist(env), ...(await feedDesk(env).owners().catch(() => [] as string[]))]);
  await Promise.allSettled([...owners].map((owner) => deskFor(env, owner).onEvents(owner, events)));
  return json({ accepted: events.length, ignored: 0 });
}
