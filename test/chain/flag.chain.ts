// The Dec 5 additions (L4, L5) on the Surfpool copy of mainnet. L4: the stop flag is a token account in the owner's own wallet, so
// a wallet's "close empty accounts" tool can close it and a "burn spam" tool can burn a raised flag. L5: anyone can send
// SOL to the addresses a setup will create (the guard's scratch account, the stop flag's mint) before it does.
import { beforeAll, describe, expect, inject, it } from "vitest";
import { address, generateKeyPairSigner, type Address, type KeyPairSigner } from "@solana/kit";
import { getBurnCheckedInstruction, getCloseAccountInstruction } from "@solana-program/token";
import { parseBuild } from "../../src/core/jupiter";
import type { FollowAccount, SetupParams } from "../../src/core/follow/contract";
import { ataOf, createSmartAccountIx, FLAG_MISSING, guardScratchPda, programConfigPda, Reader, settingsPda, SCRATCH_BLOCKED, SquadsFollowChain, stopFlagMint, stopFlagSeed, transferSolIx, USDC, vaultPda } from "../../src/core/squads";
import { jupBuild, newKey, rpc, sendIxs, setToken, signAndSend, writeProgram, type Outcome } from "./support/fork";

const JUP = address("JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN");
const usdc = (x: number) => BigInt(Math.round(x * 1e6));
let guardId: Address;
let chain: SquadsFollowChain;
const findings: Record<string, unknown> = {};

type Acct = { owner: KeyPairSigner; trader: KeyPairSigner; account: FollowAccount };
async function setUp(feature: "breakout" | "plan"): Promise<Acct> {
  const owner = await newKey(10n);
  const trader = await newKey(1n);
  await setToken(owner.address, USDC, usdc(20));
  const params: SetupParams = { owner: owner.address, chiefKey: trader.address, depositUsdcRaw: usdc(10), usdcDailyCapUsd: 5, perSwapMaxUsd: 3, ...(feature === "plan" ? { feature, buyMints: [JUP], gasLamports: 20_000_000n } : {}) };
  const { account, transactions } = await chain.setup(params);
  for (const t of transactions) expect((await signAndSend(t, [owner])).error).toBe(null);
  return { owner, trader, account };
}
/** Errors that are a rule (Squads, the guard): never retried. Anything else is the copy's pool state (a stale tick
 * array, slippage on a moved pool): a fresh route without those pools, up to three tries. */
const RULE = /ProgramInteraction|AccountNotInitialized|custom program error: 0x(6|9|a|b|d)$/;
async function swap(x: Acct, side: "buy" | "sell", label: string): Promise<Outcome> {
  if (side === "sell") await setToken(x.account.vault, JUP, 1_000_000n);
  const exclude: string[] = [];
  let out: Outcome | null = null;
  for (let i = 0; i < 3; i++) {
    const r = parseBuild(await jupBuild(side === "buy" ? { inputMint: USDC, outputMint: JUP, amount: usdc(0.5), taker: x.account.vault, exclude } : { inputMint: JUP, outputMint: USDC, amount: 500_000n, taker: x.account.vault, exclude }));
    const { transaction } = await chain.policySwap({ account: x.account, side, swap: r, memo: `flag test ${label}`, computeUnits: 1_400_000, microLamports: 1 });
    out = await signAndSend(transaction, [x.trader]);
    if (!out.error || RULE.test(out.error)) return out;
    exclude.push(...r.routeLabels);
  }
  return out!;
}
const buy = (x: Acct, label: string) => swap(x, "buy", label);
const sell = (x: Acct) => swap(x, "sell", "sell");
const owned = async (x: Acct, kind: "stop" | "resume" | "flag") => signAndSend((await chain.ownerAction({ account: x.account, kind })).transaction, [x.owner]);
const mintOf = async (x: Acct) => stopFlagMint(address(x.account.owner), stopFlagSeed(address(x.account.vault)));
/** What a wallet's clean-up tool sends: close the empty token account, rent back to the owner. */
const closeFlag = async (x: Acct) => sendIxs(x.owner, [getCloseAccountInstruction({ account: address(x.account.stopFlag), destination: x.owner.address, owner: x.owner })]);
/** What a "burn spam" tool sends: burn the token the account holds. */
const burnFlag = async (x: Acct) => sendIxs(x.owner, [getBurnCheckedInstruction({ account: address(x.account.stopFlag), mint: await mintOf(x), authority: x.owner, amount: 1n, decimals: 0 })]);

beforeAll(async () => {
  guardId = (await generateKeyPairSigner()).address;
  await writeProgram(guardId, inject("guardSoPath"));
  chain = new SquadsFollowChain({ rpc: rpc(), guardProgram: guardId });
});

describe("L4: the stop flag closed by a wallet clean-up tool", () => {
  for (const feature of ["breakout", "plan"] as const)
    it(`${feature}: closed, every trade fails and read() says why; "flag" puts it back and trading works again`, async () => {
      const x = await setUp(feature);
      expect((await closeFlag(x)).error).toBe(null); // an empty token account: any owner tool may close it
      const read = await chain.read(x.account);
      expect(read.ok).toBe(false);
      expect(read.problems).toEqual([FLAG_MISSING]);
      expect(read.stopped).toBe(true); // not tradable, the safe side
      const b = await buy(x, "flag closed");
      const s = await sell(x);
      expect(b.error).toBe(`${guardId}: custom program error: 0x6`); // the guard: not a token account
      expect(s.error).toBe(`${guardId}: custom program error: 0x6`);
      await expect(chain.ownerAction({ account: x.account, kind: "resume" })).rejects.toThrow(/closed/);
      await expect(chain.ownerAction({ account: x.account, kind: "stop" })).rejects.toThrow(/closed/);
      const put = await owned(x, "flag");
      findings[`${feature}: flag put back, bytes`] = put.size;
      expect(put.error).toBe(null);
      await expect(chain.ownerAction({ account: x.account, kind: "flag" })).rejects.toThrow(/in place/);
      const again = await chain.read(x.account);
      expect(again.problems).toEqual([]);
      expect(again.stopped).toBe(false);
      expect((await buy(x, "flag back")).error).toBe(null);
      // and it still works as a flag: raised, the guard refuses; lowered, trades pass
      expect((await owned(x, "stop")).error).toBe(null);
      expect((await buy(x, "flag raised again")).error).toBe(`${guardId}: custom program error: 0xd`);
      expect((await owned(x, "resume")).error).toBe(null);
    });
});

describe("L4: a raised stop flag burned by a wallet tool", () => {
  it("the chain shows it lowered: read() says not stopped, with no problem (it can't tell this from a resume)", async () => {
    const x = await setUp("breakout");
    expect((await owned(x, "stop")).error).toBe(null);
    expect((await chain.read(x.account)).stopped).toBe(true);
    expect((await burnFlag(x)).error).toBe(null);
    const read = await chain.read(x.account);
    findings["burned flag: read()"] = { stopped: read.stopped, problems: read.problems };
    expect(read.stopped).toBe(false);
    expect(read.problems).toEqual([]);
    expect((await buy(x, "after burn")).error).toBe(null); // trading resumed on chain
  });
  it("burned and then closed (what 'burn and close' tools do): the flag is missing, so nothing trades", async () => {
    const x = await setUp("plan");
    expect((await owned(x, "stop")).error).toBe(null);
    expect((await burnFlag(x)).error).toBe(null);
    expect((await closeFlag(x)).error).toBe(null);
    const read = await chain.read(x.account);
    expect(read.problems).toEqual([FLAG_MISSING]);
    expect((await buy(x, "burned and closed")).error).toBe(`${guardId}: custom program error: 0x6`);
  });
});

describe("L5: someone sends SOL to an address the setup will create", () => {
  async function stepOne(feature: "breakout" | "plan") {
    const owner = await newKey(10n);
    const trader = await newKey(1n);
    await setToken(owner.address, USDC, usdc(20));
    const params: SetupParams = { owner: owner.address, chiefKey: trader.address, depositUsdcRaw: usdc(10), usdcDailyCapUsd: 5, perSwapMaxUsd: 3, ...(feature === "plan" ? { feature, buyMints: [JUP], gasLamports: 20_000_000n } : {}) };
    const s = await chain.setupStep({ ...params, step: 1, account: null });
    return { owner, trader, params, built: s };
  }
  const stranger = async () => newKey(1n);

  it("the guard's scratch address: step 1 fails on chain, and a rebuilt step 1 says so plainly (no fix: the guard is immutable)", async () => {
    const { owner, params, built } = await stepOne("breakout");
    const [scratch] = await guardScratchPda(guardId, address(built.account.vault));
    const s = await stranger();
    expect((await sendIxs(s, [transferSolIx({ from: s.address, to: scratch, lamports: 1_000_000n })])).error).toBe(null);
    const r = await signAndSend(built.transaction, [owner]);
    findings["scratch pre-funded: step 1 on chain"] = r.error;
    findings["scratch pre-funded: the failing log lines"] = r.logs.filter((l) => /already in use|failed/.test(l));
    expect(r.status).toBe("failed");
    expect(r.logs.join("\n")).toMatch(/already in use/);
    await expect(chain.setupStep({ ...params, step: 1, account: null })).rejects.toThrow(SCRATCH_BLOCKED);
    // The block is on Squads' next account address, so it stops EVERY Chief setup (any owner, either feature) until
    // Squads' counter moves on. Our own setups can't move it (they all need that scratch account); anyone else's Squads
    // account does (on mainnet, other apps make them all the time). Here: a bare Squads account, as another app would.
    const other = await newKey(1n);
    await expect(chain.setup({ owner: other.address, chiefKey: (await newKey(1n)).address, depositUsdcRaw: 1n, usdcDailyCapUsd: 1, perSwapMaxUsd: 1 })).rejects.toThrow(SCRATCH_BLOCKED);
    const cfgAddr = await programConfigPda();
    const cfg = new Reader(Uint8Array.from(Buffer.from((await rpc().getAccountInfo(cfgAddr, { encoding: "base64" }).send()).value!.data[0], "base64")), 8);
    const index = cfg.u128();
    cfg.pubkey();
    cfg.u64();
    const treasury = cfg.pubkey();
    const [settings] = await settingsPda(index + 1n);
    expect((await sendIxs(other, [createSmartAccountIx({ programConfig: cfgAddr, treasury, creator: other.address, settings, signer: other.address })])).error).toBe(null);
    const retry = await chain.setupStep({ ...params, step: 1, account: null });
    expect(retry.account.vault).not.toBe(built.account.vault);
    expect((await signAndSend(retry.transaction, [owner])).error).toBe(null);
  });

  for (const feature of ["breakout", "plan"] as const)
    it(`${feature}: the stop flag's mint address: the old build fails, a rebuilt step 1 lands (made with AllocateWithSeed)`, async () => {
      const { owner, trader, params, built } = await stepOne(feature);
      const mint = await stopFlagMint(owner.address, stopFlagSeed(await vaultPda(address(built.account.settings))));
      const s = await stranger();
      expect((await sendIxs(s, [transferSolIx({ from: s.address, to: mint, lamports: 1_000_000n })])).error).toBe(null);
      const r = await signAndSend(built.transaction, [owner]);
      findings[`${feature}: stop mint pre-funded: old step 1 on chain`] = r.error;
      findings[`${feature}: stop mint pre-funded: the failing log lines`] = r.logs.filter((l) => /already in use|failed/.test(l));
      expect(r.status).toBe("failed");
      const rebuilt = await chain.setupStep({ ...params, step: 1, account: null });
      expect(rebuilt.account.settings).toBe(built.account.settings);
      const landed = await signAndSend(rebuilt.transaction, [owner]);
      findings[`${feature}: stop mint pre-funded: rebuilt step 1 bytes`] = landed.size;
      expect(landed.error).toBe(null);
      let account = rebuilt.account;
      for (let step = 2; step <= 4; step++) {
        const st = await chain.setupStep({ ...params, step, account });
        account = st.account;
        expect((await signAndSend(st.transaction, [owner])).error, `step ${step}`).toBe(null);
      }
      const x = { owner, trader, account };
      expect((await chain.read(account)).problems).toEqual([]);
      expect((await owned(x, "stop")).error).toBe(null);
      expect((await chain.read(account)).stopped).toBe(true);
      expect((await owned(x, "resume")).error).toBe(null);
    });

  for (const feature of ["breakout", "plan"] as const)
    it(`${feature}: every other address setup creates at a predictable place takes being funded first: all four steps still land`, async () => {
      // Squads' settings and permissions, the vault, the two token accounts (the ATA program) and the lookup table, and
      // for a plan its own trading key (step 1 sends it gas): each funded with SOL by a stranger just before the step that
      // creates it (or pays it).
      const s = await stranger();
      const fund = (to: Address) => sendIxs(s, [transferSolIx({ from: s.address, to, lamports: 1_000_000n })]);
      const which: [string, number, (a: FollowAccount) => Promise<Address>][] = [
        ["settings (Squads)", 1, async (a) => address(a.settings)],
        ["vault", 1, async (a) => address(a.vault)],
        ["vault's USDC account", 1, async (a) => ataOf(address(a.vault), USDC)],
        ["stop flag's token account", 1, async (a) => address(a.stopFlag)],
        ...(feature === "plan" ? [["the plan's trading key", 1, async (a: FollowAccount) => address(a.chiefKey)] as [string, number, (a: FollowAccount) => Promise<Address>]] : []),
        ["buy permission (Squads)", 2, async (a) => address(a.buyPolicy)],
        ["sell permission (Squads)", 3, async (a) => address(a.sellPolicy)],
        ["lookup table", 4, async (a) => address(a.lookupTable)],
      ];
      for (const [name, at, addr] of which) {
        const { owner, params, built } = await stepOne(feature);
        let account: FollowAccount = built.account;
        let tx = built.transaction;
        for (let step = 1; step <= 4; step++) {
          if (step > 1) ({ account, transaction: tx } = await chain.setupStep({ ...params, step, account }));
          if (step === at) expect((await fund(await addr(account))).error, `funding the ${name}`).toBe(null);
          expect((await signAndSend(tx, [owner])).error, `${feature}, ${name}: step ${step}`).toBe(null);
        }
        expect((await chain.read(account)).problems, `${feature}, ${name}`).toEqual([]);
        if (feature === "plan") {
          expect(account.feature).toBe("plan");
          expect(account.buyMints).toEqual([JUP]);
          expect(account.chiefKey).toBe(params.chiefKey); // the plan's own trading key, not Chief's
        }
      }
      findings[`${feature}: other addresses funded first`] = which.map(([n]) => n).join(", ") + ": every setup landed";
    });

  it("reports what the chain showed", () => {
    console.log(`FLAG ${JSON.stringify(findings)}`);
    expect(Object.keys(findings).length).toBeGreaterThan(0);
  });
});
