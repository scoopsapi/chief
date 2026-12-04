// The two Danger Zone permissions as Squads program-interaction policies: their constraints, hooks and spending limit,
// encoded exactly as Squads stores them, and a decoder to check what is on chain. Layouts from Squads' public source
// (state/policies/implementations/program_interaction.rs, policy_core/policy.rs); the encoders are adapted from the
// author's follow build (its encodeCreation / tightConstraint), narrowed to Jupiter's shared_accounts_route_v2 only.
import { getAddressEncoder, type Address } from "@solana/kit";
import { SHARED_ACCOUNTS_ROUTE_V2 } from "../jupiter";
import { Reader, Writer, sameBytes } from "./bytes";
import {
  ALL_PERMISSIONS,
  DISC,
  GUARD,
  JUPITER,
  OP,
  PERIOD,
  PROGRAM_INTERACTION,
  SHARED_ROUTE,
  TOKEN_2022_PROGRAM,
  TOKEN_ACCOUNT_MINT_OFFSET,
  TOKEN_ACCOUNT_OWNER_OFFSET,
  TOKEN_PROGRAM,
  USDC,
} from "./constants";

// ------------------------------------------------------------------------------------------------ shapes

export type DataValue =
  | { kind: "u8"; v: number }
  | { kind: "u16"; v: number }
  | { kind: "u32"; v: number }
  | { kind: "u64"; v: bigint }
  | { kind: "u128"; v: bigint }
  | { kind: "bytes"; v: Uint8Array };
export type Operator = keyof typeof OP;
/** DataConstraint { data_offset: u64, data_value: DataValue, operator: DataOperator } */
export type DataConstraint = { offset: number; value: DataValue; op: Operator };
/** AccountConstraint { account_index: u8, account_constraint: Pubkey(Vec) | AccountData(Vec<DataConstraint>), owner: Option<Pubkey> } */
export type AccountConstraint =
  | { index: number; keys: readonly Address[]; owner?: Address | null }
  | { index: number; data: readonly DataConstraint[]; owner?: Address | null };
/** InstructionConstraint { program_id, account_constraints, data_constraints } */
export type InstructionConstraint = { programId: Address; accounts: readonly AccountConstraint[]; data: readonly DataConstraint[] };
/** Hook { num_extra_accounts: u8, account_constraints, instruction_data: Vec<u8>, program_id, pass_inner_instructions } */
export type Hook = { numExtraAccounts: number; accountConstraints: readonly AccountConstraint[]; data: Uint8Array; programId: Address; passInner: boolean };
/** LimitedSpendingLimit { mint, time: { start i64, expiration Option<i64>, period }, quantity: { max_per_period u64 } } */
export type SpendingLimit = { mint: Address; start?: bigint; expiration?: bigint | null; period: keyof typeof PERIOD; maxPerPeriod: bigint };
export type PolicyCreation = {
  accountIndex: number;
  constraints: readonly InstructionConstraint[];
  preHook: Hook | null;
  postHook: Hook | null;
  spendingLimits: readonly SpendingLimit[];
};

// ------------------------------------------------------------------------------------------------ encoders

export function encodeDataConstraint(w: Writer, c: DataConstraint): Writer {
  w.u64(c.offset);
  const v = c.value;
  if (v.kind === "u8") w.u8(0).u8(v.v);
  else if (v.kind === "u16") w.u8(1).u16(v.v);
  else if (v.kind === "u32") w.u8(2).u32(v.v);
  else if (v.kind === "u64") w.u8(3).u64(v.v);
  else if (v.kind === "u128") w.u8(4).u128(v.v);
  else {
    // Squads compares byte slices only with Equals / NotEquals.
    if (c.op !== "eq" && c.op !== "ne") throw new Error("a byte slice constraint must be eq or ne");
    w.u8(5).vecU8(v.v);
  }
  return w.u8(OP[c.op]);
}

export function encodeAccountConstraint(w: Writer, a: AccountConstraint): Writer {
  w.u8(a.index);
  if ("keys" in a) {
    if (a.keys.length === 0) throw new Error("an account constraint needs at least one key");
    w.u8(0).vec(a.keys, (w, k) => w.pubkey(k));
  } else {
    if (a.data.length === 0) throw new Error("an account data constraint needs at least one check");
    w.u8(1).vec(a.data, encodeDataConstraint);
  }
  return w.opt(a.owner ?? null, (w, o) => w.pubkey(o));
}

export function encodeInstructionConstraint(w: Writer, c: InstructionConstraint): Writer {
  return w.pubkey(c.programId).vec(c.accounts, encodeAccountConstraint).vec(c.data, encodeDataConstraint);
}

export function encodeHook(w: Writer, h: Hook): Writer {
  return w.u8(h.numExtraAccounts).vec(h.accountConstraints, encodeAccountConstraint).vecU8(h.data).pubkey(h.programId).bool(h.passInner);
}

/** The part of a program interaction policy that Squads stores as given: account index, constraints, both hooks. */
export function encodePolicyCore(p: Omit<PolicyCreation, "spendingLimits">): Uint8Array {
  const w = new Writer().u8(p.accountIndex).vec(p.constraints, encodeInstructionConstraint);
  w.opt(p.preHook, encodeHook).opt(p.postHook, encodeHook);
  return w.done();
}

/** PolicyCreationPayload::ProgramInteraction(ProgramInteractionPolicyCreationPayload). */
export function encodePolicyCreation(p: PolicyCreation): Uint8Array {
  if (p.constraints.length > 20) throw new Error("Squads allows at most 20 instruction constraints");
  if (p.spendingLimits.length > 10) throw new Error("Squads allows at most 10 spending limits");
  const w = new Writer().u8(PROGRAM_INTERACTION).bytes(encodePolicyCore(p));
  w.vec(p.spendingLimits, (w, l) => {
    w.pubkey(l.mint).i64(l.start ?? 0n).opt(l.expiration ?? null, (w, e) => w.i64(e)).u8(PERIOD[l.period]).u64(l.maxPerPeriod);
  });
  return w.done();
}

// ------------------------------------------------------------------------------------------------ the Danger Zone's rules

/** Slippage the swap instruction may carry, at most (1000 = 10%). The quoted output itself is not bounded on chain. */
export const DEFAULT_MAX_SLIPPAGE_BPS = 1000;

const keys = (index: number, ...k: Address[]): AccountConstraint => ({ index, keys: k });
const bytesEq = (offset: number, v: Uint8Array, op: Operator = "eq"): DataConstraint => ({ offset, value: { kind: "bytes", v }, op });
const u16Is = (offset: number, op: Operator, v: number): DataConstraint => ({ offset, value: { kind: "u16", v }, op });
const addrBytes = (a: Address) => Uint8Array.from(getAddressEncoder().encode(a));

/** The data checks both permissions share: shared_accounts_route_v2 only, no platform fee, no positive-slippage fee,
 * slippage at most `maxSlippageBps`. With no fee, no fee account is ever paid, so none is pinned. */
function routeDataChecks(maxSlippageBps: number): DataConstraint[] {
  const o = SHARED_ROUTE.dataOffset;
  return [
    bytesEq(0, SHARED_ACCOUNTS_ROUTE_V2),
    u16Is(o.platformFeeBps, "eq", 0),
    u16Is(o.positiveSlippageBps, "eq", 0),
    u16Is(o.slippageBps, "lte", maxSlippageBps),
  ];
}

/**
 * Buy: Jupiter's shared_accounts_route_v2 only; the vault is the swap's authority; USDC from the vault's own USDC
 * account; the output account's owner field (offset 32) is the vault, and its token program is the token program or
 * Token-2022 (so Jupiter can only pay into a real token account the vault owns).
 */
export function buyConstraint(o: { vault: Address; vaultUsdc: Address; maxSlippageBps?: number; buyMints?: readonly Address[] }): InstructionConstraint {
  const r = SHARED_ROUTE;
  return {
    programId: JUPITER,
    accounts: [
      keys(r.authority, o.vault),
      keys(r.source, o.vaultUsdc),
      keys(r.sourceMint, USDC),
      { index: r.destination, data: [bytesEq(TOKEN_ACCOUNT_OWNER_OFFSET, addrBytes(o.vault))] },
      keys(r.destinationTokenProgram, TOKEN_PROGRAM, TOKEN_2022_PROGRAM),
      // Plans only: the bought token must be one of the plan's tokens (absent for Breakout, whose buys are any token).
      ...(o.buyMints ? [keys(r.destinationMint, ...o.buyMints)] : []),
    ],
    data: routeDataChecks(o.maxSlippageBps ?? DEFAULT_MAX_SLIPPAGE_BPS),
  };
}

/**
 * Sell: the same route; the vault is the authority; the source is a vault-owned token account that is not USDC (any
 * held token can be sold); the output goes to the vault's own USDC account, in USDC, through the classic token program.
 */
export function sellConstraint(o: { vault: Address; vaultUsdc: Address; maxSlippageBps?: number }): InstructionConstraint {
  const r = SHARED_ROUTE;
  return {
    programId: JUPITER,
    accounts: [
      keys(r.authority, o.vault),
      { index: r.source, data: [bytesEq(TOKEN_ACCOUNT_OWNER_OFFSET, addrBytes(o.vault)), bytesEq(TOKEN_ACCOUNT_MINT_OFFSET, addrBytes(USDC), "ne")] },
      keys(r.destination, o.vaultUsdc),
      keys(r.destinationMint, USDC),
      keys(r.sourceTokenProgram, TOKEN_PROGRAM, TOKEN_2022_PROGRAM),
      keys(r.destinationTokenProgram, TOKEN_PROGRAM),
    ],
    data: routeDataChecks(o.maxSlippageBps ?? DEFAULT_MAX_SLIPPAGE_BPS),
  };
}

export type GuardContext = { program: Address; scratch: Address; bump: number; stopFlag: Address };

/** The guard's hook data: [phase u8][bump u8][max_source_per_swap u64, 0 = none][min_seconds_between u32, 0 = none]. */
export function guardHookData(phase: 0 | 1, bump: number, maxSource = 0n, minSecondsBetween = 0): Uint8Array {
  return new Writer().u8(phase).u8(bump).u64(maxSource).u32(minSecondsBetween).done();
}

/** One guard hook: three extra accounts (scratch, Squads' hook authority, the stop flag pinned by address) plus the
 * guard program; Squads passes the swap instruction and its accounts after them. */
export function guardHook(g: GuardContext, phase: 0 | 1, o: { maxSource?: bigint; minSecondsBetween?: number } = {}): Hook {
  return {
    numExtraAccounts: 3,
    accountConstraints: [keys(2, g.stopFlag)],
    data: guardHookData(phase, g.bump, o.maxSource ?? 0n, o.minSecondsBetween ?? 0),
    programId: g.program,
    passInner: true,
  };
}

export type PermissionArgs = {
  vault: Address;
  vaultUsdc: Address;
  guard: GuardContext;
  /** Buy only: the most USDC (raw, 6 decimals) one swap may spend, checked by the guard after the swap. */
  perSwapMaxRaw?: bigint;
  /** Buy only: the most USDC (raw) all buys may spend per day, Squads' own spending limit. */
  dailyCapRaw?: bigint;
  maxSlippageBps?: number;
  /** Plans only: the tokens a buy may buy (the route's destination mint must be one of them). */
  buyMints?: readonly Address[];
};

export function buyPolicy(a: PermissionArgs): PolicyCreation {
  if (!a.perSwapMaxRaw || a.perSwapMaxRaw <= 0n) throw new Error("the buy permission needs a per-swap maximum");
  if (!a.dailyCapRaw || a.dailyCapRaw <= 0n) throw new Error("the buy permission needs a daily cap");
  if (a.buyMints && a.buyMints.length === 0) throw new Error("a plan's buy permission needs at least one token");
  return {
    accountIndex: 0,
    constraints: [buyConstraint(a)],
    preHook: guardHook(a.guard, GUARD.pre, { maxSource: a.perSwapMaxRaw }),
    postHook: guardHook(a.guard, GUARD.post, { maxSource: a.perSwapMaxRaw }),
    spendingLimits: [{ mint: USDC, period: "daily", maxPerPeriod: a.dailyCapRaw }],
  };
}

/** No spending limit and no per-swap maximum: a sell is never capped. (Squads only checks balances when a policy has
 * a spending limit, so the sell's limits are its constraints and the guard.) */
export function sellPolicy(a: PermissionArgs): PolicyCreation {
  return {
    accountIndex: 0,
    constraints: [sellConstraint(a)],
    preHook: guardHook(a.guard, GUARD.pre),
    postHook: guardHook(a.guard, GUARD.post),
    spendingLimits: [],
  };
}

// ------------------------------------------------------------------------------------------------ the policy account

export type PolicySigner = { key: Address; mask: number };
export type StoredSpendingLimit = {
  mint: Address;
  start: bigint;
  expiration: bigint | null;
  period: number;
  periodSeconds: bigint | null;
  accumulateUnused: boolean;
  maxPerPeriod: bigint;
  maxPerUse: bigint;
  enforceExactQuantity: boolean;
  remainingInPeriod: bigint;
  lastReset: bigint;
};
export type DecodedPolicy = {
  settings: Address;
  seed: bigint;
  signers: PolicySigner[];
  threshold: number;
  timeLock: number;
  stateKind: number;
  /** The stored bytes of account index, constraints and hooks (compare with encodePolicyCore). */
  core: Uint8Array;
  spendingLimits: StoredSpendingLimit[];
  start: bigint;
  expiration: { kind: "timestamp"; at: bigint } | { kind: "settingsState" } | null;
  rentCollector: Address;
};

function skipAccountConstraint(r: Reader) {
  r.u8();
  const kind = r.u8();
  if (kind === 0) r.vec((r) => r.pubkey());
  else if (kind === 1) r.vec(skipDataConstraint);
  else throw new RangeError(`unknown account constraint ${kind}`);
  r.opt((r) => r.pubkey());
}
function skipDataConstraint(r: Reader) {
  r.u64();
  const k = r.u8();
  if (k === 0) r.u8();
  else if (k === 1) r.u16();
  else if (k === 2) r.u32();
  else if (k === 3) r.u64();
  else if (k === 4) r.u128();
  else if (k === 5) r.vecU8();
  else throw new RangeError(`unknown data value ${k}`);
  r.u8();
}
function skipHook(r: Reader) {
  r.u8();
  r.vec(skipAccountConstraint);
  r.vecU8();
  r.pubkey();
  r.bool();
}

/** Decodes a Squads Policy account holding a program interaction policy. Throws on anything else. */
export function decodePolicy(data: Uint8Array): DecodedPolicy {
  if (!sameBytes(data.subarray(0, 8), DISC.policy)) throw new RangeError("not a Squads policy account");
  const r = new Reader(data, 8);
  const settings = r.pubkey();
  const seed = r.u64();
  r.u8(); // bump
  r.u64(); // transaction_index
  r.u64(); // stale_transaction_index
  const signers = r.vec((r) => ({ key: r.pubkey(), mask: r.u8() }));
  const threshold = r.u16();
  const timeLock = r.u32();
  const stateKind = r.u8();
  if (stateKind !== PROGRAM_INTERACTION) throw new RangeError(`not a program interaction policy (${stateKind})`);
  const coreStart = r.at;
  r.u8(); // account_index
  r.vec((r) => {
    r.pubkey();
    r.vec(skipAccountConstraint);
    r.vec(skipDataConstraint);
  });
  r.opt(skipHook);
  r.opt(skipHook);
  const core = data.slice(coreStart, r.at);
  const spendingLimits = r.vec((r): StoredSpendingLimit => {
    const mint = r.pubkey();
    const start = r.i64();
    const expiration = r.opt((r) => r.i64());
    const period = r.u8();
    const periodSeconds = period === 4 ? r.i64() : null;
    const accumulateUnused = r.bool();
    const maxPerPeriod = r.u64();
    const maxPerUse = r.u64();
    const enforceExactQuantity = r.bool();
    const remainingInPeriod = r.u64();
    const lastReset = r.i64();
    return { mint, start, expiration, period, periodSeconds, accumulateUnused, maxPerPeriod, maxPerUse, enforceExactQuantity, remainingInPeriod, lastReset };
  });
  const start = r.i64();
  const expiration = r.opt((r) => {
    const k = r.u8();
    if (k === 0) return { kind: "timestamp" as const, at: r.i64() };
    if (k === 1) {
      r.bytes(32);
      return { kind: "settingsState" as const };
    }
    throw new RangeError(`unknown expiration ${k}`);
  });
  const rentCollector = r.pubkey();
  return { settings, seed, signers, threshold, timeLock, stateKind, core, spendingLimits, start, expiration, rentCollector };
}

/** Every way a stored policy differs from the permission as granted (empty: exactly as granted). */
export function policyProblems(name: string, d: DecodedPolicy, want: { settings: Address; chiefKey: Address; owner: Address; creation: PolicyCreation }): string[] {
  const p: string[] = [];
  if (d.settings !== want.settings) p.push(`${name}: belongs to another account`);
  if (d.signers.length !== 1 || d.signers[0].key !== want.chiefKey || d.signers[0].mask !== ALL_PERMISSIONS) p.push(`${name}: signers are not the Chief key alone`);
  if (d.threshold !== 1) p.push(`${name}: threshold is ${d.threshold}, not 1`);
  if (d.timeLock !== 0) p.push(`${name}: has a time lock`);
  if (!sameBytes(d.core, encodePolicyCore(want.creation))) p.push(`${name}: rules or hooks differ from what was granted`);
  if (d.expiration !== null) p.push(`${name}: has an expiry`);
  if (d.rentCollector !== want.owner) p.push(`${name}: its rent goes to someone other than the owner`);
  const wl = want.creation.spendingLimits;
  if (d.spendingLimits.length !== wl.length) p.push(`${name}: spending limits differ from what was granted`);
  else
    wl.forEach((l, i) => {
      const s = d.spendingLimits[i];
      if (s.mint !== l.mint || s.period !== PERIOD[l.period] || s.maxPerPeriod !== l.maxPerPeriod || s.maxPerUse !== 0n || s.expiration !== (l.expiration ?? null) || s.accumulateUnused)
        p.push(`${name}: spending limit differs from what was granted`);
    });
  return p;
}
