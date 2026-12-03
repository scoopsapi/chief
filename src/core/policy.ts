// The safety rules for cards A (Reclaim SOL) and B (Revoke a forgotten approval), checked three times: by the detectors
// when they propose (the rule helpers below), by `checkProposal` before a card is built or tapped (with the freshest
// snapshot), and by `checkTransaction` on the built or signed transaction itself, which trusts nothing but the bytes.
// Every refusal carries plain words for the page.
import {
  AccountRole,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  type AccountMeta,
  type Instruction,
  type ReadonlyUint8Array,
} from "@solana/kit";
import {
  COMPUTE_BUDGET_PROGRAM_ADDRESS,
  ComputeBudgetInstruction,
  identifyComputeBudgetInstruction,
  parseSetComputeUnitLimitInstruction,
  parseSetComputeUnitPriceInstruction,
} from "@solana-program/compute-budget";
import { MEMO_PROGRAM_ADDRESS } from "@solana-program/memo";
import * as token from "@solana-program/token";
import * as token2022 from "@solana-program/token-2022";
import { cleanSymbol, formatUsd, formatUsdRule, shortAddress, toBigInt, uiAmount } from "./detectors/format";
import type { TokenAccount } from "./helius";
import { MAX_PRIORITY_FEE_LAMPORTS, WALLET_GUARD_PROGRAMS } from "./solana";
import { DEFAULT_THRESHOLDS, type AccountRef, type Candidate, type CandidateAction, type GuardrailBlock, type Thresholds, type WalletSnapshot } from "./types";

export { MAX_PRIORITY_FEE_LAMPORTS, WALLET_GUARD_PROGRAMS };

const TOKEN: string = token.TOKEN_PROGRAM_ADDRESS;
const TOKEN_2022: string = token2022.TOKEN_2022_PROGRAM_ADDRESS;
const ASSOCIATED_TOKEN: string = token.ASSOCIATED_TOKEN_PROGRAM_ADDRESS;
const COMPUTE_BUDGET: string = COMPUTE_BUDGET_PROGRAM_ADDRESS;
const MEMO: string = MEMO_PROGRAM_ADDRESS;
const SYSTEM = "11111111111111111111111111111111";

/** Every program a card's transaction may call, all from the program libraries, plus the wallets' guard programs. */
export const ALLOWED_PROGRAMS: readonly string[] = [TOKEN, TOKEN_2022, ASSOCIATED_TOKEN, COMPUTE_BUDGET, MEMO, ...WALLET_GUARD_PROGRAMS];

/** At most this many wallet guard instructions (Phantom adds one) and memos (our receipt) in one transaction. */
export const MAX_GUARD_INSTRUCTIONS = 3;
export const MAX_MEMO_INSTRUCTIONS = 1;
/**
 * Lighthouse instructions that write or close Lighthouse's own memory accounts instead of asserting (discriminators
 * from Lighthouse's generated client: MemoryWrite = 0, MemoryClose = 1; the assertions start at 2). Refused: a
 * wallet's guard only ever asserts.
 */
export const GUARD_WRITE_DISCRIMINATORS: readonly number[] = [0, 1];

// ================================================================================================ rule helpers

const CONFIDENTIAL = /^confidential/i;

/**
 * Our thresholds, never looser than the defaults: memory may only make the burn rules stricter. A value that is not a
 * finite, non-negative number counts as 0, the strictest (no burns at all).
 */
export function clampThresholds(t: Thresholds): Thresholds {
  const strict = (v: number, max: number) => (Number.isFinite(v) && v >= 0 ? Math.min(v, max) : 0);
  return {
    ...t,
    dustUsd: strict(t.dustUsd, DEFAULT_THRESHOLDS.dustUsd),
    burnPoolLiquidityUsd: strict(t.burnPoolLiquidityUsd, DEFAULT_THRESHOLDS.burnPoolLiquidityUsd),
  };
}

/** Any holding in whole units only (no decimals) is treated as an NFT or a collectible and never burned. */
export const isNft = (a: Pick<TokenAccount, "decimals" | "amountRaw">) => a.decimals === 0 && toBigInt(a.amountRaw) > 0n;
export const isNonTransferable = (a: Pick<TokenAccount, "program" | "extensions">) =>
  a.program === "token-2022" && a.extensions.includes("nonTransferableAccount");
export const hasConfidentialExtension = (a: Pick<TokenAccount, "program" | "extensions">) =>
  a.program === "token-2022" && a.extensions.some((e) => CONFIDENTIAL.test(e));
export const hasWithheldFees = (a: Pick<TokenAccount, "program" | "withheldFeeRaw">) =>
  a.program === "token-2022" && toBigInt(a.withheldFeeRaw) > 0n;

/** The symbol CoinGecko gives a mint, cleaned, if any. */
export const symbolOf = (snapshot: WalletSnapshot, mint: string) => cleanSymbol(snapshot.markets[mint]?.symbol);

/**
 * How a token is named in plain words, always with its short mint address so a look-alike ticker can't pass as the real
 * one: "BONK (DezX…B263)" or "token 7xKX…3fPq".
 */
export const tokenLabel = (snapshot: WalletSnapshot, mint: string) => {
  const sym = symbolOf(snapshot, mint);
  return sym ? `${sym} (${shortAddress(mint)})` : `token ${shortAddress(mint)}`;
};

/**
 * Whole tokens held. Token-2022 interest-bearing and scaled-UI-amount mints show more than raw/10^decimals, so the
 * larger of that and the chain's own uiAmount is used: a holding is never undervalued.
 */
export function heldUi(a: Pick<TokenAccount, "amountRaw" | "decimals" | "uiAmount">): number {
  const raw = uiAmount(toBigInt(a.amountRaw), a.decimals);
  return Number.isFinite(a.uiAmount) ? Math.max(raw, a.uiAmount) : raw;
}

/** Multiplier from raw units to what the chain shows (1 for ordinary mints, above 1 for scaled or interest-bearing). */
export function uiScale(a: Pick<TokenAccount, "amountRaw" | "decimals" | "uiAmount">): number {
  const raw = uiAmount(toBigInt(a.amountRaw), a.decimals);
  return raw > 0 ? Math.max(1, heldUi(a) / raw) : 1;
}

/** The holding's value from CoinGecko's price, or null when CoinGecko has no price for it. */
export function holdingValueUsd(a: Pick<TokenAccount, "mint" | "amountRaw" | "decimals" | "uiAmount">, snapshot: WalletSnapshot): number | null {
  const price = snapshot.markets[a.mint]?.priceUsd;
  if (price === null || price === undefined || !Number.isFinite(price)) return null;
  return heldUi(a) * price;
}

/**
 * The liquidity CoinGecko reports for a mint, only when there is positive evidence: a market entry with a known
 * reserve, and, when it names a top pool, that pool's stats with a known reserve too. The larger value counts.
 */
export function poolLiquidityUsd(
  mint: string,
  snapshot: WalletSnapshot,
): { known: true; usd: number; callIds: string[] } | { known: false; why: "no_market" | "pool_stats_missing" | "liquidity_unknown"; callIds: string[] } {
  const m = Object.hasOwn(snapshot.markets, mint) ? snapshot.markets[mint] : undefined;
  if (!m) return { known: false, why: "no_market", callIds: [] };
  const values: number[] = [];
  const callIds: string[] = [];
  const marketCall = snapshot.callIds.markets[mint];
  if (marketCall) callIds.push(marketCall);
  if (m.reserveUsd !== null && Number.isFinite(m.reserveUsd)) values.push(m.reserveUsd);
  if (m.topPool) {
    const pool = Object.hasOwn(snapshot.pools, m.topPool) ? snapshot.pools[m.topPool] : undefined;
    if (!pool) return { known: false, why: "pool_stats_missing", callIds };
    if (pool.reserveUsd === null || !Number.isFinite(pool.reserveUsd)) return { known: false, why: "liquidity_unknown", callIds };
    values.push(pool.reserveUsd);
    const c = snapshot.callIds.pools[m.topPool];
    if (c) callIds.push(c);
  }
  if (!values.length) return { known: false, why: "liquidity_unknown", callIds };
  return { known: true, usd: Math.max(...values), callIds };
}

/** What the reclaim rules make of one token account. */
export type ReclaimVerdict =
  | { use: "empty" }
  | { use: "unwrap" } // wrapped SOL with a balance: closing it returns the SOL
  | { use: "burn"; valueUsd: number | null; liquidityUsd: number }
  | { use: "skip"; rule: string; detail: string }
  | { use: "none" }; // nothing to do and nothing worth logging (an uninitialized account)

/**
 * The burn and skip rules for one account, in the order the plan lists them. A burn needs positive evidence that the
 * holding is dust: CoinGecko market data for the token with known liquidity, and then either a price that values it
 * under our dust rule, or no price and liquidity under our pool rule. Thresholds are clamped to the defaults.
 */
export function judgeForReclaim(a: TokenAccount, snapshot: WalletSnapshot, thresholds: Thresholds): ReclaimVerdict {
  const t = clampThresholds(thresholds);
  const label = tokenLabel(snapshot, a.mint);
  const amount = toBigInt(a.amountRaw);
  if (a.state === "uninitialized") return { use: "none" };
  if (a.owner !== snapshot.wallet) return { use: "skip", rule: "not_owner", detail: `Left alone: the ${label} account ${shortAddress(a.account)} belongs to another wallet.` };
  if (a.state === "frozen") return { use: "skip", rule: "frozen_account", detail: `Left alone: your ${label} account is frozen by the token's issuer, so it can't be closed.` };
  if (hasConfidentialExtension(a)) return { use: "skip", rule: "confidential_balance", detail: `Left alone: your ${label} account uses confidential balances, which we never touch.` };
  if (hasWithheldFees(a)) return { use: "skip", rule: "withheld_fees", detail: `Left alone: your ${label} account holds withheld transfer fees that must be harvested before it can close (skipped in version 1).` };
  if (a.closeAuthority && a.closeAuthority !== snapshot.wallet) return { use: "skip", rule: "close_authority_other", detail: `Left alone: someone other than you holds the right to close your ${label} account.` };
  if (a.isNative) return amount > 0n ? { use: "unwrap" } : { use: "empty" };
  if (amount === 0n) return { use: "empty" }; // also empty non-transferable and whole-unit accounts: closing them is allowed
  if (isNft(a)) return { use: "skip", rule: "nft", detail: `Left alone: ${label} comes in whole units only (no decimals), like an NFT, and we never burn those.` };
  if (isNonTransferable(a)) return { use: "skip", rule: "non_transferable", detail: `Left alone: ${label} is a non-transferable token (often a badge or receipt), and we never burn those.` };

  const value = holdingValueUsd(a, snapshot);
  if (value !== null && value >= t.dustUsd) {
    return { use: "skip", rule: "burn_value_over_1usd", detail: `Kept: your ${label} is worth ${formatUsd(value)}, at or above our ${formatUsdRule(t.dustUsd)} dust rule, so it is never burned.` };
  }
  const liq = poolLiquidityUsd(a.mint, snapshot);
  if (!liq.known) {
    if (liq.why === "no_market") return { use: "skip", rule: "no_market_data", detail: `Kept: CoinGecko has no market data for ${label}, so we can't show it is dust.` };
    return { use: "skip", rule: "liquidity_unknown", detail: `Kept: CoinGecko gave no liquidity figure for ${label} this run, so we can't show it is dust.` };
  }
  if (value !== null) return { use: "burn", valueUsd: value, liquidityUsd: liq.usd };
  if (liq.usd >= t.burnPoolLiquidityUsd) {
    return { use: "skip", rule: "unpriced_pool_over_10k", detail: `Kept: ${label} has no price, but ${formatUsd(liq.usd)} of liquidity, at or above our ${formatUsdRule(t.burnPoolLiquidityUsd)} pool rule, so it is never burned.` };
  }
  return { use: "burn", valueUsd: null, liquidityUsd: liq.usd };
}

// ================================================================================================ checkProposal

export type ProposalCheck = { ok: boolean; blocks: GuardrailBlock[] };

/**
 * Re-checks a candidate against the snapshot and the burn and skip rules (defence in depth: run it on the freshest
 * snapshot before a card is built and again at the tap). Every account must still be the wallet's, match what the
 * candidate says about it, and pass the rules; a burn must be of the whole balance, exactly.
 */
export function checkProposal(candidate: Candidate, snapshot: WalletSnapshot, t: Thresholds): ProposalCheck {
  const blocks: GuardrailBlock[] = [];
  const block = (rule: string, detail: string, ref?: AccountRef) =>
    blocks.push({ kind: candidate.kind, mint: ref?.mint, symbol: ref ? symbolOf(snapshot, ref.mint) : undefined, rule, detail });
  const action = candidate.action;

  if (action.type === "swap_to_usdc") {
    block("not_checked_here", "Refused: swaps are checked by the swap rules, which this check does not cover.");
    return { ok: false, blocks };
  }
  const expectedKind = action.type === "close_accounts" ? "reclaim" : "revoke";
  if (candidate.kind !== expectedKind) block("kind_mismatch", `Refused: a ${candidate.kind} card can't carry a ${action.type} action.`);
  if (action.accounts.length === 0) block("no_accounts", "Refused: the card names no accounts.");

  const byAddress = new Map(snapshot.accounts.map((a) => [a.account, a]));
  const seen = new Set<string>();
  for (const ref of action.accounts) {
    const label = tokenLabel(snapshot, ref.mint);
    if (seen.has(ref.account)) {
      block("duplicate_account", `Refused: the ${label} account ${shortAddress(ref.account)} is listed twice.`, ref);
      continue;
    }
    seen.add(ref.account);
    const a = byAddress.get(ref.account);
    if (!a) {
      block("unknown_account", `Refused: ${shortAddress(ref.account)} is not one of your token accounts right now.`, ref);
      continue;
    }
    if (a.owner !== snapshot.wallet) {
      block("not_owner", `Refused: the ${label} account ${shortAddress(ref.account)} belongs to another wallet.`, ref);
      continue;
    }
    if (a.mint !== ref.mint || a.program !== ref.program || a.decimals !== ref.decimals) {
      block("account_mismatch", `Refused: the card's details for the ${label} account no longer match the chain.`, ref);
      continue;
    }

    if (action.type === "revoke") {
      if (ref.amountRaw !== "0") block("revoke_amount", `Refused: a revoke card must not name an amount to burn (${label}).`, ref);
      if (!a.delegate) block("no_delegate", `Refused: your ${label} account has no approval to revoke any more.`, ref);
      if (a.state === "frozen") block("frozen_account", `Left alone: your ${label} account is frozen, so its approval can't be revoked.`, ref);
      continue;
    }

    // close_accounts
    const v = judgeForReclaim(a, snapshot, t);
    if (v.use === "skip") {
      block(v.rule, v.detail, ref);
      continue;
    }
    if (v.use === "none") {
      block("not_closable", `Refused: the ${label} account can't be closed.`, ref);
      continue;
    }
    let burn: bigint;
    try {
      burn = BigInt(ref.amountRaw);
    } catch {
      block("burn_amount_mismatch", `Refused: the burn amount for ${label} is not a number.`, ref);
      continue;
    }
    const wanted = v.use === "burn" ? toBigInt(a.amountRaw) : 0n;
    if (burn !== wanted) {
      block(
        "burn_amount_mismatch",
        v.use === "burn"
          ? `Refused: the card would burn a different amount of ${label} than the account holds.`
          : `Refused: the card would burn ${label}, but this account is only closed, never burned.`,
        ref,
      );
    }
  }
  return { ok: blocks.length === 0, blocks };
}

// ================================================================================================ checkTransaction

export type TransactionCheck = { ok: boolean; reasons: string[] };

const TOKEN_REFUSALS: Record<string, string> = {
  Transfer: "moves tokens to another account",
  TransferChecked: "moves tokens to another account",
  TransferCheckedWithFee: "moves tokens to another account",
  Approve: "gives someone else the right to move your tokens",
  ApproveChecked: "gives someone else the right to move your tokens",
  SetAuthority: "changes who controls an account",
  Burn: "burns without checking the token's decimals, which we never build",
  MintTo: "mints tokens",
  MintToChecked: "mints tokens",
  FreezeAccount: "freezes an account",
  ThawAccount: "thaws an account",
  WithdrawExcessLamports: "moves SOL out of an account",
  UnwrapLamports: "moves SOL out of an account",
  Batch: "bundles hidden token instructions",
};

type DecodedIx = Instruction & { accounts: AccountMeta[]; data: ReadonlyUint8Array };

/**
 * Decodes a built or signed v0 transaction and refuses anything outside the rules for this card's action:
 * programs from the allowed list only; the owner as the only signer and the fee payer; for a reclaim card only
 * `burnChecked` of the listed accounts and exact amounts and `closeAccount` of listed accounts refunding to the owner;
 * for a revoke card only `revoke` of listed accounts; compute settings set explicitly with a capped priority fee.
 */
export function checkTransaction(wireBase64: string, owner: string, action: CandidateAction): TransactionCheck {
  const reasons: string[] = [];
  const refuse = (r: string) => {
    if (!reasons.includes(r)) reasons.push(r);
  };

  let ixs: DecodedIx[];
  try {
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wireBase64));
    const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    if (msg.version !== 0) return { ok: false, reasons: ["It is not a version 0 transaction, which is the only kind we build."] };
    if (msg.addressTableLookups && msg.addressTableLookups.length > 0) {
      return { ok: false, reasons: ["It loads accounts from lookup tables, which hides addresses; we never build that."] };
    }
    const keys = msg.staticAccounts;
    const { numSignerAccounts, numReadonlySignerAccounts, numReadonlyNonSignerAccounts } = msg.header;
    if (keys[0] !== owner) refuse("Someone other than you would pay the fee.");
    if (numSignerAccounts !== 1) refuse(`It needs ${numSignerAccounts} signatures; you must be the only signer.`);
    const signers = Object.keys(tx.signatures);
    if (signers.length !== 1 || signers[0] !== owner) refuse("It asks for a signature from someone other than you.");

    const roleOf = (i: number): AccountRole => {
      const signer = i < numSignerAccounts;
      const writable = signer ? i < numSignerAccounts - numReadonlySignerAccounts : i < keys.length - numReadonlyNonSignerAccounts;
      return signer ? (writable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER) : writable ? AccountRole.WRITABLE : AccountRole.READONLY;
    };
    ixs = msg.instructions.map((ix) => {
      const at = (i: number) => {
        if (i >= keys.length) throw new Error("account index out of range");
        return keys[i];
      };
      return {
        programAddress: at(ix.programAddressIndex),
        accounts: (ix.accountIndices ?? []).map((i) => ({ address: at(i), role: roleOf(i) })),
        data: ix.data ?? new Uint8Array(),
      };
    });
  } catch {
    return { ok: false, reasons: ["We could not read the transaction."] };
  }

  if (action.type === "swap_to_usdc") {
    refuse("Swaps are checked by the swap rules, which this check does not cover.");
    return { ok: false, reasons };
  }

  const refs = new Map(action.accounts.map((r) => [r.account, r]));
  const closed = new Set<string>();
  const burned = new Set<string>();
  let cuLimit: number | null = null;
  let cuPrice: bigint | null = null;
  let actionCount = 0;
  let guards = 0;
  let memos = 0;
  const PROGRAM_ACCOUNTS = [SYSTEM, TOKEN, TOKEN_2022, ASSOCIATED_TOKEN];

  for (const ix of ixs) {
    const program: string = ix.programAddress;
    if (!ALLOWED_PROGRAMS.includes(program)) {
      if (program === SYSTEM) refuse("It calls the System program, which can send your SOL away; our cards never do.");
      else refuse(`It calls a program we don't allow (${shortAddress(program)}).`);
      continue;
    }
    if (WALLET_GUARD_PROGRAMS.includes(program)) {
      // A wallet's guard may only assert. Writing or closing its memory pays out of your SOL, and an assertion has no
      // reason to name the System or token programs.
      if (++guards === MAX_GUARD_INSTRUCTIONS + 1) refuse(`It has more than ${MAX_GUARD_INSTRUCTIONS} wallet guard instructions.`);
      if (ix.data.length === 0 || GUARD_WRITE_DISCRIMINATORS.includes(ix.data[0])) refuse("It has a wallet guard instruction that writes or closes accounts instead of only checking them.");
      if (ix.accounts.some((a) => PROGRAM_ACCOUNTS.includes(a.address))) refuse("It has a wallet guard instruction that names the System or a token program.");
      continue;
    }
    if (program === MEMO) {
      if (++memos === MAX_MEMO_INSTRUCTIONS + 1) refuse("It carries more than one memo; ours carries only the receipt.");
      continue;
    }
    if (program === ASSOCIATED_TOKEN) {
      refuse("It creates a token account; reclaim and revoke cards never do.");
      continue;
    }
    if (program === COMPUTE_BUDGET) {
      try {
        const kind = identifyComputeBudgetInstruction(ix);
        if (kind === ComputeBudgetInstruction.SetComputeUnitLimit) {
          if (cuLimit !== null) refuse("It sets the compute limit twice.");
          cuLimit = parseSetComputeUnitLimitInstruction(ix).data.units;
        } else if (kind === ComputeBudgetInstruction.SetComputeUnitPrice) {
          if (cuPrice !== null) refuse("It sets the priority fee twice.");
          cuPrice = toBigInt(parseSetComputeUnitPriceInstruction(ix).data.microLamports);
        } else if (kind !== ComputeBudgetInstruction.SetLoadedAccountsDataSizeLimit && kind !== ComputeBudgetInstruction.RequestHeapFrame) {
          refuse("It uses a compute budget instruction we don't build.");
        }
      } catch {
        refuse("It has a compute budget instruction we could not read.");
      }
      continue;
    }

    // Token or Token-2022.
    const is2022 = program === TOKEN_2022;
    let name: string;
    try {
      name = is2022 ? token2022.Token2022Instruction[token2022.identifyToken2022Instruction(ix)] : token.TokenInstruction[token.identifyTokenInstruction(ix)];
    } catch {
      refuse("It has a token instruction we could not read.");
      continue;
    }
    const programOk = (ref: AccountRef) => (ref.program === "token-2022") === is2022;
    try {
      if (name === "CloseAccount") {
        actionCount++;
        if (action.type !== "close_accounts") {
          refuse("It closes an account, but this card only revokes approvals.");
          continue;
        }
        const p = (is2022 ? token2022.parseCloseAccountInstruction : token.parseCloseAccountInstruction)(ix);
        const acct = p.accounts.account.address;
        const ref = refs.get(acct);
        if (!ref || !programOk(ref)) refuse(`It closes an account the card doesn't list (${shortAddress(acct)}).`);
        if (p.accounts.destination.address !== owner) refuse("It would send a closed account's SOL to someone other than you.");
        if (p.accounts.owner.address !== owner) refuse("It closes an account on someone else's authority.");
        if (closed.has(acct)) refuse(`It closes the same account twice (${shortAddress(acct)}).`);
        closed.add(acct);
      } else if (name === "BurnChecked") {
        actionCount++;
        if (action.type !== "close_accounts") {
          refuse("It burns tokens, but this card only revokes approvals.");
          continue;
        }
        const p = (is2022 ? token2022.parseBurnCheckedInstruction : token.parseBurnCheckedInstruction)(ix);
        const acct = p.accounts.account.address;
        const ref = refs.get(acct);
        if (!ref || !programOk(ref) || BigInt(ref.amountRaw) === 0n) {
          refuse(`It burns tokens from an account the card doesn't list for burning (${shortAddress(acct)}).`);
        } else {
          if (toBigInt(p.data.amount) !== BigInt(ref.amountRaw)) refuse(`It burns a different amount than the card lists (${shortAddress(acct)}).`);
          if (p.accounts.mint.address !== ref.mint || p.data.decimals !== ref.decimals) refuse(`It burns a different token than the card lists (${shortAddress(acct)}).`);
        }
        if (p.accounts.authority.address !== owner) refuse("It burns on someone else's authority.");
        if (burned.has(acct)) refuse(`It burns from the same account twice (${shortAddress(acct)}).`);
        burned.add(acct);
      } else if (name === "Revoke") {
        actionCount++;
        if (action.type !== "revoke") {
          refuse("It revokes an approval, but this card only reclaims SOL.");
          continue;
        }
        const p = (is2022 ? token2022.parseRevokeInstruction : token.parseRevokeInstruction)(ix);
        const acct = p.accounts.source.address;
        const ref = refs.get(acct);
        if (!ref || !programOk(ref)) refuse(`It revokes on an account the card doesn't list (${shortAddress(acct)}).`);
        if (p.accounts.owner.address !== owner) refuse("It revokes on someone else's authority.");
      } else {
        refuse(`It has a token instruction that ${TOKEN_REFUSALS[name] ?? `we never build (${name})`}.`);
      }
    } catch {
      refuse("It has a token instruction we could not read.");
    }
  }

  if (cuLimit === null) refuse("It doesn't set a compute limit; we always set one.");
  if (cuLimit !== null && cuPrice !== null && (cuPrice * BigInt(cuLimit)) / 1_000_000n > MAX_PRIORITY_FEE_LAMPORTS) {
    refuse("Its priority fee is far above anything we would set.");
  }
  if (actionCount === 0) refuse("It does nothing the card describes.");
  return { ok: reasons.length === 0, reasons };
}

