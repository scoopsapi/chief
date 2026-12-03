import { describe, expect, it } from "vitest";
import {
  address,
  appendTransactionMessageInstructions,
  blockhash,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import { getSetComputeUnitLimitInstruction, getSetComputeUnitPriceInstruction } from "@solana-program/compute-budget";
import { COMPUTE_BUDGET_PROGRAM, inspectSigned, MEMO_PROGRAM, memoInstruction } from "../src/core/solana";

const payer = address("AJxWoTnqez1BwBgxPPN315qnfq8Fhi16NfUn6BqiBuQy");

function buildMemo() {
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(payer, m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        { blockhash: blockhash("EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N"), lastValidBlockHeight: 1n },
        m,
      ),
    (m) =>
      appendTransactionMessageInstructions(
        [getSetComputeUnitLimitInstruction({ units: 20_000 }), getSetComputeUnitPriceInstruction({ microLamports: 1 }), memoInstruction("test")],
        m,
      ),
  );
  return getBase64EncodedWireTransaction(compileTransaction(msg));
}

describe("the memo spike transaction", () => {
  it("calls only the programs the send route allows (regression: a hand-typed memo address refused our own transaction)", () => {
    const tx = inspectSigned(buildMemo());
    const allowed = new Set([MEMO_PROGRAM, COMPUTE_BUDGET_PROGRAM]);
    expect(tx.programs.every((p) => allowed.has(p))).toBe(true);
    expect(tx.feePayer).toBe(payer);
    expect(tx.signerCount).toBe(1);
    expect(tx.signed).toBe(false); // nobody has signed it yet
  });
});

describe("the send policy's program list", () => {
  it("accepts Phantom's Lighthouse guard but nothing else unknown", async () => {
    const { WALLET_GUARD_PROGRAMS } = await import("../src/core/solana");
    const allowed = new Set([MEMO_PROGRAM, COMPUTE_BUDGET_PROGRAM, ...WALLET_GUARD_PROGRAMS]);
    expect(allowed.has("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95")).toBe(true);
    expect(allowed.has("11111111111111111111111111111111")).toBe(false); // System program: transfers stay refused
    expect(allowed.has("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")).toBe(false);
  });
});
