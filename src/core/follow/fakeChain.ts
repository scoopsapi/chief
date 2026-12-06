// A stand-in for the on-chain part (FollowChain), for tests only. It builds real version 0 transactions of the right
// shape (who pays, who signs, the ticket's memo) but no Squads or swap instructions: each carries a second memo that
// says what the real one would do ("fake-follow-chain swap side=buy in=... out=..."), which the test world reads to
// move the fake balances. It holds no keys and never touches mainnet. The Worker uses it only when the test-only
// variable FOLLOW_FAKE_CHAIN is "1" (see pickChain.ts); the real FollowChain lives in src/core/squads/.
import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getAddressDecoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Blockhash,
  type Instruction,
} from "@solana/kit";
import { getSetComputeUnitLimitInstruction, getSetComputeUnitPriceInstruction } from "@solana-program/compute-budget";
import { getAddMemoInstruction, MEMO_PROGRAM_ADDRESS } from "@solana-program/memo";
import type { JupBuild } from "../jupiter";
import { limitsRefusal, SETUP_STEPS, type FollowAccount, type FollowChain, type OwnerActionKind, type SetupParams } from "./contract";

const FAKE_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
import { FLAG_MISSING, otherPermission, permissionGone, UNREADABLE_PERMISSION } from "../squads/chain";

export const FAKE_TAG = "fake-follow-chain";
/** The label of the fake Squads config's address (fakeAddress(label)), whose 8 bytes hold the account counter. */
export const FAKE_SQUADS_CONFIG_LABEL = "squads-config";

export type FakeChainDeps = {
  blockhash(): Promise<{ blockhash: string; lastValidBlockHeight: bigint }>;
  /** Balances by mint for an address (the vault). */
  balances(owner: string): Promise<Record<string, string>>;
  /** Whether a flag address is raised: the stop flag, the revoke marker, or a setup step's marker (step on chain). */
  flagged(addr: string): Promise<boolean>;
  /** The fake Squads' account counter: the next account takes index + 1 (as Squads' program config counts). */
  squadsIndex(): Promise<bigint>;
  /** Tests: a limits change takes two transactions whatever the account (as one too large for one would). */
  twoSteps?(): boolean;
  /** Tests: the account's permissions other than the two on record that are on chain (a change that landed, or one the
   * owner made): whether each names the trading key, and whether its rent goes to the owner. A removed one is flagged
   * at fakeAddress(`${address}:removed`), as the recorded ones are. */
  permissions?(vault: string): Promise<{ address: string; namesKey: boolean; ownerRent: boolean; readable?: boolean }[]>;
  /** Tests: the most removals one revoke transaction holds (as the real one fits about fourteen); more: `more`. */
  revokeMax?(): number;
};

/** A made-up but valid address for a label (sha256 of the label). */
/** How many tokens a fake token change carries with the old permission's removal in one transaction (the real one: ~4). */
export const FAKE_TOKENS_IN_ONE_TX = 4;

export async function fakeAddress(label: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${FAKE_TAG}:${label}`)));
  return getAddressDecoder().decode(digest);
}

export class FakeFollowChain implements FollowChain {
  constructor(private readonly deps: FakeChainDeps) {}

  private async tx(payer: string, ixs: Instruction[]): Promise<string> {
    const { blockhash, lastValidBlockHeight } = await this.deps.blockhash();
    const msg = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(address(payer), m),
      (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash as Blockhash, lastValidBlockHeight }, m),
      (m) => appendTransactionMessageInstructions(ixs, m),
    );
    return getBase64EncodedWireTransaction(compileTransaction(msg));
  }

  /** The account a fake Squads index gives (its addresses all follow from the settings address, as on Squads). */
  private async accountAt(o: SetupParams, index: bigint, table: string | null): Promise<FollowAccount> {
    const settings = await fakeAddress(`${o.owner}:settings:${index}`);
    const a = async (what: string) => fakeAddress(`${settings}:${what}`);
    return {
      owner: o.owner,
      settings,
      vault: await a("vault"),
      chiefKey: o.chiefKey,
      buyPolicy: await a("buy"),
      sellPolicy: await a("sell"),
      guardProgram: await fakeAddress("guard-program"),
      stopFlag: await a("stop"),
      lookupTable: table ?? (await a("lookup-table:none")),
      usdcDailyCapUsd: o.usdcDailyCapUsd,
      perSwapMaxUsd: o.perSwapMaxUsd,
      createdAt: new Date().toISOString(),
      createdSignatures: [],
      ...(o.feature === "plan" ? { feature: "plan" as const, buyMints: [...(o.buyMints ?? [])] } : {}),
    };
  }

  async setup(o: SetupParams) {
    let account: FollowAccount | null = null;
    const transactions: string[] = [];
    for (let step = 1; step <= SETUP_STEPS; step++) {
      const r = await this.setupStep({ ...o, step, account });
      account = r.account;
      transactions.push(r.transaction);
    }
    return { account: account!, transactions };
  }

  /**
   * One setup step. Its memo says what the real one would do, for the test worlds: `marker` is the address that shows
   * the step is on chain; `requires` an address that must already be (steps 2 and 3 need step 1's account, as Squads
   * does); step 1 names the `index` it takes, which must still be the next one when it lands.
   */
  async setupStep(o: SetupParams & { step: number; account: FollowAccount | null }) {
    const tag = (step: number, a: FollowAccount, extra: string) => getAddMemoInstruction({ memo: `${FAKE_TAG} setup step=${step} vault=${a.vault} settings=${a.settings}${extra}` });
    if (o.step === 1) {
      if (o.account && (await this.setupProgress(o.account)).done[0]) throw new Error("step 1 is already on chain: the account is fixed");
      const index = (await this.deps.squadsIndex()) + 1n;
      const a = await this.accountAt(o, index, o.account?.lookupTable ?? null);
      return { account: a, transaction: await this.tx(o.owner, [tag(1, a, ` index=${index} marker=${a.settings} deposit=${o.depositUsdcRaw}${o.gasLamports ? ` gas=${o.gasLamports} trader=${o.chiefKey}` : ""}`)]) };
    }
    const a = o.account;
    if (!a || o.step < 2 || o.step > SETUP_STEPS) throw new Error(`setup step ${o.step} can't be built here`);
    if (o.step === 2) return { account: a, transaction: await this.tx(o.owner, [tag(2, a, ` marker=${a.buyPolicy} requires=${a.settings}`)]) };
    if (o.step === 3) return { account: a, transaction: await this.tx(o.owner, [tag(3, a, ` marker=${a.sellPolicy} requires=${a.settings}`)]) };
    const { blockhash } = await this.deps.blockhash();
    const table = await fakeAddress(`${a.settings}:lookup-table:${blockhash}`);
    return { account: { ...a, lookupTable: table }, transaction: await this.tx(o.owner, [tag(4, a, ` marker=${table}`)]) };
  }

  async setupProgress(a: FollowAccount) {
    return { done: await Promise.all([a.settings, a.buyPolicy, a.sellPolicy, a.lookupTable].map((x) => this.deps.flagged(x))) };
  }

  async policySwap(o: { account: FollowAccount; side: "buy" | "sell"; swap: unknown; memo: string; computeUnits: number; microLamports: number }) {
    const b = o.swap as JupBuild;
    // A plan's buy permission names its tokens on chain: a buy of any other is refused there (the fake refuses to build it).
    if (o.account.feature === "plan" && o.side === "buy" && !(o.account.buyMints ?? []).includes(b.outputMint)) throw new Error("the plan's buy permission does not list this token");
    if (o.side === "buy" && (await this.deps.flagged(await fakeAddress(`${o.account.buyPolicy}:removed`)))) throw new Error("the buy permission is not in place");
    const ixs = [
      getSetComputeUnitLimitInstruction({ units: o.computeUnits }),
      getSetComputeUnitPriceInstruction({ microLamports: o.microLamports }),
      getAddMemoInstruction({ memo: o.memo }),
      getAddMemoInstruction({ memo: `${FAKE_TAG} swap side=${o.side} vault=${o.account.vault} in=${b.inputMint} out=${b.outputMint} in_amount=${b.inAmount} out_amount=${b.outAmount}` }),
    ];
    return { transaction: await this.tx(o.account.chiefKey, ixs), lookupTables: {} };
  }

  async policyProbe(o: { account: FollowAccount; buy: unknown; sell: unknown; memo: string; computeUnits: number }) {
    const buy = o.buy as JupBuild;
    const sell = o.sell as JupBuild;
    const ixs = [
      getSetComputeUnitLimitInstruction({ units: o.computeUnits }),
      getAddMemoInstruction({ memo: o.memo }),
      getAddMemoInstruction({ memo: `${FAKE_TAG} probe vault=${o.account.vault} mint=${buy.outputMint} buy_in=${buy.inAmount} sell_in=${sell.inAmount}` }),
    ];
    return { transaction: await this.tx(o.account.chiefKey, ixs), lookupTables: {} };
  }

  async ownerAction(o: { account: FollowAccount; kind: OwnerActionKind; mint?: string; amountRaw?: bigint; buyMints?: string[]; usdcDailyCapUsd?: number; perSwapMaxUsd?: number }) {
    // A closed stop flag (a wallet's "close empty accounts" tool): "flag" puts it back, empty, at the same address; stop
    // and resume refuse until it is back (as the real one).
    const closed = await fakeAddress(`${o.account.stopFlag}:closed`);
    const isClosed = await this.deps.flagged(closed);
    if (o.kind === "flag") {
      if (!isClosed) throw new Error("the stop flag is in place: nothing to put back");
      return { transaction: await this.tx(o.account.owner, [getAddMemoInstruction({ memo: `${FAKE_TAG} owner action=flag vault=${o.account.vault} clear=${closed}` })]) };
    }
    if ((o.kind === "stop" || o.kind === "resume") && isClosed) throw new Error(FLAG_MISSING);
    // Add money: the owner's USDC into the vault (the test worlds move it when it lands), refused past what the owner holds.
    if (o.kind === "deposit") {
      if (typeof o.amountRaw !== "bigint" || o.amountRaw <= 0n) throw new Error("say how much USDC to add");
      const held = BigInt((await this.deps.balances(o.account.owner))[FAKE_USDC] ?? "0");
      if (held < o.amountRaw) throw new Error("your wallet doesn't hold that much USDC");
      return { transaction: await this.tx(o.account.owner, [getAddMemoInstruction({ memo: `${FAKE_TAG} owner action=deposit vault=${o.account.vault} from=${o.account.owner} amount=${o.amountRaw}` })]) };
    }
    // A plan's own actions: "gas" sends the owner's SOL to the plan's trading key; "tokens" replaces the buy list.
    if (o.kind === "gas") return { transaction: await this.tx(o.account.owner, [getAddMemoInstruction({ memo: `${FAKE_TAG} owner action=gas vault=${o.account.vault} to=${o.account.chiefKey} amount=${o.amountRaw ?? 0n}` })]) };
    if (o.kind === "tokens") {
      // As the real one: a new buy permission at a new address, returned in `account`. More than
      // FAKE_TOKENS_IN_ONE_TX tokens don't fit with the removal: the removal first (`more`), then the same call again.
      const a = o.account;
      const list = [...(o.buyMints ?? [])];
      const removed = await fakeAddress(`${a.buyPolicy}:removed`);
      const next: FollowAccount = { ...a, buyMints: list, buyPolicy: await fakeAddress(`${a.settings}:buy:${list.join(",")}:${await this.deps.blockhash().then((b) => b.blockhash)}`) };
      const memo = (part: string, extra: string) => getAddMemoInstruction({ memo: `${FAKE_TAG} owner action=tokens part=${part} vault=${a.vault} mints=${list.join(",")}${extra}` });
      if (await this.deps.flagged(removed)) return { transaction: await this.tx(a.owner, [memo("create", ` marker=${next.buyPolicy}`)]), account: next };
      if (list.length > FAKE_TOKENS_IN_ONE_TX) return { transaction: await this.tx(a.owner, [memo("remove", ` flag=${removed}`)]), more: true };
      return { transaction: await this.tx(a.owner, [memo("both", ` flag=${removed} marker=${next.buyPolicy}`)]), account: next };
    }
    if (o.kind === "limits") {
      // As the real one: the same bounds, then a new buy permission at a new address with the new limits. A plan with more
      // than FAKE_TOKENS_IN_ONE_TX tokens doesn't fit with the removal: the removal first (`more`), then the same call.
      const a = o.account;
      const why = limitsRefusal(a.feature, a, o);
      if (why) throw new Error(why);
      if (await this.deps.flagged(await fakeAddress(`${a.settings}:revoked`))) throw new Error("the account's permissions were revoked: nothing can trade from it again");
      const removed = await fakeAddress(`${a.buyPolicy}:removed`);
      const limits = `cap=${o.usdcDailyCapUsd} swap=${o.perSwapMaxUsd}`;
      const next: FollowAccount = { ...a, usdcDailyCapUsd: o.usdcDailyCapUsd!, perSwapMaxUsd: o.perSwapMaxUsd!, buyPolicy: await fakeAddress(`${a.settings}:buy:limits:${o.usdcDailyCapUsd}:${o.perSwapMaxUsd}:${await this.deps.blockhash().then((b) => b.blockhash)}`) };
      const memo = (part: string, extra: string) => getAddMemoInstruction({ memo: `${FAKE_TAG} owner action=limits part=${part} vault=${a.vault} ${limits}${extra}` });
      if (await this.deps.flagged(removed)) return { transaction: await this.tx(a.owner, [memo("create", ` marker=${next.buyPolicy}`)]), account: next };
      if ((a.buyMints ?? []).length > FAKE_TOKENS_IN_ONE_TX || this.deps.twoSteps?.()) return { transaction: await this.tx(a.owner, [memo("remove", ` flag=${removed}`)]), more: true };
      return { transaction: await this.tx(a.owner, [memo("both", ` flag=${removed} marker=${next.buyPolicy}`)]), account: next };
    }
    // Revoke, as the real one: every live permission that counts (the two on record, and any other naming the trading
    // key) and that the owner can remove (its rent goes to the owner), each flagged removed when it lands. Built now: a
    // permission that lands after this was built is not in it, as on chain.
    if (o.kind === "revoke") {
      // One that can't be read counts but is never put in a removal (as the real one).
      const live = (await this.permissionsOf(o.account)).filter((p) => p.recorded || p.namesKey || p.readable === false);
      const all = live.filter((p) => p.recorded || (p.ownerRent && p.readable !== false)).sort((x, y) => Number(x.address === o.account.sellPolicy) - Number(y.address === o.account.sellPolicy));
      const removable = all.slice(0, this.deps.revokeMax?.() ?? all.length);
      if (!removable.length) throw new Error(live.length ? "a permission naming the trading key is in place that Remove the key can't remove" : "no permission is in place on this account: nothing to remove");
      const flags = await Promise.all(removable.map((p) => fakeAddress(`${p.address}:removed`)));
      return { transaction: await this.tx(o.account.owner, [getAddMemoInstruction({ memo: `${FAKE_TAG} owner action=revoke vault=${o.account.vault} removes=${removable.map((p) => p.address).join(",")} flags=${flags.join(",")}` })]), ...(removable.length < all.length ? { more: true } : {}) };
    }
    // stop and resume move the stop flag.
    const flag = o.kind === "stop" || o.kind === "resume" ? ` flag=${o.account.stopFlag}` : "";
    const memo = `${FAKE_TAG} owner action=${o.kind} vault=${o.account.vault}${flag}${o.mint ? ` mint=${o.mint}` : ""}${o.amountRaw !== undefined ? ` amount=${o.amountRaw}` : ""}`;
    return { transaction: await this.tx(o.account.owner, [getAddMemoInstruction({ memo })]) };
  }

  /** Every live permission of the account: the two on record (unless removed, or the old all-gone "revoked" flag is up)
   * and the others the world says are on chain and not removed. */
  private async permissionsOf(a: FollowAccount): Promise<{ address: string; recorded: boolean; namesKey: boolean; ownerRent: boolean; readable?: boolean }[]> {
    const revoked = await this.deps.flagged(await fakeAddress(`${a.settings}:revoked`));
    const gone = async (x: string) => revoked || (await this.deps.flagged(await fakeAddress(`${x}:removed`)));
    const out: { address: string; recorded: boolean; namesKey: boolean; ownerRent: boolean; readable?: boolean }[] = [];
    for (const x of [a.buyPolicy, a.sellPolicy]) if (!(await gone(x))) out.push({ address: x, recorded: true, namesKey: true, ownerRent: true });
    for (const p of (await this.deps.permissions?.(a.vault)) ?? []) if (p.address !== a.buyPolicy && p.address !== a.sellPolicy && !(await gone(p.address))) out.push({ ...p, recorded: false });
    return out;
  }

  async read(account: FollowAccount) {
    const [balancesRaw, raised, progress, closed, perms] = await Promise.all([this.deps.balances(account.vault), this.deps.flagged(account.stopFlag), this.setupProgress(account), this.deps.flagged(await fakeAddress(`${account.stopFlag}:closed`)), this.permissionsOf(account)]);
    // A permission on record that isn't live reads as not in place, as on chain (a removal half way through a change, or
    // a revoke); another live one naming the trading key is reported (one the owner can't remove, in its own words).
    const live = (x: string) => perms.some((p) => p.address === x);
    const others = perms.filter((p) => !p.recorded && p.namesKey && p.readable !== false);
    const unreadable = perms.filter((p) => !p.recorded && p.readable === false);
    const problems = [
      ...(live(account.buyPolicy) ? [] : [permissionGone("buy permission")]),
      ...(live(account.sellPolicy) ? [] : [permissionGone("sell permission")]),
      ...others.map((p, i) => (p.ownerRent ? otherPermission(p.address, i + 3) : `a permission naming the trading key is in place that Remove the key can't remove (number ${i + 3}, ${p.address}; its rent goes to another account): remove it with that account in Squads`)),
      ...unreadable.map((p, i) => `${UNREADABLE_PERMISSION} (number ${others.length + i + 3}, ${p.address}): Chief can't tell whether it names the trading key, so it can't confirm the account is revoked; look at it in Squads`),
      ...(closed ? [FLAG_MISSING] : []),
      ...progress.done.flatMap((ok, i) => (ok ? [] : [`setup step ${i + 1} is not on chain`])),
    ];
    // A closed flag counts as stopped, as on chain (the guard refuses every trade without it).
    return { ok: problems.length === 0, stopped: raised || closed, balancesRaw, problems, permissions: { live: perms.filter((p) => p.recorded || p.namesKey || p.readable === false).map((p) => p.address), complete: true } };
  }
}

/** What a fake transaction would do, read from its fake-follow-chain memo: for the test world to move balances. */
export function fakeEffect(wireBase64: string): Record<string, string> | null {
  try {
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wireBase64));
    const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    if (msg.version !== 0) return null;
    for (const ix of msg.instructions) {
      if (msg.staticAccounts[ix.programAddressIndex] !== MEMO_PROGRAM_ADDRESS) continue;
      const text = new TextDecoder().decode(ix.data ?? new Uint8Array());
      if (!text.startsWith(`${FAKE_TAG} `)) continue;
      const [, kind, ...pairs] = text.split(" ");
      return { kind, ...Object.fromEntries(pairs.map((p) => p.split("=") as [string, string])) };
    }
  } catch {
    /* not a transaction */
  }
  return null;
}

/**
 * What Solana (a wallet's simulation, or the node's preflight) says about a fake transaction, given what is on the
 * fake chain: null when it would succeed, else the error in Solana's words. A setup step whose marker is already
 * there fails like a create of an existing account; steps 2 and 3 fail before step 1's account exists (Squads'
 * AccountNotInitialized, as Phantom showed); step 1 fails if Squads' index moved since it was built.
 */
export function fakeSimulation(effect: Record<string, string> | null, chain: { flagged(addr: string): boolean; squadsIndex: bigint }): string | null {
  if (!effect || effect.kind !== "setup") return null;
  if (effect.marker && chain.flagged(effect.marker)) return `Transaction simulation failed: Error processing Instruction 0: custom program error: 0x0 (setup step ${effect.step} is already on chain)`;
  if (effect.requires && !chain.flagged(effect.requires)) return "Transaction simulation failed: Error processing Instruction 0: AnchorError caused by account: consensus_account. Error Code: AccountNotInitialized. Error Number: 3012. Error Message: The program expected this account to be already initialized.";
  if (effect.index && BigInt(effect.index) !== chain.squadsIndex + 1n) return "Transaction simulation failed: Error processing Instruction 0: custom program error: 0xbbf (the smart account index moved: another account took it)";
  return null;
}
