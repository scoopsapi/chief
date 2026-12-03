import { getAgentByName, routeAgentRequest } from "agents";
import type { ChiefAgent as ChiefAgentClass } from "./agent";
import { buildCard, submitCard } from "./cards";
import { DEMO_WALLET, SAMPLE_WALLETS } from "../web/config";
import { createSolanaRpc, type Address } from "@solana/kit";
import { heliusRpcUrl, type AppEnv } from "./env";
import { issueNonce, sessionAddress, sessionCookie, verifySignIn } from "./session";
import { buildForUser, COMPUTE_BUDGET_PROGRAM, inspectSigned, MEMO_PROGRAM, memoInstruction, simulate, WALLET_GUARD_PROGRAMS } from "../core/solana";

export { ChiefAgent } from "./agent";
export { Budget } from "./budget";

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v)), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });

async function readJson<T>(request: Request): Promise<T | null> {
  try {
    return (await request.json()) as T;
  } catch {
    return null;
  }
}

export default {
  async fetch(request: Request, env: AppEnv): Promise<Response> {
    try {
      return await handle(request, env);
    } catch (e) {
      // Outside services (Solana RPC, CoinGecko, Claude) fail sometimes; answer with a clean error, never a stack trace.
      console.error("request failed", (e as Error).message);
      return json({ error: "an outside service did not answer; try again shortly" }, 502);
    }
  },
} satisfies ExportedHandler<AppEnv>;

const isAddress = (s: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
const PUBLIC_WALLETS = new Set([DEMO_WALLET, ...SAMPLE_WALLETS.map((w) => w.address)]);

/** The owner's own wallet and the public demo and sample wallets have their own agent; anything else is a peek. */
function agentNameFor(wallet: string, owner: string | null): string {
  return wallet === owner || PUBLIC_WALLETS.has(wallet) ? wallet : `peek-${wallet}`;
}

function agentFor(env: AppEnv, name: string) {
  return getAgentByName(env.ChiefAgent as unknown as DurableObjectNamespace<ChiefAgentClass>, name);
}

async function handle(request: Request, env: AppEnv): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/api/health") {
      return json({ ok: true, service: "chief", time: new Date().toISOString() });
    }

    if (path === "/api/auth/nonce" && request.method === "POST") {
      const n = await issueNonce(env.SESSION_SECRET);
      return json({ domain: url.host, uri: url.origin, nonce: n.nonce, nonceToken: n.token, issuedAt: n.issuedAt, expirationTime: n.expirationTime });
    }

    if (path === "/api/auth/verify" && request.method === "POST") {
      const body = await readJson<{ address: string; signedMessage: string; signature: string; nonceToken: string }>(request);
      if (!body) return json({ error: "bad request" }, 400);
      const result = await verifySignIn(env.SESSION_SECRET, url.host, body);
      if (!result.ok) return json({ error: result.reason }, 401);
      const cookie = await sessionCookie(env.SESSION_SECRET, result.address, url.protocol === "https:");
      const enrolled = await (await agentFor(env, result.address)).enroll(result.address);
      return json({ address: result.address, nextRunAt: enrolled.nextRunAt }, 200, { "set-cookie": cookie });
    }

    if (path === "/api/me") {
      return json({ address: await sessionAddress(env.SESSION_SECRET, request) });
    }

    // The signed-in wallet's own agent: enroll starts the hourly loop (sign-in does it too).
    if (path === "/api/agent/enroll" && request.method === "POST") {
      const owner = await sessionAddress(env.SESSION_SECRET, request);
      if (!owner) return json({ error: "sign in first" }, 401);
      return json(await (await agentFor(env, owner)).enroll(owner));
    }

    // Run now: the owner's own agent, a public demo or sample wallet's agent, or a read-only peek of any wallet.
    if (path === "/api/agent/run-now" && request.method === "POST") {
      const body = await readJson<{ wallet?: string }>(request);
      const owner = await sessionAddress(env.SESSION_SECRET, request);
      const wallet = (body?.wallet ?? owner ?? "").trim();
      if (!isAddress(wallet)) return json({ error: "that is not a Solana wallet address" }, 400);
      const name = agentNameFor(wallet, owner);
      const r = await (await agentFor(env, name)).runNow(wallet, name.startsWith("peek-") ? "peek" : "run_now", wallet === owner);
      return json({ ...r, agentName: name });
    }

    if (path === "/api/peek" && request.method === "POST") {
      const body = await readJson<{ wallet?: string; address?: string }>(request);
      const owner = await sessionAddress(env.SESSION_SECRET, request);
      const wallet = (body?.address ?? body?.wallet ?? "").trim();
      if (!isAddress(wallet)) return json({ error: "that is not a Solana wallet address" }, 400);
      const name = agentNameFor(wallet, owner);
      const r = await (await agentFor(env, name)).runNow(wallet, name.startsWith("peek-") ? "peek" : "run_now", wallet === owner);
      return json({ ...r, agentName: name });
    }

    const runMatch = path.match(/^\/api\/runs\/([A-Za-z0-9-]+)\/([A-Za-z0-9-]+)$/);
    if (runMatch && request.method === "GET") {
      const run = await (await agentFor(env, runMatch[1])).getRun(runMatch[2]);
      return run ? json(run) : json({ error: "not found" }, 404);
    }

    // Cards: only the wallet's signed-in owner may build, submit or reject them.
    const cardMatch = path.match(/^\/api\/cards\/([^/]+)\/(build|submit|reject)$/);
    if (cardMatch && request.method === "POST") {
      const owner = await sessionAddress(env.SESSION_SECRET, request);
      if (!owner) return json({ error: "sign in with this wallet first" }, 401);
      const cardId = decodeURIComponent(cardMatch[1]);
      const agent = await agentFor(env, owner);
      if (cardMatch[2] === "build") {
        const r = await buildCard(env, agent, owner, cardId);
        return json(r.body, r.status);
      }
      if (cardMatch[2] === "submit") {
        const body = await readJson<{ signedTransaction?: string }>(request);
        if (!body?.signedTransaction) return json({ error: "bad request" }, 400);
        const r = await submitCard(env, agent, owner, cardId, body.signedTransaction);
        return json(r.body, r.status);
      }
      const body = await readJson<{ reason?: string }>(request);
      const reason = body?.reason;
      if (reason !== "not_now" && reason !== "too_small" && reason !== "holding" && reason !== "wrong") return json({ error: "unknown reason" }, 400);
      return json(await agent.rejectCard(cardId, reason));
    }

    if (path === "/api/memory/forget" && request.method === "POST") {
      const owner = await sessionAddress(env.SESSION_SECRET, request);
      if (!owner) return json({ error: "sign in first" }, 401);
      const body = await readJson<{ key?: string }>(request);
      if (!body?.key) return json({ error: "bad request" }, 400);
      return json(await (await agentFor(env, owner)).forget(body.key));
    }

    // Day-1 spike: a memo-only transaction built here, signed in the user's wallet, sent through Helius.
    if (path === "/api/spike/memo-tx" && request.method === "POST") {
      const owner = await sessionAddress(env.SESSION_SECRET, request);
      if (!owner) return json({ error: "sign in first" }, 401);
      const rpcUrl = heliusRpcUrl(env);
      const rpc = createSolanaRpc(rpcUrl);
      const memo = `chief:v0 spike ${new Date().toISOString()}`;
      const built = await buildForUser(rpc, rpcUrl, owner as Address, [memoInstruction(memo)], 20_000);
      const sim = await simulate(rpc, built.wire);
      if (!sim.ok) return json({ error: "simulation failed", sim }, 422);
      return json({ transaction: built.wire, memo, microLamports: built.microLamports, simulation: sim });
    }

    if (path === "/api/spike/send" && request.method === "POST") {
      const owner = await sessionAddress(env.SESSION_SECRET, request);
      if (!owner) return json({ error: "sign in first" }, 401);
      const body = await readJson<{ signedTransaction: string }>(request);
      if (!body?.signedTransaction) return json({ error: "bad request" }, 400);
      let tx;
      try {
        tx = inspectSigned(body.signedTransaction);
      } catch {
        return json({ error: "not a transaction" }, 400);
      }
      // Only what the spike builds may go out: the user pays and signs alone, and only memo and compute budget run,
      // plus the assertion guard a wallet may add while signing.
      const allowed = new Set([MEMO_PROGRAM, COMPUTE_BUDGET_PROGRAM, ...WALLET_GUARD_PROGRAMS]);
      const outside = tx.programs.find((p) => !allowed.has(p));
      const refusal =
        tx.feePayer !== owner ? "the fee payer is not your wallet"
        : tx.signerCount !== 1 ? "the transaction needs more than one signer"
        : !tx.signed ? "the transaction is not signed"
        : outside ? `it calls a program outside the allowed list (${outside})`
        : null;
      if (refusal) return json({ error: `transaction refused by policy: ${refusal}` }, 403);
      const rpc = createSolanaRpc(heliusRpcUrl(env));
      const signature = await rpc
        .sendTransaction(tx.wire, { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 3n })
        .send();
      return json({ signature, solscan: `https://solscan.io/tx/${signature}` });
    }

    if (path === "/api/spike/status" && request.method === "GET") {
      const sig = url.searchParams.get("sig");
      if (!sig) return json({ error: "bad request" }, 400);
      const rpc = createSolanaRpc(heliusRpcUrl(env));
      const { value } = await rpc.getSignatureStatuses([sig as never]).send();
      return json({ status: value[0] ?? null });
    }

    const agentResponse = await routeAgentRequest(request, env);
    if (agentResponse) return agentResponse;

    if (path.startsWith("/api/")) return json({ error: "not found" }, 404);
    return new Response("Not found", { status: 404 });
}
