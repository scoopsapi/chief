// "Set your plan" on the Surfpool copy of mainnet: a plan account whose buy permission allows only its tokens, traded
// by the plan's own trading key, paid for by the gas the owner sent it at setup. Every refusal here is the chain's
// (sent without the node's own check first); each checks which rule refused.
import { beforeAll, describe, expect, inject, it } from "vitest";
import { address, generateKeyPairSigner, type Address, type Instruction, type KeyPairSigner } from "@solana/kit";
import { parseBuild, toKitInstruction } from "../../src/core/jupiter";
import type { FollowAccount } from "../../src/core/follow/contract";
import { ataOf, createAtaIx, guardHookAccounts, guardScratchPda, policyExecIx, SquadsFollowChain, USDC } from "../../src/core/squads";
import { jupBuild, newKey, rpc, sendIxs, setToken, signAndSend, tokenAmount, writeProgram, type Outcome } from "./support/fork";

const JUP = address("JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN");
const BONK = address("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263");
const usdc = (x: number) => BigInt(Math.round(x * 1e6));
const GAS = 20_000_000n;

let owner: KeyPairSigner;
let trader: KeyPairSigner;
let guardId: Address;
let chain: SquadsFollowChain;
let account: FollowAccount;
const sizes: Record<string, number> = {};
const seen: { what: string; error: string | null }[] = [];

const memo = (n: number) => `chief-plan:v1 rule=${n} t=abcdef12`;
/** Errors that are a rule speaking (Squads, the guard, the chain's own account checks): never retried. Anything else on
 * a swap that should pass is the copy's pool state (a stale tick array, slippage on a moved pool): a fresh route, without
 * the pools that failed, up to three tries. */
const RULE = /ProgramInteraction|AccountNotInitialized|custom program error: 0x(6|9|a|b|d)$/;
async function swap(side: "buy" | "sell", mint: Address, amount: bigint, label: string): Promise<Outcome> {
  const exclude: string[] = [];
  let out: Outcome | null = null;
  for (let i = 0; i < 3; i++) {
    const r = parseBuild(await jupBuild(side === "buy" ? { inputMint: USDC, outputMint: mint, amount, taker: account.vault, exclude } : { inputMint: mint, outputMint: USDC, amount, taker: account.vault, exclude }));
    const { transaction } = await chain.policySwap({ account, side, swap: r, memo: memo(side === "buy" ? 1 : 2), computeUnits: 1_400_000, microLamports: 1 });
    out = await signAndSend(transaction, [trader]);
    sizes[label] = out.size;
    seen.push({ what: label, error: out.error });
    if (!out.error || RULE.test(out.error)) return out;
    exclude.push(...r.routeLabels);
  }
  return out!;
}
const buy = (mint: Address, amount: bigint, label: string) => swap("buy", mint, amount, label);
const sell = (mint: Address, amount: bigint, label: string) => swap("sell", mint, amount, label);
/** A buy built by hand straight through the buy permission at `policy` (what our own code would refuse to build). */
async function buyThrough(policy: string, mint: Address, label: string): Promise<Outcome> {
  const r = parseBuild(await jupBuild({ inputMint: USDC, outputMint: mint, amount: usdc(0.5), taker: account.vault }));
  const [scratch, bump] = await guardScratchPda(guardId, address(account.vault));
  const g = { program: guardId, scratch, bump, stopFlag: address(account.stopFlag) };
  const call = policyExecIx({ policy: address(policy), signers: [trader.address], inner: [toKitInstruction(r.swapInstruction)], constraintIndexes: [0], hookAccounts: [...guardHookAccounts(g), ...guardHookAccounts(g)] });
  const pre: Instruction[] = [createAtaIx({ payer: trader.address, owner: address(account.vault), mint, ata: await ataOf(address(account.vault), mint) })];
  const out = await sendIxs(trader, [...pre, call], { tables: r.lookupTables });
  seen.push({ what: label, error: out.error });
  return out;
}
const lamports = async (a: string) => (await rpc().getBalance(address(a)).send()).value;

beforeAll(async () => {
  guardId = (await generateKeyPairSigner()).address;
  await writeProgram(guardId, inject("guardSoPath"));
  owner = await newKey(10n);
  trader = await generateKeyPairSigner(); // a new key with no SOL: the plan's setup pays its gas
  await setToken(owner.address, USDC, usdc(50));
  chain = new SquadsFollowChain({ rpc: rpc(), guardProgram: guardId });
});

describe("a plan's setup", () => {
  it("lands in four owner-signed steps; the trading key receives its gas in step 1", async () => {
    expect(await lamports(trader.address)).toBe(0n);
    const params = { owner: owner.address, chiefKey: trader.address, depositUsdcRaw: usdc(20), usdcDailyCapUsd: 10, perSwapMaxUsd: 5, feature: "plan" as const, buyMints: [JUP], gasLamports: GAS };
    let a: FollowAccount | null = null;
    for (let step = 1; step <= 4; step++) {
      const s = await chain.setupStep({ ...params, step, account: a });
      a = s.account;
      const out = await signAndSend(s.transaction, [owner]);
      sizes[`setup ${step}`] = out.size;
      expect(out.error, `step ${step}`).toBe(null);
      if (step === 1) expect(await lamports(trader.address)).toBe(GAS);
      expect((await chain.setupProgress(a)).done.slice(0, step)).toEqual(Array(step).fill(true));
    }
    account = a!;
    expect(account.feature).toBe("plan");
    expect(account.buyMints).toEqual([JUP]);
    const read = await chain.read(account);
    expect(read.problems).toEqual([]);
    expect(read.balancesRaw[USDC]).toBe(String(usdc(20)));
  });
  it("read() flags a buy permission whose tokens are not the account's list", async () => {
    const read = await chain.read({ ...account, buyMints: [BONK] });
    expect(read.ok).toBe(false);
    expect(read.problems).toEqual(["buy permission: rules or hooks differ from what was granted"]);
  });
});

describe("a plan buys only its tokens", () => {
  it("a buy of a listed token (JUP) passes, paid by the trading key's gas", async () => {
    const before = await lamports(trader.address);
    const r = await buy(JUP, usdc(1), "plan buy (listed)");
    expect(r.error).toBe(null);
    expect((await tokenAmount(await ataOf(address(account.vault), JUP)))! > 0n).toBe(true);
    expect(await lamports(trader.address)).toBeLessThan(before);
  });
  it("a buy of a token not on the list (BONK) is refused before signing, and ON CHAIN by Squads", async () => {
    const r = parseBuild(await jupBuild({ inputMint: USDC, outputMint: BONK, amount: usdc(0.5), taker: account.vault }));
    await expect(chain.policySwap({ account, side: "buy", swap: r, memo: memo(3), computeUnits: 1_400_000, microLamports: 1 })).rejects.toThrow(/the plan does not buy this token/);
    const onChain = await buyThrough(account.buyPolicy, BONK, "unlisted buy, by hand");
    expect(onChain.status).toBe("failed");
    expect(onChain.error).toBe("ProgramInteractionAccountConstraintViolated");
    expect(await tokenAmount(await ataOf(address(account.vault), BONK))).toBe(null); // the whole transaction failed: not even its token account was made
  });
  it("a sell of a held token passes", async () => {
    const held = (await tokenAmount(await ataOf(address(account.vault), JUP)))!;
    const before = (await tokenAmount(await ataOf(address(account.vault), USDC)))!;
    const r = await sell(JUP, held / 2n, "plan sell");
    expect(r.error).toBe(null);
    expect((await tokenAmount(await ataOf(address(account.vault), USDC)))! > before).toBe(true);
  });
});

describe("the owner changes the plan's tokens", () => {
  it("to [BONK]: one transaction; the new list buys, the old list no longer does", async () => {
    const old = account.buyPolicy;
    const t = await chain.ownerAction({ account, kind: "tokens", buyMints: [BONK] });
    expect(t.more).toBeUndefined();
    expect(t.account!.buyMints).toEqual([BONK]);
    expect(t.account!.buyPolicy).not.toBe(old);
    const out = await signAndSend(t.transaction, [owner]);
    sizes["tokens (1, one transaction)"] = out.size;
    expect(out.error).toBe(null);
    expect((await rpc().getAccountInfo(address(old)).send()).value).toBe(null); // the old permission is gone
    account = t.account!;
    expect((await chain.read(account)).problems).toEqual([]);
    // the same BONK route that was refused above now buys
    expect((await buy(BONK, usdc(0.5), "plan buy (new list)")).error).toBe(null);
    // JUP is no longer on the list: refused by the new permission on chain, and the old permission no longer exists
    expect((await buyThrough(account.buyPolicy, JUP, "old token through the new permission")).error).toBe("ProgramInteractionAccountConstraintViolated");
    expect((await buyThrough(old, JUP, "through the removed permission")).error).toBe("AccountNotInitialized");
  });
  it("to a 7-token list: two transactions (the removal, then the new permission), and both land", async () => {
    const extra = await Promise.all(Array.from({ length: 5 }, async () => (await generateKeyPairSigner()).address));
    const list = [JUP, BONK, ...extra];
    const first = await chain.ownerAction({ account, kind: "tokens", buyMints: list });
    expect(first.more).toBe(true);
    const a = await signAndSend(first.transaction, [owner]);
    sizes["tokens (7): removal"] = a.size;
    expect(a.error).toBe(null);
    const second = await chain.ownerAction({ account, kind: "tokens", buyMints: list });
    expect(second.more).toBeUndefined();
    const b = await signAndSend(second.transaction, [owner]);
    sizes["tokens (7): new permission"] = b.size;
    expect(b.error).toBe(null);
    account = second.account!;
    expect(account.buyMints).toEqual(list);
    expect((await chain.read(account)).problems).toEqual([]);
    expect((await buy(JUP, usdc(0.5), "plan buy (7-token list)")).error).toBe(null);
  });
});

describe("the plan's money controls", () => {
  it("gas: the owner tops up the trading key", async () => {
    const before = await lamports(trader.address);
    const t = await chain.ownerAction({ account, kind: "gas", amountRaw: 5_000_000n });
    const out = await signAndSend(t.transaction, [owner]);
    sizes["gas"] = out.size;
    expect(out.error).toBe(null);
    expect(await lamports(trader.address)).toBe(before + 5_000_000n);
  });
  it("the stop flag freezes the plan: buys and sells refused by the guard; lowered, it trades again", async () => {
    expect((await signAndSend((await chain.ownerAction({ account, kind: "stop" })).transaction, [owner])).error).toBe(null);
    expect((await chain.read(account)).stopped).toBe(true);
    const held = (await tokenAmount(await ataOf(address(account.vault), BONK)))!;
    expect((await buy(JUP, usdc(0.5), "plan buy while stopped")).error).toBe(`${guardId}: custom program error: 0xd`);
    expect((await sell(BONK, held, "plan sell while stopped")).error).toBe(`${guardId}: custom program error: 0xd`);
    expect((await signAndSend((await chain.ownerAction({ account, kind: "resume" })).transaction, [owner])).error).toBe(null);
    expect((await sell(BONK, held, "plan sell after resume")).error).toBe(null);
  });
  it("gas and tokens are refused for a Breakout account", async () => {
    const breakout: FollowAccount = { ...account, feature: undefined, buyMints: undefined };
    await expect(chain.ownerAction({ account: breakout, kind: "gas", amountRaw: 1n })).rejects.toThrow(/plan/);
    await expect(chain.ownerAction({ account: breakout, kind: "tokens", buyMints: [JUP] })).rejects.toThrow(/plan/);
  });
  it("reports the measured sizes", () => {
    console.log(`PLAN ${JSON.stringify({ sizes, seen })}`);
    for (const v of Object.values(sizes)) expect(v).toBeLessThanOrEqual(1232);
  });
});
