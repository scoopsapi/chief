// Proof that each refusal in dangerzone.chain.ts comes from its own rule: for every rule, an account is granted the
// permission with ONLY that rule removed, and the same tampered swap is sent through it. It must no longer be refused
// with that rule's error (it lands, or fails somewhere else), so the test asserting that error would fail.
// The routes are real Jupiter routes for one account, moved to each new account by swapping its addresses in.
import { beforeAll, describe, expect, inject, it } from "vitest";
import { address, generateKeyPairSigner, type Address, type Instruction, type KeyPairSigner } from "@solana/kit";
import { parseBuild, ROUTE_V2, toKitInstruction } from "../../src/core/jupiter";
import type { FollowAccount } from "../../src/core/follow/contract";
import {
  ataOf,
  createAtaIx,
  guardHook,
  guardHookAccounts,
  policyCreateAction,
  policyExecIx,
  settingsSyncIx,
  SquadsFollowChain,
  SYSTEM_PROGRAM,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  transferCheckedIx,
  USDC,
  type InstructionConstraint,
  type PolicyCreation,
} from "../../src/core/squads";
import { jupBuild, newKey, rpc, sendIxs, setToken, signAndSend, writeProgram, type Outcome } from "./support/fork";

const JUP = address("JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN");
const WSOL = address("So11111111111111111111111111111111111111112");
const usdc = (x: number) => BigInt(Math.round(x * 1e6));

let owner: KeyPairSigner;
let chief: KeyPairSigner;
let guardId: Address;
let chain: SquadsFollowChain;
let base: FollowAccount;
let buyRoute: { swap: Instruction; tables: string[] };
let sellRoute: { swap: Instruction; tables: string[] };
const results: { rule: string; withRule: string; without: string }[] = [];

type Derived = Awaited<ReturnType<SquadsFollowChain["derive"]>>;
type Edit = (d: Derived) => { buy?: PolicyCreation; sell?: PolicyCreation };

/** A new account whose permissions are the production ones, edited (one rule removed). */
async function accountWith(edit: Edit) {
  const { account, transactions } = await chain.setup({ owner: owner.address, chiefKey: chief.address, depositUsdcRaw: usdc(5), usdcDailyCapUsd: 5, perSwapMaxUsd: 3 });
  expect((await signAndSend(transactions[0], [owner])).error).toBe(null);
  const d = await chain.derive(account);
  const e = edit(d);
  for (const [seed, creation, policy] of [[1n, e.buy ?? d.buy, account.buyPolicy], [2n, e.sell ?? d.sell, account.sellPolicy]] as const) {
    const grant = settingsSyncIx({ settings: address(account.settings), rentPayer: owner.address, signers: [owner.address], actions: [policyCreateAction({ seed, creation, signers: [chief.address] })], extra: [address(policy)] });
    expect((await sendIxs(owner, [grant])).error).toBe(null);
  }
  await setToken(account.vault, JUP, 3_000_000n);
  return { account, d };
}

/** The base account's route, moved to another account: its vault and the vault's token accounts swapped in. */
async function moved(route: { swap: Instruction }, to: FollowAccount): Promise<Instruction> {
  const map = new Map<string, Address>([
    [base.vault, address(to.vault)],
    [await ataOf(address(base.vault), USDC), await ataOf(address(to.vault), USDC)],
    [await ataOf(address(base.vault), JUP), await ataOf(address(to.vault), JUP)],
  ]);
  return { ...route.swap, accounts: route.swap.accounts!.map((m) => ({ ...m, address: map.get(m.address) ?? m.address })) };
}

async function through(a: FollowAccount, d: Derived, side: "buy" | "sell", ix: Instruction, tables: string[], hookFlag?: Address): Promise<Outcome> {
  const g = { ...d.guard, stopFlag: hookFlag ?? d.guard.stopFlag };
  // Only the account the swap pays into needs creating first: the vault's JUP account on a buy, the vault's wrapped
  // SOL account when a sell is pointed there. (Both every time made one transaction too large.)
  const out = ix.accounts?.[5]?.address;
  const pre = [];
  if (side === "buy") pre.push(createAtaIx({ payer: chief.address, owner: address(a.vault), mint: JUP, ata: await ataOf(address(a.vault), JUP) }));
  if (out === (await ataOf(address(a.vault), WSOL))) pre.push(createAtaIx({ payer: chief.address, owner: address(a.vault), mint: WSOL, ata: out }));
  const call = policyExecIx({ policy: address(side === "buy" ? a.buyPolicy : a.sellPolicy), signers: [chief.address], inner: [ix], constraintIndexes: [0], hookAccounts: [...guardHookAccounts(g), ...guardHookAccounts(g)] });
  return sendIxs(chief, [...pre, call], { tables });
}

const dropAccount = (c: InstructionConstraint, index: number): InstructionConstraint => ({ ...c, accounts: c.accounts.filter((a) => a.index !== index) });
const dropData = (c: InstructionConstraint, offset: number): InstructionConstraint => ({ ...c, data: c.data.filter((x) => x.offset !== offset) });
const withAccount = (ix: Instruction, i: number, a: Address): Instruction => ({ ...ix, accounts: ix.accounts!.map((m, k) => (k === i ? { ...m, address: a } : m)) });
function withData(ix: Instruction, edit: (d: Uint8Array, v: DataView) => void): Instruction {
  const data = Uint8Array.from(ix.data!);
  edit(data, new DataView(data.buffer));
  return { ...ix, data };
}

beforeAll(async () => {
  guardId = (await generateKeyPairSigner()).address;
  await writeProgram(guardId, inject("guardSoPath"));
  owner = await newKey(100n);
  chief = await newKey(10n);
  await setToken(owner.address, USDC, usdc(500));
  await setToken(chief.address, JUP, 0n);
  await setToken(chief.address, USDC, 0n);
  chain = new SquadsFollowChain({ rpc: rpc(), guardProgram: guardId });
  base = (await accountWith(() => ({}))).account;
  // At most 20 accounts: each case adds an account or two to the route, and the transaction must stay under 1,232 bytes.
  const b = parseBuild(await jupBuild({ inputMint: USDC, outputMint: JUP, amount: usdc(1), taker: base.vault, maxAccounts: 20 }));
  buyRoute = { swap: toKitInstruction(b.swapInstruction), tables: b.lookupTables };
  const s = parseBuild(await jupBuild({ inputMint: JUP, outputMint: USDC, amount: 1_000_000n, taker: base.vault, maxAccounts: 20 }));
  sellRoute = { swap: toKitInstruction(s.swapInstruction), tables: s.lookupTables };
});

type Case = { rule: string; side: "buy" | "sell"; error: string; edit: Edit; tamper: (ix: Instruction, a: FollowAccount) => Promise<Instruction> | Instruction; hookFlag?: () => Promise<Address> };
const buyC = (edit: (c: InstructionConstraint) => InstructionConstraint): Edit => (d) => ({ buy: { ...d.buy, constraints: [edit(d.buy.constraints[0])] } });
const sellC = (edit: (c: InstructionConstraint) => InstructionConstraint): Edit => (d) => ({ sell: { ...d.sell, constraints: [edit(d.sell.constraints[0])] } });
const NUM = "ProgramInteractionInvalidNumericValue";
const ACC = "ProgramInteractionAccountConstraintViolated";

const cases: Case[] = [
  { rule: "buy: the vault is the authority", side: "buy", error: ACC, edit: buyC((c) => dropAccount(c, 1)), tamper: (ix) => withAccount(ix, 1, chief.address) },
  { rule: "buy: source is the vault's USDC account", side: "buy", error: ACC, edit: buyC((c) => dropAccount(c, 2)), tamper: async (ix, a) => withAccount(ix, 2, await ataOf(address(a.vault), JUP)) },
  { rule: "buy: source mint is USDC", side: "buy", error: ACC, edit: buyC((c) => dropAccount(c, 6)), tamper: (ix) => withAccount(ix, 6, JUP) },
  { rule: "buy: output account owned by the vault", side: "buy", error: NUM, edit: buyC((c) => dropAccount(c, 5)), tamper: async (ix) => withAccount(ix, 5, await ataOf(chief.address, JUP)) },
  { rule: "buy: output token program", side: "buy", error: ACC, edit: buyC((c) => dropAccount(c, 9)), tamper: (ix) => withAccount(ix, 9, SYSTEM_PROGRAM) },
  { rule: "buy: shared_accounts_route_v2 only", side: "buy", error: NUM, edit: buyC((c) => dropData(c, 0)), tamper: (ix) => withData(ix, (d) => d.set(ROUTE_V2, 0)) },
  { rule: "buy: no platform fee", side: "buy", error: NUM, edit: buyC((c) => dropData(c, 27)), tamper: (ix) => withData(ix, (_, v) => v.setUint16(27, 50, true)) },
  { rule: "buy: no positive-slippage fee", side: "buy", error: NUM, edit: buyC((c) => dropData(c, 29)), tamper: (ix) => withData(ix, (_, v) => v.setUint16(29, 50, true)) },
  { rule: "buy: slippage at most 10%", side: "buy", error: NUM, edit: buyC((c) => dropData(c, 25)), tamper: (ix) => withData(ix, (_, v) => v.setUint16(25, 1001, true)) },
  {
    // Squads needs a program in every constraint, so "removed" here means a permission naming the token program: then a
    // plain USDC transfer out of the vault gets past Squads (and is stopped by the guard, which wants one Jupiter swap).
    rule: "buy: Jupiter's program only",
    side: "buy",
    error: "ProgramInteractionProgramIdMismatch",
    edit: (d) => ({ buy: { ...d.buy, constraints: [{ programId: TOKEN_PROGRAM, accounts: [], data: [] }] } }),
    tamper: async (_, a) => transferCheckedIx({ source: await ataOf(address(a.vault), USDC), mint: USDC, destination: await ataOf(chief.address, USDC), authority: address(a.vault), amount: usdc(1), decimals: 6 }),
  },
  {
    rule: "buy: the stop flag pinned in the hooks",
    side: "buy",
    error: ACC,
    edit: (d) => ({ buy: { ...d.buy, preHook: { ...d.buy.preHook!, accountConstraints: [] }, postHook: { ...d.buy.postHook!, accountConstraints: [] } } }),
    tamper: (ix) => ix,
    hookFlag: async () => {
      const other = await newKey(1n);
      await setToken(other.address, JUP, 0n);
      return ataOf(other.address, JUP);
    },
  },
  { rule: "sell: the vault is the authority", side: "sell", error: ACC, edit: sellC((c) => dropAccount(c, 1)), tamper: (ix) => withAccount(ix, 1, chief.address) },
  { rule: "sell: output is the vault's USDC account", side: "sell", error: ACC, edit: sellC((c) => dropAccount(c, 5)), tamper: async (ix, a) => withAccount(ix, 5, await ataOf(address(a.vault), WSOL)) },
  { rule: "sell: output mint is USDC", side: "sell", error: ACC, edit: sellC((c) => dropAccount(c, 7)), tamper: (ix) => withAccount(ix, 7, WSOL) },
  { rule: "sell: source owned by the vault, not USDC", side: "sell", error: NUM, edit: sellC((c) => dropAccount(c, 2)), tamper: async (ix) => withAccount(ix, 2, await ataOf(chief.address, JUP)) },
  { rule: "sell: source token program", side: "sell", error: ACC, edit: sellC((c) => dropAccount(c, 8)), tamper: (ix) => withAccount(ix, 8, SYSTEM_PROGRAM) },
  { rule: "sell: output token program", side: "sell", error: ACC, edit: sellC((c) => dropAccount(c, 9)), tamper: (ix) => withAccount(ix, 9, TOKEN_2022_PROGRAM) },
  { rule: "sell: shared_accounts_route_v2 only", side: "sell", error: NUM, edit: sellC((c) => dropData(c, 0)), tamper: (ix) => withData(ix, (d) => d.set(ROUTE_V2, 0)) },
  { rule: "sell: no platform fee", side: "sell", error: NUM, edit: sellC((c) => dropData(c, 27)), tamper: (ix) => withData(ix, (_, v) => v.setUint16(27, 50, true)) },
  { rule: "sell: no positive-slippage fee", side: "sell", error: NUM, edit: sellC((c) => dropData(c, 29)), tamper: (ix) => withData(ix, (_, v) => v.setUint16(29, 50, true)) },
  { rule: "sell: slippage at most 10%", side: "sell", error: NUM, edit: sellC((c) => dropData(c, 25)), tamper: (ix) => withData(ix, (_, v) => v.setUint16(25, 1001, true)) },
];

describe("each rule, removed alone, no longer refuses its tampered swap", () => {
  for (const c of cases)
    it(c.rule, async () => {
      // with the rule: refused by it (the production permissions)
      const full = await accountWith(() => ({}));
      const fullIx = await c.tamper(await moved(c.side === "buy" ? buyRoute : sellRoute, full.account), full.account);
      const flag = c.hookFlag ? await c.hookFlag() : undefined;
      const withRule = await through(full.account, full.d, c.side, fullIx, (c.side === "buy" ? buyRoute : sellRoute).tables, flag);
      expect(withRule.error).toBe(c.error);
      // without it: not refused by it
      const ablated = await accountWith(c.edit);
      const ix = await c.tamper(await moved(c.side === "buy" ? buyRoute : sellRoute, ablated.account), ablated.account);
      const without = await through(ablated.account, ablated.d, c.side, ix, (c.side === "buy" ? buyRoute : sellRoute).tables, flag);
      results.push({ rule: c.rule, withRule: withRule.error!, without: without.error ?? "LANDED" });
      expect(without.error).not.toBe(c.error);
    });

  it("buy: the daily cap (Squads' spending limit) and the per-swap maximum (the guard)", async () => {
    // A 3.50 buy with 5 left today: refused by the guard's per-swap maximum; with the maximum set to 0 (none), it lands.
    const full = await accountWith(() => ({}));
    const big = (amount: bigint) => withData(buyRoute.swap, (_, v) => v.setBigUint64(9, amount, true));
    const r1 = await through(full.account, full.d, "buy", await moved({ swap: big(usdc(3.5)) }, full.account), buyRoute.tables);
    expect(r1.error).toBe(`${guardId}: custom program error: 0xa`);
    const noMax = await accountWith((d) => ({ buy: { ...d.buy, preHook: guardHook(d.guard, 0), postHook: guardHook(d.guard, 1) } }));
    const r2 = await through(noMax.account, noMax.d, "buy", await moved({ swap: big(usdc(3.5)) }, noMax.account), buyRoute.tables);
    results.push({ rule: "buy: per-swap maximum (guard)", withRule: r1.error!, without: r2.error ?? "LANDED" });
    expect(r2.error).not.toBe(r1.error);
    // 2.5 + 2.5 + 2.5 with a 5 cap: the third is refused by the spending limit; with no spending limit, it lands.
    const spend = async (a: typeof full) => {
      const out: Outcome[] = [];
      for (let i = 0; i < 3; i++) out.push(await through(a.account, a.d, "buy", await moved({ swap: big(usdc(2.5)) }, a.account), buyRoute.tables));
      return out;
    };
    await setToken(full.account.vault, USDC, usdc(10));
    const capped = await spend(full);
    expect(capped.map((o) => o.error)).toEqual([null, null, "ProgramInteractionInsufficientTokenAllowance"]);
    const noCap = await accountWith((d) => ({ buy: { ...d.buy, spendingLimits: [] } }));
    await setToken(noCap.account.vault, USDC, usdc(10));
    const uncapped = await spend(noCap);
    results.push({ rule: "buy: daily cap (spending limit)", withRule: capped[2].error!, without: uncapped[2].error ?? "LANDED" });
    expect(uncapped[2].error).not.toBe("ProgramInteractionInsufficientTokenAllowance");
  });

  it("reports what each removal changed", () => {
    console.log(JSON.stringify(results, null, 2));
    expect(results.length).toBe(cases.length + 2);
  });
});
