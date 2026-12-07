// The receipt check, done in the browser: recompute the run log hash exactly as the agent did (src/worker/agent.ts
// logHash) and compare it with the hash stored on the run and written into the memo of the transaction the owner
// signed: `chief:v1 run=<run id> h=<first 16 hex>`. The hash is computed here, but the memo is read through our server
// first (a public node only if that fails), so to rely on nobody check the memo on Solscan or any Solana explorer.
import type { RunSummary } from "../core/types";

/** Byte-for-byte the same canonical text the agent hashes. Do not reorder these keys. */
export function canonicalRunLog(run: RunSummary): string {
  return JSON.stringify({
    id: run.id,
    wallet: run.wallet,
    startedAt: run.startedAt,
    calls: run.calls.map((c) => [c.id, c.path, c.status, c.at]),
    blocks: run.blocks,
    cardIds: run.cardIds,
    headline: run.headline,
  });
}

export async function runLogHash(run: RunSummary): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalRunLog(run)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type Memo = { runId: string; h16: string; raw: string };

/** Finds `chief:v1 run=… h=…` in any text (a memo log line, or the memo itself). */
export function parseMemo(text: string): Memo | null {
  const m = text.match(/chief:v1 run=([A-Za-z0-9_-]+) h=([0-9a-f]{1,64})/);
  return m ? { runId: m[1]!, h16: m[2]!, raw: m[0] } : null;
}

// A public Solana RPC, read-only and keyless. If it refuses (rate limits, CORS), the page says so and links to Solscan.
const PUBLIC_RPC = "https://api.mainnet-beta.solana.com";

/** What the chain says about a signed transaction: its receipt memo, and its failure if it landed but failed. */
export type TxRead = { memo: Memo | null; failed: { err: unknown; program: string | null } | null };

/**
 * Reads the transaction from the chain. First through our Worker (GET /api/tx/<signature>/memo → { memo, failed },
 * read server-side through Helius), since public RPC nodes often refuse browsers; then a public node directly.
 */
export async function txFromChain(signature: string): Promise<TxRead> {
  try {
    const res = await fetch(`/api/tx/${encodeURIComponent(signature)}/memo`);
    if (res.ok) {
      const body = (await res.json()) as { memo?: string | null; failed?: TxRead["failed"] };
      if (body.memo !== undefined) return { memo: body.memo ? parseMemo(body.memo) : null, failed: body.failed ?? null };
    }
  } catch {
    /* fall through to a public node */
  }
  return txFromPublicRpc(signature);
}

/** The memo only (kept for callers that need just that). */
export const memoFromChain = async (signature: string): Promise<Memo | null> => (await txFromChain(signature)).memo;

async function txFromPublicRpc(signature: string): Promise<TxRead> {
  const res = await fetch(PUBLIC_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTransaction", params: [signature, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" }] }),
  });
  if (!res.ok) throw new Error(`a public Solana node answered ${res.status}`);
  type Ix = { programIdIndex: number };
  const body = (await res.json()) as { result?: { meta?: { logMessages?: string[]; err?: unknown }; transaction?: { message?: { accountKeys?: string[]; instructions?: Ix[] } } } | null; error?: { message?: string } };
  if (body.error) throw new Error(body.error.message ?? "the public Solana RPC refused");
  if (!body.result) throw new Error("the transaction is not on chain (yet)");
  let memo: Memo | null = null;
  for (const line of body.result.meta?.logMessages ?? []) {
    memo = parseMemo(line);
    if (memo) break;
  }
  const err = body.result.meta?.err ?? null;
  if (!err) return { memo, failed: null };
  const at = (err as { InstructionError?: [number, unknown] }).InstructionError?.[0];
  const msg = body.result.transaction?.message;
  const ix = typeof at === "number" ? msg?.instructions?.[at] : undefined;
  return { memo, failed: { err, program: ix ? (msg?.accountKeys?.[ix.programIdIndex] ?? null) : null } };
}

/** The memo holds the run id cleaned to letters, digits, "-" and "_", cut to 24 characters (src/core/tx receiptMemoText). */
export const memoNamesRun = (memo: Memo, runId: string) => runId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24) === memo.runId;
