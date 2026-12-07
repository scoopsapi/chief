// "Set your plan": the plan routes. Owner only, for any signed-in wallet (no allowlist): no session is 401. POSTs from
// another site are already refused before this is reached (index.ts, isCrossSite). Each owner's plan lives in its own
// desk (`plan-<owner>`), apart from the Breakout desk (`follow-<owner>`): its own account, its own trading key, its own
// rules. PLAN_OPEN ("1", or a list of wallets: planOpen.ts) gates only new setups (desk.ts startSetup); money controls
// and sells never wait on it.
import { PLAN_ACCEPT_PHRASE, PLAN_ACCEPT_VERSION } from "../core/follow/contract";
import { signedInAs } from "./signedIn";
import { networkKeys } from "./limits";
import { marketPanel } from "./market";
import type { AppEnv } from "./env";
import type { FollowDesk } from "./followDesk";

type Json = (body: unknown, status?: number) => Response;
type Routed = { status: number; body: Record<string, unknown> };

export function planDeskFor(env: AppEnv, owner: string) {
  const ns = env.FollowDesk as unknown as DurableObjectNamespace<FollowDesk>;
  return ns.get(ns.idFromName(`plan-${owner}`));
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const v = await request.json();
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Handles /api/plan/*; null for any other path. */
export async function handlePlan(request: Request, env: AppEnv, url: URL, json: Json): Promise<Response | null> {
  const path = url.pathname;
  if (!path.startsWith("/api/plan/")) return null;
  const owner = await signedInAs(env, request);
  if (!owner) return json({ error: "sign in first" }, 401);
  const desk = planDeskFor(env, owner);
  // The caller's network, two keys (limits.ts networkKeys): token checks take from the creation key's daily share (an
  // IPv6 /48, every wallet on it together); the market panels' hourly share is the visitor key's (an IPv6 /64).
  const { visitor, creation: network } = networkKeys(request.headers.get("cf-connecting-ip"));
  if (path === "/api/plan/state" && request.method === "GET") return json(await desk.planState(owner));
  if (path === "/api/plan/market" && request.method === "GET") {
    // The rule form's market panel (market.ts): for wallets plans are open to (or with a plan); saved answers are free;
    // new ones need the plan's acceptance and are counted per wallet, per network and in the panels' own allowance.
    const s = await desk.planState(owner);
    const gate = { planWallet: s.open || s.account !== null, accepted: s.accepted?.version === PLAN_ACCEPT_VERSION };
    const r = await marketPanel(env, owner, url.searchParams.get("mint"), gate, visitor);
    const res = json(r.body, r.status);
    for (const [k, v] of Object.entries(r.headers ?? {})) res.headers.set(k, v);
    return res;
  }
  if (request.method !== "POST") return json({ error: "not found" }, 404);
  const body = (await readJson(request)) ?? {};
  const ruleMatch = path.match(/^\/api\/plan\/rules\/([A-Za-z0-9-]{1,40})\/(pause|resume|delete)$/);
  let r: Routed;
  if (ruleMatch) {
    r = await desk.changeRule(owner, ruleMatch[1], ruleMatch[2] as "pause" | "resume" | "delete");
    return json(r.body, r.status);
  }
  switch (path) {
    case "/api/plan/accept":
      if (body.version !== PLAN_ACCEPT_VERSION || body.typed !== PLAN_ACCEPT_PHRASE) return json({ ok: false, error: "type the sentence exactly as shown to go on" }, 400);
      r = await desk.accept(owner, body.version, body.typed, "plan");
      break;
    case "/api/plan/settings":
      r = await desk.settings(owner, body.settings, "plan");
      break;
    case "/api/plan/setup":
      r = await desk.startSetup(owner, { depositUsd: body.depositUsd, usdcDailyCapUsd: body.usdcDailyCapUsd, perSwapMaxUsd: body.perSwapMaxUsd, buyMints: body.buyMints, network }, "plan");
      break;
    case "/api/plan/setup/step":
      r = await desk.submitSetupStep(owner, body.setupId, body.index, body.signedTransaction, "plan");
      break;
    case "/api/plan/owner":
      r = await desk.prepareOwnerAction(owner, { kind: body.kind, mint: body.mint, amountRaw: body.amountRaw, buyMints: body.buyMints, usdcDailyCapUsd: body.usdcDailyCapUsd, perSwapMaxUsd: body.perSwapMaxUsd, network }, "plan");
      break;
    case "/api/plan/owner/submit":
      r = await desk.submitOwnerAction(owner, body.actionId, body.signedTransaction, "plan");
      break;
    case "/api/plan/tokens/preview":
      // Names the tokens and runs the buy token rules; saves nothing (rate-limited per wallet in the desk).
      r = await desk.previewTokens(owner, body.mints, network);
      break;
    case "/api/plan/rules/preview":
      // Only the words, or the form's rule: nothing else from the request reaches the desk.
      r = await desk.previewRule(owner, body.rule !== undefined ? { rule: body.rule } : { text: body.text });
      break;
    case "/api/plan/rules":
      r = await desk.saveRule(owner, body.previewId);
      break;
    default:
      return json({ error: "not found" }, 404);
  }
  return json(r.body, r.status);
}
