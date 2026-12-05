// Instructions for the Danger Zone's account: Squads (create the smart account, settings changes, a transaction
// through a permission, a transaction by the owner), the swap guard, and the stop flag. Every builder is pure and
// returns @solana/kit instructions with plain addresses: nothing here signs, reads the chain or sends.
// Squads layouts from Squads' public source (commit c1e23c5); the permission call and the settings change are adapted
// from the author's follow build (its policyExec / settingsTx / act.policyCreate).
import { AccountRole, createAddressWithSeed, getAddressEncoder, getProgramDerivedAddress, getUtf8Encoder, type Address, type Instruction } from "@solana/kit";
import {
  findAssociatedTokenPda,
  getBurnCheckedInstruction,
  getCreateAssociatedTokenIdempotentInstruction,
  getInitializeMint2Instruction,
  getMintToCheckedInstruction,
  getTransferCheckedInstruction,
} from "@solana-program/token";
import { Writer } from "./bytes";
import {
  ALL_PERMISSIONS,
  ATA_PROGRAM,
  DISC,
  GUARD,
  HOOK_AUTHORITY,
  PI_SYNC_TRANSACTION,
  POLICY_PAYLOAD_PROGRAM_INTERACTION,
  SETTINGS_ACTION,
  SQUADS_PROGRAM,
  SYNC_PAYLOAD,
  SYSTEM_PROGRAM,
  TOKEN_PROGRAM,
} from "./constants";
import { encodePolicyCreation, type GuardContext, type PolicyCreation } from "./policy";

const enc = getAddressEncoder();
const utf8 = getUtf8Encoder();
const ro = (address: Address) => ({ address, role: AccountRole.READONLY });
const w = (address: Address) => ({ address, role: AccountRole.WRITABLE });
const rs = (address: Address) => ({ address, role: AccountRole.READONLY_SIGNER });
const ws = (address: Address) => ({ address, role: AccountRole.WRITABLE_SIGNER });
const isWritable = (r: AccountRole) => r === AccountRole.WRITABLE || r === AccountRole.WRITABLE_SIGNER;

// ------------------------------------------------------------------------------------------------ addresses

const SEED_PREFIX = "smart_account";
export async function programConfigPda(): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress: SQUADS_PROGRAM, seeds: [SEED_PREFIX, "program_config"] }))[0];
}
/** Settings PDA: ["smart_account", "settings", u128 LE index]. */
export async function settingsPda(index: bigint): Promise<readonly [Address, number]> {
  return getProgramDerivedAddress({ programAddress: SQUADS_PROGRAM, seeds: [SEED_PREFIX, "settings", new Writer().u128(index).done()] });
}
/** Vault PDA: ["smart_account", settings, "smart_account", u8 index]. */
export async function vaultPda(settings: Address, index = 0): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress: SQUADS_PROGRAM, seeds: [SEED_PREFIX, enc.encode(settings), SEED_PREFIX, Uint8Array.of(index)] }))[0];
}
/** Policy PDA: ["smart_account", "policy", settings, u64 LE seed]. Squads numbers an account's policies 1, 2, ... */
export async function policyPda(settings: Address, seed: bigint): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress: SQUADS_PROGRAM, seeds: [SEED_PREFIX, "policy", enc.encode(settings), new Writer().u64(seed).done()] }))[0];
}
export async function ataOf(owner: Address, mint: Address, tokenProgram: Address = TOKEN_PROGRAM): Promise<Address> {
  return (await findAssociatedTokenPda({ owner, mint, tokenProgram }))[0];
}
/** The guard's scratch account for a vault: PDA("guard", vault) under the guard program. */
export async function guardScratchPda(guardProgram: Address, vault: Address): Promise<readonly [Address, number]> {
  return getProgramDerivedAddress({ programAddress: guardProgram, seeds: ["guard", enc.encode(vault)] });
}

// ------------------------------------------------------------------------------------------------ Squads

/** create_smart_account with one candidate settings address, so the address is known before it lands: if another
 * account takes that index first, the transaction fails as a whole and nothing in it happens. */
export function createSmartAccountIx(o: { programConfig: Address; treasury: Address; creator: Address; settings: Address; signer: Address }): Instruction {
  const data = new Writer()
    .bytes(DISC.createSmartAccount)
    .opt<Address>(null, (w, a) => w.pubkey(a)) // settings_authority: none (autonomous: only the signers change settings)
    .u16(1) // threshold
    .vec([o.signer], (w, k) => w.pubkey(k).u8(ALL_PERMISSIONS))
    .u32(0) // time_lock
    .opt<Address>(null, (w, a) => w.pubkey(a)) // rent_collector
    .opt<string>(null, () => {}) // memo
    .done();
  return { programAddress: SQUADS_PROGRAM, accounts: [w(o.programConfig), w(o.treasury), ws(o.creator), ro(SYSTEM_PROGRAM), ro(SQUADS_PROGRAM), w(o.settings)], data };
}

/** SettingsAction::PolicyCreate. The policy's rent is paid by the settings change's rent payer, who alone gets it
 * back when it is removed. */
export function policyCreateAction(o: { seed: bigint; creation: PolicyCreation; signers: readonly Address[]; threshold?: number }): Uint8Array {
  return new Writer()
    .u8(SETTINGS_ACTION.policyCreate)
    .u64(o.seed)
    .bytes(encodePolicyCreation(o.creation))
    .vec(o.signers, (w, k) => w.pubkey(k).u8(ALL_PERMISSIONS))
    .u16(o.threshold ?? 1)
    .u32(0) // time_lock
    .opt<bigint>(null, (w, t) => w.i64(t)) // start: now
    .opt<bigint>(null, (w, t) => w.u8(0).i64(t)) // expiration: none
    .done();
}
export const policyRemoveAction = (policy: Address) => new Writer().u8(SETTINGS_ACTION.policyRemove).pubkey(policy).done();

/** execute_settings_transaction_sync: the settings' own signers change it at once (threshold 1, no time lock). */
export function settingsSyncIx(o: { settings: Address; rentPayer: Address; signers: readonly Address[]; actions: readonly Uint8Array[]; extra?: readonly Address[] }): Instruction {
  const data = new Writer().bytes(DISC.executeSettingsTransactionSync).u8(o.signers.length).vec(o.actions, (w, a) => w.bytes(a)).u8(0).done();
  return {
    programAddress: SQUADS_PROGRAM,
    accounts: [w(o.settings), ws(o.rentPayer), ro(SYSTEM_PROGRAM), ro(SQUADS_PROGRAM), ...o.signers.map(rs), ...(o.extra ?? []).map(w)],
    data,
  };
}

/** Squads' compiled form of the inner instructions: accounts in order of first use (writable if any use writes), then
 * u8 count, and per instruction: program index u8, u8 account count + indexes, u16 data length + data. */
export function compileInner(inner: readonly Instruction[]): { accounts: { address: Address; writable: boolean }[]; bytes: Uint8Array } {
  const accounts: { address: Address; writable: boolean }[] = [];
  const at = new Map<Address, number>();
  const add = (a: Address, writable: boolean) => {
    if (!at.has(a)) {
      at.set(a, accounts.length);
      accounts.push({ address: a, writable: false });
    }
    const i = at.get(a)!;
    if (writable) accounts[i].writable = true;
    return i;
  };
  const compiled = inner.map((ix) => ({ p: add(ix.programAddress, false), idx: (ix.accounts ?? []).map((m) => add(m.address, isWritable(m.role))), data: ix.data ?? new Uint8Array() }));
  if (accounts.length > 255) throw new Error("too many inner accounts");
  const b = new Writer().u8(compiled.length);
  for (const c of compiled) b.u8(c.p).u8(c.idx.length).bytes(c.idx).u16(c.data.length).bytes(c.data);
  return { accounts, bytes: b.done() };
}

/** The four accounts of one guard hook call, in the order Squads passes them: scratch, hook authority, stop flag, guard. */
export function guardHookAccounts(g: GuardContext) {
  return [w(g.scratch), ro(HOOK_AUTHORITY), ro(g.stopFlag), ro(g.program)];
}

/**
 * execute_transaction_sync_v2 through a permission: accounts are the policy, Squads, the signers, the pre-hook's and
 * the post-hook's accounts, then the inner accounts; data is SyncTransactionArgs { account_index 0, num_signers,
 * SyncPayload::Policy(PolicyPayload::ProgramInteraction { instruction_constraint_indices, SyncTransaction { 0, ixs } }) }.
 */
export function policyExecIx(o: { policy: Address; signers: readonly Address[]; inner: readonly Instruction[]; constraintIndexes: readonly number[] | null; hookAccounts: readonly { address: Address; role: AccountRole }[] }): Instruction {
  const c = compileInner(o.inner);
  const data = new Writer()
    .bytes(DISC.executeTransactionSyncV2)
    .u8(0)
    .u8(o.signers.length)
    .u8(SYNC_PAYLOAD.policy)
    .u8(POLICY_PAYLOAD_PROGRAM_INTERACTION)
    .opt(o.constraintIndexes, (w, v) => w.vecU8(v))
    .u8(PI_SYNC_TRANSACTION)
    .u8(0)
    .vecU8(c.bytes)
    .done();
  return {
    programAddress: SQUADS_PROGRAM,
    accounts: [w(o.policy), ro(SQUADS_PROGRAM), ...o.signers.map(rs), ...o.hookAccounts, ...c.accounts.map((a) => (a.writable ? w(a.address) : ro(a.address)))],
    data,
  };
}

/** execute_transaction_sync_v2 by the smart account's own signers (SyncPayload::Transaction): the vault runs `inner`. */
export function vaultExecIx(o: { settings: Address; signers: readonly Address[]; inner: readonly Instruction[] }): Instruction {
  const c = compileInner(o.inner);
  const data = new Writer().bytes(DISC.executeTransactionSyncV2).u8(0).u8(o.signers.length).u8(SYNC_PAYLOAD.transaction).vecU8(c.bytes).done();
  return {
    programAddress: SQUADS_PROGRAM,
    accounts: [w(o.settings), ro(SQUADS_PROGRAM), ...o.signers.map(rs), ...c.accounts.map((a) => (a.writable ? w(a.address) : ro(a.address)))],
    data,
  };
}

// ------------------------------------------------------------------------------------------------ the guard

/** Creates the guard's empty scratch account for a vault (anyone may; the payer pays its rent). */
export function guardInitIx(o: { guardProgram: Address; payer: Address; scratch: Address; bump: number; vault: Address }): Instruction {
  return { programAddress: o.guardProgram, accounts: [ws(o.payer), w(o.scratch), ro(o.vault), ro(SYSTEM_PROGRAM)], data: Uint8Array.of(GUARD.init, o.bump) };
}

// ------------------------------------------------------------------------------------------------ the stop flag

/** The stop flag: a 0-decimal mint whose only authority is the owner, at an address derived from the owner's wallet
 * (create_account_with_seed), and the owner's token account for it, which must hold 0 for any swap to pass. */
export const STOP_MINT_SPACE = 82;
export function stopFlagSeed(vault: Address): string {
  return `chief-stop:${vault.slice(0, 20)}`; // at most 32 bytes
}
export async function stopFlagMint(owner: Address, seed: string): Promise<Address> {
  return createAddressWithSeed({ baseAddress: owner, seed, programAddress: TOKEN_PROGRAM });
}
/** System program CreateAccountWithSeed (tag 3): base = the owner, who also funds it. */
export function createAccountWithSeedIx(o: { payer: Address; created: Address; base: Address; seed: string; lamports: bigint; space: number; owner: Address }): Instruction {
  const seed = utf8.encode(o.seed);
  if (seed.length > 32) throw new Error("seed longer than 32 bytes");
  const data = new Writer().u32(3).pubkey(o.base).u64(seed.length).bytes(seed).u64(o.lamports).u64(o.space).pubkey(o.owner).done();
  return { programAddress: SYSTEM_PROGRAM, accounts: [ws(o.payer), w(o.created), rs(o.base)], data };
}
/** System program AllocateWithSeed (tag 9): gives an existing, empty, system-owned address its space and new owner
 * program; only the base (the owner) can sign for it. */
export function allocateWithSeedIx(o: { account: Address; base: Address; seed: string; space: number; owner: Address }): Instruction {
  const seed = utf8.encode(o.seed);
  if (seed.length > 32) throw new Error("seed longer than 32 bytes");
  const data = new Writer().u32(9).pubkey(o.base).u64(seed.length).bytes(seed).u64(o.space).pubkey(o.owner).done();
  return { programAddress: SYSTEM_PROGRAM, accounts: [w(o.account), rs(o.base)], data };
}
/**
 * The stop flag's mint and the owner's account for it. `prefundedLamports`: SOL someone already sent to the mint's
 * address (anyone can, and CreateAccountWithSeed then fails); the mint is then made with a top-up and AllocateWithSeed,
 * which only the owner can sign, so a pre-funded address never blocks a setup.
 */
export function stopFlagCreateIxs(o: { owner: Address; mint: Address; flag: Address; seed: string; rentLamports: bigint; prefundedLamports?: bigint }): Instruction[] {
  const pre = o.prefundedLamports ?? 0n;
  const make: Instruction[] =
    pre > 0n
      ? [
          ...(pre < o.rentLamports ? [transferSolIx({ from: o.owner, to: o.mint, lamports: o.rentLamports - pre })] : []),
          allocateWithSeedIx({ account: o.mint, base: o.owner, seed: o.seed, space: STOP_MINT_SPACE, owner: TOKEN_PROGRAM }),
        ]
      : [createAccountWithSeedIx({ payer: o.owner, created: o.mint, base: o.owner, seed: o.seed, lamports: o.rentLamports, space: STOP_MINT_SPACE, owner: TOKEN_PROGRAM })];
  return [
    ...make,
    plain(getInitializeMint2Instruction({ mint: o.mint, decimals: 0, mintAuthority: o.owner, freezeAuthority: null })),
    createAtaIx({ payer: o.owner, owner: o.owner, mint: o.mint, ata: o.flag }),
  ];
}
/** Raise: mint 1 to the flag. Lower: burn what it holds. Both signed by the owner alone. */
export const stopFlagRaiseIx = (o: { owner: Address; mint: Address; flag: Address }) =>
  plain(getMintToCheckedInstruction({ mint: o.mint, token: o.flag, mintAuthority: signerLike(o.owner), amount: 1n, decimals: 0 }));
export const stopFlagLowerIx = (o: { owner: Address; mint: Address; flag: Address; amount: bigint }) =>
  plain(getBurnCheckedInstruction({ account: o.flag, mint: o.mint, authority: signerLike(o.owner), amount: o.amount, decimals: 0 }));

// ------------------------------------------------------------------------------------------------ SOL

/** System program Transfer (tag 2): lamports from `from` (signer) to `to`. */
export function transferSolIx(o: { from: Address; to: Address; lamports: bigint }): Instruction {
  return { programAddress: SYSTEM_PROGRAM, accounts: [ws(o.from), w(o.to)], data: new Writer().u32(2).u64(o.lamports).done() };
}

// ------------------------------------------------------------------------------------------------ tokens

export function createAtaIx(o: { payer: Address; owner: Address; mint: Address; ata: Address; tokenProgram?: Address }): Instruction {
  return plain(getCreateAssociatedTokenIdempotentInstruction({ payer: signerLike(o.payer), ata: o.ata, owner: o.owner, mint: o.mint, tokenProgram: o.tokenProgram ?? TOKEN_PROGRAM }));
}
export function transferCheckedIx(o: { source: Address; mint: Address; destination: Address; authority: Address; amount: bigint; decimals: number; tokenProgram?: Address }): Instruction {
  const ix = plain(getTransferCheckedInstruction({ source: o.source, mint: o.mint, destination: o.destination, authority: signerLike(o.authority), amount: o.amount, decimals: o.decimals }));
  // Token-2022 shares TransferChecked's layout (tag 12); only the program differs.
  return { ...ix, programAddress: o.tokenProgram ?? TOKEN_PROGRAM };
}

/** The library's instruction with signer objects stripped: plain addresses and roles only. */
function plain(ix: Instruction): Instruction {
  return { programAddress: ix.programAddress, accounts: (ix.accounts ?? []).map((a) => ({ address: a.address, role: a.role })), data: ix.data };
}

/**
 * The program libraries take a TransactionSigner where a signature is needed; we only build unsigned transactions, so
 * this stands in for one: the address with no way to sign. Signing happens in the owner's wallet or the Chief key's
 * own signer, never here.
 */
function signerLike(address: Address) {
  return {
    address,
    signTransactions: async () => {
      throw new Error("unsigned build: this placeholder never signs");
    },
  };
}

// ------------------------------------------------------------------------------------------------ lookup tables

export const LOOKUP_TABLE_PROGRAM = "AddressLookupTab1e1111111111111111111111111" as Address;
/** A lookup table's address: PDA([authority, recent_slot u64 LE]) under the lookup table program. */
export async function lookupTablePda(authority: Address, recentSlot: bigint): Promise<readonly [Address, number]> {
  return getProgramDerivedAddress({ programAddress: LOOKUP_TABLE_PROGRAM, seeds: [enc.encode(authority), new Writer().u64(recentSlot).done()] });
}
/** CreateLookupTable (tag 0): recent slot u64, bump u8; accounts [table, authority, payer, system]. */
export function createLookupTableIx(o: { table: Address; bump: number; recentSlot: bigint; authority: Address; payer: Address }): Instruction {
  return { programAddress: LOOKUP_TABLE_PROGRAM, accounts: [w(o.table), rs(o.authority), ws(o.payer), ro(SYSTEM_PROGRAM)], data: new Writer().u32(0).u64(o.recentSlot).u8(o.bump).done() };
}
/** ExtendLookupTable (tag 2): u64 count then the addresses; accounts [table, authority, payer, system]. */
export function extendLookupTableIx(o: { table: Address; authority: Address; payer: Address; addresses: readonly Address[] }): Instruction {
  const data = new Writer().u32(2).u64(o.addresses.length);
  for (const a of o.addresses) data.pubkey(a);
  return { programAddress: LOOKUP_TABLE_PROGRAM, accounts: [w(o.table), rs(o.authority), ws(o.payer), ro(SYSTEM_PROGRAM)], data: data.done() };
}

export { ATA_PROGRAM };
