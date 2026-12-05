// Add money on the real on-chain part (SquadsFollowChain.ownerAction "deposit"), with a stand-in RPC: the transfer goes
// only to the vault's own USDC account, derived from the stored account (never from anything in the request), from the
// owner's own USDC account, signed by the owner alone; and a signed copy with any other destination is refused by
// matchesBuilt (the destination is one of the accounts it compares).
import { describe, expect, it } from "vitest";
import { address, appendTransactionMessageInstructions, compileTransaction, createTransactionMessage, getBase58Decoder, getBase64EncodedWireTransaction, getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder, pipe, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, type Blockhash, type Rpc, type SolanaRpcApi } from "@solana/kit";
import { getSetComputeUnitLimitInstruction, getSetComputeUnitPriceInstruction } from "@solana-program/compute-budget";
import type { FollowAccount } from "../src/core/follow/contract";
import { matchesBuilt } from "../src/core/compare";
import { ataOf, SquadsFollowChain, TOKEN_PROGRAM, transferCheckedIx, USDC, vaultPda } from "../src/core/squads";

const b58 = (fill: number) => getBase58Decoder().decode(new Uint8Array(32).fill(fill));
const OWNER = b58(11);
const BLOCKHASH = b58(42);

/** A token account's data with `amount` at offset 64 (all the deposit builder reads). */
const tokenData = (amount: bigint) => {
  const d = new Uint8Array(165);
  new DataView(d.buffer).setBigUint64(64, amount, true);
  return btoa(String.fromCharCode(...d));
};
/** The stand-in RPC: every token account holds `held`; one blockhash. Records each address read. */
function fakeRpc(held: bigint, read: string[]) {
  const send = <T>(v: T) => ({ send: async () => v });
  return {
    getAccountInfo: (a: string) => (read.push(a), send({ value: { data: [tokenData(held), "base64"], owner: TOKEN_PROGRAM, lamports: 2_039_280n, executable: false } })),
    getLatestBlockhash: () => send({ value: { blockhash: BLOCKHASH, lastValidBlockHeight: 100n } }),
  } as unknown as Rpc<SolanaRpcApi>;
}
const account = (settingsFill: number): FollowAccount => ({
  owner: OWNER,
  settings: b58(settingsFill),
  vault: b58(99), // stored, but the builder derives the vault from `settings` (as it does for every owner action)
  chiefKey: b58(13),
  buyPolicy: b58(14),
  sellPolicy: b58(15),
  guardProgram: b58(16),
  stopFlag: b58(17),
  lookupTable: b58(18),
  usdcDailyCapUsd: 15,
  perSwapMaxUsd: 5,
  createdAt: new Date().toISOString(),
  createdSignatures: [],
});
const ixsOf = (wire: string) => {
  const m = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(getBase64Encoder().encode(wire)).messageBytes) as unknown as { staticAccounts: string[]; instructions: { programAddressIndex: number; accountIndices?: number[] }[] };
  return { payer: m.staticAccounts[0], ixs: m.instructions.map((ix) => ({ program: m.staticAccounts[ix.programAddressIndex], accounts: (ix.accountIndices ?? []).map((i) => m.staticAccounts[i]) })) };
};
/** The same deposit, built by hand with a chosen destination (same blockhash, payer and compute budget). */
function handBuilt(destination: string, source: string, amount: bigint) {
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(address(OWNER), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: BLOCKHASH as Blockhash, lastValidBlockHeight: 100n }, m),
    (m) =>
      appendTransactionMessageInstructions(
        [getSetComputeUnitLimitInstruction({ units: 80_000 }), getSetComputeUnitPriceInstruction({ microLamports: 10_000 }), transferCheckedIx({ source: address(source), mint: USDC, destination: address(destination), authority: address(OWNER), amount, decimals: 6 })],
        m,
      ),
  );
  return getBase64EncodedWireTransaction(compileTransaction(msg));
}

describe("Add money on chain (deposit)", () => {
  it("one transfer of USDC from the owner's own account into the vault's own USDC account, signed by the owner alone", async () => {
    const read: string[] = [];
    const chain = new SquadsFollowChain({ rpc: fakeRpc(100_000_000n, read), guardProgram: b58(16) });
    const a = account(21);
    // Whatever the request names (another mint), a deposit is USDC into the stored account's own vault.
    const built = await chain.ownerAction({ account: a, kind: "deposit", amountRaw: 25_000_000n, mint: b58(77) });
    const vaultUsdc = await ataOf(await vaultPda(address(a.settings)), USDC);
    const ownerUsdc = await ataOf(address(OWNER), USDC);
    const { payer, ixs } = ixsOf(built.transaction);
    expect(payer).toBe(OWNER);
    const body = ixs.filter((ix) => ix.program !== "ComputeBudget111111111111111111111111111111");
    expect(body).toHaveLength(1);
    expect(body[0]).toEqual({ program: TOKEN_PROGRAM, accounts: [ownerUsdc, USDC, vaultUsdc, OWNER] });
    // A different stored account: a different destination, always that account's own vault.
    const other = await chain.ownerAction({ account: account(22), kind: "deposit", amountRaw: 25_000_000n });
    expect(ixsOf(other.transaction).ixs.find((ix) => ix.program === TOKEN_PROGRAM)!.accounts[2]).toBe(await ataOf(await vaultPda(address(account(22).settings)), USDC));
    expect(read).toContain(ownerUsdc); // the owner's balance was checked
  });

  it("more than the wallet holds, or nothing, is refused before anything is built", async () => {
    const chain = new SquadsFollowChain({ rpc: fakeRpc(5_000_000n, []), guardProgram: b58(16) });
    await expect(chain.ownerAction({ account: account(21), kind: "deposit", amountRaw: 6_000_000n })).rejects.toThrow("your wallet doesn't hold that much USDC");
    await expect(chain.ownerAction({ account: account(21), kind: "deposit", amountRaw: 0n })).rejects.toThrow("say how much USDC to add");
  });

  it("matchesBuilt refuses a signed copy that sends the deposit anywhere else, and passes the same transaction", async () => {
    const chain = new SquadsFollowChain({ rpc: fakeRpc(100_000_000n, []), guardProgram: b58(16) });
    const a = account(21);
    const built = (await chain.ownerAction({ account: a, kind: "deposit", amountRaw: 25_000_000n })).transaction;
    const vaultUsdc = await ataOf(await vaultPda(address(a.settings)), USDC);
    const ownerUsdc = await ataOf(address(OWNER), USDC);
    expect(matchesBuilt(built, handBuilt(vaultUsdc, ownerUsdc, 25_000_000n))).toBeNull(); // the same, rebuilt: passes
    const thief = await ataOf(address(b58(66)), USDC);
    expect(matchesBuilt(built, handBuilt(thief, ownerUsdc, 25_000_000n))).toBe("instruction 1 differs from the one we built");
    expect(matchesBuilt(built, handBuilt(vaultUsdc, ownerUsdc, 26_000_000n))).toBe("instruction 1 differs from the one we built");
  });
});
