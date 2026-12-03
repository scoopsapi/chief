import { routeAgentRequest } from "agents";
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
      return json({ address: result.address }, 200, { "set-cookie": cookie });
    }

    if (path === "/api/me") {
      return json({ address: await sessionAddress(env.SESSION_SECRET, request) });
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
