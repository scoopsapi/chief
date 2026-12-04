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
import type { FollowAccount, FollowChain } from "../follow/contract";
import { parseBuild, SHARED_ACCOUNTS_ROUTE_V2, toKitInstruction, USDC_DECIMALS, type JupBuild } from "../jupiter";
import { Reader, sameBytes } from "./bytes";
import { DISC, GUARD, JUPITER, SHARED_ROUTE, SQUADS_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, TX_LIMIT_V0, USDC } from "./constants";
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

/** The permissions' seeds: Squads numbers a smart account's policies 1, 2, ...; setup creates buy first, then sell. */
export const BUY_POLICY_SEED = 1n;
export const SELL_POLICY_SEED = 2n;

/**
 * Heap for a swap through a permission. Squads copies the swap and its accounts to call each hook, and with the default
 * 32 KiB heap it fails on heavier routes ("Access violation ... in heap region", seen on the mainnet copy, Dec 3).
 */
export const SWAP_HEAP_BYTES = 256 * 1024;

/** What a swap through a permission needs from Jupiter: its shared-accounts swap, at most 20 accounts (with 24, a buy
 * on the mainnet copy measured 1,226 of 1,232 bytes), never Manifest (it cannot be swapped through a permission). */
export const JUPITER_BUILD_HINTS = { useSharedAccounts: true, wrapAndUnwrapSol: false, maxAccounts: 20, excludeDexes: ["Manifest"] } as const;
/** When policySwap says "too large", ask Jupiter again with this many accounts at most. */
export const JUPITER_RETRY_MAX_ACCOUNTS = 14;
/** The memo naming the copied trade, at most this many bytes (every byte counts against the 1,232-byte limit). */
export const MEMO_MAX_BYTES = 40;

type Derived = {
  vault: Address;
  vaultUsdc: Address;
  guard: GuardContext;
  stopMint: Address;
  buy: PolicyCreation;
  sell: PolicyCreation;
};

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
  async derive(a: { owner: string; settings: string; usdcDailyCapUsd: number; perSwapMaxUsd: number }): Promise<Derived> {
    const vault = await vaultPda(address(a.settings));
    const vaultUsdc = await ataOf(vault, USDC);
    const [scratch, bump] = await guardScratchPda(this.guardProgram, vault);
    const stopMint = await stopFlagMint(address(a.owner), stopFlagSeed(vault));
    const stopFlag = await ataOf(address(a.owner), stopMint);
    const guard = { program: this.guardProgram, scratch, bump, stopFlag };
    const common = { vault, vaultUsdc, guard, maxSlippageBps: this.maxSlippageBps };
    return {
      vault,
      vaultUsdc,
      guard,
      stopMint,
      buy: buyPolicy({ ...common, perSwapMaxRaw: usdToRaw(a.perSwapMaxUsd), dailyCapRaw: usdToRaw(a.usdcDailyCapUsd) }),
      sell: sellPolicy(common),
    };
  }

  async setup(o: { owner: string; chiefKey: string; depositUsdcRaw: bigint; usdcDailyCapUsd: number; perSwapMaxUsd: number }) {
    const owner = address(o.owner);
    const chiefKey = address(o.chiefKey);
    if (owner === chiefKey) throw new Error("the Chief key cannot be the owner's wallet");
    if (!(o.depositUsdcRaw > 0n)) throw new Error("the deposit must be more than 0");
    for (const [k, v] of [["usdcDailyCapUsd", o.usdcDailyCapUsd], ["perSwapMaxUsd", o.perSwapMaxUsd]] as const)
      if (!Number.isFinite(v) || v < 0.01) throw new Error(`${k} must be at least $0.01`);
    if (o.perSwapMaxUsd > o.usdcDailyCapUsd) throw new Error("the per-swap maximum cannot be above the daily cap");

    // The next smart account index, from Squads' program config (its counter and treasury).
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

    const d = await this.derive({ owner, settings, usdcDailyCapUsd: o.usdcDailyCapUsd, perSwapMaxUsd: o.perSwapMaxUsd });
    const ownerUsdc = await ataOf(owner, USDC);
    // Anyone may create the guard's (empty) scratch account for a vault, and the next vault address is predictable, so
    // one may already exist; it is then used as it is (creating it again would fail the whole first transaction).
    const scratchInfo = (await this.rpc.getAccountInfo(d.guard.scratch, { encoding: "base64" }).send()).value;
    const scratchReady = !!scratchInfo && scratchInfo.owner === this.guardProgram && (getBase64Encoder().encode(scratchInfo.data[0]) as Uint8Array).length >= GUARD.scratchLen;
    const mintRent = await this.rpc.getMinimumBalanceForRentExemption(BigInt(STOP_MINT_SPACE)).send();
    const buyPolicyAddr = await policyPda(settings, BUY_POLICY_SEED);
    const sellPolicyAddr = await policyPda(settings, SELL_POLICY_SEED);

    // 1. The account, its USDC account, the deposit, the guard's scratch account and the stop flag, all at once: if the
    //    account cannot be created at this address, nothing else in it happens (the deposit included).
    const first: Instruction[] = [
      createSmartAccountIx({ programConfig: configAddr, treasury, creator: owner, settings, signer: owner }),
      createAtaIx({ payer: owner, owner: d.vault, mint: USDC, ata: d.vaultUsdc }),
      transferCheckedIx({ source: ownerUsdc, mint: USDC, destination: d.vaultUsdc, authority: owner, amount: o.depositUsdcRaw, decimals: USDC_DECIMALS }),
      ...(scratchReady ? [] : [guardInitIx({ guardProgram: this.guardProgram, payer: owner, scratch: d.guard.scratch, bump: d.guard.bump, vault: d.vault })]),
      ...stopFlagCreateIxs({ owner, mint: d.stopMint, flag: d.guard.stopFlag, seed: stopFlagSeed(d.vault), rentLamports: mintRent }),
    ];
    // 2 and 3. The two permissions, each naming the Chief key alone; the owner pays their rent, so only the owner can
    //    remove them (Squads returns a removed policy's rent to its rent payer and checks it is the one removing it).
    const grant = (seed: bigint, creation: PolicyCreation, policy: Address) =>
      settingsSyncIx({ settings, rentPayer: owner, signers: [owner], actions: [policyCreateAction({ seed, creation, signers: [chiefKey] })], extra: [policy] });

    const { value: blockhash } = await this.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
    const unitsFirst = 140_000 + (255 - settingsBump) * 1_600;
    const transactions = [
      this.wire(owner, blockhash, first, unitsFirst, this.ownerMicroLamports),
      this.wire(owner, blockhash, [grant(BUY_POLICY_SEED, d.buy, buyPolicyAddr)], 60_000, this.ownerMicroLamports),
      this.wire(owner, blockhash, [grant(SELL_POLICY_SEED, d.sell, sellPolicyAddr)], 60_000, this.ownerMicroLamports),
    ];
    const account: FollowAccount = {
      owner,
      settings,
      vault: d.vault,
      chiefKey,
      buyPolicy: buyPolicyAddr,
      sellPolicy: sellPolicyAddr,
      guardProgram: this.guardProgram,
      stopFlag: d.guard.stopFlag,
      usdcDailyCapUsd: o.usdcDailyCapUsd,
      perSwapMaxUsd: o.perSwapMaxUsd,
      createdAt: this.now().toISOString(),
      createdSignatures: [],
    };
    return { account, transactions };
  }

  async policySwap(o: { account: FollowAccount; side: "buy" | "sell"; swap: unknown; memo: string; computeUnits: number; microLamports: number }) {
    const a = o.account;
    const d = await this.derive(a);
    const chief = address(a.chiefKey);
    const build: JupBuild = isParsed(o.swap) ? o.swap : parseBuild(o.swap);
    const swap = toKitInstruction(build.swapInstruction);
    const problems = checkSwap(swap, o.side, d);
    if (problems.length) throw new Error(`refused before signing: ${problems.join("; ")}`);
    const acc = (i: number) => swap.accounts![i].address;

    const pre: Instruction[] = [];
    if (o.side === "buy") {
      // Squads checks the output account's owner before the swap runs, so it must exist first; the Chief key pays.
      const outProgram = acc(SHARED_ROUTE.destinationTokenProgram);
      const want = await ataOf(d.vault, acc(SHARED_ROUTE.destinationMint), outProgram);
      if (want !== acc(SHARED_ROUTE.destination)) throw new Error("refused before signing: the output account is not the account's own token account");
      // Only when it does not exist yet: the instruction costs about 45 bytes, and every byte counts here.
      const exists = (await this.rpc.getAccountInfo(want, { encoding: "base64" }).send()).value !== null;
      if (!exists) pre.push(createAtaIx({ payer: chief, owner: d.vault, mint: acc(SHARED_ROUTE.destinationMint), ata: want, tokenProgram: outProgram }));
    }
    const call = policyExecIx({
      policy: address(o.side === "buy" ? a.buyPolicy : a.sellPolicy),
      signers: [chief],
      inner: [swap],
      constraintIndexes: [0],
      hookAccounts: [...guardHookAccounts(d.guard), ...guardHookAccounts(d.guard)],
    });
    const memo = getAddMemoInstruction({ memo: clip(o.memo, MEMO_MAX_BYTES) });

    const tableAddrs = build.lookupTables.map((t) => address(t));
    const tables = tableAddrs.length ? await fetchAddressesForLookupTables(tableAddrs, this.rpc) : {};
    // The account's own addresses stay written out in the transaction, never taken from a lookup table, so anyone
    // reading it sees them directly. A kept-out entry is replaced by the table's own address (positions never shift).
    const keepOut = new Set<string>([d.vault, d.vaultUsdc, a.buyPolicy, a.sellPolicy, d.guard.scratch, d.guard.stopFlag, this.guardProgram, chief, acc(SHARED_ROUTE.destination), acc(SHARED_ROUTE.source)]);
    const forCompression = Object.fromEntries(Object.entries(tables).map(([k, list]) => [k, list.map((x) => (keepOut.has(x) ? address(k) : x))]));
    const { value: blockhash } = await this.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
    const heap = getRequestHeapFrameInstruction({ bytes: SWAP_HEAP_BYTES });
    // The memo costs about 70 bytes (its program's address is always written out). When it alone is the difference
    // between fitting and not, the swap goes without it and says so; the desk's journal still names the trade.
    let memoIncluded = true;
    let transaction: string;
    try {
      transaction = this.wire(chief, blockhash, [heap, ...pre, call, memo], o.computeUnits, o.microLamports, forCompression);
    } catch (e) {
      if (!/too large/.test((e as Error).message)) throw e;
      transaction = this.wire(chief, blockhash, [heap, ...pre, call], o.computeUnits, o.microLamports, forCompression);
      memoIncluded = false;
    }
    return { transaction, memoIncluded, lookupTables: Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, [...v] as readonly string[]])) };
  }

  async ownerAction(o: { account: FollowAccount; kind: "withdraw" | "revoke" | "stop" | "resume"; mint?: string; amountRaw?: bigint }) {
    const a = o.account;
    const owner = address(a.owner);
    const d = await this.derive(a);
    let ixs: Instruction[];
    if (o.kind === "withdraw") {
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
      const policies = [address(a.buyPolicy), address(a.sellPolicy)];
      const found = (await this.rpc.getMultipleAccounts(policies, { encoding: "base64" }).send()).value;
      const live = policies.filter((_, i) => found[i] !== null);
      if (!live.length) throw new Error("both permissions are already removed");
      ixs = [settingsSyncIx({ settings: address(a.settings), rentPayer: owner, signers: [owner], actions: live.map(policyRemoveAction), extra: live })];
    } else if (o.kind === "stop") {
      ixs = [stopFlagRaiseIx({ owner, mint: d.stopMint, flag: d.guard.stopFlag })];
    } else {
      const held = await this.tokenAmount(d.guard.stopFlag);
      if (!held) throw new Error("the stop flag is not raised");
      ixs = [stopFlagLowerIx({ owner, mint: d.stopMint, flag: d.guard.stopFlag, amount: held })];
    }
    const { value: blockhash } = await this.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
    return { transaction: this.wire(owner, blockhash, ixs, 80_000, this.ownerMicroLamports) };
  }

  async read(a: FollowAccount) {
    const problems: string[] = [];
    const d = await this.derive(a);
    const addrs = [a.settings, a.buyPolicy, a.sellPolicy, d.guard.stopFlag, d.guard.scratch].map((x) => address(x));
    const [settings, buy, sell, flag, scratch] = (await this.rpc.getMultipleAccounts(addrs, { encoding: "base64" }).send()).value;
    const bytes = (x: { data: readonly [string, string] } | null) => (x ? (getBase64Encoder().encode(x.data[0]) as Uint8Array) : null);

    if (d.vault !== a.vault) problems.push("the vault does not belong to these settings");
    if (a.guardProgram !== this.guardProgram) problems.push("the account names another guard program");
    if (!settings || settings.owner !== SQUADS_PROGRAM) problems.push("the smart account is missing");
    else problems.push(...settingsProblems(bytes(settings)!, a.owner));

    const checkPolicy = (name: string, acc: typeof buy, creation: PolicyCreation) => {
      if (!acc || acc.owner !== SQUADS_PROGRAM) return problems.push(`${name}: not in place`);
      try {
        problems.push(...policyProblems(name, decodePolicy(bytes(acc)!), { settings: address(a.settings), chiefKey: address(a.chiefKey), owner: address(a.owner), creation }));
      } catch (e) {
        problems.push(`${name}: could not be read (${(e as Error).message})`);
      }
    };
    checkPolicy("buy permission", buy, d.buy);
    checkPolicy("sell permission", sell, d.sell);

    let stopped = true;
    const flagData = bytes(flag);
    if (!flag || flag.owner !== TOKEN_PROGRAM || !flagData || flagData.length < 72) problems.push("the stop flag is missing");
    else {
      const r = new Reader(flagData);
      const mint = r.pubkey();
      const holder = r.pubkey();
      if (mint !== d.stopMint || holder !== a.owner) problems.push("the stop flag is not the owner's");
      stopped = r.u64() > 0n;
    }
    if (!scratch || scratch.owner !== this.guardProgram) problems.push("the guard's scratch account is missing");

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
    return { ok: problems.length === 0, stopped, balancesRaw, problems };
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

/** At most `max` UTF-8 bytes, never cutting a character in half. */
export function clip(text: string, max: number): string {
  let out = "";
  for (const ch of text) {
    if (new TextEncoder().encode(out + ch).length > max) break;
    out += ch;
  }
  return out;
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
