// Solana RPC with a time limit on every request, for the Danger Zone path (the desk and the on-chain part). In the
// Workers runtime an outbound request can go missing under load and never answer; a call with no time limit then
// waits forever (seen in the e2e runs: a setup request that never came back). Here every request gets its own limit,
// and a read that times out is asked once more before the error goes to the caller, which already handles errors:
// the page says nothing was signed and offers a retry; the desk tries again on its next pass.
// A request that carries its own signal keeps it as it is: sendAndWatch sets its own limits for sending and watching.
import { createDefaultRpcTransport, createSolanaRpc, createSolanaRpcFromTransport, type RpcTransport } from "@solana/kit";

/** Each RPC request may take this long. */
export const RPC_TIMEOUT_MS = 10_000;
/** A read that timed out is asked this many times in all (a send is never resent here: sendAndWatch decides). */
export const RPC_READ_TRIES = 2;

const isTimeout = (e: unknown) => {
  const err = e as { name?: string; message?: string; cause?: unknown; context?: { cause?: unknown } };
  const text = `${err?.name ?? ""} ${err?.message ?? ""} ${String((err?.cause as Error)?.name ?? "")} ${String((err?.context?.cause as Error)?.name ?? "")}`;
  return /TimeoutError|AbortError|timed? ?out|aborted/i.test(text);
};

/** Wraps a transport so every request without a signal of its own gets one with a time limit. */
export function timedTransport(inner: RpcTransport, o: { timeoutMs?: number; tries?: number; onRequest?: (method: string) => void } = {}): RpcTransport {
  const timeoutMs = o.timeoutMs ?? RPC_TIMEOUT_MS;
  const readTries = o.tries ?? RPC_READ_TRIES;
  const timed = async (config: Parameters<RpcTransport>[0]) => {
    if (config.signal) {
      o.onRequest?.(String((config.payload as { method?: unknown } | null)?.method ?? "unknown"));
      return inner(config);
    }
    const method = (config.payload as { method?: unknown } | null)?.method;
    const tries = method === "sendTransaction" ? 1 : readTries;
    for (let i = 1; ; i++) {
      try {
        o.onRequest?.(String(method ?? "unknown")); // each request sent is counted (a retry too)
        return await inner({ ...config, signal: AbortSignal.timeout(timeoutMs) });
      } catch (e) {
        if (i >= tries || !isTimeout(e)) {
          if (isTimeout(e)) throw new Error(`Solana's RPC did not answer ${String(method ?? "a request")} within ${Math.round(timeoutMs / 1000)} s${tries > 1 ? ` (asked ${tries} times)` : ""}`);
          throw e;
        }
      }
    }
  };
  return timed as RpcTransport;
}

/** createSolanaRpc, with every request limited (see above). */
export function createTimedSolanaRpc(url: string, o: { timeoutMs?: number; tries?: number; onRequest?: (method: string) => void } = {}): ReturnType<typeof createSolanaRpc<string>> {
  return createSolanaRpcFromTransport(timedTransport(createDefaultRpcTransport({ url }), o)) as unknown as ReturnType<typeof createSolanaRpc<string>>;
}
