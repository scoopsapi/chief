// "Set your plan" on chain, unit level: the plan's buy permission (the Breakout one plus the token list on the route's
// destination mint), the plan's setup (the trading key's gas in step 1, the size limit checked before step 1), the
// token list's checks, and reading Squads' policy number. The Breakout side is pinned byte for byte by
// squads.breakout-golden.test.ts.
import { describe, expect, it } from "vitest";
import { address, generateKeyPairSigner, getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder, type Address } from "@solana/kit";
import { PLAN_MAX_BUY_MINTS } from "../src/core/follow/contract";
import {
  buyConstraint,
  buyPolicy,
  checkBuyMints,
  DISC,
  hexOf,
  MIN_GAS_LAMPORTS,
  programConfigPda,
  settingsPolicySeed,
  SQUADS_PROGRAM,
  SquadsFollowChain,
  SYSTEM_PROGRAM,
  transferSolIx,
  USDC,
  Writer,
} from "../src/core/squads";

const VAULT = address("F8hdWz65btXZXDYJQLdAa996omqSBx3rkVr6rsb3cMuN");
const VAULT_USDC = address("FPKDWVEfCX9tHM8au3yAvvJmob2BeVV6ENVi7bHHDxHT");
const OWNER = address("6U91aKa8pmMxkJwBCfPTmUEfZi6dHe7DcFq2ALvB2tbB");
const TRADER = address("C2aS3r6sPSVmXrLHTNdjDEpm5XjF1hKgvw2YXhk47mHR");
const JUP = address("JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN");
const BONK = address("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263");
const GUARD = { program: address("35To1ASpyPs2baVuXvjAcrGCXvkjjAqY6fp9KzhKzSXZ"), scratch: VAULT, bump: 254, stopFlag: VAULT_USDC };
const mints = async (n: number) => Promise.all(Array.from({ length: n }, async () => (await generateKeyPairSigner()).address));

async function standInChain() {
  const config = new Writer().bytes(DISC.programConfig).u128(41_000n).pubkey(SYSTEM_PROGRAM).u64(0n).pubkey(address("59v2cSbCsnyaWymLnsq6TWzE6cEN5KJYNTBNrcP4smRH")).done();
  const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
  const cfg = await programConfigPda();
  const rpc = {
    getAccountInfo: (a: string) => ({ send: async () => ({ value: a === cfg ? { data: [b64(config), "base64"], owner: SQUADS_PROGRAM } : null }) }),
    getMinimumBalanceForRentExemption: () => ({ send: async () => 1_461_600n }),
    getSlot: () => ({ send: async () => 400_000_000n }),
    getLatestBlockhash: () => ({ send: async () => ({ value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1n } }) }),
  };
  return new SquadsFollowChain({ rpc: rpc as never, guardProgram: GUARD.program });
}
const plan = (buyMints: Address[], extra: object = {}) => ({ owner: OWNER, chiefKey: TRADER, depositUsdcRaw: 20_000_000n, usdcDailyCapUsd: 10, perSwapMaxUsd: 5, feature: "plan" as const, buyMints, gasLamports: 20_000_000n, ...extra });

describe("the plan's buy permission", () => {
  it("is the Breakout buy permission plus the token list on the route's destination mint (account 7)", () => {
    const breakout = buyConstraint({ vault: VAULT, vaultUsdc: VAULT_USDC });
    const p = buyConstraint({ vault: VAULT, vaultUsdc: VAULT_USDC, buyMints: [JUP, BONK] });
    expect(p.accounts.slice(0, breakout.accounts.length)).toEqual(breakout.accounts);
    expect(p.accounts.slice(breakout.accounts.length)).toEqual([{ index: 7, keys: [JUP, BONK] }]);
    expect(p.data).toEqual(breakout.data);
    const policy = buyPolicy({ vault: VAULT, vaultUsdc: VAULT_USDC, guard: GUARD, perSwapMaxRaw: 5n, dailyCapRaw: 10n, buyMints: [JUP] });
    const same = buyPolicy({ vault: VAULT, vaultUsdc: VAULT_USDC, guard: GUARD, perSwapMaxRaw: 5n, dailyCapRaw: 10n });
    expect(policy.spendingLimits).toEqual(same.spendingLimits);
    expect(policy.preHook).toEqual(same.preHook);
    expect(() => buyPolicy({ vault: VAULT, vaultUsdc: VAULT_USDC, guard: GUARD, perSwapMaxRaw: 5n, dailyCapRaw: 10n, buyMints: [] })).toThrow(/at least one token/);
  });
  it("token lists: 1 to 7 distinct tokens (PLAN_MAX_BUY_MINTS), never USDC", async () => {
    const seven = await mints(7);
    const eight = await mints(8);
    expect(PLAN_MAX_BUY_MINTS).toBe(7);
    expect(checkBuyMints([JUP])).toEqual([JUP]);
    expect(checkBuyMints(seven)).toEqual(seven);
    expect(() => checkBuyMints([])).toThrow(/1 to 7/);
    expect(() => checkBuyMints(undefined)).toThrow(/1 to 7/);
    expect(() => checkBuyMints(eight)).toThrow(/1 to 7/);
    expect(() => checkBuyMints([JUP, JUP])).toThrow(/repeat/);
    expect(() => checkBuyMints([USDC])).toThrow(/USDC/);
    expect(() => checkBuyMints(["not an address"])).toThrow();
  });
});

describe("a plan's setup", () => {
  it("sends the trading key its gas in step 1, with the account, and returns a plan account with its tokens", async () => {
    const chain = await standInChain();
    const { account, transactions } = await chain.setup(plan([JUP, BONK]));
    expect(account.feature).toBe("plan");
    expect(account.buyMints).toEqual([JUP, BONK]);
    expect(account.chiefKey).toBe(TRADER);
    expect(transactions).toHaveLength(4);
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(transactions[0]));
    const m = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    if (m.version !== 0) throw new Error("not version 0");
    const keys = m.staticAccounts;
    const gas = m.instructions.find((ix) => keys[ix.programAddressIndex] === SYSTEM_PROGRAM && hexOf(ix.data!) === hexOf(transferSolIx({ from: OWNER, to: TRADER, lamports: 20_000_000n }).data!));
    expect(gas, "the gas transfer is in step 1").toBeTruthy();
    expect(gas!.accountIndices!.map((i) => keys[i])).toEqual([OWNER, TRADER]);
    for (const t of transactions) expect(getBase64Encoder().encode(t).length).toBeLessThanOrEqual(1232);
  });
  it("fits 7 tokens; refuses 8 by the list check before anything is built (8 would not fit the buy permission's step)", async () => {
    const chain = await standInChain();
    const six = await chain.setup(plan(await mints(6)));
    const seven = await chain.setup(plan(await mints(7)));
    const size = (t: string) => getBase64Encoder().encode(t).length;
    expect(size(seven.transactions[1])).toBe(1216);
    // each token adds 32 bytes to the buy permission's step, so 8 would be 1,248: over the 1,232-byte limit
    expect(size(seven.transactions[1]) - size(six.transactions[1])).toBe(32);
    expect(size(seven.transactions[1]) + 32).toBeGreaterThan(1232);
    await expect(chain.setup(plan(await mints(8)))).rejects.toThrow(/1 to 7 tokens/);
    await expect(chain.setupStep({ ...plan(await mints(8)), step: 1, account: null })).rejects.toThrow(/1 to 7 tokens/);
  });
  it("refuses a plan without enough gas, and token lists or gas on a Breakout setup", async () => {
    const chain = await standInChain();
    await expect(chain.setup(plan([JUP], { gasLamports: MIN_GAS_LAMPORTS - 1n }))).rejects.toThrow(/lamports/);
    await expect(chain.setup(plan([JUP], { gasLamports: undefined }))).rejects.toThrow(/lamports/);
    const breakout = { owner: OWNER, chiefKey: TRADER, depositUsdcRaw: 1n, usdcDailyCapUsd: 10, perSwapMaxUsd: 5 };
    await expect(chain.setup({ ...breakout, buyMints: [JUP] })).rejects.toThrow(/plans only/);
    await expect(chain.setup({ ...breakout, gasLamports: 1n })).rejects.toThrow(/plans only/);
  });
});

describe("Squads' policy number", () => {
  const settings = (seed: bigint | null) =>
    new Writer()
      .bytes(DISC.settings)
      .u128(7n)
      .pubkey(SYSTEM_PROGRAM)
      .u16(1)
      .u32(0)
      .u64(0n)
      .u64(0n)
      .opt(SYSTEM_PROGRAM, (w, a) => w.pubkey(a))
      .u64(0n)
      .u8(255)
      .vec([OWNER], (w, k) => w.pubkey(k).u8(7))
      .u8(0)
      .opt(seed, (w, v) => w.u64(v))
      .u8(0)
      .done();
  it("reads the settings' last policy number (0 before any)", () => {
    expect(settingsPolicySeed(settings(2n))).toBe(2n);
    expect(settingsPolicySeed(settings(null))).toBe(0n);
    expect(() => settingsPolicySeed(Uint8Array.of(1, 2, 3))).toThrow();
  });
});
