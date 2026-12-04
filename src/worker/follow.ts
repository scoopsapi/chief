// The Danger Zone's routes. Every one is for the signed-in owner only, and only for a wallet on the allowlist (the
// Worker variable FOLLOW_WALLETS, comma-separated, never in the repository): no session is 401, anyone else is 403,
// and `GET /api/follow/state` answers `{ allowed: false }` and nothing more. The signed push from Bumpwise carries its
// own proof instead (src/core/follow/push.ts) and is the one route without a session. POSTs from another site are
// already refused before this is reached (index.ts, isCrossSite).
import { ACCEPT_PHRASE, ACCEPT_VERSION, PUSH_MAX_BYTES, type FollowEvent } from "../core/follow/contract";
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
const feedDesk = (env: AppEnv) => deskStub(env, "follow-feed");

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
  if (path === "/api/follow/state" && request.method === "GET") {
    if (!allowed) return json({ allowed: false });
    return json(await deskFor(env, owner).state(owner));
  }
  if (!allowed) return json({ error: "the Danger Zone is not open to this wallet" }, 403);
  if (request.method !== "POST") return json({ error: "not found" }, 404);
  const body = (await readJson(request)) ?? {};
  const desk = deskFor(env, owner);
  let r: { status: number; body: Record<string, unknown> };
  const ruleMatch = path.match(/^\/api\/follow\/rules\/([A-Za-z0-9-]{1,40})\/(pause|resume|delete)$/);
  if (ruleMatch) {
    const changed: { status: number; body: Record<string, unknown> } = await desk.changeRule(owner, ruleMatch[1], ruleMatch[2] as "pause" | "resume" | "delete");
    return json(changed.body, changed.status);
  }
  switch (path) {
    case "/api/follow/rules/preview":
      // Only the words, or the form's rule: nothing else from the request reaches the desk.
      r = await desk.previewRule(owner, body.rule !== undefined ? { rule: body.rule } : { text: body.text });
      break;
    case "/api/follow/rules":
      r = await desk.saveRule(owner, body.previewId);
      break;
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
      r = await desk.prepareOwnerAction(owner, { kind: body.kind, mint: body.mint, amountRaw: body.amountRaw });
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
async function push(request: Request, env: AppEnv, json: Json): Promise<Response> {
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
  // Every allowlisted owner's desk gets them; a desk with no follow account only notes them as seen.
  await Promise.allSettled([...followAllowlist(env)].map((owner) => deskFor(env, owner).onEvents(owner, events)));
  return json({ accepted: events.length, ignored: 0 });
}
