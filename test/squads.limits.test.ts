// Owner action "limits" on chain, unit level: the buy permission replaced by one with a new per-swap maximum and daily
// cap and nothing else changed, for both features, in one transaction or two; the bounds; the refusals; read()
// checking the new permission as strictly as the first; and a swap and the sell probe still fitting one transaction
// once the buy permission is no longer the one the account's lookup table holds. A stand-in RPC holds the accounts in
// the shapes Squads, the token program and the lookup table program store them.
import { describe, expect, it } from "vitest";
import { address, generateKeyPairSigner, getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder, getTransactionEncoder, type Address } from "@solana/kit";
import { limitsRefusal, PLAN_MAX_DEPOSIT_USD, type FollowAccount } from "../src/core/follow/contract";
import { SHARED_ACCOUNTS_ROUTE_V2, type JupBuild } from "../src/core/jupiter";
import {
  ataOf,
  buyPolicy,
  DISC,
  encodePolicyCore,
  guardHookData,
  JUPITER,
  LOOKUP_TABLE_PROGRAM,
  policyCreateAction,
  policyPda,
  policyRemoveAction,
  settingsSyncIx,
  SQUADS_PROGRAM,
  SquadsFollowChain,
  SYSTEM_PROGRAM,
  TOKEN_PROGRAM,
  TX_LIMIT_V0,
  USDC,
  usdToRaw,
  Writer,
  type PolicyCreation,
} from "../src/core/squads";

const OWNER = address("6U91aKa8pmMxkJwBCfPTmUEfZi6dHe7DcFq2ALvB2tbB");
const CHIEF = address("C2aS3r6sPSVmXrLHTNdjDEpm5XjF1hKgvw2YXhk47mHR");
const GUARD_PROGRAM = address("35To1ASpyPs2baVuXvjAcrGCXvkjjAqY6fp9KzhKzSXZ");
const SETTINGS = address("HfBKLUGT1ytNZBcBzL4BovjG6htyvYXRA4oSeSdDssg6");
const TABLE = address("8kvZyjATKQWYxaKR1qD76YtZgFZSkmEKP6bXF4V2Z8dW");
const JUP_TABLE = address("D6XNrxMsDoABJVVY5YyHxJuAB6WGzYCXpZeKxNtqu6ER");
const BONK = address("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263");
const JUP_MINT = address("JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN");
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));

type Acc = { data: Uint8Array; owner: Address };

/** The chain's accounts in memory, served the way the RPC methods the chain code calls serve them. */
class World {
  accounts = new Map<string, Acc>();
  tables = new Map<string, Address[]>();
  slot = 400_000_000n;
  rpc() {
    const one = (a: string) => {
      const x = this.accounts.get(a);
      return x ? { data: [b64(x.data), "base64"], owner: x.owner, lamports: 2_000_000n, executable: false, space: BigInt(x.data.length) } : null;
    };
    return {
      getAccountInfo: (a: string) => ({ send: async () => ({ value: one(a) }) }),
      getMultipleAccounts: (list: string[], cfg: { encoding: string }) => ({
        send: async () => ({
          value: list.map((a) => {
            if (cfg.encoding !== "jsonParsed") return one(a);
            const t = this.tables.get(a);
            return t ? { data: { parsed: { info: { addresses: t }, type: "lookupTable" }, program: "address-lookup-table" }, owner: LOOKUP_TABLE_PROGRAM, lamports: 2_000_000n, executable: false, space: 56n + 32n * BigInt(t.length) } : null;
          }),
        }),
      }),
      getTokenAccountsByOwner: () => ({ send: async () => ({ value: [] }) }),
      getLatestBlockhash: () => ({ send: async () => ({ value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1n } }) }),
      getSlot: () => ({ send: async () => this.slot }),
    };
  }
}

/** Squads' Settings account: the owner its only signer, threshold 1, no time lock, `lastSeed` its last policy number. */
const settingsBytes = (lastSeed: bigint, signers: Address[] = [OWNER]) =>
  new Writer()
    .bytes(DISC.settings)
    .u128(7n)
    .pubkey(SYSTEM_PROGRAM)
    .u16(1)
    .u32(0)
    .u64(0n)
    .u64(0n)
    .opt(null, (w, a: Address) => w.pubkey(a))
    .u64(0n)
    .u8(255)
    .vec(signers, (w, k) => w.pubkey(k).u8(7))
    .u8(0)
    .opt(lastSeed, (w, v) => w.u64(v))
    .done();
/** A Policy account as Squads stores it, holding `c` as granted (state/policies/policy_core/policy.rs). */
const policyBytes = (c: PolicyCreation, seed: bigint, o: { signers?: Address[]; rent?: Address } = {}) => {
  const w = new Writer().bytes(DISC.policy).pubkey(SETTINGS).u64(seed).u8(255).u64(0n).u64(0n);
  w.vec((o.signers ?? [CHIEF]).map((key) => ({ key, mask: 7 })), (w, s) => w.pubkey(s.key).u8(s.mask)).u16(1).u32(0);
  w.u8(3).bytes(encodePolicyCore(c));
  w.vec(c.spendingLimits, (w, l) => w.pubkey(l.mint).i64(1_700_000_000n).opt(null, () => {}).u8(1).bool(false).u64(l.maxPerPeriod).u64(0n).bool(false).u64(l.maxPerPeriod).i64(1_700_000_000n));
  w.i64(1_700_000_000n).opt(null, () => {}).pubkey(o.rent ?? OWNER);
  return w.done();
};
const tableBytes = (addrs: Address[]) => {
  const w = new Writer().u32(1).u64(0xffff_ffff_ffff_ffffn).u64(1n).u8(0).u8(1).pubkey(OWNER).u8(0).u8(0);
  return Uint8Array.from([...w.done(), ...addrs.flatMap((a) => [...new Writer().pubkey(a).done()])]);
};

/** A live account as setup leaves it (Breakout: $5 a swap, $10 a day; or a plan with `buyMints`), in a World. */
async function rig(o: { buyMints?: Address[]; cap?: number; swap?: number } = {}) {
  const world = new World();
  const chain = new SquadsFollowChain({ rpc: world.rpc() as never, guardProgram: GUARD_PROGRAM });
  const plan = o.buyMints ? { feature: "plan" as const, buyMints: [...o.buyMints] } : {};
  const limits = { usdcDailyCapUsd: o.cap ?? 10, perSwapMaxUsd: o.swap ?? 5 };
  const d = await chain.derive({ owner: OWNER, settings: SETTINGS, ...limits, ...plan });
  const account: FollowAccount = {
    ...plan,
    owner: OWNER,
    settings: SETTINGS,
    vault: d.vault,
    chiefKey: CHIEF,
    buyPolicy: await policyPda(SETTINGS, 1n),
    sellPolicy: await policyPda(SETTINGS, 2n),
    guardProgram: GUARD_PROGRAM,
    stopFlag: d.guard.stopFlag,
    lookupTable: TABLE,
    ...limits,
    createdAt: "2026-12-05T00:00:00.000Z",
    createdSignatures: [],
  };
  world.accounts.set(SETTINGS, { data: settingsBytes(2n), owner: SQUADS_PROGRAM });
  world.accounts.set(account.buyPolicy, { data: policyBytes(d.buy, 1n), owner: SQUADS_PROGRAM });
  world.accounts.set(account.sellPolicy, { data: policyBytes(d.sell, 2n), owner: SQUADS_PROGRAM });
  world.accounts.set(d.guard.stopFlag, { data: Uint8Array.from([...new Writer().pubkey(d.stopMint).pubkey(OWNER).u64(0n).done(), ...new Uint8Array(93)]), owner: TOKEN_PROGRAM });
  world.accounts.set(d.guard.scratch, { data: new Uint8Array(96), owner: GUARD_PROGRAM });
  const tableAddrs = chain.tableAddresses(d, d.firstBuyPolicy, address(account.sellPolicy));
  world.accounts.set(TABLE, { data: tableBytes(tableAddrs), owner: LOOKUP_TABLE_PROGRAM });
  world.tables.set(TABLE, tableAddrs);
  /** Lands `built` in the World as Squads would: the old buy permission gone (when the transaction removes it), the new
   * one stored as the transaction grants it, the settings' policy number moved on. */
  const land = async (from: FollowAccount, built: { transaction: string; account?: FollowAccount; more?: boolean }) => {
    const ixs = decode(built.transaction).squads;
    if (ixs.some((x) => x.remove)) world.accounts.delete(from.buyPolicy);
    if (built.account) {
      const nd = await chain.derive(built.account);
      world.accounts.set(built.account.buyPolicy, { data: policyBytes(nd.buy, 3n), owner: SQUADS_PROGRAM });
      world.accounts.set(SETTINGS, { data: settingsBytes(3n), owner: SQUADS_PROGRAM });
    }
  };
  return { world, chain, account, d, land };
}

/** The transaction's fee payer, its signers, and its Squads settings changes (each one action: a removal or a creation). */
function decode(wire: string) {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wire));
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  if (msg.version !== 0) throw new Error("not version 0");
  const keys = msg.staticAccounts;
  const squads = msg.instructions
    .filter((ix) => keys[ix.programAddressIndex] === SQUADS_PROGRAM)
    .map((ix) => {
      const data = Uint8Array.from(ix.data ?? []);
      const action = data.subarray(8 + 1 + 4, data.length - 1); // disc, signer count, one-action vec, memo none
      return { data, accounts: (ix.accountIndices ?? []).map((i) => keys[i]), remove: action[0] === 9, create: action[0] === 7, action };
    });
  return { size: getTransactionEncoder().encode(tx).length, feePayer: keys[0], signers: keys.slice(0, msg.header.numSignerAccounts), squads };
}

const limits = (usdcDailyCapUsd: number, perSwapMaxUsd: number) => ({ usdcDailyCapUsd, perSwapMaxUsd });

describe("owner action \"limits\": the new buy permission", () => {
  it("Breakout, $5 a swap and $10 a day to $15 and $50: one owner-signed transaction, the removal then the new permission", async () => {
    const { chain, account, d } = await rig();
    const built = await chain.ownerAction({ account, kind: "limits", ...limits(50, 15) });
    expect(built.more).toBeUndefined();
    const next = built.account!;
    // The new permission is Squads' next policy (3); only it and the two limits differ from the account as it was.
    expect(next.buyPolicy).toBe(await policyPda(SETTINGS, 3n));
    expect(next).toEqual({ ...account, buyPolicy: next.buyPolicy, usdcDailyCapUsd: 50, perSwapMaxUsd: 15 });
    const tx = decode(built.transaction);
    expect(tx.feePayer).toBe(OWNER);
    expect(tx.signers).toEqual([OWNER]);
    expect(tx.squads.map((x) => (x.remove ? "remove" : x.create ? "create" : "?"))).toEqual(["remove", "create"]);
    // Byte for byte: the removal of the old buy permission, then buyPolicy() with the new numbers, created for the
    // Chief key alone, rent paid by the owner. Nothing else is in the transaction.
    const want = buyPolicy({ vault: d.vault, vaultUsdc: d.vaultUsdc, guard: d.guard, perSwapMaxRaw: usdToRaw(15), dailyCapRaw: usdToRaw(50) });
    const removeIx = settingsSyncIx({ settings: SETTINGS, rentPayer: OWNER, signers: [OWNER], actions: [policyRemoveAction(address(account.buyPolicy))], extra: [address(account.buyPolicy)] });
    const createIx = settingsSyncIx({ settings: SETTINGS, rentPayer: OWNER, signers: [OWNER], actions: [policyCreateAction({ seed: 3n, creation: want, signers: [CHIEF] })], extra: [next.buyPolicy as Address] });
    expect(tx.squads.map((x) => x.data)).toEqual([Uint8Array.from(removeIx.data!), Uint8Array.from(createIx.data!)]);
    expect(tx.squads.map((x) => x.accounts)).toEqual([removeIx.accounts!.map((a) => a.address), createIx.accounts!.map((a) => a.address)]);
    expect(tx.size).toBeLessThanOrEqual(TX_LIMIT_V0);
  });

  it("differs from the old permission only in the guard's per-swap maximum (both hooks) and the daily spending limit", async () => {
    const { d } = await rig();
    const old = buyPolicy({ vault: d.vault, vaultUsdc: d.vaultUsdc, guard: d.guard, perSwapMaxRaw: usdToRaw(5), dailyCapRaw: usdToRaw(10) });
    const now = buyPolicy({ vault: d.vault, vaultUsdc: d.vaultUsdc, guard: d.guard, perSwapMaxRaw: usdToRaw(15), dailyCapRaw: usdToRaw(50) });
    expect(now.constraints).toEqual(old.constraints);
    expect({ ...now.preHook!, data: null }).toEqual({ ...old.preHook!, data: null });
    expect({ ...now.postHook!, data: null }).toEqual({ ...old.postHook!, data: null });
    expect(now.preHook!.data).toEqual(guardHookData(0, d.guard.bump, 15_000_000n));
    expect(now.postHook!.data).toEqual(guardHookData(1, d.guard.bump, 15_000_000n));
    expect(now.spendingLimits).toEqual([{ ...old.spendingLimits[0], maxPerPeriod: 50_000_000n }]);
    // The guard's hook data never names a permission: its scratch account and stop flag are the vault's and the owner's.
    expect(now.preHook!.accountConstraints).toEqual([{ index: 2, keys: [d.guard.stopFlag] }]);
  });

  it("once landed, read() finds the new permission exactly as granted; one holding the old numbers is a problem", async () => {
    const { world, chain, account, d, land } = await rig();
    expect((await chain.read(account)).problems).toEqual([]);
    const built = await chain.ownerAction({ account, kind: "limits", ...limits(50, 15) });
    await land(account, built);
    const next = built.account!;
    expect((await chain.read(next)).problems).toEqual([]);
    // The lookup table still holds the first buy permission's address: that is what read() checks it against.
    expect(world.tables.get(TABLE)).toContain(account.buyPolicy);
    expect(world.tables.get(TABLE)).not.toContain(next.buyPolicy);
    // The old account record now reads its buy permission as gone, and the new one as a permission it doesn't name.
    const stale = await chain.read(account);
    expect(stale.problems).toEqual(["buy permission: not in place", `another permission is in place on this account (number 3, ${next.buyPolicy}): Remove the key removes every permission`]);
    expect(stale.permissions).toEqual({ live: [next.buyPolicy, account.sellPolicy], complete: true });
    // The permission at the new address with the old numbers is not what was granted.
    world.accounts.set(next.buyPolicy, { data: policyBytes(d.buy, 3n), owner: SQUADS_PROGRAM });
    expect((await chain.read(next)).problems).toEqual(["buy permission: rules or hooks differ from what was granted", "buy permission: spending limit differs from what was granted"]);
  });

  it("lowering works the same way ($5 and $10 to $2 and $4)", async () => {
    const { chain, account, land } = await rig();
    const built = await chain.ownerAction({ account, kind: "limits", ...limits(4, 2) });
    expect(built.account).toMatchObject({ usdcDailyCapUsd: 4, perSwapMaxUsd: 2 });
    await land(account, built);
    expect((await chain.read(built.account!)).problems).toEqual([]);
  });

  it("a plan keeps its tokens; seven tokens take two transactions (the removal first, then the same call gives the new one)", async () => {
    const seven = [JUP_MINT, BONK, ...(await Promise.all(Array.from({ length: 5 }, async () => (await generateKeyPairSigner()).address)))];
    const { chain, account, land, d } = await rig({ buyMints: seven });
    const first = await chain.ownerAction({ account, kind: "limits", ...limits(40, 20) });
    expect(first.more).toBe(true);
    expect(first.account).toBeUndefined();
    expect(decode(first.transaction).squads.map((x) => x.remove)).toEqual([true]);
    await land(account, first);
    const second = await chain.ownerAction({ account, kind: "limits", ...limits(40, 20) });
    expect(second.more).toBeUndefined();
    expect(decode(second.transaction).squads.map((x) => x.create)).toEqual([true]);
    expect(second.account).toEqual({ ...account, buyPolicy: await policyPda(SETTINGS, 3n), usdcDailyCapUsd: 40, perSwapMaxUsd: 20 });
    expect(second.account!.buyMints).toEqual(seven);
    const want = buyPolicy({ vault: d.vault, vaultUsdc: d.vaultUsdc, guard: d.guard, perSwapMaxRaw: usdToRaw(20), dailyCapRaw: usdToRaw(40), buyMints: seven });
    expect(decode(second.transaction).squads[0]!.action).toEqual(policyCreateAction({ seed: 3n, creation: want, signers: [CHIEF] }));
    await land(account, second);
    expect((await chain.read(second.account!)).problems).toEqual([]);
  });

  it("a plan with two tokens: one transaction", async () => {
    const { chain, account } = await rig({ buyMints: [JUP_MINT, BONK] });
    const built = await chain.ownerAction({ account, kind: "limits", ...limits(100, 100) });
    expect(built.more).toBeUndefined();
    expect(built.account!.buyMints).toEqual([JUP_MINT, BONK]);
  });

  it("\"tokens\" goes through the same replacement and still keeps the limits", async () => {
    const { chain, account } = await rig({ buyMints: [JUP_MINT] });
    const built = await chain.ownerAction({ account, kind: "tokens", buyMints: [BONK] });
    expect(built.account).toEqual({ ...account, buyPolicy: await policyPda(SETTINGS, 3n), buyMints: [BONK] });
  });
});

describe("owner action \"limits\": what is refused", () => {
  it("the bounds: at least $1 a swap, no more than the daily cap; Breakout up to $1,000 a day and $250 a swap; a plan up to its beta limit; whole cents", async () => {
    const { chain, account } = await rig();
    const refused = (cap: number, swap: number) => chain.ownerAction({ account, kind: "limits", ...limits(cap, swap) });
    await expect(refused(10, 0.99)).rejects.toThrow("the most per swap must be between $1 and $250");
    await expect(refused(0.5, 0.5)).rejects.toThrow("the daily cap must be between $1 and $1,000");
    await expect(refused(1_000.01, 5)).rejects.toThrow("the daily cap must be between $1 and $1,000");
    await expect(refused(1_000, 250.01)).rejects.toThrow("the most per swap must be between $1 and $250");
    await expect(refused(20, 21)).rejects.toThrow("the most per swap can't be more than the daily cap");
    await expect(refused(10, 5)).rejects.toThrow("these are already the account's limits: nothing to change");
    await expect(refused(10.005, 5)).rejects.toThrow("whole cents");
    await expect(refused(Number.NaN, 5)).rejects.toThrow("give the new daily cap");
    await expect(chain.ownerAction({ account, kind: "limits" })).rejects.toThrow("give the new daily cap");
    expect((await refused(1_000, 250)).account).toMatchObject({ usdcDailyCapUsd: 1_000, perSwapMaxUsd: 250 });
    expect((await refused(10, 1)).account).toMatchObject({ usdcDailyCapUsd: 10, perSwapMaxUsd: 1 });
    expect((await refused(12.34, 5.67)).account).toMatchObject({ usdcDailyCapUsd: 12.34, perSwapMaxUsd: 5.67 });
    const p = await rig({ buyMints: [BONK] });
    await expect(p.chain.ownerAction({ account: p.account, kind: "limits", ...limits(PLAN_MAX_DEPOSIT_USD + 1, 5) })).rejects.toThrow(`between $1 and $${PLAN_MAX_DEPOSIT_USD} while plans are in beta`);
  });

  it("the same refusals word for word from limitsRefusal (the desk's check)", () => {
    expect(limitsRefusal(undefined, limits(10, 5), limits(10, 5))).toBe("these are already the account's limits: nothing to change");
    expect(limitsRefusal(undefined, limits(10, 5), limits(50, 15))).toBe(null);
    expect(limitsRefusal("plan", null, limits(100, 100))).toBe(null);
    expect(limitsRefusal("plan", null, limits(101, 5))).toMatch(/while plans are in beta/);
    expect(limitsRefusal(undefined, null, { usdcDailyCapUsd: "50", perSwapMaxUsd: 15 })).toMatch(/give the new daily cap/);
  });

  it("after a revoke (the sell permission is gone): refused, nothing built", async () => {
    const { world, chain, account } = await rig();
    world.accounts.delete(account.sellPolicy);
    world.accounts.delete(account.buyPolicy);
    await expect(chain.ownerAction({ account, kind: "limits", ...limits(50, 15) })).rejects.toThrow("revoked");
  });

  it("a newer buy permission the account has no record of: refused, so there are never two", async () => {
    const { world, chain, account, land } = await rig();
    const built = await chain.ownerAction({ account, kind: "limits", ...limits(50, 15) });
    await land(account, built); // landed, but (say) its end was never recorded: the account still names policy 1
    await expect(chain.ownerAction({ account, kind: "limits", ...limits(50, 15) })).rejects.toThrow(/newer buy permission than the one on record/);
    // The real second step of a two-part change is not refused: there the newest policy is the removed one.
    world.accounts.delete(built.account!.buyPolicy);
    world.accounts.set(SETTINGS, { data: settingsBytes(3n), owner: SQUADS_PROGRAM });
    expect((await chain.ownerAction({ account: { ...account, buyPolicy: built.account!.buyPolicy }, kind: "limits", ...limits(40, 20) })).account!.buyPolicy).toBe(await policyPda(SETTINGS, 4n));
  });

  it("a smart account with another signer: refused (the owner must be its only signer)", async () => {
    const { world, chain, account } = await rig();
    world.accounts.set(SETTINGS, { data: settingsBytes(2n, [OWNER, CHIEF]), owner: SQUADS_PROGRAM });
    await expect(chain.ownerAction({ account, kind: "limits", ...limits(50, 15) })).rejects.toThrow("signers other than the owner");
  });
});

// ------------------------------------------------------------------------------------------------ transaction size

/**
 * A Jupiter shared_accounts_route_v2 swap for the vault, shaped as Jupiter builds it under JUPITER_BUILD_HINTS: the 12
 * fixed accounts (program authority, the vault, its source and destination token accounts, Jupiter's two own token
 * accounts, both mints, both token programs, the event authority, Jupiter) and `pool` accounts of a one-hop route, all
 * but the vault's own accounts in Jupiter's lookup table, as its answers give them.
 */
async function sharedRoute(vault: Address, inMint: Address, outMint: Address, inRaw: bigint, quotedOut: bigint, pool: number): Promise<{ build: JupBuild; table: Address[] }> {
  const key = async () => (await generateKeyPairSigner()).address;
  const src = await ataOf(vault, inMint);
  const dst = await ataOf(vault, outMint);
  const jupOwn = [await key(), await key()];
  const programAuthority = await key();
  const eventAuthority = await key();
  const pools = await Promise.all(Array.from({ length: pool }, key));
  const acc = (pubkey: string, isWritable = false, isSigner = false) => ({ pubkey, isSigner, isWritable });
  const accounts = [
    acc(programAuthority),
    acc(vault, false, true),
    acc(src, true),
    acc(jupOwn[0]!, true),
    acc(jupOwn[1]!, true),
    acc(dst, true),
    acc(inMint),
    acc(outMint),
    acc(TOKEN_PROGRAM),
    acc(TOKEN_PROGRAM),
    acc(eventAuthority),
    acc(JUPITER),
    ...pools.map((p, i) => acc(p, i % 2 === 0)),
  ];
  // id, in amount, quoted out, slippage 50 bps, no fees, then a one-step route plan (as Jupiter's bytes run, ~12 bytes).
  const w = new Writer().bytes(SHARED_ACCOUNTS_ROUTE_V2).u8(1).u64(inRaw).u64(quotedOut).u16(50).u16(0).u16(0).u32(1).bytes(new Uint8Array([17, 0, 0, 0, 100, 0, 1, 0]));
  const build: JupBuild = {
    inputMint: inMint,
    outputMint: outMint,
    inAmount: inRaw.toString(),
    outAmount: quotedOut.toString(),
    otherAmountThreshold: ((quotedOut * 995n) / 1000n).toString(),
    swapMode: "ExactIn",
    slippageBps: 50,
    priceImpactPct: 0.001,
    routeLabels: ["Whirlpool"],
    computeBudgetInstructions: [],
    setupInstructions: [],
    swapInstruction: { programId: JUPITER, accounts, data: b64(w.done()) },
    cleanupInstruction: null,
    otherInstructions: [],
    tipInstruction: null,
    lookupTables: [JUP_TABLE],
    transactionVersion: 0,
  };
  return { build, table: [programAuthority, ...jupOwn, eventAuthority, JUPITER, inMint, outMint, TOKEN_PROGRAM, ...pools] as Address[] };
}

describe("a swap after the buy permission was replaced (its address no longer in the account's lookup table)", () => {
  // Pool accounts in the one-hop routes Jupiter gives under maxAccounts 14 (measured on the copy: 1,006 to 1,137 bytes
  // for the probe with the table); 14 is the most the hints let through, the case closest to the limit.
  for (const pool of [8, 11, 14]) {
    it(`a Breakout copy buy and the sell probe still fit 1,232 bytes (one-hop route, ${pool} pool accounts)`, async () => {
      const { world, chain, account, land } = await rig();
      const buy = await sharedRoute(address(account.vault), USDC, BONK, 15_000_000n, 900_000_000n, pool);
      const sell = await sharedRoute(address(account.vault), BONK, USDC, 900_000_000n, 14_800_000n, pool);
      world.tables.set(JUP_TABLE, [...new Set([...buy.table, ...sell.table])]);
      world.accounts.set(await ataOf(address(account.vault), BONK), { data: new Uint8Array(165), owner: TOKEN_PROGRAM }); // the vault's BONK account exists
      const swap = (a: FollowAccount) => chain.policySwap({ account: a, side: "buy", swap: buy.build, memo: "chief-follow:v1 trade=123456 t=abcdef12", computeUnits: 400_000, microLamports: 50_000 });
      const probe = (a: FollowAccount) => chain.policyProbe({ account: a, buy: buy.build, sell: sell.build, memo: "chief-follow:v1 probe trade=123456 t=abcdef12", computeUnits: 1_400_000 });
      const before = { swap: decode((await swap(account)).transaction).size, probe: decode((await probe(account)).transaction).size };
      const built = await chain.ownerAction({ account, kind: "limits", ...limits(50, 15) });
      await land(account, built);
      const next = built.account!;
      const after = { swap: decode((await swap(next)).transaction).size, probe: decode((await probe(next)).transaction).size };
      // The new buy permission is written out in full (32 bytes) instead of a 1-byte index into the account's table.
      expect(after.swap - before.swap).toBe(31);
      expect(after.probe - before.probe).toBe(31);
      expect(after.swap).toBeLessThanOrEqual(TX_LIMIT_V0);
      expect(after.probe).toBeLessThanOrEqual(TX_LIMIT_V0);
      // eslint-disable-next-line no-console
      console.log(`size, ${pool} pool accounts: swap ${before.swap} -> ${after.swap} bytes, probe ${before.probe} -> ${after.probe} bytes (limit ${TX_LIMIT_V0})`);
    });
  }
});

// ------------------------------------------------------------------------------------------------ revoke

/** The policy addresses a revoke removes, in its order (the settings changes' extra accounts). */
function removed(wire: string): string[] {
  const t = decode(wire);
  return t.squads.flatMap((x) => {
    const n = new DataView(x.data.buffer, x.data.byteOffset).getUint32(9, true);
    expect(Array.from({ length: n }, (_, i) => x.data[13 + i * 33])).toEqual(Array(n).fill(9)); // remove actions only
    return x.accounts.slice(5); // settings, rent payer, system, Squads, the owner; then the policies
  });
}

describe("owner action \"revoke\" removes every live permission of the account", () => {
  it("a normal account: exactly its two permissions, the buy permission first, owner-signed, one transaction", async () => {
    const { chain, account } = await rig();
    const built = await chain.ownerAction({ account, kind: "revoke" });
    expect(built.more).toBeUndefined();
    expect(removed(built.transaction)).toEqual([account.buyPolicy, account.sellPolicy]);
    const tx = decode(built.transaction);
    expect(tx.feePayer).toBe(OWNER);
    expect(tx.signers).toEqual([OWNER]);
  });

  it("after a change: the permission on record, never the removed one", async () => {
    const { chain, account, land } = await rig();
    const built = await chain.ownerAction({ account, kind: "limits", ...limits(50, 15) });
    await land(account, built);
    expect(removed((await chain.ownerAction({ account: built.account!, kind: "revoke" })).transaction)).toEqual([built.account!.buyPolicy, account.sellPolicy]);
  });

  it("a buy permission the record doesn't name (a change landed but never recorded): removed too", async () => {
    const { chain, account, land } = await rig();
    const built = await chain.ownerAction({ account, kind: "limits", ...limits(50, 15) });
    await land(account, built); // the record still names policy 1, which is gone; policy 3 is live
    expect(removed((await chain.ownerAction({ account, kind: "revoke" })).transaction)).toEqual([built.account!.buyPolicy, account.sellPolicy]);
  });

  it("an older one still live beside the one on record (a stale create landed): both buy permissions, then the sell permission", async () => {
    const { world, chain, account, d } = await rig();
    const stray = await policyPda(SETTINGS, 3n);
    world.accounts.set(stray, { data: policyBytes(d.buy, 3n), owner: SQUADS_PROGRAM });
    world.accounts.set(SETTINGS, { data: settingsBytes(3n), owner: SQUADS_PROGRAM });
    expect(removed((await chain.ownerAction({ account, kind: "revoke" })).transaction)).toEqual([stray, account.buyPolicy, account.sellPolicy]);
    expect((await chain.read(account)).problems).toEqual([`another permission is in place on this account (number 3, ${stray}): Remove the key removes every permission`]);
  });

  it("more than fit one transaction: as many as fit, buy permissions first, the sell permission last; the rest after it lands", async () => {
    const { world, chain, account, d } = await rig();
    const n = 30n;
    for (let seed = 3n; seed <= n; seed++) world.accounts.set(await policyPda(SETTINGS, seed), { data: policyBytes(d.buy, seed), owner: SQUADS_PROGRAM });
    world.accounts.set(SETTINGS, { data: settingsBytes(n), owner: SQUADS_PROGRAM });
    const first = await chain.ownerAction({ account, kind: "revoke" });
    expect(first.more).toBe(true);
    const gone = removed(first.transaction);
    expect(gone.length).toBeGreaterThan(10);
    expect(gone[0]).toBe(await policyPda(SETTINGS, n)); // newest first
    expect(gone).not.toContain(account.sellPolicy);
    expect(decode(first.transaction).size).toBeLessThanOrEqual(TX_LIMIT_V0);
    // Each landed part leaves fewer; the last part holds the sell permission, and together they removed all n.
    const all = [...gone];
    let last = first;
    for (let round = 0; last.more && round < 5; round++) {
      for (const x of removed(last.transaction)) world.accounts.delete(x);
      last = await chain.ownerAction({ account, kind: "revoke" });
      all.push(...removed(last.transaction));
    }
    expect(last.more).toBeUndefined();
    expect(all.at(-1)).toBe(account.sellPolicy);
    expect(all.filter((x) => x === account.sellPolicy)).toHaveLength(1);
    expect(new Set(all).size).toBe(Number(n));
    expect(all.length).toBe(Number(n));
    // eslint-disable-next-line no-console
    console.log(`revoke: ${gone.length} removals fit one transaction (${decode(first.transaction).size} bytes)`);
  });

  it("only permissions naming the trading key count: the owner's own policy is left alone and not reported", async () => {
    const { world, chain, account, d } = await rig();
    const own = await policyPda(SETTINGS, 3n);
    world.accounts.set(own, { data: policyBytes(d.buy, 3n, { signers: [OWNER] }), owner: SQUADS_PROGRAM });
    world.accounts.set(SETTINGS, { data: settingsBytes(3n), owner: SQUADS_PROGRAM });
    expect(removed((await chain.ownerAction({ account, kind: "revoke" })).transaction)).toEqual([account.buyPolicy, account.sellPolicy]);
    const r = await chain.read(account);
    expect(r.problems).toEqual([]);
    expect(r.permissions).toEqual({ live: [account.buyPolicy, account.sellPolicy], complete: true });
  });

  it("one naming the key whose rent goes elsewhere: left out of the removal (so it can't fail the rest), reported plainly", async () => {
    const { world, chain, account, d } = await rig();
    const theirs = await policyPda(SETTINGS, 3n);
    const other = (await generateKeyPairSigner()).address;
    world.accounts.set(theirs, { data: policyBytes(d.buy, 3n, { rent: other }), owner: SQUADS_PROGRAM });
    world.accounts.set(SETTINGS, { data: settingsBytes(3n), owner: SQUADS_PROGRAM });
    expect(removed((await chain.ownerAction({ account, kind: "revoke" })).transaction)).toEqual([account.buyPolicy, account.sellPolicy]);
    const r = await chain.read(account);
    expect(r.problems).toEqual([`a permission naming the trading key is in place that Remove the key can't remove (number 3, ${theirs}; its rent goes to ${other}): remove it with that account in Squads`]);
    expect(r.permissions.live).toEqual([theirs, account.buyPolicy, account.sellPolicy]);
    // Once the two on record are gone, only it is left: refused in those words, nothing built.
    world.accounts.delete(account.buyPolicy);
    world.accounts.delete(account.sellPolicy);
    await expect(chain.ownerAction({ account, kind: "revoke" })).rejects.toThrow("Remove the key can't remove");
  });

  it("more policy numbers than the cap (256): only the two on record, reported, never confirmable as revoked; Revoke still builds", async () => {
    const { world, chain, account } = await rig();
    world.accounts.set(SETTINGS, { data: settingsBytes(300n), owner: SQUADS_PROGRAM });
    expect(removed((await chain.ownerAction({ account, kind: "revoke" })).transaction)).toEqual([account.buyPolicy, account.sellPolicy]);
    const r = await chain.read(account);
    expect(r.problems).toEqual(["the smart account has 300 permission numbers, more than Chief looks through (256): only the two on record were checked"]);
    expect(r.permissions).toEqual({ live: [account.buyPolicy, account.sellPolicy], complete: false });
    world.accounts.delete(account.buyPolicy);
    world.accounts.delete(account.sellPolicy);
    expect((await chain.read(account)).permissions).toEqual({ live: [], complete: false });
  });

  it("nothing live: refused, nothing built; settings unreadable: the two on record, never a refusal for that", async () => {
    const { world, chain, account } = await rig();
    world.accounts.set(SETTINGS, { data: Uint8Array.of(1, 2, 3), owner: SQUADS_PROGRAM });
    expect(removed((await chain.ownerAction({ account, kind: "revoke" })).transaction)).toEqual([account.buyPolicy, account.sellPolicy]);
    expect((await chain.read(account)).permissions.complete).toBe(false);
    world.accounts.delete(account.buyPolicy);
    world.accounts.delete(account.sellPolicy);
    await expect(chain.ownerAction({ account, kind: "revoke" })).rejects.toThrow("no permission is in place on this account: nothing to remove");
  });
});

describe("round 4: read() and Revoke on what they can't be sure of", () => {
  it("the two requests of one read disagree about a permission on record: complete false, said, proves nothing", async () => {
    const { world, chain: _c, account } = await rig();
    world.accounts.set(SETTINGS, { data: settingsBytes(3n), owner: SQUADS_PROGRAM }); // a change happened once: the scan runs
    const base = world.rpc();
    let calls = 0;
    const rpc = {
      ...base,
      getMultipleAccounts: (list: string[], cfg: { encoding: string }) => {
        calls++;
        // A lagging node: the second request no longer sees the buy permission the first one saw.
        if (calls === 2) world.accounts.delete(account.buyPolicy);
        return base.getMultipleAccounts(list, cfg);
      },
    };
    const chain = new SquadsFollowChain({ rpc: rpc as never, guardProgram: GUARD_PROGRAM });
    const r = await chain.read(account);
    expect(r.permissions.complete).toBe(false);
    expect(r.problems).toContain("the account's permissions read differently within one read: read again on the next pass");
  });

  it("a policy of these settings Squads holds that can't be read: counted, reported, never in a removal", async () => {
    const { world, chain, account } = await rig();
    const odd = await policyPda(SETTINGS, 3n);
    world.accounts.set(odd, { data: Uint8Array.of(9, 9, 9, 9), owner: SQUADS_PROGRAM });
    world.accounts.set(SETTINGS, { data: settingsBytes(3n), owner: SQUADS_PROGRAM });
    expect(removed((await chain.ownerAction({ account, kind: "revoke" })).transaction)).toEqual([account.buyPolicy, account.sellPolicy]);
    const r = await chain.read(account);
    expect(r.problems).toEqual([`a permission on this account can't be read (number 3, ${odd}): Chief can't tell whether it names the trading key, so it can't confirm the account is revoked; look at it in Squads`]);
    expect(r.permissions.live).toContain(odd);
    world.accounts.delete(account.buyPolicy);
    world.accounts.delete(account.sellPolicy);
    expect((await chain.read(account)).permissions).toEqual({ live: [odd], complete: true });
    await expect(chain.ownerAction({ account, kind: "revoke" })).rejects.toThrow("can't be read");
  });
});
