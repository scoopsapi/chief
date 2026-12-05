// Unit tests for the Danger Zone's on-chain encoders (src/core/squads/): every byte layout checked against Squads' and
// the guard's published layouts, written out here by hand, and the two permissions' rules one by one.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  AccountRole,
  address,
  createAddressWithSeed,
  generateKeyPairSigner,
  getAddressEncoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  type Address,
  type Instruction,
} from "@solana/kit";
import { decodeRouteArgs, ROUTE_ACCOUNTS, SHARED_ACCOUNTS_ROUTE_V2, toKitInstruction, parseBuild } from "../src/core/jupiter";
import {
  buyConstraint,
  buyPolicy,
  checkSwap,
  compileInner,
  createAccountWithSeedIx,
  createSmartAccountIx,
  decodePolicy,
  DISC,
  encodeAccountConstraint,
  encodeDataConstraint,
  encodeHook,
  encodePolicyCore,
  encodePolicyCreation,
  fromHex,
  guardHook,
  guardHookAccounts,
  guardHookData,
  guardInitIx,
  HOOK_AUTHORITY,
  hexOf,
  JUPITER,
  policyCreateAction,
  programConfigPda,
  policyExecIx,
  policyProblems,
  policyRemoveAction,
  Reader,
  sellConstraint,
  sellPolicy,
  settingsProblems,
  settingsSyncIx,
  SHARED_ROUTE,
  SQUADS_PROGRAM,
  SquadsFollowChain,
  stopFlagMint,
  stopFlagSeed,
  SYSTEM_PROGRAM,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  usdToRaw,
  lookupTableProblems,
  lookupTableState,
  createLookupTableIx,
  extendLookupTableIx,
  lookupTablePda,
  LOOKUP_TABLE_PROGRAM,
  USDC,
  vaultExecIx,
  vaultPda,
  Writer,
  type PolicyCreation,
} from "../src/core/squads";
import jupUsdc from "./fixtures/jupiter-build-jup-usdc.json";

const enc = getAddressEncoder();
const pk = (a: string) => hexOf(enc.encode(a as Address));
const hex = (b: ArrayLike<number>) => hexOf(b);
const u16 = (v: number) => hexOf([v & 0xff, v >> 8]);
const u32 = (v: number) => hexOf(new Uint8Array(new Uint32Array([v]).buffer));
const u64 = (v: bigint | number) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(v), true);
  return hexOf(b);
};
const anchor = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

// Fixed stand-in addresses (any valid base58 keys).
const VAULT = address("F8hdWz65btXZXDYJQLdAa996omqSBx3rkVr6rsb3cMuN");
const VAULT_USDC = address("FPKDWVEfCX9tHM8au3yAvvJmob2BeVV6ENVi7bHHDxHT");
const GUARD_PROGRAM = address("D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf");
const SCRATCH = address("8dKhykAqA2h5r2B53kACK4Wg4JbL8foeVCD5dJKiPbxi");
const FLAG = address("59v2cSbCsnyaWymLnsq6TWzE6cEN5KJYNTBNrcP4smRH");
const CHIEF = address("C2aS3r6sPSVmXrLHTNdjDEpm5XjF1hKgvw2YXhk47mHR");
const OWNER = address("6U91aKa8pmMxkJwBCfPTmUEfZi6dHe7DcFq2ALvB2tbB");
const SETTINGS = address("CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK");
const GUARD = { program: GUARD_PROGRAM, scratch: SCRATCH, bump: 254, stopFlag: FLAG };

describe("discriminators", () => {
  it("are Anchor's sha256 prefixes", () => {
    expect(hex(DISC.createSmartAccount)).toBe(anchor("global:create_smart_account"));
    expect(hex(DISC.executeSettingsTransactionSync)).toBe(anchor("global:execute_settings_transaction_sync"));
    expect(hex(DISC.executeTransactionSyncV2)).toBe(anchor("global:execute_transaction_sync_v2"));
    expect(hex(DISC.settings)).toBe(anchor("account:Settings"));
    expect(hex(DISC.programConfig)).toBe(anchor("account:ProgramConfig"));
    expect(hex(DISC.policy)).toBe(anchor("account:Policy"));
    expect(hex(SHARED_ACCOUNTS_ROUTE_V2)).toBe(anchor("global:shared_accounts_route_v2"));
  });
});

describe("Writer and Reader", () => {
  it("write little-endian Borsh values and read them back", () => {
    const b = new Writer().u8(1).u16(0x1234).u32(7).u64(2n ** 63n).i64(-2n).u128(2n ** 100n + 5n).bool(true).vecU8([9, 8]).opt<number>(null, (w, v) => w.u8(v)).opt(3, (w, v) => w.u8(v)).pubkey(VAULT).done();
    expect(hex(b.subarray(0, 3))).toBe("013412");
    const r = new Reader(b);
    expect([r.u8(), r.u16(), r.u32(), r.u64(), r.i64(), r.u128(), r.bool()]).toEqual([1, 0x1234, 7, 2n ** 63n, -2n, 2n ** 100n + 5n, true]);
    expect([...r.vecU8()]).toEqual([9, 8]);
    expect(r.opt((r) => r.u8())).toBe(null);
    expect(r.opt((r) => r.u8())).toBe(3);
    expect(r.pubkey()).toBe(VAULT);
    expect(r.left).toBe(0);
    expect(() => r.u8()).toThrow(/past the end/);
  });
  it("refuses values out of range", () => {
    expect(() => new Writer().u8(256)).toThrow();
    expect(() => new Writer().u16(-1)).toThrow();
    expect(() => new Writer().u64(-1n)).toThrow();
    expect(() => new Writer().u64(2n ** 64n)).toThrow();
    expect(() => new Writer().u128(2n ** 128n)).toThrow();
    expect(() => fromHex("abc")).toThrow();
  });
});

describe("Squads constraint encoders", () => {
  it("DataConstraint: u64 offset, DataValue tag and value, operator", () => {
    const one = (c: Parameters<typeof encodeDataConstraint>[1]) => hex(encodeDataConstraint(new Writer(), c).done());
    expect(one({ offset: 27, value: { kind: "u16", v: 0 }, op: "eq" })).toBe(u64(27) + "01" + u16(0) + "00");
    expect(one({ offset: 25, value: { kind: "u16", v: 1000 }, op: "lte" })).toBe(u64(25) + "01" + u16(1000) + "05");
    expect(one({ offset: 1, value: { kind: "u8", v: 9 }, op: "gt" })).toBe(u64(1) + "00" + "09" + "02");
    expect(one({ offset: 2, value: { kind: "u32", v: 5 }, op: "ne" })).toBe(u64(2) + "02" + u32(5) + "01");
    expect(one({ offset: 3, value: { kind: "u64", v: 6n }, op: "gte" })).toBe(u64(3) + "03" + u64(6) + "03");
    expect(one({ offset: 4, value: { kind: "u128", v: 1n }, op: "lt" })).toBe(u64(4) + "04" + u64(1) + u64(0) + "04");
    expect(one({ offset: 0, value: { kind: "bytes", v: Uint8Array.of(0xaa, 0xbb) }, op: "eq" })).toBe(u64(0) + "05" + u32(2) + "aabb" + "00");
    expect(() => one({ offset: 0, value: { kind: "bytes", v: Uint8Array.of(1) }, op: "lte" })).toThrow(/eq or ne/);
  });
  it("AccountConstraint: index, Pubkey(Vec) or AccountData(Vec), Option owner", () => {
    const one = (c: Parameters<typeof encodeAccountConstraint>[1]) => hex(encodeAccountConstraint(new Writer(), c).done());
    expect(one({ index: 1, keys: [VAULT] })).toBe("01" + "00" + u32(1) + pk(VAULT) + "00");
    expect(one({ index: 9, keys: [TOKEN_PROGRAM, TOKEN_2022_PROGRAM], owner: SYSTEM_PROGRAM })).toBe("09" + "00" + u32(2) + pk(TOKEN_PROGRAM) + pk(TOKEN_2022_PROGRAM) + "01" + pk(SYSTEM_PROGRAM));
    expect(one({ index: 5, data: [{ offset: 32, value: { kind: "bytes", v: enc.encode(VAULT) as Uint8Array }, op: "eq" }] })).toBe(
      "05" + "01" + u32(1) + u64(32) + "05" + u32(32) + pk(VAULT) + "00" + "00",
    );
    expect(() => one({ index: 0, keys: [] })).toThrow();
    expect(() => one({ index: 0, data: [] })).toThrow();
  });
  it("Hook: extra accounts, constraints, data, program, pass inner", () => {
    const h = guardHook(GUARD, 1, { maxSource: 3_000_000n });
    expect(hex(encodeHook(new Writer(), h).done())).toBe(
      "03" + u32(1) + ("02" + "00" + u32(1) + pk(FLAG) + "00") + u32(14) + ("01" + "fe" + u64(3_000_000) + u32(0)) + pk(GUARD_PROGRAM) + "01",
    );
  });
  it("the guard's hook data is [phase][bump][max source u64][min gap u32]", () => {
    expect(hex(guardHookData(0, 7, 5n, 60))).toBe("00" + "07" + u64(5) + u32(60));
    expect(guardHookData(1, 255).length).toBe(14);
  });
});

describe("Jupiter's shared-accounts layout", () => {
  it("matches the route decoder in src/core/jupiter.ts", () => {
    expect(SHARED_ROUTE.authority).toBe(ROUTE_ACCOUNTS.authority);
    expect(SHARED_ROUTE.source).toBe(ROUTE_ACCOUNTS.source);
    expect(SHARED_ROUTE.destination).toBe(ROUTE_ACCOUNTS.destination);
    expect(SHARED_ROUTE.sourceMint).toBe(ROUTE_ACCOUNTS.sourceMint);
    expect(SHARED_ROUTE.destinationMint).toBe(ROUTE_ACCOUNTS.destinationMint);
    expect(SHARED_ROUTE.sourceTokenProgram).toBe(ROUTE_ACCOUNTS.sourceTokenProgram);
    expect(SHARED_ROUTE.destinationTokenProgram).toBe(ROUTE_ACCOUNTS.destinationTokenProgram);
    // The data offsets the permissions check are the ones decodeRouteArgs reads (a real /build answer, edited).
    const data = Uint8Array.from(getBase64Encoder().encode(jupUsdc.swapInstruction.data));
    const dv = new DataView(data.buffer);
    dv.setUint16(SHARED_ROUTE.dataOffset.slippageBps, 4321, true);
    dv.setUint16(SHARED_ROUTE.dataOffset.platformFeeBps, 17, true);
    dv.setUint16(SHARED_ROUTE.dataOffset.positiveSlippageBps, 23, true);
    dv.setBigUint64(SHARED_ROUTE.dataOffset.inAmount, 99n, true);
    const r = decodeRouteArgs(data)!;
    expect([r.slippageBps, r.platformFeeBps, r.positiveSlippageBps, r.inAmount]).toEqual([4321, 17, 23, 99n]);
  });
});

describe("the buy permission", () => {
  const c = buyConstraint({ vault: VAULT, vaultUsdc: VAULT_USDC });
  const byIndex = (i: number) => c.accounts.find((a) => a.index === i)!;
  it("names Jupiter's program only", () => expect(c.programId).toBe(JUPITER));
  it("pins the vault as the swap's authority, and USDC from the vault's USDC account", () => {
    expect(byIndex(1)).toEqual({ index: 1, keys: [VAULT] });
    expect(byIndex(2)).toEqual({ index: 2, keys: [VAULT_USDC] });
    expect(byIndex(6)).toEqual({ index: 6, keys: [USDC] });
  });
  it("requires the output account's owner field (offset 32) to be the vault, through a token program", () => {
    const d = byIndex(5) as { index: number; data: { offset: number; value: { kind: string; v: Uint8Array }; op: string }[] };
    expect(d.data).toHaveLength(1);
    expect(d.data[0].offset).toBe(32);
    expect(d.data[0].op).toBe("eq");
    expect(hex(d.data[0].value.v)).toBe(pk(VAULT));
    expect(byIndex(9)).toEqual({ index: 9, keys: [TOKEN_PROGRAM, TOKEN_2022_PROGRAM] });
  });
  it("requires shared_accounts_route_v2, no fees, slippage at most 10%", () => {
    expect(c.data.map((d) => [d.offset, d.value.kind, d.op])).toEqual([
      [0, "bytes", "eq"],
      [27, "u16", "eq"],
      [29, "u16", "eq"],
      [25, "u16", "lte"],
    ]);
    expect(hex((c.data[0].value as { v: Uint8Array }).v)).toBe("d19853937cfed8e9");
    expect(c.data.map((d) => ("v" in d.value && typeof d.value.v === "number" ? d.value.v : null))).toEqual([null, 0, 0, 1000]);
  });
  it("has the USDC daily cap and the guard before and after with the per-swap maximum", () => {
    const p = buyPolicy({ vault: VAULT, vaultUsdc: VAULT_USDC, guard: GUARD, perSwapMaxRaw: 3_000_000n, dailyCapRaw: 10_000_000n });
    expect(p.spendingLimits).toEqual([{ mint: USDC, period: "daily", maxPerPeriod: 10_000_000n }]);
    expect(hex(p.preHook!.data)).toBe(hex(guardHookData(0, 254, 3_000_000n)));
    expect(hex(p.postHook!.data)).toBe(hex(guardHookData(1, 254, 3_000_000n)));
    expect(p.preHook!.passInner && p.postHook!.passInner).toBe(true);
    expect(p.preHook!.accountConstraints).toEqual([{ index: 2, keys: [FLAG] }]);
    expect(() => buyPolicy({ vault: VAULT, vaultUsdc: VAULT_USDC, guard: GUARD, dailyCapRaw: 1n })).toThrow(/per-swap/);
    expect(() => buyPolicy({ vault: VAULT, vaultUsdc: VAULT_USDC, guard: GUARD, perSwapMaxRaw: 1n })).toThrow(/daily cap/);
  });
});

describe("the sell permission", () => {
  const c = sellConstraint({ vault: VAULT, vaultUsdc: VAULT_USDC });
  const byIndex = (i: number) => c.accounts.find((a) => a.index === i)!;
  it("pins the vault as authority, the output to the vault's USDC account, in USDC, through the token program", () => {
    expect(c.programId).toBe(JUPITER);
    expect(byIndex(1)).toEqual({ index: 1, keys: [VAULT] });
    expect(byIndex(5)).toEqual({ index: 5, keys: [VAULT_USDC] });
    expect(byIndex(7)).toEqual({ index: 7, keys: [USDC] });
    expect(byIndex(9)).toEqual({ index: 9, keys: [TOKEN_PROGRAM] });
    expect(byIndex(8)).toEqual({ index: 8, keys: [TOKEN_PROGRAM, TOKEN_2022_PROGRAM] });
  });
  it("sells only from a vault-owned token account that is not USDC", () => {
    const d = byIndex(2) as unknown as { data: { offset: number; value: { v: Uint8Array }; op: string }[] };
    expect(d.data.map((x) => [x.offset, x.op, hex(x.value.v)])).toEqual([
      [32, "eq", pk(VAULT)],
      [0, "ne", pk(USDC)],
    ]);
  });
  it("has no spending limit and no per-swap maximum, the guard before and after", () => {
    const p = sellPolicy({ vault: VAULT, vaultUsdc: VAULT_USDC, guard: GUARD });
    expect(p.spendingLimits).toEqual([]);
    expect(hex(p.preHook!.data)).toBe(hex(guardHookData(0, 254)));
    expect(hex(p.postHook!.data)).toBe(hex(guardHookData(1, 254)));
    expect(c.data.map((d) => d.offset)).toEqual([0, 27, 29, 25]);
  });
});

describe("policy creation and the stored policy", () => {
  const buy = buyPolicy({ vault: VAULT, vaultUsdc: VAULT_USDC, guard: GUARD, perSwapMaxRaw: 3_000_000n, dailyCapRaw: 10_000_000n });
  it("encodes PolicyCreationPayload::ProgramInteraction: tag 3, core, spending limits", () => {
    const b = encodePolicyCreation(buy);
    const core = encodePolicyCore(buy);
    expect(b[0]).toBe(3);
    expect(hex(b.subarray(1, 1 + core.length))).toBe(hex(core));
    expect(hex(b.subarray(1 + core.length))).toBe(u32(1) + pk(USDC) + u64(0) + "00" + "01" + u64(10_000_000));
    // core: account index 0, one constraint, both hooks present
    expect(core[0]).toBe(0);
    expect(hex(core.subarray(1, 5))).toBe(u32(1));
    expect(hex(core.subarray(5, 37))).toBe(pk(JUPITER));
  });
  it("PolicyCreate action: tag 7, seed, payload, signers with all permissions, threshold, no time lock, start, expiry", () => {
    const a = policyCreateAction({ seed: 1n, creation: buy, signers: [CHIEF] });
    const p = encodePolicyCreation(buy);
    expect(hex(a)).toBe("07" + u64(1) + hex(p) + u32(1) + pk(CHIEF) + "07" + u16(1) + u32(0) + "00" + "00");
    expect(hex(policyRemoveAction(SETTINGS))).toBe("09" + pk(SETTINGS));
  });
  it("Squads allows at most 20 constraints and 10 spending limits", () => {
    expect(() => encodePolicyCreation({ ...buy, constraints: Array(21).fill(buy.constraints[0]) })).toThrow(/20/);
    expect(() => encodePolicyCreation({ ...buy, spendingLimits: Array(11).fill(buy.spendingLimits[0]) })).toThrow(/10/);
  });

  // A Policy account as Squads stores it (state/policies/policy_core/policy.rs), built field by field.
  const stored = (c: PolicyCreation, o: { signers?: { key: Address; mask: number }[]; rent?: Address; cap?: bigint; expiry?: boolean } = {}) => {
    const w = new Writer().bytes(DISC.policy).pubkey(SETTINGS).u64(1n).u8(255).u64(0n).u64(0n);
    w.vec(o.signers ?? [{ key: CHIEF, mask: 7 }], (w, s) => w.pubkey(s.key).u8(s.mask)).u16(1).u32(0);
    w.u8(3).bytes(encodePolicyCore(c));
    w.vec(c.spendingLimits, (w, l) => w.pubkey(l.mint).i64(1_700_000_000n).opt(null, () => {}).u8(1).bool(false).u64(o.cap ?? l.maxPerPeriod).u64(0n).bool(false).u64(l.maxPerPeriod).i64(1_700_000_000n));
    w.i64(1_700_000_000n).opt(o.expiry ? 1n : null, (w, t) => w.u8(0).i64(t)).pubkey(o.rent ?? OWNER);
    return w.done();
  };
  const want = { settings: SETTINGS, chiefKey: CHIEF, owner: OWNER, creation: buy };
  it("decodes a stored policy and finds it exactly as granted", () => {
    const d = decodePolicy(stored(buy));
    expect(d.settings).toBe(SETTINGS);
    expect(d.signers).toEqual([{ key: CHIEF, mask: 7 }]);
    expect(d.spendingLimits[0].maxPerPeriod).toBe(10_000_000n);
    expect(d.rentCollector).toBe(OWNER);
    expect(policyProblems("buy", d, want)).toEqual([]);
  });
  it("finds every difference: rules, signers, cap, rent collector, expiry", () => {
    const wider = buyPolicy({ vault: VAULT, vaultUsdc: VAULT_USDC, guard: GUARD, perSwapMaxRaw: 9_000_000n, dailyCapRaw: 10_000_000n });
    expect(policyProblems("buy", decodePolicy(stored(wider)), want)).toEqual(["buy: rules or hooks differ from what was granted"]);
    expect(policyProblems("buy", decodePolicy(stored(buy, { signers: [{ key: CHIEF, mask: 7 }, { key: OWNER, mask: 7 }] })), want)).toEqual(["buy: signers are not the Chief key alone"]);
    expect(policyProblems("buy", decodePolicy(stored(buy, { cap: 99n })), want)).toEqual(["buy: spending limit differs from what was granted"]);
    expect(policyProblems("buy", decodePolicy(stored(buy, { rent: CHIEF })), want)).toEqual(["buy: its rent goes to someone other than the owner"]);
    expect(policyProblems("buy", decodePolicy(stored(buy, { expiry: true })), want)).toEqual(["buy: has an expiry"]);
    expect(() => decodePolicy(Uint8Array.of(1, 2, 3))).toThrow();
  });
  it("the sell permission decodes with no spending limit", () => {
    const sell = sellPolicy({ vault: VAULT, vaultUsdc: VAULT_USDC, guard: GUARD });
    expect(policyProblems("sell", decodePolicy(stored(sell)), { ...want, creation: sell })).toEqual([]);
    expect(policyProblems("sell", decodePolicy(stored(sell)), want)).toContain("sell: rules or hooks differ from what was granted");
  });
});

describe("Squads instructions", () => {
  const T = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
  const ix = (program: Address, accounts: [Address, AccountRole][], data: number[]): Instruction => ({ programAddress: program, accounts: accounts.map(([a, role]) => ({ address: a, role })), data: Uint8Array.from(data) });
  it("compiles inner instructions in order of first use, writable if any use writes", () => {
    const c = compileInner([ix(T, [[VAULT_USDC, AccountRole.WRITABLE], [VAULT, AccountRole.READONLY_SIGNER]], [12, 1]), ix(JUPITER, [[VAULT, AccountRole.WRITABLE], [T, AccountRole.READONLY]], [])]);
    expect(c.accounts).toEqual([
      { address: T, writable: false },
      { address: VAULT_USDC, writable: true },
      { address: VAULT, writable: true },
      { address: JUPITER, writable: false },
    ]);
    expect(hex(c.bytes)).toBe("02" + "00" + "02" + "0102" + u16(2) + "0c01" + "03" + "02" + "0200" + u16(0));
  });
  it("a call through a permission: policy, Squads, signers, hook accounts, inner accounts; Policy(ProgramInteraction(Sync)) data", () => {
    const inner = [ix(JUPITER, [[VAULT, AccountRole.READONLY_SIGNER], [VAULT_USDC, AccountRole.WRITABLE]], [1, 2, 3])];
    const hooks = [...guardHookAccounts(GUARD), ...guardHookAccounts(GUARD)];
    const call = policyExecIx({ policy: SETTINGS, signers: [CHIEF], inner, constraintIndexes: [0], hookAccounts: hooks });
    expect(call.programAddress).toBe(SQUADS_PROGRAM);
    expect(call.accounts!.map((a) => [a.address, a.role])).toEqual([
      [SETTINGS, AccountRole.WRITABLE],
      [SQUADS_PROGRAM, AccountRole.READONLY],
      [CHIEF, AccountRole.READONLY_SIGNER],
      [SCRATCH, AccountRole.WRITABLE],
      [HOOK_AUTHORITY, AccountRole.READONLY],
      [FLAG, AccountRole.READONLY],
      [GUARD_PROGRAM, AccountRole.READONLY],
      [SCRATCH, AccountRole.WRITABLE],
      [HOOK_AUTHORITY, AccountRole.READONLY],
      [FLAG, AccountRole.READONLY],
      [GUARD_PROGRAM, AccountRole.READONLY],
      [JUPITER, AccountRole.READONLY],
      [VAULT, AccountRole.READONLY],
      [VAULT_USDC, AccountRole.WRITABLE],
    ]);
    const compiled = "01" + "00" + "02" + "0102" + u16(3) + "010203";
    expect(hex(call.data!)).toBe("5a51bb512746804e" + "00" + "01" + "01" + "01" + "01" + u32(1) + "00" + "01" + "00" + u32(compiled.length / 2) + compiled);
  });
  it("a transaction by the owner: settings, Squads, signers, inner accounts; SyncPayload::Transaction", () => {
    const inner = [ix(T, [[VAULT_USDC, AccountRole.WRITABLE]], [12])];
    const v = vaultExecIx({ settings: SETTINGS, signers: [OWNER], inner });
    expect(v.accounts!.map((a) => [a.address, a.role])).toEqual([
      [SETTINGS, AccountRole.WRITABLE],
      [SQUADS_PROGRAM, AccountRole.READONLY],
      [OWNER, AccountRole.READONLY_SIGNER],
      [T, AccountRole.READONLY],
      [VAULT_USDC, AccountRole.WRITABLE],
    ]);
    const compiled = "01" + "00" + "01" + "01" + u16(1) + "0c";
    expect(hex(v.data!)).toBe("5a51bb512746804e" + "00" + "01" + "00" + u32(compiled.length / 2) + compiled);
  });
  it("a settings change: settings, rent payer, system, Squads, signers, extra; num signers, actions, no memo", () => {
    const s = settingsSyncIx({ settings: SETTINGS, rentPayer: OWNER, signers: [OWNER], actions: [policyRemoveAction(CHIEF)], extra: [CHIEF] });
    expect(s.accounts!.map((a) => [a.address, a.role])).toEqual([
      [SETTINGS, AccountRole.WRITABLE],
      [OWNER, AccountRole.WRITABLE_SIGNER],
      [SYSTEM_PROGRAM, AccountRole.READONLY],
      [SQUADS_PROGRAM, AccountRole.READONLY],
      [OWNER, AccountRole.READONLY_SIGNER],
      [CHIEF, AccountRole.WRITABLE],
    ]);
    expect(hex(s.data!)).toBe("8ad140a34f43e94c" + "01" + u32(1) + "09" + pk(CHIEF) + "00");
  });
  it("create_smart_account: one candidate, the owner as the only signer, autonomous, threshold 1", () => {
    const c = createSmartAccountIx({ programConfig: VAULT, treasury: FLAG, creator: OWNER, settings: SETTINGS, signer: OWNER });
    expect(c.accounts!.map((a) => [a.address, a.role])).toEqual([
      [VAULT, AccountRole.WRITABLE],
      [FLAG, AccountRole.WRITABLE],
      [OWNER, AccountRole.WRITABLE_SIGNER],
      [SYSTEM_PROGRAM, AccountRole.READONLY],
      [SQUADS_PROGRAM, AccountRole.READONLY],
      [SETTINGS, AccountRole.WRITABLE],
    ]);
    expect(hex(c.data!)).toBe("c566fde74d543211" + "00" + u16(1) + u32(1) + pk(OWNER) + "07" + u32(0) + "00" + "00");
  });
  it("the guard's init: [payer, scratch, vault, system], data [2, bump]", () => {
    const g = guardInitIx({ guardProgram: GUARD_PROGRAM, payer: OWNER, scratch: SCRATCH, bump: 250, vault: VAULT });
    expect(g.accounts!.map((a) => [a.address, a.role])).toEqual([
      [OWNER, AccountRole.WRITABLE_SIGNER],
      [SCRATCH, AccountRole.WRITABLE],
      [VAULT, AccountRole.READONLY],
      [SYSTEM_PROGRAM, AccountRole.READONLY],
    ]);
    expect([...g.data!]).toEqual([2, 250]);
  });
  it("the stop flag's mint is create_account_with_seed from the owner's wallet", async () => {
    const seed = stopFlagSeed(VAULT);
    expect(seed.length).toBeLessThanOrEqual(32);
    expect(await stopFlagMint(OWNER, seed)).toBe(await createAddressWithSeed({ baseAddress: OWNER, seed, programAddress: TOKEN_PROGRAM }));
    const c = createAccountWithSeedIx({ payer: OWNER, created: FLAG, base: OWNER, seed: "ab", lamports: 5n, space: 82, owner: TOKEN_PROGRAM });
    expect(hex(c.data!)).toBe(u32(3) + pk(OWNER) + u64(2) + "6162" + u64(5) + u64(82) + pk(TOKEN_PROGRAM));
    expect(() => createAccountWithSeedIx({ payer: OWNER, created: FLAG, base: OWNER, seed: "x".repeat(33), lamports: 5n, space: 82, owner: TOKEN_PROGRAM })).toThrow();
  });
  it("lookup tables: create (tag 0, slot, bump) and extend (tag 2, count, addresses); the address from authority and slot", async () => {
    const [table, bump] = await lookupTablePda(OWNER, 123n);
    const c = createLookupTableIx({ table, bump, recentSlot: 123n, authority: OWNER, payer: CHIEF });
    expect(c.programAddress).toBe(LOOKUP_TABLE_PROGRAM);
    expect(c.accounts!.map((a) => [a.address, a.role])).toEqual([
      [table, AccountRole.WRITABLE],
      [OWNER, AccountRole.READONLY_SIGNER],
      [CHIEF, AccountRole.WRITABLE_SIGNER],
      [SYSTEM_PROGRAM, AccountRole.READONLY],
    ]);
    expect(hex(c.data!)).toBe(u32(0) + u64(123) + hexOf([bump]));
    const e = extendLookupTableIx({ table, authority: OWNER, payer: CHIEF, addresses: [VAULT, FLAG] });
    expect(hex(e.data!)).toBe(u32(2) + u64(2) + pk(VAULT) + pk(FLAG));
  });
  it("reads a lookup table account and finds every way it differs from the account's", () => {
    const table = (o: { type?: number; deactivation?: bigint; authority?: Address | null; addresses?: Address[] } = {}) => {
      const w = new Writer().u32(o.type ?? 1).u64(o.deactivation ?? 0xffff_ffff_ffff_ffffn).u64(77n).u8(0);
      if (o.authority === null) w.u8(0).bytes(new Uint8Array(32));
      else w.u8(1).pubkey(o.authority ?? OWNER);
      w.u16(0);
      for (const a of o.addresses ?? [VAULT, FLAG]) w.pubkey(a);
      return w.done();
    };
    const t = lookupTableState(LOOKUP_TABLE_PROGRAM, table())!;
    expect(t).toEqual({ deactivationSlot: 0xffff_ffff_ffff_ffffn, lastExtendedSlot: 77n, authority: OWNER, addresses: [VAULT, FLAG] });
    expect(lookupTableProblems(t, OWNER, [VAULT, FLAG])).toEqual([]);
    expect(lookupTableState(TOKEN_PROGRAM, table())).toBe(null);
    expect(lookupTableProblems(null, OWNER, [])).toEqual(["the account's lookup table is missing"]);
    expect(lookupTableProblems(lookupTableState(LOOKUP_TABLE_PROGRAM, table({ authority: CHIEF })), OWNER, [VAULT, FLAG])).toEqual(["the account's lookup table is no longer the owner's alone"]);
    expect(lookupTableProblems(lookupTableState(LOOKUP_TABLE_PROGRAM, table({ authority: null })), OWNER, [VAULT, FLAG])).toEqual(["the account's lookup table is no longer the owner's alone"]);
    expect(lookupTableProblems(lookupTableState(LOOKUP_TABLE_PROGRAM, table({ deactivation: 5n })), OWNER, [VAULT, FLAG])).toEqual(["the account's lookup table is being closed"]);
    expect(lookupTableProblems(lookupTableState(LOOKUP_TABLE_PROGRAM, table({ addresses: [VAULT, FLAG, CHIEF] })), OWNER, [VAULT, FLAG])).toEqual(["the account's lookup table holds other addresses than it was created with"]);
    expect(lookupTableProblems(lookupTableState(LOOKUP_TABLE_PROGRAM, table({ addresses: [FLAG, VAULT] })), OWNER, [VAULT, FLAG])).toEqual(["the account's lookup table holds other addresses than it was created with"]);
  });
  it("dollars to raw USDC", () => {
    expect(usdToRaw(5)).toBe(5_000_000n);
    expect(usdToRaw(0.01)).toBe(10_000n);
    expect(usdToRaw(12.345)).toBe(12_350_000n);
  });
});

describe("checkSwap: what the Chief key refuses before signing", () => {
  const swapFor = (vault: Address, vaultUsdc: Address) => {
    // The recorded JUP to USDC answer (a sell), with the vault as taker and its USDC account as the destination.
    const b = parseBuild(jupUsdc);
    const accounts = b.swapInstruction.accounts.map((a, i) => (i === 1 ? { ...a, pubkey: vault } : i === 5 ? { ...a, pubkey: vaultUsdc } : a));
    return toKitInstruction({ ...b.swapInstruction, accounts });
  };
  const d = { vault: VAULT, vaultUsdc: VAULT_USDC };
  it("accepts a sell into the account's USDC", () => expect(checkSwap(swapFor(VAULT, VAULT_USDC), "sell", d)).toEqual([]));
  it("refuses a sell paying someone else, a swap for another taker, a buy of this shape", () => {
    expect(checkSwap(swapFor(VAULT, FLAG), "sell", d)).toContain("a sell must pay the account's USDC");
    expect(checkSwap(swapFor(FLAG, VAULT_USDC), "sell", d)).toContain("the account is not the swap's taker");
    expect(checkSwap(swapFor(VAULT, VAULT_USDC), "buy", d)).toContain("a buy must spend the account's USDC");
  });
  it("refuses route_v2, a fee, another program", () => {
    const s = swapFor(VAULT, VAULT_USDC);
    const data = Uint8Array.from(s.data!);
    const fee = Uint8Array.from(data);
    new DataView(fee.buffer).setUint16(27, 50, true);
    expect(checkSwap({ ...s, data: fee }, "sell", d)).toContain("carries a platform fee");
    data.set([0xbb, 0x64, 0xfa, 0xcc, 0x31, 0xc4, 0xaf, 0x14], 0);
    expect(checkSwap({ ...s, data }, "sell", d)).toContain("not Jupiter's shared-accounts swap");
    expect(checkSwap({ ...s, programAddress: TOKEN_PROGRAM }, "sell", d)).toContain("not Jupiter's program");
  });
});

describe("settingsProblems", () => {
  const settings = (o: { authority?: Address; threshold?: number; signers?: Address[] } = {}) =>
    new Writer()
      .bytes(DISC.settings)
      .u128(7n)
      .pubkey(o.authority ?? SYSTEM_PROGRAM)
      .u16(o.threshold ?? 1)
      .u32(0)
      .u64(0n)
      .u64(0n)
      .opt(SYSTEM_PROGRAM, (w, a) => w.pubkey(a))
      .u64(0n)
      .u8(255)
      .vec(o.signers ?? [OWNER], (w, k) => w.pubkey(k).u8(7))
      .u8(0)
      .opt(2n, (w, v) => w.u64(v))
      .u8(0)
      .done();
  it("accepts the owner alone, threshold 1, no settings authority", () => expect(settingsProblems(settings(), OWNER)).toEqual([]));
  it("flags another signer, a settings authority, a higher threshold", () => {
    expect(settingsProblems(settings({ signers: [OWNER, CHIEF] }), OWNER)).toEqual(["the smart account has signers other than the owner"]);
    expect(settingsProblems(settings({ authority: CHIEF }), OWNER)).toEqual(["the smart account has a settings authority"]);
    expect(settingsProblems(settings({ threshold: 2 }), OWNER)).toEqual(["the smart account's threshold is 2"]);
  });
});

const CONFIG_ADDRESS = "GmY9kVi3FhrCUn2MJkzzpE6C5618YoHuGsgqHU78cKus";
describe("SquadsFollowChain.setup (with a stand-in chain)", () => {
  it("knows Squads' program config address", async () => expect(await programConfigPda()).toBe(CONFIG_ADDRESS));
  // Only what setup reads: Squads' program config, the rent for the stop flag's mint, a blockhash.
  const config = new Writer().bytes(DISC.programConfig).u128(41_000n).pubkey(SYSTEM_PROGRAM).u64(0n).pubkey(FLAG).done();
  const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
  const rpc = {
    // Squads' config at its own address; every other address empty (no scratch or stop mint yet)
    getAccountInfo: (a: string) => ({ send: async () => ({ value: a === CONFIG_ADDRESS ? { data: [b64(config), "base64"], owner: SQUADS_PROGRAM } : null }) }),
    getMinimumBalanceForRentExemption: () => ({ send: async () => 1_461_600n }),
    getSlot: () => ({ send: async () => 400_000_000n }),
    getLatestBlockhash: () => ({ send: async () => ({ value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1n } }) }),
  };
  const chain = new SquadsFollowChain({ rpc: rpc as never, guardProgram: GUARD_PROGRAM, now: () => new Date("2026-12-03T00:00:00Z") });

  it("returns four unsigned transactions the owner pays for and signs, each within the size limit; the fourth makes the account's lookup table", async () => {
    const chief = (await generateKeyPairSigner()).address;
    const { account, transactions } = await chain.setup({ owner: OWNER, chiefKey: chief, depositUsdcRaw: 20_000_000n, usdcDailyCapUsd: 15, perSwapMaxUsd: 5 });
    expect(transactions).toHaveLength(4);
    expect(account.vault).toBe(await vaultPda(address(account.settings)));
    expect(account.lookupTable).toBe((await lookupTablePda(OWNER, 400_000_000n))[0]);
    expect(account.guardProgram).toBe(GUARD_PROGRAM);
    for (const t of transactions) {
      const bytes = getBase64Encoder().encode(t);
      expect(bytes.length).toBeLessThanOrEqual(1232);
      const tx = getTransactionDecoder().decode(bytes);
      const m = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
      expect(m.version).toBe(0);
      expect(m.staticAccounts[0]).toBe(OWNER);
      expect(m.header.numSignerAccounts).toBe(1);
      expect(Object.values(tx.signatures).every((s) => s === null)).toBe(true);
    }
  });
  it("refuses an owner who is also the Chief key, a zero deposit, a per-swap maximum above the cap", async () => {
    await expect(chain.setup({ owner: OWNER, chiefKey: OWNER, depositUsdcRaw: 1n, usdcDailyCapUsd: 15, perSwapMaxUsd: 5 })).rejects.toThrow(/owner/);
    await expect(chain.setup({ owner: OWNER, chiefKey: CHIEF, depositUsdcRaw: 0n, usdcDailyCapUsd: 15, perSwapMaxUsd: 5 })).rejects.toThrow(/deposit/);
    await expect(chain.setup({ owner: OWNER, chiefKey: CHIEF, depositUsdcRaw: 1n, usdcDailyCapUsd: 5, perSwapMaxUsd: 6 })).rejects.toThrow(/above the daily cap/);
  });
});
