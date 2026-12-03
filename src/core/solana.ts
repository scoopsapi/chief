// Building and checking transactions the user signs in their own wallet. The server never holds a key.
import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createSolanaRpc,
  createTransactionMessage,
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
  return {
    feePayer: keys[0],
    programs,
    signerCount: msg.header.numSignerAccounts,
    signed: signers.every(([, sig]) => sig !== null),
    wire: getBase64Decoder().decode(bytes) as Base64EncodedWireTransaction,
  };
}

export const asAddress = (s: string) => address(s);
