// The Danger Zone on chain: `FollowChain` (../follow/contract.ts) built on a Squads smart account, its two permissions
// for the Chief key, the swap guard and the stop flag. Every transaction comes back unsigned (version 0, base64 wire):
// the owner signs setup and owner actions in their wallet; the Chief key signs swaps. Runs in Cloudflare Workers
// (fetch-based RPC, Web Crypto, no Node APIs). Nothing here signs or sends.
import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  fetchAddressesForLookupTables,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Instruction,
  type Rpc,
  type SolanaRpcApi,
} from "@solana/kit";
import { getRequestHeapFrameInstruction, getSetComputeUnitLimitInstruction, getSetComputeUnitPriceInstruction } from "@solana-program/compute-budget";
import { getAddMemoInstruction } from "@solana-program/memo";
import { limitsRefusal, PLAN_MAX_BUY_MINTS, SETUP_STEPS, type ChainLimits, type FollowAccount, type FollowChain, type OwnerActionKind, type SetupParams } from "../follow/contract";
import { chainMinOut, decodeRouteArgs, parseBuild, SHARED_ACCOUNTS_ROUTE_V2, toKitInstruction, USDC_DECIMALS, type JupBuild } from "../jupiter";
import { Reader, sameBytes } from "./bytes";
import { DISC, GUARD, HOOK_AUTHORITY, JUPITER, SHARED_ROUTE, SQUADS_PROGRAM, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, TX_LIMIT_V0, USDC } from "./constants";
import {
  ataOf,
  createAtaIx,
  createSmartAccountIx,
  guardHookAccounts,
  guardInitIx,
  guardScratchPda,
  policyCreateAction,
  policyExecIx,
  policyPda,
  policyRemoveAction,
  programConfigPda,
  settingsPda,
  settingsSyncIx,
  STOP_MINT_SPACE,
  stopFlagCreateIxs,
  stopFlagLowerIx,
  stopFlagMint,
  stopFlagRaiseIx,
  stopFlagSeed,
  transferCheckedIx,
  transferSolIx,
  createLookupTableIx,
  extendLookupTableIx,
  lookupTablePda,
  LOOKUP_TABLE_PROGRAM,
  vaultExecIx,
  vaultPda,
} from "./instructions";
import { buyPolicy, decodePolicy, DEFAULT_MAX_SLIPPAGE_BPS, policyProblems, sellPolicy, type GuardContext, type PolicyCreation } from "./policy";

export type ChainRpc = Rpc<SolanaRpcApi>;

export type SquadsChainOptions = {
  rpc: ChainRpc;
  /** The deployed swap guard's program address. */
  guardProgram: string;
  /** Highest slippage a swap instruction may carry (bps). Default 1000. */
  maxSlippageBps?: number;
  /** Priority fee for the owner's transactions, micro-lamports per compute unit. Default 10,000. */
  ownerMicroLamports?: number;
  now?: () => Date;
};

/** Dollars to raw USDC (6 decimals), rounded to the cent. */
export const usdToRaw = (usd: number) => BigInt(Math.round(usd * 100)) * 10n ** BigInt(USDC_DECIMALS - 2);

/** read()'s words for a closed stop flag, and what fixes it (owner action "flag"). */
/** read()'s words for a permission that isn't there (both gone: the owner revoked them, here or elsewhere). */
export const permissionGone = (name: "buy permission" | "sell permission") => `${name}: not in place`;
/** read()'s words for a live permission the account's record doesn't name (number `seed`, at `addr`). */
export const OTHER_PERMISSION = "another permission is in place";
/** read()'s words for a policy of these settings Squads holds that can't be read. */
export const UNREADABLE_PERMISSION = "a permission on this account can't be read";
export const otherPermission = (addr: string, seed: number) => `${OTHER_PERMISSION} on this account (number ${seed}, ${addr}): Remove the key removes every permission`;
export const FLAG_MISSING =
  "the stop flag's account was closed (a wallet's \"close empty accounts\" tool can do this): every trade, sells included, fails until you put it back (Put the stop flag back)";
/** Setup can't go on: someone sent SOL to the guard's scratch address for this account. */
export const SCRATCH_BLOCKED =
  "this setup can't start: someone sent SOL to an address the setup needs, which blocks it (the guard program can't be changed). Nothing of yours moved. Try again later: a new try uses a new address once other Squads accounts are made";

/**
 * Compute for a permission's setup step (2 and 3). Squads' address derivations cost a different amount for each account
 * (fixed once step 1 picked the address): measured on the copy, 44,799 to 59,799 units over 16 setups, so the old limit
 * of 60,000 left some accounts unable ever to finish step 2 (seen: "Computational budget exceeded" on a plan).
 */
export const GRANT_UNITS = 120_000;

const PLACEHOLDER_BLOCKHASH = { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 0n };

/** The least SOL a plan's trading key may be sent at setup: 0.001 SOL (a new account must hold about 0.00089). */
export const MIN_GAS_LAMPORTS = 1_000_000n;

/** The permissions' seeds: Squads numbers a smart account's policies 1, 2, ...; setup creates buy first, then sell. */
export const BUY_POLICY_SEED = 1n;
export const SELL_POLICY_SEED = 2n;

/**
 * Heap for a swap through a permission. Squads copies the swap and its accounts to call each hook, and with the default
 * 32 KiB heap it fails on heavier routes ("Access violation ... in heap region", seen on the mainnet copy, Dec 3).
 */
export const SWAP_HEAP_BYTES = 256 * 1024;

/**
 * What a swap through a permission needs from Jupiter: its shared-accounts swap, at most 14 accounts, never Manifest.
 * 14 because the sell probe (two permission calls in one transaction) fits only with one-hop routes: measured on the
 * copy with the account's lookup table, one hop each way came to 1,006 to 1,137 bytes and two hops to 1,319 to 1,447
 * (the limit is 1,232); asked for at most 14 accounts, Jupiter gave one-hop routes. Manifest: the follow build found it
 * refused through a permission; a Manifest-only sale passed in simulation on the copy on Dec 3, not understood yet, so
 * it stays out.
 */
export const JUPITER_BUILD_HINTS = { useSharedAccounts: true, wrapAndUnwrapSol: false, maxAccounts: 14, excludeDexes: ["Manifest"] } as const;
/** When policySwap or policyProbe says "too large", ask Jupiter again with this many accounts at most. */
export const JUPITER_RETRY_MAX_ACCOUNTS = 10;

type Derived = {
  vault: Address;
  vaultUsdc: Address;
  guard: GuardContext;
  stopMint: Address;
  buy: PolicyCreation;
  sell: PolicyCreation;
  /** The buy permission setup made (policy 1): the address the lookup table holds, even after a plan's tokens change. */
  firstBuyPolicy: Address;
  /** Plans only: the tokens the buy permission allows. */
  buyMints: Address[] | null;
};

/** The features' account inputs (absent `feature` is "breakout"). */
type FeatureInputs = { feature?: "breakout" | "plan"; buyMints?: readonly string[] };
const isPlan = (a: FeatureInputs) => a.feature === "plan";

/** A plan's tokens, checked: 1 to PLAN_MAX_BUY_MINTS distinct token addresses, never USDC (what buys are paid in). */
export function checkBuyMints(list: readonly string[] | undefined): Address[] {
  if (!Array.isArray(list) || list.length < 1 || list.length > PLAN_MAX_BUY_MINTS) throw new Error(`a plan needs 1 to ${PLAN_MAX_BUY_MINTS} tokens to buy`);
  const out = list.map((m) => address(m));
  if (new Set(out).size !== out.length) throw new Error("a plan's tokens must not repeat");
  if (out.includes(USDC)) throw new Error("a plan cannot buy USDC with USDC");
  return out;
}

export class SquadsFollowChain implements FollowChain {
  private readonly rpc: ChainRpc;
  readonly guardProgram: Address;
  private readonly maxSlippageBps: number;
  private readonly ownerMicroLamports: number;
  private readonly now: () => Date;

  constructor(o: SquadsChainOptions) {
    this.rpc = o.rpc;
    this.guardProgram = address(o.guardProgram);
    this.maxSlippageBps = o.maxSlippageBps ?? DEFAULT_MAX_SLIPPAGE_BPS;
    this.ownerMicroLamports = o.ownerMicroLamports ?? 10_000;
    this.now = o.now ?? (() => new Date());
  }

  /** Everything that follows from the account's addresses and limits: the guard's accounts and both permissions. */
  async derive(a: { owner: string; settings: string; usdcDailyCapUsd: number; perSwapMaxUsd: number } & FeatureInputs): Promise<Derived> {
    const vault = await vaultPda(address(a.settings));
    const vaultUsdc = await ataOf(vault, USDC);
    const [scratch, bump] = await guardScratchPda(this.guardProgram, vault);
    const stopMint = await stopFlagMint(address(a.owner), stopFlagSeed(vault));
    const stopFlag = await ataOf(address(a.owner), stopMint);
    const guard = { program: this.guardProgram, scratch, bump, stopFlag };
    const common = { vault, vaultUsdc, guard, maxSlippageBps: this.maxSlippageBps };
    const buyMints = isPlan(a) ? checkBuyMints(a.buyMints) : null;
    return {
      vault,
      vaultUsdc,
      guard,
      stopMint,
      buy: buyPolicy({ ...common, perSwapMaxRaw: usdToRaw(a.perSwapMaxUsd), dailyCapRaw: usdToRaw(a.usdcDailyCapUsd), ...(buyMints ? { buyMints } : {}) }),
      sell: sellPolicy(common),
      firstBuyPolicy: await policyPda(address(a.settings), BUY_POLICY_SEED),
      buyMints,
    };
  }

  /** The setup's inputs, checked (the same checks for setup and every step). */
  private checkSetup(o: SetupParams) {
    const owner = address(o.owner);
    const chiefKey = address(o.chiefKey);
    if (owner === chiefKey) throw new Error("the Chief key cannot be the owner's wallet");
    if (!(o.depositUsdcRaw > 0n)) throw new Error("the deposit must be more than 0");
    for (const [k, v] of [["usdcDailyCapUsd", o.usdcDailyCapUsd], ["perSwapMaxUsd", o.perSwapMaxUsd]] as const)
      if (!Number.isFinite(v) || v < 0.01) throw new Error(`${k} must be at least $0.01`);
    if (o.perSwapMaxUsd > o.usdcDailyCapUsd) throw new Error("the per-swap maximum cannot be above the daily cap");
    if (o.feature !== undefined && o.feature !== "breakout" && o.feature !== "plan") throw new Error(`unknown feature ${String(o.feature)}`);
    if (isPlan(o)) {
      checkBuyMints(o.buyMints);
      // Enough for the trading key to exist on its own (rent) and pay its fees; the contract's default is 0.02 SOL.
      if (typeof o.gasLamports !== "bigint" || o.gasLamports < MIN_GAS_LAMPORTS) throw new Error(`a plan's trading key needs at least ${MIN_GAS_LAMPORTS} lamports of SOL`);
    } else if (o.buyMints !== undefined || o.gasLamports !== undefined) throw new Error("token lists and gas are for plans only");
    return { owner, chiefKey };
  }

  /** The next smart account index, from Squads' program config (its counter and treasury), read now. */
  private async nextSettings() {
    const configAddr = await programConfigPda();
    const cfg = await this.rpc.getAccountInfo(configAddr, { encoding: "base64" }).send();
    if (!cfg.value) throw new Error("Squads program config not found");
    const cfgData = getBase64Encoder().encode(cfg.value.data[0]) as Uint8Array;
    if (!sameBytes(cfgData.subarray(0, 8), DISC.programConfig)) throw new Error("not Squads' program config");
    const r = new Reader(cfgData, 8);
    const index = r.u128();
    r.pubkey(); // authority
    r.u64(); // creation fee
    const treasury = r.pubkey();
    const [settings, settingsBump] = await settingsPda(index + 1n);
    return { configAddr, treasury, settings, settingsBump };
  }

  /**
   * Everything setup builds for an account at `settings`, step by step: the same instructions whether they are built
   * all at once (setup) or one step at a time (setupStep). Step 1's instructions need Squads' config (`next`); step 4's
   * need a recent slot, so it comes as a function of the slot.
   */
  private async setupPlan(o: SetupParams, settings: Address, next: Awaited<ReturnType<SquadsFollowChain["nextSettings"]>> | null) {
    const { owner, chiefKey } = this.checkSetup(o);
    const d = await this.derive({ owner, settings, usdcDailyCapUsd: o.usdcDailyCapUsd, perSwapMaxUsd: o.perSwapMaxUsd, feature: o.feature, buyMints: o.buyMints });
    const ownerUsdc = await ataOf(owner, USDC);
    const buyPolicyAddr = await policyPda(settings, BUY_POLICY_SEED);
    const sellPolicyAddr = await policyPda(settings, SELL_POLICY_SEED);

    // 1. The account, its USDC account, the deposit, the guard's scratch account and the stop flag, all at once: if the
    //    account cannot be created at this address, nothing else in it happens (the deposit included).
    const first = async (): Promise<Instruction[]> => {
      if (!next) throw new Error("step 1 needs Squads' next account index");
      // Anyone may create the guard's (empty) scratch account for a vault, and the next vault address is predictable, so
      // one may already exist; it is then used as it is (creating it again would fail the whole first transaction).
      const scratchInfo = (await this.rpc.getAccountInfo(d.guard.scratch, { encoding: "base64" }).send()).value;
      const scratchReady = !!scratchInfo && scratchInfo.owner === this.guardProgram && (getBase64Encoder().encode(scratchInfo.data[0]) as Uint8Array).length >= GUARD.scratchLen;
      // Someone sent SOL to the scratch address without making it: the guard's init (CreateAccount) then always fails,
      // and only the guard could fix that (it is immutable). Said plainly here instead of a transaction that fails.
      if (scratchInfo && !scratchReady) throw new Error(SCRATCH_BLOCKED);
      const mintRent = await this.rpc.getMinimumBalanceForRentExemption(BigInt(STOP_MINT_SPACE)).send();
      // The stop flag's mint address may hold SOL someone sent it (that would fail CreateAccountWithSeed): then it is
      // made with AllocateWithSeed instead, which only the owner can sign. Any other state there is not ours to use.
      const mintInfo = (await this.rpc.getAccountInfo(d.stopMint, { encoding: "base64" }).send()).value;
      if (mintInfo && (mintInfo.owner !== SYSTEM_PROGRAM || (getBase64Encoder().encode(mintInfo.data[0]) as Uint8Array).length !== 0))
        throw new Error("the stop flag's address is already in use; try the setup again");
      const prefundedLamports = mintInfo ? BigInt(mintInfo.lamports) : 0n;
      return [
        createSmartAccountIx({ programConfig: next.configAddr, treasury: next.treasury, creator: owner, settings, signer: owner }),
        createAtaIx({ payer: owner, owner: d.vault, mint: USDC, ata: d.vaultUsdc }),
        transferCheckedIx({ source: ownerUsdc, mint: USDC, destination: d.vaultUsdc, authority: owner, amount: o.depositUsdcRaw, decimals: USDC_DECIMALS }),
        ...(scratchReady ? [] : [guardInitIx({ guardProgram: this.guardProgram, payer: owner, scratch: d.guard.scratch, bump: d.guard.bump, vault: d.vault })]),
        ...stopFlagCreateIxs({ owner, mint: d.stopMint, flag: d.guard.stopFlag, seed: stopFlagSeed(d.vault), rentLamports: mintRent, prefundedLamports }),
        // Plans: the trading key's SOL for its fees, in the same transaction (step 1 on chain means it was sent).
        ...(isPlan(o) ? [transferSolIx({ from: owner, to: chiefKey, lamports: o.gasLamports! })] : []),
      ];
    };
    // 2 and 3. The two permissions, each naming the Chief key alone; the owner pays their rent, so only the owner can
    //    remove them (Squads returns a removed policy's rent to its rent payer and checks it is the one removing it).
    const grant = (seed: bigint, creation: PolicyCreation, policy: Address) =>
      settingsSyncIx({ settings, rentPayer: owner, signers: [owner], actions: [policyCreateAction({ seed, creation, signers: [chiefKey] })], extra: [policy] });
    // 4. The account's lookup table of its fixed addresses, the owner its payer and only authority. Its address comes
    //    from a recent slot, so it must land within a few minutes of being built.
    const tableAddrs = this.tableAddresses(d, d.firstBuyPolicy, sellPolicyAddr);
    const table = async (recentSlot: bigint) => {
      const [lookupTable, tableBump] = await lookupTablePda(owner, recentSlot);
      return {
        lookupTable,
        ixs: [
          createLookupTableIx({ table: lookupTable, bump: tableBump, recentSlot, authority: owner, payer: owner }),
          extendLookupTableIx({ table: lookupTable, authority: owner, payer: owner, addresses: tableAddrs }),
        ],
      };
    };
    const account = (lookupTable: Address): FollowAccount => ({
      ...(isPlan(o) ? { feature: "plan" as const, buyMints: [...d.buyMints!] } : {}),
      owner,
      settings,
      vault: d.vault,
      chiefKey,
      buyPolicy: buyPolicyAddr,
      sellPolicy: sellPolicyAddr,
      guardProgram: this.guardProgram,
      stopFlag: d.guard.stopFlag,
      lookupTable,
      usdcDailyCapUsd: o.usdcDailyCapUsd,
      perSwapMaxUsd: o.perSwapMaxUsd,
      createdAt: this.now().toISOString(),
      createdSignatures: [],
    });
    // A plan's buy permission grows 32 bytes with each token: make sure its step fits before anything is on chain
    // (else step 1 would take the deposit and step 2 could never be built).
    if (isPlan(o)) {
      try {
        this.wire(owner, PLACEHOLDER_BLOCKHASH, [grant(BUY_POLICY_SEED, d.buy, buyPolicyAddr)], GRANT_UNITS, this.ownerMicroLamports);
      } catch (e) {
        if (/too large/.test((e as Error).message)) throw new Error(`a plan's buy permission with ${d.buyMints!.length} tokens does not fit one transaction: choose fewer tokens`);
        throw e;
      }
    }
    const unitsFirst = next ? 140_000 + (255 - next.settingsBump) * 1_600 : 0;
    return { d, first, grantBuy: () => [grant(BUY_POLICY_SEED, d.buy, buyPolicyAddr)], grantSell: () => [grant(SELL_POLICY_SEED, d.sell, sellPolicyAddr)], table, account, unitsFirst };
  }

  async setup(o: SetupParams) {
    const next = await this.nextSettings();
    const plan = await this.setupPlan(o, next.settings, next);
    const owner = address(o.owner);
    const first = await plan.first();
    const { value: blockhash } = await this.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
    const recentSlot = await this.rpc.getSlot({ commitment: "finalized" }).send();
    const t = await plan.table(recentSlot);
    const transactions = [
      this.wire(owner, blockhash, first, plan.unitsFirst, this.ownerMicroLamports),
      this.wire(owner, blockhash, plan.grantBuy(), GRANT_UNITS, this.ownerMicroLamports),
      this.wire(owner, blockhash, plan.grantSell(), GRANT_UNITS, this.ownerMicroLamports),
      this.wire(owner, blockhash, t.ixs, 40_000, this.ownerMicroLamports),
    ];
    return { account: plan.account(t.lookupTable), transactions };
  }

  /**
   * One setup step, built now (see FollowChain.setupStep). Step 1 reads the next index now and may give new addresses,
   * but only while nothing of `account` is on chain; steps 2 to 4 are built for `account` as it is, which must be the
   * account these inputs give (the same owner, Chief key and limits). Step 4 gives a new lookup table address.
   */
  async setupStep(o: SetupParams & { step: number; account: FollowAccount | null }) {
    const owner = address(o.owner);
    const { value: blockhash } = await this.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
    if (o.step === 1) {
      if (o.account && (await this.setupProgress(o.account)).done[0]) throw new Error("step 1 is already on chain: the account is fixed");
      const next = await this.nextSettings();
      const plan = await this.setupPlan(o, next.settings, next);
      // The table address is filled in at step 4; until then it is the one an earlier step 4 built, or a placeholder.
      const lookupTable = o.account && o.account.settings === next.settings ? address(o.account.lookupTable) : (await lookupTablePda(owner, 0n))[0];
      return { account: plan.account(lookupTable), transaction: this.wire(owner, blockhash, await plan.first(), plan.unitsFirst, this.ownerMicroLamports) };
    }
    if (!Number.isInteger(o.step) || o.step < 2 || o.step > SETUP_STEPS) throw new Error(`there is no setup step ${o.step}`);
    const a = o.account;
    if (!a) throw new Error(`step ${o.step} needs the account step 1 created`);
    const plan = await this.setupPlan(o, address(a.settings), null);
    const same = plan.account(address(a.lookupTable));
    for (const k of ["owner", "settings", "vault", "chiefKey", "buyPolicy", "sellPolicy", "guardProgram", "stopFlag", "usdcDailyCapUsd", "perSwapMaxUsd"] as const)
      if (same[k] !== a[k]) throw new Error(`the account does not match these setup inputs (${k})`);
    if ((same.feature ?? "breakout") !== (a.feature ?? "breakout") || JSON.stringify(same.buyMints ?? null) !== JSON.stringify(a.buyMints ?? null))
      throw new Error("the account does not match these setup inputs (feature or tokens)");
    if (o.step === 2) return { account: a, transaction: this.wire(owner, blockhash, plan.grantBuy(), GRANT_UNITS, this.ownerMicroLamports) };
    if (o.step === 3) return { account: a, transaction: this.wire(owner, blockhash, plan.grantSell(), GRANT_UNITS, this.ownerMicroLamports) };
    const recentSlot = await this.rpc.getSlot({ commitment: "finalized" }).send();
    const t = await plan.table(recentSlot);
    return { account: { ...a, lookupTable: t.lookupTable }, transaction: this.wire(owner, blockhash, t.ixs, 40_000, this.ownerMicroLamports) };
  }

  /** Which setup steps are on chain, from the chain alone (see FollowChain.setupProgress). */
  async setupProgress(a: FollowAccount) {
    const d = await this.derive(a);
    const addrs = [a.settings, d.vaultUsdc, d.guard.stopFlag, d.guard.scratch, a.buyPolicy, a.sellPolicy, a.lookupTable].map((x) => address(x));
    const [settings, vaultUsdc, flag, scratch, buy, sell, table] = (await this.rpc.getMultipleAccounts(addrs, { encoding: "base64" }).send()).value;
    const bytes = (x: { data: readonly [string, string] } | null) => (x ? (getBase64Encoder().encode(x.data[0]) as Uint8Array) : null);
    const step1 =
      !!settings &&
      settings.owner === SQUADS_PROGRAM &&
      settingsProblems(bytes(settings)!, a.owner).length === 0 &&
      d.vault === a.vault &&
      !!vaultUsdc &&
      vaultUsdc.owner === TOKEN_PROGRAM &&
      !!flag &&
      flag.owner === TOKEN_PROGRAM &&
      !!scratch &&
      scratch.owner === this.guardProgram;
    const granted = (acc: typeof buy, creation: PolicyCreation) => {
      if (!acc || acc.owner !== SQUADS_PROGRAM) return false;
      try {
        return policyProblems("permission", decodePolicy(bytes(acc)!), { settings: address(a.settings), chiefKey: address(a.chiefKey), owner: address(a.owner), creation }).length === 0;
      } catch {
        return false;
      }
    };
    const tableState = table ? lookupTableState(table.owner, bytes(table)!) : null;
    const step4 = lookupTableProblems(tableState, a.owner, this.tableAddresses(d, d.firstBuyPolicy, address(a.sellPolicy))).length === 0;
    return { done: [step1, granted(buy, d.buy), granted(sell, d.sell), step4] };
  }

  /** One swap through a permission: the instructions that must come first (the output account when it is new) and the
   * Squads call with the guard before and after. Refuses locally whatever the permission would refuse. */
  private async swapCall(a: FollowAccount, d: Derived, side: "buy" | "sell", build: JupBuild, created: Set<string> = new Set()) {
    const chief = address(a.chiefKey);
    const swap = toKitInstruction(build.swapInstruction);
    const problems = checkSwap(swap, side, d);
    if (side === "buy" && d.buyMints && !d.buyMints.includes(swap.accounts?.[SHARED_ROUTE.destinationMint]?.address as Address)) problems.push("the plan does not buy this token");
    if (problems.length) throw new Error(`refused before signing: ${problems.join("; ")}`);
    const acc = (i: number) => swap.accounts![i].address;
    const pre: Instruction[] = [];
    if (side === "buy") {
      // Squads checks the output account's owner before the swap runs, so it must exist first; the Chief key pays.
      const outProgram = acc(SHARED_ROUTE.destinationTokenProgram);
      const want = await ataOf(d.vault, acc(SHARED_ROUTE.destinationMint), outProgram);
      if (want !== acc(SHARED_ROUTE.destination)) throw new Error("refused before signing: the output account is not the account's own token account");
      // Only when it does not exist yet: the instruction costs about 45 bytes, and every byte counts here.
      const exists = (await this.rpc.getAccountInfo(want, { encoding: "base64" }).send()).value !== null;
      if (!exists && !created.has(want)) {
        pre.push(createAtaIx({ payer: chief, owner: d.vault, mint: acc(SHARED_ROUTE.destinationMint), ata: want, tokenProgram: outProgram }));
        created.add(want);
      }
    }
    const call = policyExecIx({
      policy: address(side === "buy" ? a.buyPolicy : a.sellPolicy),
      signers: [chief],
      inner: [swap],
      constraintIndexes: [0],
      hookAccounts: [...guardHookAccounts(d.guard), ...guardHookAccounts(d.guard)],
    });
    return { swap, pre, call, keepOut: [acc(SHARED_ROUTE.destination), acc(SHARED_ROUTE.source)] };
  }

  /** The lookup tables of the given swaps, read from the chain, with the account's own addresses kept out of them. */
  /** The lookup tables for a swap: Jupiter's, read from the chain, and the account's own table when it is as created
   * and usable (else the swap is built without it, which is safe but may not fit). */
  private async tablesFor(builds: JupBuild[], keep: string[], a: FollowAccount, d: Derived) {
    const own = address(a.lookupTable);
    const tableAddrs = [...new Set(builds.flatMap((b) => b.lookupTables))].filter((t) => t !== own).map((t) => address(t));
    const tables = tableAddrs.length ? await fetchAddressesForLookupTables(tableAddrs, this.rpc) : {};
    const mine = await this.usableAccountTable(a, d);
    // The account's own addresses never come from Jupiter's tables: they come from the account's table, or are written
    // out. A kept-out entry is replaced by the table's own address (positions never shift).
    const keepOut = new Set(keep);
    const forCompression: Record<string, Address[]> = {
      ...Object.fromEntries(Object.entries(tables).map(([k, list]) => [k, list.map((x) => (keepOut.has(x) ? address(k) : x))])),
      ...(mine ? { [own]: mine } : {}),
    };
    const all: Record<string, readonly Address[]> = { ...tables, ...(mine ? { [own]: mine } : {}) };
    const contents = Object.fromEntries(Object.entries(all).map(([k, v]) => [k, [...v] as readonly string[]]));
    return { forCompression, contents };
  }

  /** The account's table contents when it is exactly as created and can be used now; waits briefly for the slot after
   * its last extension (a table can't be used in the slot it was extended in). Null otherwise. */
  private async usableAccountTable(a: FollowAccount, d: Derived): Promise<Address[] | null> {
    const want = this.tableAddresses(d, d.firstBuyPolicy, address(a.sellPolicy));
    for (let i = 0; i < 10; i++) {
      const info = (await this.rpc.getAccountInfo(address(a.lookupTable), { encoding: "base64" }).send()).value;
      if (!info) return null;
      const t = lookupTableState(info.owner, getBase64Encoder().encode(info.data[0]) as Uint8Array);
      if (lookupTableProblems(t, a.owner, want).length) return null;
      const slot = await this.rpc.getSlot({ commitment: "confirmed" }).send();
      if (t!.lastExtendedSlot < slot) return want;
      await new Promise((r) => setTimeout(r, 400));
    }
    return null;
  }

  /** What the account's lookup table holds: the account's fixed addresses, in this order. */
  tableAddresses(d: { vault: Address; vaultUsdc: Address; guard: GuardContext }, buyPolicy: Address, sellPolicy: Address): Address[] {
    return [d.vault, d.vaultUsdc, buyPolicy, sellPolicy, d.guard.scratch, HOOK_AUTHORITY, d.guard.stopFlag, this.guardProgram, USDC, TOKEN_PROGRAM, SYSTEM_PROGRAM];
  }

  /** The memo goes in exactly once, as given (the desk checks it); a transaction that does not fit is refused. */
  private wireWithMemo(payer: Address, blockhash: { blockhash: string; lastValidBlockHeight: bigint }, body: Instruction[], memoText: string, units: number, microLamports: number, tables: Record<string, Address[]>) {
    const memo = getAddMemoInstruction({ memo: memoText });
    const heap = getRequestHeapFrameInstruction({ bytes: SWAP_HEAP_BYTES });
    return this.wire(payer, blockhash, [heap, ...body, memo], units, microLamports, tables);
  }

  private ownAddresses(a: FollowAccount, d: Derived): string[] {
    return [d.vault, d.vaultUsdc, a.buyPolicy, a.sellPolicy, d.guard.scratch, d.guard.stopFlag, this.guardProgram, a.chiefKey];
  }

  async policySwap(o: { account: FollowAccount; side: "buy" | "sell"; swap: unknown; memo: string; computeUnits: number; microLamports: number }) {
    const a = o.account;
    const d = await this.derive(a);
    const build: JupBuild = isParsed(o.swap) ? o.swap : parseBuild(o.swap);
    const s = await this.swapCall(a, d, o.side, build);
    const t = await this.tablesFor([build], [...this.ownAddresses(a, d), ...s.keepOut], a, d);
    const { value: blockhash } = await this.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
    const transaction = this.wireWithMemo(address(a.chiefKey), blockhash, [...s.pre, s.call], o.memo, o.computeUnits, o.microLamports, t.forCompression);
    return { transaction, lookupTables: t.contents };
  }

  /**
   * The sell probe (simulation only, never signed or sent): `buy` through the buy permission, then `sell` (a sale of at
   * most the buy's guaranteed minimum back to USDC) through the sell permission, each inside the guard, in one version 0
   * transaction paid by the Chief key, with no priority fee. Throws "too large" when the two do not fit in 1,232 bytes.
   */
  async policyProbe(o: { account: FollowAccount; buy: unknown; sell: unknown; memo: string; computeUnits: number }) {
    const a = o.account;
    const d = await this.derive(a);
    const buy: JupBuild = isParsed(o.buy) ? o.buy : parseBuild(o.buy);
    const sell: JupBuild = isParsed(o.sell) ? o.sell : parseBuild(o.sell);
    const created = new Set<string>();
    const b = await this.swapCall(a, d, "buy", buy, created);
    const s = await this.swapCall(a, d, "sell", sell, created);
    const at = (ix: Instruction, i: number) => ix.accounts![i].address;
    if (at(s.swap, SHARED_ROUTE.source) !== at(b.swap, SHARED_ROUTE.destination) || at(s.swap, SHARED_ROUTE.sourceMint) !== at(b.swap, SHARED_ROUTE.destinationMint))
      throw new Error("refused: the probe's sale does not sell what its buy bought");
    const bought = decodeRouteArgs(b.swap.data!)!;
    const sold = decodeRouteArgs(s.swap.data!)!;
    // At most what the buy quotes. (Jupiter's otherAmountThreshold, which the desk sells, is rounded up and can be one
    // unit over the swap's own minimum, so checking against the minimum would refuse a sound probe.)
    if (sold.inAmount > bought.quotedOutAmount) throw new Error("refused: the probe's sale sells more than its buy quotes");
    const t = await this.tablesFor([buy, sell], [...this.ownAddresses(a, d), ...b.keepOut, ...s.keepOut], a, d);
    const { value: blockhash } = await this.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
    const transaction = this.wireWithMemo(address(a.chiefKey), blockhash, [...b.pre, b.call, ...s.pre, s.call], o.memo, o.computeUnits, 0, t.forCompression);
    return { transaction, lookupTables: t.contents };
  }

  async ownerAction(o: { account: FollowAccount; kind: OwnerActionKind; mint?: string; amountRaw?: bigint; buyMints?: string[]; usdcDailyCapUsd?: number; perSwapMaxUsd?: number }): Promise<{ transaction: string; account?: FollowAccount; more?: boolean }> {
    const a = o.account;
    const owner = address(a.owner);
    if (o.kind === "tokens") {
      if (!isPlan(a)) throw new Error("only a plan's tokens can be changed");
      return this.replaceBuy(a, { buyMints: [...checkBuyMints(o.buyMints)] });
    }
    if (o.kind === "limits") {
      // The same bounds the desk checks, again here: nothing outside them is ever built.
      const why = limitsRefusal(a.feature, a, o);
      if (why) throw new Error(why);
      return this.replaceBuy(a, { usdcDailyCapUsd: o.usdcDailyCapUsd!, perSwapMaxUsd: o.perSwapMaxUsd! });
    }
    const d = await this.derive(a);
    let ixs: Instruction[];
    if (o.kind === "gas") {
      if (!isPlan(a)) throw new Error("gas is for a plan's trading key only");
      if (typeof o.amountRaw !== "bigint" || o.amountRaw <= 0n) throw new Error("say how much SOL to send (lamports)");
      ixs = [transferSolIx({ from: owner, to: address(a.chiefKey), lamports: o.amountRaw })];
    } else if (o.kind === "deposit") {
      // Add money: USDC from the owner's own USDC account into the vault's, signed by the owner alone. Nothing else.
      if (typeof o.amountRaw !== "bigint" || o.amountRaw <= 0n) throw new Error("say how much USDC to add");
      const ownerUsdc = await ataOf(owner, USDC);
      const held = await this.tokenAmount(ownerUsdc);
      if (held === null || held < o.amountRaw) throw new Error("your wallet doesn't hold that much USDC");
      if (!(await this.rpc.getAccountInfo(d.vaultUsdc, { encoding: "base64" }).send()).value) throw new Error("the account's USDC account is missing");
      ixs = [transferCheckedIx({ source: ownerUsdc, mint: USDC, destination: d.vaultUsdc, authority: owner, amount: o.amountRaw, decimals: USDC_DECIMALS })];
    } else if (o.kind === "withdraw") {
      const mint = address(o.mint ?? USDC);
      const info = await this.rpc.getAccountInfo(mint, { encoding: "base64" }).send();
      if (!info.value) throw new Error("that token does not exist");
      const program = info.value.owner;
      if (program !== TOKEN_PROGRAM && program !== TOKEN_2022_PROGRAM) throw new Error("not a token mint");
      const decimals = (getBase64Encoder().encode(info.value.data[0]) as Uint8Array)[44];
      const source = await ataOf(d.vault, mint, program);
      const held = await this.tokenAmount(source);
      const amount = o.amountRaw ?? held ?? 0n;
      if (!(amount > 0n)) throw new Error("nothing to withdraw");
      if (held === null || amount > held) throw new Error("more than the account holds");
      const dest = await ataOf(owner, mint, program);
      ixs = [
        createAtaIx({ payer: owner, owner, mint, ata: dest, tokenProgram: program }),
        vaultExecIx({ settings: address(a.settings), signers: [owner], inner: [transferCheckedIx({ source, mint, destination: dest, authority: d.vault, amount, decimals, tokenProgram: program })] }),
      ];
    } else if (o.kind === "revoke") {
      return this.revokeAll(a);
    } else if (o.kind === "flag") {
      // The flag's token account was closed (a wallet's "close empty accounts" tool can: it is an empty account in the
      // owner's wallet). Put back at the same address, empty; the mint can't be closed, so it is still there.
      if ((await this.rpc.getAccountInfo(d.guard.stopFlag, { encoding: "base64" }).send()).value) throw new Error("the stop flag is in place: nothing to put back");
      ixs = [createAtaIx({ payer: owner, owner, mint: d.stopMint, ata: d.guard.stopFlag })];
    } else if (o.kind === "stop") {
      if (!(await this.rpc.getAccountInfo(d.guard.stopFlag, { encoding: "base64" }).send()).value) throw new Error(FLAG_MISSING);
      ixs = [stopFlagRaiseIx({ owner, mint: d.stopMint, flag: d.guard.stopFlag })];
    } else {
      if (!(await this.rpc.getAccountInfo(d.guard.stopFlag, { encoding: "base64" }).send()).value) throw new Error(FLAG_MISSING);
      const held = await this.tokenAmount(d.guard.stopFlag);
      if (!held) throw new Error("the stop flag is not raised");
      ixs = [stopFlagLowerIx({ owner, mint: d.stopMint, flag: d.guard.stopFlag, amount: held })];
    }
    const { value: blockhash } = await this.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
    return { transaction: this.wire(owner, blockhash, ixs, 80_000, this.ownerMicroLamports) };
  }

  /**
   * "tokens" (a plan's list) and "limits" (either feature's per-swap maximum and daily cap): the buy permission replaced
   * by one with `change` applied and nothing else different (derive() builds it exactly as setup would). Squads gives
   * every new policy the next number, so the new one has a new address (returned in `account`). The removal of the old
   * one and the new one go in one transaction when they fit; otherwise the removal first (`more: true`: no buy permission
   * until the new one lands, which is the safe side), and the same call once it landed gives the new one. The owner is
   * the only signer and the fee payer, and pays the new permission's rent (so only the owner can ever remove it). The
   * sell permission, the guard's accounts, the stop flag and the lookup table are not touched.
   */
  private async replaceBuy(a: FollowAccount, change: { buyMints: string[] } | ChainLimits): Promise<{ transaction: string; account?: FollowAccount; more?: boolean }> {
    const owner = address(a.owner);
    const settingsAddr = address(a.settings);
    const [settingsAcc, oldAcc, sellAcc] = (await this.rpc.getMultipleAccounts([settingsAddr, address(a.buyPolicy), address(a.sellPolicy)], { encoding: "base64" }).send()).value;
    if (!settingsAcc || settingsAcc.owner !== SQUADS_PROGRAM) throw new Error("the account is missing");
    if (!sellAcc) throw new Error("the account's permissions were revoked: nothing can trade from it again");
    const settingsData = getBase64Encoder().encode(settingsAcc.data[0]) as Uint8Array;
    // The settings must still be the owner's alone (the transaction's only signer).
    const problems = settingsProblems(settingsData, a.owner);
    if (problems.length) throw new Error(problems.join("; "));
    const lastSeed = settingsPolicySeed(settingsData);
    const oldExists = oldAcc !== null && oldAcc.owner === SQUADS_PROGRAM;
    if (!oldExists) {
      // The second step of a change (the old permission's removal landed), or a first step whose removal landed while
      // its end wasn't known. Squads' newest policy is then the removed buy permission or the sell permission: anything
      // else means a buy permission this account has no record of (a change that landed but was never recorded, or
      // one made outside Chief). A second one would sit beside it, each with its own daily limit: refused instead.
      const newest = await policyPda(settingsAddr, lastSeed);
      if (newest !== address(a.buyPolicy) && newest !== address(a.sellPolicy) && (await this.rpc.getAccountInfo(newest, { encoding: "base64" }).send()).value)
        throw new Error(`the account already has a newer buy permission than the one on record (${newest}): nothing was built, so there are never two`);
    }
    const seed = lastSeed + 1n;
    const newPolicy = await policyPda(settingsAddr, seed);
    const next: FollowAccount = { ...a, ...("buyMints" in change ? { buyMints: [...change.buyMints] } : { usdcDailyCapUsd: change.usdcDailyCapUsd, perSwapMaxUsd: change.perSwapMaxUsd }), buyPolicy: newPolicy };
    const nd = await this.derive(next);
    const create = policyCreateAction({ seed, creation: nd.buy, signers: [address(a.chiefKey)] });
    const { value: blockhash } = await this.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
    const ix = (actions: Uint8Array[], extra: Address[]) => settingsSyncIx({ settings: settingsAddr, rentPayer: owner, signers: [owner], actions, extra });
    const removeIx = ix([policyRemoveAction(address(a.buyPolicy))], [address(a.buyPolicy)]);
    const createIx = ix([create], [newPolicy]);
    const wire = (ixs: Instruction[]) => this.wire(owner, blockhash, ixs, 120_000, this.ownerMicroLamports);
    if (!oldExists) return { transaction: wire([createIx]), account: next };
    // Two settings changes, not one with two actions: Squads refuses a removal and a creation in the same change ("sum
    // of account balances before and after instruction do not match": the removal pays the owner back directly, then
    // the creation charges the owner by a call to the system program).
    try {
      return { transaction: wire([removeIx, createIx]), account: next };
    } catch (e) {
      if (!/too large/.test((e as Error).message)) throw e;
      return { transaction: wire([removeIx]), more: true };
    }
  }

  /**
   * The permissions that count for a revoke: every live Squads policy of these settings that names the account's trading
   * key as a signer, plus the two on record whatever they name. The settings keep the last policy number Squads gave,
   * so each policy address 1..last is looked at (100 to a request) and each live one decoded. A policy that doesn't
   * name the trading key is the owner's own business: left alone and never reported. `complete` is false when the
   * settings can't be read or give more than SCAN_CAP numbers: then only the two on record are looked at.
   * `settingsData`: the settings' bytes when the caller has read them already (read() has), else read here.
   */
  async keyPermissions(a: FollowAccount, settingsData?: Uint8Array | null): Promise<{ live: KeyPermission[]; complete: boolean; problems: string[] }> {
    const settingsAddr = address(a.settings);
    const recorded = [address(a.buyPolicy), address(a.sellPolicy)];
    const problems: string[] = [];
    let seeds: bigint[] | null = null;
    try {
      let data = settingsData;
      if (data === undefined) {
        const info = (await this.rpc.getAccountInfo(settingsAddr, { encoding: "base64" }).send()).value;
        data = info && info.owner === SQUADS_PROGRAM ? (getBase64Encoder().encode(info.data[0]) as Uint8Array) : null;
      }
      if (data) {
        const last = settingsPolicySeed(data);
        if (last > BigInt(SCAN_CAP)) problems.push(`the smart account has ${last} permission numbers, more than Chief looks through (${SCAN_CAP}): only the two on record were checked`);
        else seeds = Array.from({ length: Number(last) }, (_, i) => BigInt(i + 1));
      }
    } catch {
      /* below */
    }
    if (!seeds && !problems.length) problems.push("the smart account's permissions could not all be read: only the two on record were checked");
    const scanned = seeds ? await Promise.all(seeds.map(async (seed) => ({ address: await policyPda(settingsAddr, seed), seed: seed as bigint | null }))) : [];
    const candidates = [...scanned, ...recorded.filter((r) => !scanned.some((x) => x.address === r)).map((x) => ({ address: x, seed: null as bigint | null }))];
    const live: KeyPermission[] = [];
    for (let i = 0; i < candidates.length; i += 100) {
      const batch = candidates.slice(i, i + 100);
      const found = (await this.rpc.getMultipleAccounts(batch.map((c) => c.address), { encoding: "base64" }).send()).value;
      batch.forEach((c, j) => {
        const acc = found[j];
        if (!acc || acc.owner !== SQUADS_PROGRAM) return;
        const isRecorded = recorded.includes(c.address);
        const h = policyHeader(getBase64Encoder().encode(acc.data[0]) as Uint8Array);
        if (!isRecorded && !h) {
          // Squads holds it but it can't be read: it may name the trading key. Counted (never confirmed revoked on it),
          // reported, and never put in a removal (what removing it does can't be known).
          live.push({ address: c.address, seed: c.seed, recorded: false, removable: false });
          problems.push(`${UNREADABLE_PERMISSION} (number ${c.seed ?? "?"}, ${c.address}): Chief can't tell whether it names the trading key, so it can't confirm the account is revoked; look at it in Squads`);
          return;
        }
        if (!isRecorded && !h?.signers.includes(a.chiefKey)) return; // the owner's own policy
        // The owner can remove only what the owner pays the rent of (Squads returns a removed policy's rent to its rent
        // collector, who must be the one paying here): the two on record always (setup made them so).
        const removable = isRecorded || h?.rentCollector === a.owner;
        live.push({ address: c.address, seed: c.seed ?? h?.seed ?? null, recorded: isRecorded, removable });
        if (!removable) problems.push(`a permission naming the trading key is in place that Remove the key can't remove (number ${c.seed ?? h?.seed ?? "?"}, ${c.address}; its rent goes to ${h?.rentCollector ?? "an account Chief can't read"}): remove it with that account in Squads`);
      });
    }
    const sell = address(a.sellPolicy);
    const rank = (c: { seed: bigint | null }) => c.seed ?? -1n;
    const sorted = [...live.filter((c) => c.address !== sell).sort((x, y) => (rank(y) > rank(x) ? 1 : rank(y) < rank(x) ? -1 : 0)), ...live.filter((c) => c.address === sell)];
    return { live: sorted, complete: seeds !== null, problems };
  }

  /**
   * "revoke": the owner removes every permission that counts (keyPermissions) and can be removed by the owner, in one
   * transaction. Each removal costs about 66 bytes, so about fourteen fit; with more, the transaction removes as many as
   * fit, buy permissions first (newest first) and the sell permission last, and says `more`: once it lands, the same
   * call removes the rest. One the owner can't remove (its rent goes elsewhere) is left out so it can't fail the rest;
   * read() reports it. Owner-only. Always buildable while one recorded permission is live.
   */
  private async revokeAll(a: FollowAccount): Promise<{ transaction: string; more?: boolean }> {
    const owner = address(a.owner);
    const found = await this.keyPermissions(a);
    const live = found.live.filter((c) => c.removable).map((c) => c.address);
    if (!live.length) throw new Error(found.live.length ? found.problems.join("; ") : "no permission is in place on this account: nothing to remove");
    const { value: blockhash } = await this.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
    const build = (list: Address[]) => this.wire(owner, blockhash, [settingsSyncIx({ settings: address(a.settings), rentPayer: owner, signers: [owner], actions: list.map(policyRemoveAction), extra: list })], 80_000 + 20_000 * list.length, this.ownerMicroLamports);
    for (let n = live.length; n >= 1; n--) {
      try {
        return { transaction: build(live.slice(0, n)), ...(n < live.length ? { more: true } : {}) };
      } catch (e) {
        if (!/too large/.test((e as Error).message)) throw e;
      }
    }
    throw new Error("the removal does not fit one transaction");
  }

  async read(a: FollowAccount) {
    const problems: string[] = [];
    const d = await this.derive(a);
    // One request for every account read checks (the lookup table included); the vault's balances take one per token
    // program. Three requests in all, every desk pass that reads the chain (counted against the desks' allowance).
    const addrs = [a.settings, a.buyPolicy, a.sellPolicy, d.guard.stopFlag, d.guard.scratch, a.lookupTable].map((x) => address(x));
    const [settings, buy, sell, flag, scratch, tableInfo] = (await this.rpc.getMultipleAccounts(addrs, { encoding: "base64" }).send()).value;
    const bytes = (x: { data: readonly [string, string] } | null) => (x ? (getBase64Encoder().encode(x.data[0]) as Uint8Array) : null);

    if (d.vault !== a.vault) problems.push("the vault does not belong to these settings");
    if (a.guardProgram !== this.guardProgram) problems.push("the account names another guard program");
    if (!settings || settings.owner !== SQUADS_PROGRAM) problems.push("the smart account is missing");
    else {
      problems.push(...settingsProblems(bytes(settings)!, a.owner));
    }
    const checkPolicy = (name: "buy permission" | "sell permission", acc: typeof buy, creation: PolicyCreation) => {
      if (!acc || acc.owner !== SQUADS_PROGRAM) return problems.push(permissionGone(name));
      try {
        problems.push(...policyProblems(name, decodePolicy(bytes(acc)!), { settings: address(a.settings), chiefKey: address(a.chiefKey), owner: address(a.owner), creation }));
      } catch (e) {
        problems.push(`${name}: could not be read (${(e as Error).message})`);
      }
    };
    checkPolicy("buy permission", buy, d.buy);
    checkPolicy("sell permission", sell, d.sell);

    // Every permission that counts (keyPermissions): the two on record were just read; the others only when Squads has
    // given more numbers than the two on record account for, so an account that never changed costs no extra request.
    let permissions: { live: string[]; complete: boolean };
    {
      const settingsData = settings && settings.owner === SQUADS_PROGRAM ? bytes(settings) : null;
      const recordedLive = [buy && buy.owner === SQUADS_PROGRAM ? a.buyPolicy : null, sell && sell.owner === SQUADS_PROGRAM ? a.sellPolicy : null].filter((x): x is string => !!x);
      let last: bigint | null = null;
      try {
        last = settingsData ? settingsPolicySeed(settingsData) : null;
      } catch {
        last = null;
      }
      const onlyRecorded = last !== null && last <= 2n && (await Promise.all([1n, 2n].slice(0, Number(last)).map((n) => policyPda(address(a.settings), n)))).every((x) => x === a.buyPolicy || x === a.sellPolicy);
      if (onlyRecorded) permissions = { live: recordedLive, complete: true };
      else {
        const k = await this.keyPermissions(a, settingsData);
        for (const c of k.live) if (!c.recorded && c.removable) problems.push(otherPermission(c.address, Number(c.seed ?? 0n)));
        problems.push(...k.problems);
        // The two requests of this read must agree about the two on record (a lagging node can answer one of them
        // differently): if not, this read proves nothing and the next pass reads again.
        const agree = [a.buyPolicy, a.sellPolicy].every((x) => recordedLive.includes(x) === k.live.some((c) => c.address === x));
        if (!agree) problems.push("the account's permissions read differently within one read: read again on the next pass");
        permissions = { live: k.live.map((c) => c.address), complete: k.complete && agree };
      }
    }

    let stopped = true;
    const flagData = bytes(flag);
    if (!flag || flag.owner !== TOKEN_PROGRAM || !flagData || flagData.length < 72) problems.push(FLAG_MISSING);
    else {
      const r = new Reader(flagData);
      const mint = r.pubkey();
      const holder = r.pubkey();
      if (mint !== d.stopMint || holder !== a.owner) problems.push("the stop flag is not the owner's");
      stopped = r.u64() > 0n;
    }
    if (!scratch || scratch.owner !== this.guardProgram) problems.push("the guard's scratch account is missing");
    const table = tableInfo ? lookupTableState(tableInfo.owner, getBase64Encoder().encode(tableInfo.data[0]) as Uint8Array) : null;
    problems.push(...lookupTableProblems(table, a.owner, this.tableAddresses(d, d.firstBuyPolicy, address(a.sellPolicy))));

    const balancesRaw: Record<string, string> = {};
    for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
      const list = await this.rpc.getTokenAccountsByOwner(d.vault, { programId }, { encoding: "base64" }).send();
      for (const t of list.value) {
        const r = new Reader(getBase64Encoder().encode(t.account.data[0]) as Uint8Array);
        const mint = r.pubkey();
        r.pubkey();
        const amount = r.u64();
        balancesRaw[mint] = (BigInt(balancesRaw[mint] ?? "0") + amount).toString();
      }
    }
    return { ok: problems.length === 0, stopped, balancesRaw, problems, permissions };
  }

  private async tokenAmount(account: Address): Promise<bigint | null> {
    const v = (await this.rpc.getAccountInfo(account, { encoding: "base64" }).send()).value;
    if (!v) return null;
    const data = getBase64Encoder().encode(v.data[0]) as Uint8Array;
    return data.length >= 72 ? new Reader(data, 64).u64() : null;
  }

  /** An unsigned version 0 transaction: compute limit and price first, the fee payer as the only required signer. */
  private wire(feePayer: Address, blockhash: { blockhash: string; lastValidBlockHeight: bigint }, ixs: Instruction[], units: number, microLamports: number, tables: Record<string, Address[]> = {}): string {
    let msg = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(feePayer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash as Parameters<typeof setTransactionMessageLifetimeUsingBlockhash>[0], m),
      (m) => appendTransactionMessageInstructions([getSetComputeUnitLimitInstruction({ units }), getSetComputeUnitPriceInstruction({ microLamports }), ...ixs], m),
    );
    if (Object.keys(tables).length) msg = compressTransactionMessageUsingAddressLookupTables(msg, tables as Parameters<typeof compressTransactionMessageUsingAddressLookupTables>[1]) as typeof msg;
    const tx = compileTransaction(msg);
    const size = getTransactionEncoder().encode(tx).length;
    if (size > TX_LIMIT_V0) throw new Error(`transaction too large: ${size} bytes (the limit is ${TX_LIMIT_V0})`);
    return getBase64EncodedWireTransaction(tx);
  }
}

/** A live permission that counts for a revoke (see keyPermissions). */
export type KeyPermission = { address: Address; seed: bigint | null; recorded: boolean; removable: boolean };
/** The most policy numbers keyPermissions looks through; above it, only the two on record (and a problem). */
export const SCAN_CAP = 256;

/** A Squads policy's signers and rent collector, whatever its kind (null when it can't be read). The rent collector is
 * read from a program interaction policy only (the only kind Chief makes); for another kind it is null. */
export function policyHeader(data: Uint8Array): { seed: bigint; signers: string[]; rentCollector: string | null } | null {
  try {
    if (!sameBytes(data.subarray(0, 8), DISC.policy)) return null;
    const r = new Reader(data, 8);
    r.pubkey(); // settings
    const seed = r.u64();
    r.u8();
    r.u64();
    r.u64();
    const signers = r.vec((r) => {
      const key = r.pubkey();
      r.u8(); // permissions mask
      return key;
    });
    let rentCollector: string | null = null;
    try {
      rentCollector = decodePolicy(data).rentCollector;
    } catch {
      rentCollector = null;
    }
    return { seed, signers, rentCollector };
  } catch {
    return null;
  }
}

/** An address lookup table account (LookupTableMeta, 56 bytes, then the addresses), or null if it is not one. */
export type LookupTableState = { deactivationSlot: bigint; lastExtendedSlot: bigint; authority: Address | null; addresses: Address[] };
export function lookupTableState(ownerProgram: string, data: Uint8Array): LookupTableState | null {
  if (ownerProgram !== LOOKUP_TABLE_PROGRAM || data.length < 56 || (data.length - 56) % 32 !== 0) return null;
  const r = new Reader(data);
  if (r.u32() !== 1) return null;
  const deactivationSlot = r.u64();
  const lastExtendedSlot = r.u64();
  r.u8();
  const hasAuthority = r.u8() === 1;
  const authority = r.pubkey();
  r.at = 56;
  const addresses: Address[] = [];
  while (r.left) addresses.push(r.pubkey());
  return { deactivationSlot, lastExtendedSlot, authority: hasAuthority ? authority : null, addresses };
}
/** The account's table must be the owner's, still active, holding exactly the account's fixed addresses. */
export function lookupTableProblems(t: LookupTableState | null, owner: string, want: readonly string[]): string[] {
  if (!t) return ["the account's lookup table is missing"];
  const p: string[] = [];
  if (t.authority !== owner) p.push("the account's lookup table is no longer the owner's alone");
  if (t.deactivationSlot !== 0xffff_ffff_ffff_ffffn) p.push("the account's lookup table is being closed");
  if (t.addresses.length !== want.length || t.addresses.some((x, i) => x !== want[i])) p.push("the account's lookup table holds other addresses than it was created with");
  return p;
}

const isParsed = (s: unknown): s is JupBuild => !!s && typeof s === "object" && Array.isArray((s as JupBuild).lookupTables) && !!(s as JupBuild).swapInstruction;

/** What the permission would refuse, checked before signing so the Chief key never signs a swap that cannot land. */
export function checkSwap(swap: Instruction, side: "buy" | "sell", d: { vault: Address; vaultUsdc: Address }): string[] {
  const p: string[] = [];
  const data = swap.data ?? new Uint8Array();
  if (swap.programAddress !== JUPITER) p.push("not Jupiter's program");
  if (!sameBytes(data.subarray(0, 8), SHARED_ACCOUNTS_ROUTE_V2)) p.push("not Jupiter's shared-accounts swap");
  const acc = (i: number) => swap.accounts?.[i]?.address;
  const r = SHARED_ROUTE;
  if ((swap.accounts?.length ?? 0) <= r.destinationTokenProgram) return [...p, "too few accounts"];
  if (acc(r.authority) !== d.vault) p.push("the account is not the swap's taker");
  if (data.length < 31) return [...p, "swap data too short"];
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (v.getUint16(r.dataOffset.platformFeeBps, true) !== 0) p.push("carries a platform fee");
  if (v.getUint16(r.dataOffset.positiveSlippageBps, true) !== 0) p.push("carries a positive-slippage fee");
  if (side === "buy") {
    if (acc(r.source) !== d.vaultUsdc || acc(r.sourceMint) !== USDC) p.push("a buy must spend the account's USDC");
  } else {
    if (acc(r.destination) !== d.vaultUsdc || acc(r.destinationMint) !== USDC) p.push("a sell must pay the account's USDC");
    if (acc(r.sourceMint) === USDC) p.push("a sell cannot spend USDC");
  }
  return p;
}

/** The smart account must be owned by the owner's wallet alone: one signer, threshold 1, no settings authority, no time lock. */
export function settingsProblems(data: Uint8Array, owner: string): string[] {
  const p: string[] = [];
  try {
    if (!sameBytes(data.subarray(0, 8), DISC.settings)) return ["the smart account is not a Squads settings account"];
    const r = new Reader(data, 8);
    r.u128(); // seed
    const authority = r.pubkey();
    const threshold = r.u16();
    const timeLock = r.u32();
    r.u64();
    r.u64();
    r.opt((r) => r.pubkey()); // archival authority
    r.u64();
    r.u8();
    const signers = r.vec((r) => ({ key: r.pubkey(), mask: r.u8() }));
    if (authority !== "11111111111111111111111111111111") p.push("the smart account has a settings authority");
    if (threshold !== 1) p.push(`the smart account's threshold is ${threshold}`);
    if (timeLock !== 0) p.push("the smart account has a time lock");
    if (signers.length !== 1 || signers[0].key !== owner) p.push("the smart account has signers other than the owner");
  } catch {
    p.push("the smart account could not be read");
  }
  return p;
}

/** The number Squads gave the settings' last policy (0 before any). */
export function settingsPolicySeed(data: Uint8Array): bigint {
  if (!sameBytes(data.subarray(0, 8), DISC.settings)) throw new Error("not a Squads settings account");
  const r = new Reader(data, 8);
  r.u128();
  r.pubkey();
  r.u16();
  r.u32();
  r.u64();
  r.u64();
  r.opt((r) => r.pubkey());
  r.u64();
  r.u8();
  r.vec((r) => ({ key: r.pubkey(), mask: r.u8() }));
  r.u8(); // account_utilization
  return r.opt((r) => r.u64()) ?? 0n;
}
