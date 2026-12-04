// Building and checking transactions the user signs in their own wallet. The server never holds a key.
import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createSolanaRpc,
  createTransactionMessage,
  getBase58Decoder,
  getBase64Decoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Base64EncodedWireTransaction,
  type Instruction,
  isSolanaError,
} from "@solana/kit";
import {
  COMPUTE_BUDGET_PROGRAM_ADDRESS,
  getSetComputeUnitLimitInstruction,
  getSetComputeUnitPriceInstruction,
} from "@solana-program/compute-budget";
import { getAddMemoInstruction, MEMO_PROGRAM_ADDRESS } from "@solana-program/memo";

// Program addresses come from the program libraries themselves, never typed by hand.
export const MEMO_PROGRAM: string = MEMO_PROGRAM_ADDRESS;
export const COMPUTE_BUDGET_PROGRAM: string = COMPUTE_BUDGET_PROGRAM_ADDRESS;
/**
 * Lighthouse: an assertion-only program that Phantom adds to transactions it signs. Its instructions only check that
 * balances end up as simulated and fail the transaction otherwise; they cannot move funds. Accepted only because a
 * wallet adds it, never built by us.
 */
export const WALLET_GUARD_PROGRAMS: readonly string[] = ["L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95"];

export type Rpc = ReturnType<typeof createSolanaRpc>;

/** A ceiling on the priority fee (compute unit price × limit) any transaction of ours may carry: 0.001 SOL. */
export const MAX_PRIORITY_FEE_LAMPORTS = 1_000_000n;

/** The highest compute unit price (micro-lamports) that keeps the priority fee within the ceiling for this limit. */
export function maxMicroLamports(computeUnits: number): number {
  if (!(computeUnits > 0)) return 0;
  return Math.floor((Number(MAX_PRIORITY_FEE_LAMPORTS) * 1_000_000) / computeUnits);
}

/** Helius's priority fee estimate in micro-lamports per compute unit, with a fallback when it does not answer. */
export async function priorityFee(rpcUrl: string, wireTx: string, fallback = 10_000): Promise<number> {
  try {
    const res = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getPriorityFeeEstimate",
        params: [{ transaction: wireTx, options: { recommended: true, transactionEncoding: "base64" } }],
      }),
      signal: AbortSignal.timeout(5000),
    });
    const body = (await res.json()) as { result?: { priorityFeeEstimate?: number } };
    const fee = body.result?.priorityFeeEstimate;
    return typeof fee === "number" && fee >= 0 ? Math.ceil(fee) : fallback;
  } catch {
    return fallback;
  }
}

/** A transaction with explicit compute settings, the user as the only signer and fee payer, and a fresh blockhash. */
export async function buildForUser(
  rpc: Rpc,
  rpcUrl: string,
  payer: Address,
  instructions: Instruction[],
  computeUnits: number,
): Promise<{ wire: Base64EncodedWireTransaction; lastValidBlockHeight: bigint; microLamports: number }> {
  const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const compose = (microLamports: number) =>
    pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(payer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
      (m) =>
        appendTransactionMessageInstructions(
          [
            getSetComputeUnitLimitInstruction({ units: computeUnits }),
            getSetComputeUnitPriceInstruction({ microLamports }),
            ...instructions,
          ],
          m,
        ),
    );
  const draft = getBase64EncodedWireTransaction(compileTransaction(compose(0)));
  // Clamped so our own transaction never carries more than the policy's fee ceiling, whatever the estimate says.
  const microLamports = Math.min(await priorityFee(rpcUrl, draft), maxMicroLamports(computeUnits));
  const wire = getBase64EncodedWireTransaction(compileTransaction(compose(microLamports)));
  return { wire, lastValidBlockHeight: blockhash.lastValidBlockHeight, microLamports };
}

export function memoInstruction(text: string): Instruction {
  return getAddMemoInstruction({ memo: text });
}

/** Simulates without needing the signature, so a card is only shown when it would succeed. */
export async function simulate(rpc: Rpc, wire: Base64EncodedWireTransaction) {
  const { value } = await rpc
    .simulateTransaction(wire, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" })
    .send();
  return { ok: value.err === null, err: value.err, unitsConsumed: value.unitsConsumed ?? null, logs: (value.logs ?? []).slice(-8) };
}

/** What a signed transaction actually contains: its fee payer, the programs it calls, and whether it carries signatures. */
export function inspectSigned(signedBase64: string) {
  const bytes = getBase64Encoder().encode(signedBase64);
  const tx = getTransactionDecoder().decode(bytes);
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  // We only ever build version 0 transactions; anything else is not ours.
  if (msg.version !== 0) throw new Error("unexpected transaction version");
  const keys = msg.staticAccounts;
  const programs: string[] = msg.instructions.map((ix) => keys[ix.programAddressIndex]);
  const signers = Object.entries(tx.signatures);
  const first = signers[0]?.[1];
  return {
    // The fee payer's signature names the transaction on Solana: known before it is sent, so an outcome we couldn't
    // read can still be looked up.
    signature: first ? getBase58Decoder().decode(first) : null,
    feePayer: keys[0],
    programs,
    signerCount: msg.header.numSignerAccounts,
    signed: signers.every(([, sig]) => sig !== null),
    wire: getBase64Decoder().decode(bytes) as Base64EncodedWireTransaction,
  };
}

export const asAddress = (s: string) => address(s);

/**
 * Whether sending failed because the Solana node answered and refused the transaction (a JSON-RPC error, such as its
 * preflight simulation failing): then it was not passed on and nothing left the wallet. Anything else (a timeout, a
 * dropped connection, an HTTP error) leaves it unknown whether the transaction went out.
 */
export function refusedByNode(e: unknown): boolean {
  if (!isSolanaError(e)) return false;
  const code = (e.context as { __code?: unknown }).__code;
  // Solana's own server errors (-32000 to -32099: preflight failure, bad signature, node behind...) and invalid
  // params. A generic internal error (-32603) may come from a proxy after the node took the transaction, so it counts
  // as unknown, the safe side.
  return typeof code === "number" && ((code <= -32000 && code >= -32099) || code === -32602);
}

/** How a send ended: refused by Solana (nothing went out), landed (ok or failed on chain), sent, or unknown. */
export type SendOutcome = { kind: "refused"; why: string } | { kind: "landed"; ok: boolean } | { kind: "sent" } | { kind: "unknown" };

/** How long the send may take before its answer counts as lost (then it may or may not have gone out). */
export const SEND_TIMEOUT_MS = 15_000;
/** How long one status read may take before it counts as a failed read (then we keep watching). */
export const STATUS_TIMEOUT_MS = 5_000;

/**
 * Sends a signed transaction and watches for it (about 30 seconds). Only a refusal by the Solana node counts as not
 * sent. When the send's answer was lost, it may still have gone out, so we keep watching for its signature and report
 * "unknown" if it never shows: never "nothing left your wallet" for something that may have left it.
 * Every call has a time limit, so the whole wait is bounded (at most 15 s + 15 × (2 s + 5 s), about two minutes) even
 * when the node never answers.
 */
export async function sendAndWatch(rpc: Rpc, wire: Base64EncodedWireTransaction, signature: string, opts: { polls?: number; waitMs?: number } = {}): Promise<SendOutcome> {
  let unsure = false;
  try {
    // A timeout is an AbortError, never a node's refusal: it counts as unsure.
    await rpc.sendTransaction(wire, { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 3n }).send({ abortSignal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
  } catch (e) {
    if (refusedByNode(e)) return { kind: "refused", why: String((e as Error).message ?? "refused").slice(0, 160) };
    unsure = true;
  }
  for (let i = 0; i < (opts.polls ?? 15); i++) {
    await new Promise((r) => setTimeout(r, opts.waitMs ?? 2000));
    try {
      const { value } = await rpc.getSignatureStatuses([signature as Parameters<Rpc["getSignatureStatuses"]>[0][number]]).send({ abortSignal: AbortSignal.timeout(STATUS_TIMEOUT_MS) });
      const s = value[0];
      if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) return { kind: "landed", ok: !s.err };
    } catch {
      /* a status read failed or timed out: the transaction may still land; keep watching */
    }
  }
  return { kind: unsure ? "unknown" : "sent" };
}
