// Outside calls counted against the global Budget as they happen (budget.ts). The follow desks' Solana RPC goes to
// their own Helius allowance (every request, retries and sendAndWatch's polls included), so desks and the hourly agents
// can't use up each other's share; every Jupiter call (desk builds, Trade tab quotes, exit cards) is counted too.
// Counting never blocks: a desk's sale is never held back by any cap.
import { CallLog } from "../core/calls";
import { createTimedSolanaRpc } from "../core/follow/timedRpc";
import { budgetStub } from "./agent";
import { heliusRpcUrl, type AppEnv } from "./env";

/** The follow desks' Solana RPC: time-limited (timedRpc.ts), each request recorded as one desk Helius credit. */
export function deskRpc(env: AppEnv) {
  const budget = budgetStub(env);
  return createTimedSolanaRpc(heliusRpcUrl(env), { onRequest: () => void budget.record("helius_desk_credits", 1).catch(() => {}) });
}

/** A CallLog whose every real (not cached) Jupiter call is recorded in the Budget as one jupiter_calls. */
export function countedJupiterLog(env: AppEnv, maxConcurrent = 2) {
  const budget = budgetStub(env);
  return new CallLog(maxConcurrent, (r) => {
    if (r.source === "jupiter" && !r.cached) void budget.record("jupiter_calls", 1).catch(() => {});
  });
}
