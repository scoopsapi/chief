// The Danger Zone on a Surfpool copy of mainnet: the owner sets up the account, the Chief key buys and sells a liquid
// token through the two permissions with the guard before and after, and every rule refuses on chain what it should.
// Each refusal checks WHICH rule refused (Squads' error name, or the guard's code), so a test fails if its rule is
// removed: the transaction would then land, or fail somewhere else. Transactions are sent without the node's own
// pre-check, so every refusal here is the chain's.
import { beforeAll, describe, expect, inject, it } from "vitest";
import { address, generateKeyPairSigner, getBase64Encoder, type Address, type Instruction, type KeyPairSigner } from "@solana/kit";
import { parseBuild, ROUTE_V2, toKitInstruction } from "../../src/core/jupiter";
import type { FollowAccount } from "../../src/core/follow/contract";
import {
  ataOf,
  createAtaIx,
  extendLookupTableIx,
  decodePolicy,
  guardHookAccounts,
  guardInitIx,
  guardScratchPda,
  JUPITER_BUILD_HINTS,
  JUPITER_RETRY_MAX_ACCOUNTS,
  policyExecIx,
  policyRemoveAction,
  settingsSyncIx,
  SquadsFollowChain,
  SYSTEM_PROGRAM,
  TOKEN_2022_PROGRAM,
  transferCheckedIx,
  USDC,
  vaultExecIx,
} from "../../src/core/squads";
import { jupBuild, jupiterCalls, newKey, routeLabels, rpc, setToken, signAndSend, sendIxs, tokenAmount, writeProgram, type Outcome } from "./support/fork";

const JUP = address("JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN");
const WSOL = address("So11111111111111111111111111111111111111112");
const usdc = (x: number) => BigInt(Math.round(x * 1e6));

let owner: KeyPairSigner;
let chief: KeyPairSigner;
let guardId: Address;
let chain: SquadsFollowChain;
let account: FollowAccount;
let vaultUsdc: Address;
const sizes: Record<string, number> = {};
const tooLarge: string[] = [];
/** Every outcome, in order, for the report at the end. */
const seen: { what: string; status: string; error: string | null; size: number }[] = [];
const note = (what: string, r: Outcome) => (seen.push({ what, status: r.status, error: r.error, size: r.size }), r);
const units: Record<string, string> = {};
const guardErr = (code: number) => `${guardId}: custom program error: 0x${code.toString(16)}`;

/** Policy errors mean a rule refused; anything else on a swap that should pass is the copy's pool failing. */
const POLICY_ERRORS = /ProgramInteraction|custom program error: 0x(a|b|d|9)$|NotASigner|InvalidSignerCount/;

/** A swap through a permission, built by the production code (chain.policySwap), signed by the Chief key. A route
 * whose pool fails on the copy (not a rule) is asked for again without that pool, up to three times. */
async function swap(side: "buy" | "sell", inputMint: string, outputMint: string, amount: bigint, label: string): Promise<Outcome> {
  const exclude: string[] = [];
  let last: Outcome | null = null;
  let maxAccounts: number = JUPITER_BUILD_HINTS.maxAccounts;
  for (let i = 0; i < 4; i++) {
    const body = await jupBuild({ inputMint, outputMint, amount, taker: account.vault, exclude, maxAccounts });
    let built;
    try {
      built = await chain.policySwap({ account, side, swap: body, memo: `copy Breakout trade 1234 ${label}`, computeUnits: 1_400_000, microLamports: 1 });
    } catch (e) {
      // what the desk should do too: ask Jupiter again with fewer accounts
      if (!/too large/.test((e as Error).message) || maxAccounts === JUPITER_RETRY_MAX_ACCOUNTS) throw e;
      tooLarge.push(`${label}: ${(e as Error).message}`);
      maxAccounts = JUPITER_RETRY_MAX_ACCOUNTS;
      continue;
    }
    const { transaction } = built;
    last = note(`${side} ${label}`, await signAndSend(transaction, [chief]));
    sizes[label] = last.size;
    if (last.units !== null) units[label] = String(last.units);
    if (last.status === "executed" || POLICY_ERRORS.test(last.error ?? "")) return last;
    exclude.push(...routeLabels(body));
  }
  return last!;
}

/** The raw pieces for a hand-made call through a permission (to try what the production code would never build). */
async function guardCtx() {
  const [scratch, bump] = await guardScratchPda(guardId, address(account.vault));
  return { program: guardId, scratch, bump, stopFlag: address(account.stopFlag) };
}
async function callThrough(policy: string, inner: Instruction[], o: { pre?: Instruction[]; tables?: string[]; hookFlag?: Address; label?: string } = {}): Promise<Outcome> {
  const g = await guardCtx();
  const hooks = [...guardHookAccounts({ ...g, stopFlag: o.hookFlag ?? g.stopFlag }), ...guardHookAccounts({ ...g, stopFlag: o.hookFlag ?? g.stopFlag })];
  const call = policyExecIx({ policy: address(policy), signers: [chief.address], inner, constraintIndexes: inner.map(() => 0), hookAccounts: hooks });
  const r = note(`hand-built through ${policy === account.buyPolicy ? "buy" : "sell"}`, await sendIxs(chief, [...(o.pre ?? []), call], { tables: o.tables }));
  if (o.label) sizes[o.label] = r.size;
  return r;
}
/** A real shared-accounts buy route for the vault (1 USDC into JUP), as Jupiter returned it, and the instruction that
 * makes sure the vault's JUP account exists first (Squads reads the output account before the swap). */
async function buyRoute(amount = usdc(1)) {
  const b = parseBuild(await jupBuild({ inputMint: USDC, outputMint: JUP, amount, taker: account.vault }));
  const pre = [createAtaIx({ payer: chief.address, owner: address(account.vault), mint: JUP, ata: await ataOf(address(account.vault), JUP) })];
  return { swap: toKitInstruction(b.swapInstruction), tables: b.lookupTables, pre };
}
/** What is left of today's USDC cap, as the buy permission stores it. */
async function capLeft(): Promise<bigint> {
  const v = (await rpc().getAccountInfo(address(account.buyPolicy), { encoding: "base64" }).send()).value!;
  return decodePolicy(Uint8Array.from(Buffer.from(v.data[0], "base64"))).spendingLimits[0].remainingInPeriod;
}
function withData(ix: Instruction, edit: (d: Uint8Array, v: DataView) => void): Instruction {
  const data = Uint8Array.from(ix.data!);
  edit(data, new DataView(data.buffer));
  return { ...ix, data };
}
const withAccount = (ix: Instruction, i: number, a: Address): Instruction => ({ ...ix, accounts: ix.accounts!.map((m, k) => (k === i ? { ...m, address: a } : m)) });

beforeAll(async () => {
  guardId = (await generateKeyPairSigner()).address; // a fresh address: Surfpool writes the program there
  await writeProgram(guardId, inject("guardSoPath"));
  owner = await newKey(10n);
  chief = await newKey(10n);
  await setToken(owner.address, USDC, usdc(50));
  chain = new SquadsFollowChain({ rpc: rpc(), guardProgram: guardId });
});

describe("setup by the owner", () => {
  it("creates the account, its two permissions, the guard's scratch account and the stop flag, and deposits USDC", async () => {
    const r = await chain.setup({ owner: owner.address, chiefKey: chief.address, depositUsdcRaw: usdc(20), usdcDailyCapUsd: 5, perSwapMaxUsd: 3 });
    account = r.account;
    vaultUsdc = await ataOf(address(account.vault), USDC);
    expect(r.transactions).toHaveLength(4);
    for (const [i, t] of r.transactions.entries()) {
      const out = await signAndSend(t, [owner]);
      sizes[`setup ${i + 1}`] = out.size;
      expect(out.error, `setup transaction ${i + 1}`).toBe(null);
      expect(out.status).toBe("executed");
      account.createdSignatures.push(out.signature);
    }
    const read = await chain.read(account);
    expect(read.problems).toEqual([]);
    expect(read.ok).toBe(true);
    expect(read.stopped).toBe(false);
    expect(read.balancesRaw[USDC]).toBe(String(usdc(20)));
    expect(await tokenAmount(await ataOf(owner.address, USDC))).toBe(usdc(30));
  });
});

describe("setup that loses the race for its account address", () => {
  it("fails as a whole: the account goes to whoever was first, and nothing of the late owner's is deposited", async () => {
    const late = await newKey(1n);
    const first = await newKey(1n);
    await setToken(late.address, USDC, usdc(5));
    await setToken(first.address, USDC, usdc(5));
    const caps = { chiefKey: chief.address, depositUsdcRaw: usdc(5), usdcDailyCapUsd: 5, perSwapMaxUsd: 3 };
    const lateSetup = await chain.setup({ owner: late.address, ...caps });
    const firstSetup = await chain.setup({ owner: first.address, ...caps });
    expect(firstSetup.account.settings).toBe(lateSetup.account.settings); // both built for the same next index
    expect((await signAndSend(firstSetup.transactions[0], [first])).error).toBe(null);
    const r = note("late setup", await signAndSend(lateSetup.transactions[0], [late]));
    expect(r.status).toBe("failed");
    expect(await tokenAmount(await ataOf(late.address, USDC))).toBe(usdc(5));
    expect((await signAndSend(lateSetup.transactions[1], [late])).status).toBe("failed"); // nor can it grant permissions there
  });
});

describe("setup when a stranger created the guard's scratch account first", () => {
  it("is built again and uses that account: the account, both permissions and the deposit all land", async () => {
    const o = await newKey(1n);
    await setToken(o.address, USDC, usdc(5));
    const caps = { owner: o.address, chiefKey: chief.address, depositUsdcRaw: usdc(5), usdcDailyCapUsd: 5, perSwapMaxUsd: 3 };
    const before = await chain.setup(caps);
    // anyone may create a vault's empty scratch account, and the next vault's address is known in advance
    const stranger = await newKey(1n);
    const [scratch, bump] = await guardScratchPda(guardId, address(before.account.vault));
    expect((await sendIxs(stranger, [guardInitIx({ guardProgram: guardId, payer: stranger.address, scratch, bump, vault: address(before.account.vault) })])).error).toBe(null);
    expect((await signAndSend(before.transactions[0], [o])).status).toBe("failed"); // built before: it would create it again
    const again = await chain.setup(caps);
    expect(again.account.vault).toBe(before.account.vault);
    for (const t of again.transactions) expect((await signAndSend(t, [o])).error).toBe(null);
    const read = await chain.read(again.account);
    expect(read.problems).toEqual([]);
    expect(read.balancesRaw[USDC]).toBe(String(usdc(5)));
  });
});

describe("the guard refuses", () => {
  it("a buy over the per-swap maximum (3.50 when the most is 3.00)", async () => {
    const r = await swap("buy", USDC, JUP, usdc(3.5), "buy over per-swap max");
    expect(r.error).toBe(guardErr(10));
  });
});

describe("buys and sells through the permissions", () => {
  it("buys JUP with 2 USDC (the guard before and after)", async () => {
    const before = await tokenAmount(vaultUsdc);
    const r = await swap("buy", USDC, JUP, usdc(2), "buy");
    expect(r.error).toBe(null);
    expect(r.logs.some((l) => l.includes(guardId))).toBe(true);
    expect(await tokenAmount(vaultUsdc)).toBe(before! - usdc(2));
    expect((await tokenAmount(await ataOf(address(account.vault), JUP)))! > 0n).toBe(true);
  });
  it("sells all the JUP back into the account's USDC", async () => {
    const before = (await tokenAmount(vaultUsdc))!;
    const held = (await tokenAmount(await ataOf(address(account.vault), JUP)))!;
    const r = await swap("sell", JUP, USDC, held, "sell");
    expect(r.error).toBe(null);
    expect((await tokenAmount(vaultUsdc))! > before).toBe(true);
    expect(await tokenAmount(await ataOf(address(account.vault), JUP))).toBe(0n);
  });
});

describe("the permissions refuse", () => {
  it("another program: a plain USDC transfer to the Chief key, through either permission", async () => {
    await setToken(chief.address, USDC, 0n);
    const chiefUsdc = await ataOf(chief.address, USDC);
    const steal = transferCheckedIx({ source: vaultUsdc, mint: USDC, destination: chiefUsdc, authority: address(account.vault), amount: usdc(1), decimals: 6 });
    expect((await callThrough(account.buyPolicy, [steal])).error).toBe("ProgramInteractionProgramIdMismatch");
    expect((await callThrough(account.sellPolicy, [steal])).error).toBe("ProgramInteractionProgramIdMismatch");
  });
  it("every buy rule, one at a time: a real buy route with one field changed is refused by that rule; untouched it lands", async () => {
    await setToken(chief.address, JUP, 0n);
    const { swap: s, tables, pre } = await buyRoute();
    const vaultJup = await ataOf(address(account.vault), JUP);
    const cases: [string, Instruction, string][] = [
      ["the vault is not the swap's authority", withAccount(s, 1, chief.address), "ProgramInteractionAccountConstraintViolated"],
      ["the source is not the vault's USDC account", withAccount(s, 2, vaultJup), "ProgramInteractionAccountConstraintViolated"],
      ["the source mint is not USDC", withAccount(s, 6, JUP), "ProgramInteractionAccountConstraintViolated"],
      ["the output account is not the vault's", withAccount(s, 5, await ataOf(chief.address, JUP)), "ProgramInteractionInvalidNumericValue"],
      ["the output token program is not a token program", withAccount(s, 9, SYSTEM_PROGRAM), "ProgramInteractionAccountConstraintViolated"],
      ["route_v2's discriminator on the same data", withData(s, (d) => d.set(ROUTE_V2, 0)), "ProgramInteractionInvalidNumericValue"],
      ["a platform fee of 0.5%", withData(s, (_, v) => v.setUint16(27, 50, true)), "ProgramInteractionInvalidNumericValue"],
      ["a positive-slippage fee", withData(s, (_, v) => v.setUint16(29, 50, true)), "ProgramInteractionInvalidNumericValue"],
      ["slippage of 10.01%", withData(s, (_, v) => v.setUint16(25, 1001, true)), "ProgramInteractionInvalidNumericValue"],
    ];
    for (const [what, ix, want] of cases) expect((await callThrough(account.buyPolicy, [ix], { tables, pre })).error, what).toBe(want);
    const ok = await callThrough(account.buyPolicy, [s], { tables, pre, label: "buy (hand-built)" });
    expect(ok.error, "the untouched route").toBe(null);
  });
  it("every sell rule, one at a time: a real sell route with one field changed is refused by that rule; untouched it lands", async () => {
    await setToken(account.vault, JUP, 3_000_000n);
    const vaultWsol = await ataOf(address(account.vault), WSOL);
    const b = parseBuild(await jupBuild({ inputMint: JUP, outputMint: USDC, amount: 1_000_000n, taker: account.vault }));
    const s = toKitInstruction(b.swapInstruction);
    const pre = [createAtaIx({ payer: chief.address, owner: address(account.vault), mint: WSOL, ata: vaultWsol })];
    const cases: [string, Instruction, string][] = [
      ["the vault is not the swap's authority", withAccount(s, 1, chief.address), "ProgramInteractionAccountConstraintViolated"],
      ["the output is not the vault's USDC account", withAccount(s, 5, vaultWsol), "ProgramInteractionAccountConstraintViolated"],
      ["the output mint is not USDC", withAccount(s, 7, WSOL), "ProgramInteractionAccountConstraintViolated"],
      ["the source is the vault's USDC", withAccount(withAccount(s, 2, vaultUsdc), 6, USDC), "ProgramInteractionInvalidNumericValue"],
      ["the source is not the vault's", withAccount(s, 2, await ataOf(chief.address, JUP)), "ProgramInteractionInvalidNumericValue"],
      ["the source token program is not a token program", withAccount(s, 8, SYSTEM_PROGRAM), "ProgramInteractionAccountConstraintViolated"],
      ["the output token program is Token-2022", withAccount(s, 9, TOKEN_2022_PROGRAM), "ProgramInteractionAccountConstraintViolated"],
      ["route_v2's discriminator on the same data", withData(s, (d) => d.set(ROUTE_V2, 0)), "ProgramInteractionInvalidNumericValue"],
      ["a platform fee of 0.5%", withData(s, (_, v) => v.setUint16(27, 50, true)), "ProgramInteractionInvalidNumericValue"],
      ["a positive-slippage fee", withData(s, (_, v) => v.setUint16(29, 50, true)), "ProgramInteractionInvalidNumericValue"],
      ["slippage of 10.01%", withData(s, (_, v) => v.setUint16(25, 1001, true)), "ProgramInteractionInvalidNumericValue"],
    ];
    for (const [what, ix, want] of cases) expect((await callThrough(account.sellPolicy, [ix], { tables: b.lookupTables, pre })).error, what).toBe(want);
    const ok = await callThrough(account.sellPolicy, [s], { tables: b.lookupTables, pre, label: "sell (hand-built)" });
    expect(ok.error, "the untouched route").toBe(null);
  });
  it("a real route_v2 swap", async () => {
    const b = parseBuild(await jupBuild({ inputMint: USDC, outputMint: JUP, amount: usdc(1), taker: account.vault, shared: false }));
    const real = toKitInstruction(b.swapInstruction);
    expect(Array.from(real.data!.subarray(0, 8))).toEqual(Array.from(ROUTE_V2));
    const pre = [createAtaIx({ payer: chief.address, owner: address(account.vault), mint: JUP, ata: await ataOf(address(account.vault), JUP) })];
    expect((await callThrough(account.buyPolicy, [real], { tables: b.lookupTables, pre })).error).toMatch(/^ProgramInteraction/);
  });
  it("a buy that spends something other than the account's USDC", async () => {
    // The vault holds JUP; a JUP -> USDC route through the BUY permission (its source is not the USDC account).
    await setToken(account.vault, JUP, 1_000_000n);
    const b = parseBuild(await jupBuild({ inputMint: JUP, outputMint: USDC, amount: 1_000_000n, taker: account.vault }));
    expect((await callThrough(account.buyPolicy, [toKitInstruction(b.swapInstruction)], { tables: b.lookupTables })).error).toBe("ProgramInteractionAccountConstraintViolated");
  });
  it("a sell into a token other than USDC (JUP into wrapped SOL)", async () => {
    const vaultWsol = await ataOf(address(account.vault), WSOL);
    const b = parseBuild(await jupBuild({ inputMint: JUP, outputMint: WSOL, amount: 1_000_000n, taker: account.vault }));
    const pre = [createAtaIx({ payer: chief.address, owner: address(account.vault), mint: WSOL, ata: vaultWsol })];
    expect((await callThrough(account.sellPolicy, [toKitInstruction(b.swapInstruction)], { pre, tables: b.lookupTables })).error).toBe("ProgramInteractionAccountConstraintViolated");
  });
  it("a stop flag other than the one the permission pins", async () => {
    const other = await newKey(1n);
    await setToken(other.address, JUP, 0n);
    const { swap: s, tables, pre } = await buyRoute();
    expect((await callThrough(account.buyPolicy, [s], { tables, pre, hookFlag: await ataOf(other.address, JUP) })).error).toBe("ProgramInteractionAccountConstraintViolated");
  });
  it("buys up to the daily cap pass; one cent over it is refused (5 USDC a day)", async () => {
    let left = await capLeft();
    while (left > usdc(3)) {
      expect((await swap("buy", USDC, JUP, usdc(3), "buy toward the cap")).error).toBe(null);
      left = await capLeft();
    }
    expect((await swap("buy", USDC, JUP, left + usdc(0.01), "buy over the cap")).error).toBe("ProgramInteractionInsufficientTokenAllowance");
    if (left >= usdc(0.05)) {
      expect((await swap("buy", USDC, JUP, left, "buy to the cap")).error).toBe(null);
      expect(await capLeft()).toBe(0n);
    }
  });
});

describe("the stop flag", () => {
  it("the owner raises it: buys and sells are refused by the guard; lowered, sells pass again", async () => {
    const stop = await chain.ownerAction({ account, kind: "stop" });
    expect((await signAndSend(stop.transaction, [owner])).error).toBe(null);
    expect((await chain.read(account)).stopped).toBe(true);
    await setToken(account.vault, JUP, 2_000_000n); // 2 JUP held, whatever the buys before left
    const held = 2_000_000n;
    expect((await swap("sell", JUP, USDC, held / 2n, "sell while stopped")).error).toBe(guardErr(13));
    const { swap: s, tables, pre } = await buyRoute(usdc(0.1));
    expect((await callThrough(account.buyPolicy, [s], { tables, pre })).error).toBe(guardErr(13));
    const resume = await chain.ownerAction({ account, kind: "resume" });
    expect((await signAndSend(resume.transaction, [owner])).error).toBe(null);
    expect((await chain.read(account)).stopped).toBe(false);
    expect((await swap("sell", JUP, USDC, held / 2n, "sell after resume")).error).toBe(null);
  });
});

describe("only the owner controls the account", () => {
  it("the Chief key cannot withdraw from the vault or remove a permission", async () => {
    const chiefUsdc = await ataOf(chief.address, USDC);
    const take = transferCheckedIx({ source: vaultUsdc, mint: USDC, destination: chiefUsdc, authority: address(account.vault), amount: usdc(1), decimals: 6 });
    const w = note("chief withdraw", await sendIxs(chief, [vaultExecIx({ settings: address(account.settings), signers: [chief.address], inner: [take] })]));
    expect(w.status).toBe("failed");
    expect(w.error).toMatch(/NotASigner|Unauthorized|InvalidSignerCount/);
    const rm = note("chief remove permission", await sendIxs(chief, [settingsSyncIx({ settings: address(account.settings), rentPayer: chief.address, signers: [chief.address], actions: [policyRemoveAction(address(account.buyPolicy))], extra: [address(account.buyPolicy)] })]));
    expect(rm.status).toBe("failed");
    expect(rm.error).toMatch(/NotASigner|Unauthorized|InvalidSignerCount|InvalidRentCollector/);
    expect(await tokenAmount(chiefUsdc)).toBe(0n);
  });
  it("the owner withdraws alone", async () => {
    const mine = await ataOf(owner.address, USDC);
    const before = (await tokenAmount(mine))!;
    const t = await chain.ownerAction({ account, kind: "withdraw", mint: USDC, amountRaw: usdc(1) });
    const r = await signAndSend(t.transaction, [owner]);
    sizes["owner withdraw"] = r.size;
    expect(r.error).toBe(null);
    expect(await tokenAmount(mine)).toBe(before + usdc(1));
  });
  it("the owner adds money alone: USDC from the owner's own account into the vault's, nothing else", async () => {
    const mine = await ataOf(owner.address, USDC);
    const before = (await tokenAmount(mine))!;
    const vaultBefore = (await tokenAmount(vaultUsdc))!;
    const t = await chain.ownerAction({ account, kind: "deposit", amountRaw: usdc(1) });
    const r = await signAndSend(t.transaction, [owner]);
    sizes["owner deposit"] = r.size;
    expect(r.error).toBe(null);
    expect(await tokenAmount(mine)).toBe(before - usdc(1));
    expect(await tokenAmount(vaultUsdc)).toBe(vaultBefore + usdc(1));
    // More than the wallet holds is refused before anything is built.
    await expect(chain.ownerAction({ account, kind: "deposit", amountRaw: before + usdc(1_000_000) })).rejects.toThrow("your wallet doesn't hold that much USDC");
  });
  it("a lookup table changed after setup is a problem in read(); swaps are then built without it", async () => {
    const extra = (await generateKeyPairSigner()).address;
    const changed = await sendIxs(owner, [extendLookupTableIx({ table: address(account.lookupTable), authority: owner.address, payer: owner.address, addresses: [extra] })]);
    expect(changed.error).toBe(null);
    const read = await chain.read(account);
    expect(read.ok).toBe(false);
    expect(read.problems).toEqual(["the account's lookup table holds other addresses than it was created with"]);
    const r = parseBuild(await jupBuild({ inputMint: USDC, outputMint: JUP, amount: usdc(0.5), taker: account.vault, maxAccounts: 14 }));
    try {
      const built = await chain.policySwap({ account, side: "buy", swap: r, memo: "chief-follow:v1 trade=1 t=abcdef12", computeUnits: 1_400_000, microLamports: 1 });
      expect(Object.keys(built.lookupTables)).not.toContain(account.lookupTable);
    } catch (e) {
      expect((e as Error).message).toMatch(/too large/); // without the table it may not fit: then nothing is built
    }
  });
  it("the owner revokes both permissions alone; the Chief key can no longer swap", async () => {
    const before = (await rpc().getBalance(owner.address).send()).value;
    const t = await chain.ownerAction({ account, kind: "revoke" });
    const r = await signAndSend(t.transaction, [owner]);
    sizes["owner revoke"] = r.size;
    expect(r.error).toBe(null);
    for (const p of [account.buyPolicy, account.sellPolicy]) expect((await rpc().getAccountInfo(address(p)).send()).value).toBe(null);
    expect((await rpc().getBalance(owner.address).send()).value > before).toBe(true); // the permissions' rent came back
    const read = await chain.read(account);
    expect(read.ok).toBe(false);
    expect(read.problems).toEqual(expect.arrayContaining(["buy permission: not in place", "sell permission: not in place"]));
    const { swap: s, tables, pre } = await buyRoute(usdc(0.1));
    const after = await callThrough(account.buyPolicy, [s], { tables, pre });
    expect(after.status).toBe("failed");
    expect(after.error).toBe("AccountNotInitialized");
  });
  it("reports the measured transaction sizes", () => {
    console.log(JSON.stringify({ sizes, units, jupiterCalls, tooLarge, seen, account: { settings: account.settings, vault: account.vault } }, null, 2));
    for (const v of Object.values(sizes)) expect(v).toBeLessThanOrEqual(1232);
  });
});

export { getBase64Encoder };
