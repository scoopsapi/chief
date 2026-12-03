import { describe, expect, it } from "vitest";
import {
  address,
  appendTransactionMessageInstructions,
  blockhash,
  compileTransaction,
  createNoopSigner,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Instruction,
} from "@solana/kit";
import { getSetComputeUnitLimitInstruction } from "@solana-program/compute-budget";
import { getTransferSolInstruction } from "@solana-program/system";
import { matchesBuilt } from "../src/core/compare";
import { memoInstruction } from "../src/core/solana";

const owner = address("AJxWoTnqez1BwBgxPPN315qnfq8Fhi16NfUn6BqiBuQy");
const LIGHTHOUSE = address("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95");

function wire(ixs: Instruction[], hash = "EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N") {
  return getBase64EncodedWireTransaction(
    compileTransaction(
      pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayer(owner, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash(hash), lastValidBlockHeight: 1n }, m),
        (m) => appendTransactionMessageInstructions(ixs, m),
      ),
    ),
  );
}

const base = [getSetComputeUnitLimitInstruction({ units: 20_000 }), memoInstruction("chief:v1 run=x h=0123456789abcdef")];
const guard: Instruction = { programAddress: LIGHTHOUSE, accounts: [], data: new Uint8Array([9, 1, 2]) };

describe("signed transaction must match the one we built", () => {
  it("accepts the same transaction, and the same one with a wallet guard added", () => {
    expect(matchesBuilt(wire(base), wire(base))).toBeNull();
    expect(matchesBuilt(wire(base), wire([...base, guard]))).toBeNull();
  });
  it("refuses an extra instruction, a changed instruction, a dropped one and a different blockhash", () => {
    const steal = getTransferSolInstruction({ source: createNoopSigner(owner), destination: address("11111111111111111111111111111112"), amount: 1n });
    expect(matchesBuilt(wire(base), wire([...base, steal]))).toMatch(/different instructions/);
    expect(matchesBuilt(wire(base), wire([base[0], memoInstruction("something else")]))).toMatch(/differs/);
    expect(matchesBuilt(wire(base), wire([base[0]]))).toMatch(/different instructions/);
    expect(matchesBuilt(wire(base), wire(base, "4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM"))).toMatch(/blockhash/);
  });
});
