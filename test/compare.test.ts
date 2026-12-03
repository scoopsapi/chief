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
  type Address,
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
  it("lets the wallet re-estimate the compute limit and priority fee (regression: Dec 3, a cleanup refused for that)", async () => {
    const { getSetComputeUnitPriceInstruction } = await import("@solana-program/compute-budget");
    const walletTuned = [getSetComputeUnitLimitInstruction({ units: 34_567 }), getSetComputeUnitPriceInstruction({ microLamports: 12_345 }), base[1]];
    expect(matchesBuilt(wire(base), wire(walletTuned))).toBeNull();
    expect(matchesBuilt(wire(base), wire([base[1]]))).toBeNull(); // compute budget dropped: checkTransaction refuses that on its own
    expect(matchesBuilt(wire(base), wire([...walletTuned.slice(0, 2), memoInstruction("something else")]))).toMatch(/differs/); // everything else stays exact
  });
  it("refuses an extra instruction, a changed instruction, a dropped one and a different blockhash", () => {
    const steal = getTransferSolInstruction({ source: createNoopSigner(owner), destination: address("11111111111111111111111111111112"), amount: 1n });
    expect(matchesBuilt(wire(base), wire([...base, steal]))).toMatch(/different instructions/);
    expect(matchesBuilt(wire(base), wire([base[0], memoInstruction("something else")]))).toMatch(/differs/);
    expect(matchesBuilt(wire(base), wire([base[0]]))).toMatch(/different instructions/);
    expect(matchesBuilt(wire(base), wire(base, "4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM"))).toMatch(/blockhash/);
  });
});

describe("lookup tables in the signed-vs-built comparison", () => {
  it("resolves table entries to addresses, and refuses a different table or an unknown one", async () => {
    const { compressTransactionMessageUsingAddressLookupTables } = await import("@solana/kit");
    const TABLE = address("4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM");
    const OTHER = address("11111111111111111111111111111112");
    const target = address("So11111111111111111111111111111111111111112");
    const ix: Instruction = { programAddress: address("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"), accounts: [{ address: target, role: 0 }], data: new Uint8Array([1]) };
    const build = (tables: Record<string, Address[]>) =>
      getBase64EncodedWireTransaction(
        compileTransaction(
          compressTransactionMessageUsingAddressLookupTables(
            pipe(
              createTransactionMessage({ version: 0 }),
              (m) => setTransactionMessageFeePayer(owner, m),
              (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash("EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N"), lastValidBlockHeight: 1n }, m),
              (m) => appendTransactionMessageInstructions([ix], m),
            ),
            tables,
          ),
        ),
      );
    const t1 = build({ [TABLE]: [target] });
    expect(matchesBuilt(t1, t1, { [TABLE]: [target] })).toBeNull();
    const t2 = build({ [OTHER]: [target] });
    expect(matchesBuilt(t1, t2, { [TABLE]: [target], [OTHER]: [target] })).toMatch(/different lookup tables/);
    expect(matchesBuilt(t1, t1, {})).toMatch(/lookup table we did not build with/);
  });
});
