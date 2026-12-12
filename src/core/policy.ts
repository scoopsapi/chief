// The safety rules for cards A (Reclaim SOL), B (Revoke a forgotten approval) and C (Exit a decaying position),
// checked three times: by the detectors when they propose (the rule helpers below), by `checkProposal` before a card
// is built or tapped (with the freshest snapshot), and by `checkTransaction` on the built or signed transaction itself,
// which trusts nothing but the bytes (and, for swaps, lookup tables read from Solana). Every refusal carries plain words.
import {
  AccountRole,
  address,
  fetchAddressesForLookupTables,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  type AccountMeta,
  type Address,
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
import { WSOL_MINT } from "./cg";
import type { TokenAccount } from "./helius";
import { decodeRouteArgs, JUPITER_PROGRAM, USDC_DECIMALS, USDC_MINT, type JupBuild } from "./jupiter";
import { MAX_PRIORITY_FEE_LAMPORTS, WALLET_GUARD_PROGRAMS } from "./solana";
import { orderSaleStillDue } from "./detectors/orders";
import { DEFAULT_THRESHOLDS, type AccountRef, type Candidate, type CandidateAction, type GuardrailBlock, type StandingOrder, type Thresholds, type WalletSnapshot } from "./types";

export { MAX_PRIORITY_FEE_LAMPORTS, WALLET_GUARD_PROGRAMS };

const TOKEN: string = token.TOKEN_PROGRAM_ADDRESS;
const TOKEN_2022: string = token2022.TOKEN_2022_PROGRAM_ADDRESS;
const ASSOCIATED_TOKEN: string = token.ASSOCIATED_TOKEN_PROGRAM_ADDRESS;
const COMPUTE_BUDGET: string = COMPUTE_BUDGET_PROGRAM_ADDRESS;
const MEMO: string = MEMO_PROGRAM_ADDRESS;
const SYSTEM = "11111111111111111111111111111111";

/** Every program a card's transaction may call, all from the program libraries, plus the wallets' guard programs. */
export const ALLOWED_PROGRAMS: readonly string[] = [TOKEN, TOKEN_2022, ASSOCIATED_TOKEN, COMPUTE_BUDGET, MEMO, ...WALLET_GUARD_PROGRAMS];

/**
 * Wallet guard instructions allowed in one transaction: a few, plus one per account the card touches, because Phantom's
 * guard can check each account a transaction changes (a 9-account cleanup was refused on Dec 3 with a flat limit of 3).
 * Never more than MAX_GUARD_CAP. Memos: only our receipt.
 */
export const MAX_GUARD_INSTRUCTIONS = 3;
export const MAX_GUARD_CAP = 32;
export const guardLimit = (accounts: number) => Math.min(MAX_GUARD_CAP, MAX_GUARD_INSTRUCTIONS + Math.max(0, accounts));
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
  | { use: "skip"; rule: string; detail: string; valueUsd?: number }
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
  if (a.isNative) {
    if (amount === 0n) return { use: "empty" };
    // Unwrapping is not a loss, but a large wrapped SOL balance is usually on purpose: only tidy up small leftovers.
    const sol = Number(amount) / 1e9;
    const usd = snapshot.solUsd != null ? sol * snapshot.solUsd : null;
    if (usd === null || usd >= t.dustUsd) {
      return { use: "skip", rule: "wsol_kept", detail: `Kept: you hold ${sol.toLocaleString("en-US", { maximumFractionDigits: 4 })} wrapped SOL${usd !== null ? ` (worth ${formatUsd(usd)})` : ""}. We only unwrap small leftovers; unwrap it yourself if you want it as plain SOL.` };
    }
    return { use: "unwrap" };
  }
  if (amount === 0n) return { use: "empty" }; // also empty non-transferable and whole-unit accounts: closing them is allowed
  if (isNft(a)) return { use: "skip", rule: "nft", detail: `Left alone: ${label} comes in whole units only (no decimals), like an NFT, and we never burn those.` };
  if (isNonTransferable(a)) return { use: "skip", rule: "non_transferable", detail: `Left alone: ${label} is a non-transferable token (often a badge or receipt), and we never burn those.` };

  const value = holdingValueUsd(a, snapshot);
  // Well-known tokens are never proposed for burning, however small the balance: stablecoins, and established tokens
  // (a CoinGecko coin with a market cap of $50M or more). Swap them or keep them; closing needs an empty account.
  if (amount > 0n && isWellKnown(a.mint, snapshot)) {
    return { use: "skip", rule: "well_known_kept", detail: `Kept: ${label} is a well-known token, so we never suggest burning it, however small the balance.`, ...(value !== null ? { valueUsd: value } : {}) };
  }
  if (value !== null && value >= t.dustUsd) {
    return { use: "skip", rule: "burn_value_over_1usd", detail: `Kept: your ${label} is worth ${formatUsd(value)}, at or above our ${formatUsdRule(t.dustUsd)} dust rule, so it is never burned.`, valueUsd: value };
  }
  // Never burn what we cannot value. A token with no price can still be worth real money to its holder (a shallow
  // pool says nothing about the size of your balance), so only a priced holding under the dust line is ever burned.
  // Checked before liquidity so the log gives the real reason.
  if (value === null) {
    if (!Object.hasOwn(snapshot.markets, a.mint)) return { use: "skip", rule: "no_market_data", detail: `Kept: CoinGecko has no market data for ${label}, so we can't show it is dust.` };
    return { use: "skip", rule: "no_price", detail: `Kept: CoinGecko has no price for ${label}, so we can't show your balance is worth under ${formatUsdRule(t.dustUsd)}. We never burn what we can't value.` };
  }
  const liq = poolLiquidityUsd(a.mint, snapshot);
  if (!liq.known) {
    if (liq.why === "no_market") return { use: "skip", rule: "no_market_data", detail: `Kept: CoinGecko has no market data for ${label}, so we can't show it is dust.` };
    return { use: "skip", rule: "liquidity_unknown", detail: `Kept: CoinGecko gave no liquidity figure for ${label} this run, so we can't show it is dust.` };
  }
  return { use: "burn", valueUsd: value, liquidityUsd: liq.usd };
}

// ================================================================================================ exit and swap rules

/** Swap caps from the plan, all ours. */
export const SWAP_SLIPPAGE_BPS = 100; // 1%
export const SWAP_SLIPPAGE_THIN_BPS = 300; // 3% when the pool holds less than THIN_POOL_USD
export const THIN_POOL_USD = 50_000;
export const MAX_PRICE_IMPACT = 0.05; // refuse above 5%
export const MAX_PRICE_GAP = 0.1; // refuse when Jupiter's price is more than 10% from CoinGecko's

/** The programs an exit card's transaction may call: no token program at the top level, no System program. */
export const SWAP_PROGRAMS: readonly string[] = [COMPUTE_BUDGET, ASSOCIATED_TOKEN, JUPITER_PROGRAM, MEMO, ...WALLET_GUARD_PROGRAMS];

/** How far a swap's USD value is from CoinGecko's valuation of what it sells, as a fraction; null when unknowable. */
export function priceGap(soldUi: number, usdcOut: number, priceUsd: number): number | null {
  const expected = soldUi * priceUsd;
  if (!(expected > 0) || !Number.isFinite(usdcOut)) return null;
  return Math.abs(usdcOut / expected - 1);
}

/**
 * The exit thresholds, never looser than the defaults: memory may only raise the position bar, and the signals may
 * only get harder to trip. Anything that is not a finite number falls back to the default.
 */
export function clampExitThresholds(t: Thresholds): Thresholds {
  const d = DEFAULT_THRESHOLDS;
  const ok = (v: number) => Number.isFinite(v);
  return {
    ...t,
    exitMinPositionUsd: ok(t.exitMinPositionUsd) ? Math.max(t.exitMinPositionUsd, d.exitMinPositionUsd) : d.exitMinPositionUsd,
    exitReserveDropPct: ok(t.exitReserveDropPct) ? Math.max(t.exitReserveDropPct, d.exitReserveDropPct) : d.exitReserveDropPct,
    exitTop10Pct: ok(t.exitTop10Pct) ? Math.max(t.exitTop10Pct, d.exitTop10Pct) : d.exitTop10Pct,
    exitLowGtScore: ok(t.exitLowGtScore) ? Math.min(t.exitLowGtScore, d.exitLowGtScore) : d.exitLowGtScore,
  };
}

export type ExitSignal = {
  code: "pool_down_24h" | "authority_live" | "low_gt_score" | "top10_concentrated";
  label: string;
  value: number | string;
  unit: "pct" | "text" | "count";
  display: string;
  callIds: string[];
  rule?: { label: string; value: number; display: string }; // our threshold it crossed
};

/**
 * The decay signals for one token, from the snapshot's token info (CoinGecko onchain `tokens/{address}/info`) and its
 * top pool's stats (`pools/multi`). CoinGecko gives a pool's reserve now but not 24 hours ago, so "pool down in 24 h"
 * reads the top pool's 24-hour price change (`price_change_percentage.h24`): for a pool, a price that fell that far
 * means its reserve value fell with it.
 */
/** Listed on CoinGecko with a market cap of $50M or more: mint authority and concentrated holders are structural there
 * (stake pools mint, vaults hold), so they don't count as warning signs. */
export const ESTABLISHED_CAP_USD = 50_000_000;
/** Stablecoins by mint (USDC, USDT, PYUSD, USDS, USDG) and by symbol, for the burn rule. Our list. */
const STABLE_MINTS = new Set([
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo",
  "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA",
  "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH",
]);
const STABLE_SYMBOLS = new Set(["USDC", "USDT", "PYUSD", "USDS", "USDG", "FDUSD", "DAI", "USDE", "EURC", "USD1"]);

/** A token we never suggest burning: a stablecoin, or an established token. */
export function isWellKnown(mint: string, snapshot: WalletSnapshot): boolean {
  if (STABLE_MINTS.has(mint)) return true;
  const sym = (snapshot.markets[mint]?.symbol ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  // A symbol alone can be copied by anyone, so it only counts with a CoinGecko coin behind it.
  if (STABLE_SYMBOLS.has(sym) && snapshot.markets[mint]?.coinId) return true;
  return isEstablished(mint, snapshot);
}

export function isEstablished(mint: string, snapshot: WalletSnapshot): boolean {
  const m = snapshot.markets[mint];
  const cap = m?.marketCapUsd ?? m?.fdvUsd ?? null;
  return !!m?.coinId && cap !== null && Number.isFinite(cap) && cap >= ESTABLISHED_CAP_USD;
}

/**
 * A tokenized stock, ETF or commodity that CoinGecko's tokenized-asset directory lists for this exact address
 * (WalletSnapshot.rwa: rwaFor keeps a token only when the asset's own token list names it). Its issuer keeps the mint
 * and freeze authority by design (to issue and redeem shares, and to freeze for compliance), so a live authority is no
 * warning sign there. Not listed, another kind, or not yet looked up: false. Unknown never exempts.
 */
export function isListedTokenizedAsset(mint: string, snapshot: WalletSnapshot): boolean {
  const r = snapshot.rwa && Object.hasOwn(snapshot.rwa, mint) ? snapshot.rwa[mint] : undefined;
  return !!r && r.mint === mint && (r.kind === "stock" || r.kind === "etf" || r.kind === "commodity");
}

export function exitSignals(mint: string, snapshot: WalletSnapshot, thresholds: Thresholds): ExitSignal[] {
  const t = clampExitThresholds(thresholds);
  const out: ExitSignal[] = [];
  const established = isEstablished(mint, snapshot);
  const info = Object.hasOwn(snapshot.info, mint) ? snapshot.info[mint] : undefined;
  const infoCall = snapshot.callIds.info[mint];
  const topPool = snapshot.markets[mint]?.topPool;
  const pool = topPool && Object.hasOwn(snapshot.pools, topPool) ? snapshot.pools[topPool] : undefined;
  if (pool && pool.change24hPct !== null && Number.isFinite(pool.change24hPct) && pool.change24hPct <= -t.exitReserveDropPct) {
    out.push({
      code: "pool_down_24h",
      label: "change in its main pool over 24 hours",
      value: pool.change24hPct,
      unit: "pct",
      display: `−${Math.abs(Math.round(pool.change24hPct))}%`, // a fall (at least the rule's drop), with a real minus sign
      callIds: [snapshot.callIds.pools[topPool!]].filter(Boolean),
      rule: { label: "our rule: a pool down more than this in 24 hours", value: t.exitReserveDropPct, display: `${t.exitReserveDropPct}%` },
    });
  }
  if (info) {
    const live = [info.mintAuthority === "yes" ? "mint" : null, info.freezeAuthority === "yes" ? "freeze" : null].filter((x): x is string => x !== null);
    if (live.length && !established && !isListedTokenizedAsset(mint, snapshot)) {
      out.push({
        code: "authority_live",
        label: "who can still change this token",
        value: live.join(" and "),
        unit: "text",
        display: live.length === 2 ? "its creator can still mint more and freeze accounts" : live[0] === "mint" ? "its creator can still mint more" : "its creator can still freeze accounts",
        callIds: [infoCall].filter(Boolean),
      });
    }
    if (info.gtScore !== null && Number.isFinite(info.gtScore) && info.gtScore < t.exitLowGtScore) {
      out.push({
        code: "low_gt_score",
        label: "GeckoTerminal trust score (0 to 100)",
        value: info.gtScore,
        unit: "count",
        display: String(Math.round(info.gtScore)),
        callIds: [infoCall].filter(Boolean),
        rule: { label: "our rule: a trust score below this", value: t.exitLowGtScore, display: String(t.exitLowGtScore) },
      });
    }
    if (!established && info.top10Pct !== null && Number.isFinite(info.top10Pct) && info.top10Pct > t.exitTop10Pct) {
      out.push({
        code: "top10_concentrated",
        label: "share held by the top 10 holders",
        value: info.top10Pct,
        unit: "pct",
        display: `${Math.round(info.top10Pct)}%`,
        callIds: [infoCall].filter(Boolean),
        rule: { label: "our rule: top 10 holders owning more than this", value: t.exitTop10Pct, display: `${t.exitTop10Pct}%` },
      });
    }
  }
  return out;
}

/** The slippage cap for selling this token: 1%, or 3% when its pool liquidity is known and under $50k. */
export function swapSlippageCapBps(mint: string, snapshot: WalletSnapshot): number {
  const liq = poolLiquidityUsd(mint, snapshot);
  return liq.known && liq.usd < THIN_POOL_USD ? SWAP_SLIPPAGE_THIN_BPS : SWAP_SLIPPAGE_BPS;
}

/** Why a holding can't be sold by an exit card at all, or null when it can. */
export function unsellable(a: TokenAccount, snapshot: WalletSnapshot): string | null {
  if (a.owner !== snapshot.wallet) return "it belongs to another wallet";
  if (a.mint === USDC_MINT) return "it is already USDC";
  if (a.isNative || a.mint === WSOL_MINT) return "it is SOL";
  if (a.state !== "initialized") return "the account is frozen or not set up";
  if (toBigInt(a.amountRaw) === 0n) return "it is empty";
  if (isNft(a)) return "it comes in whole units only, like an NFT";
  if (isNonTransferable(a)) return "it is non-transferable";
  if (hasConfidentialExtension(a)) return "it uses confidential balances";
  return null;
}

/**
 * Checks a Jupiter /build answer before anything is assembled from it: the right tokens and amount, exact-in, slippage
 * within our cap, price impact at most 5%, Jupiter's price within 10% of CoinGecko's, no fees, tips or extra
 * instructions, and a swap instruction we can read. Returns the plain-words reasons for refusing (empty when fine).
 */
export function checkSwapQuote(b: JupBuild, action: Extract<CandidateAction, { type: "swap_to_usdc" }>, snapshot: WalletSnapshot): string[] {
  const reasons: string[] = [];
  const cap = Math.min(swapSlippageCapBps(action.mint, snapshot), action.maxSlippageBps);
  if (b.inputMint !== action.mint || b.outputMint !== USDC_MINT) reasons.push("Jupiter quoted a different pair of tokens.");
  if (b.swapMode !== "ExactIn" || b.inAmount !== action.amountRaw) reasons.push("Jupiter quoted a different amount to sell.");
  if (b.slippageBps > cap) reasons.push(`Jupiter's route allows ${b.slippageBps / 100}% slippage, above our ${cap / 100}% cap.`);
  if (!(b.priceImpactPct <= MAX_PRICE_IMPACT)) reasons.push(`Selling this much would move the price ${(b.priceImpactPct * 100).toFixed(1)}%, above our 5% limit.`);
  const price = snapshot.markets[action.mint]?.priceUsd;
  const holding = snapshot.accounts.filter((a) => a.mint === action.mint).sort((x, y) => (toBigInt(y.amountRaw) > toBigInt(x.amountRaw) ? 1 : -1))[0];
  const scale = holding ? uiScale(holding) : 1;
  const gap = price == null ? null : priceGap(Number(b.inAmount) / 10 ** action.decimals * scale, Number(b.outAmount) / 10 ** USDC_DECIMALS, price);
  if (gap === null) reasons.push("There is no CoinGecko price to compare Jupiter's quote with.");
  else if (gap > MAX_PRICE_GAP) reasons.push(`Jupiter's price is ${Math.round(gap * 100)}% away from CoinGecko's, above our 10% limit.`);
  const minOut = BigInt(b.otherAmountThreshold);
  const quoted = BigInt(b.outAmount);
  if (minOut * 10_000n < quoted * BigInt(10_000 - cap)) reasons.push("Jupiter's minimum output is lower than our slippage cap allows.");
  if (b.cleanupInstruction || b.otherInstructions.length || b.tipInstruction) reasons.push("Jupiter's route adds instructions we don't accept (cleanup, extras or a tip).");
  if (b.transactionVersion !== 0) reasons.push("Jupiter's route is not for a version 0 transaction.");
  if (b.setupInstructions.some((i) => i.programId !== ASSOCIATED_TOKEN)) reasons.push("Jupiter's route sets up something other than your USDC account.");
  if (b.swapInstruction.programId !== JUPITER_PROGRAM) reasons.push("Jupiter's swap instruction is for another program.");
  const args = decodeRouteArgs(getBase64Encoder().encode(b.swapInstruction.data));
  if (!args) reasons.push("Jupiter's swap instruction is not the exact-in swap we accept.");
  else {
    if (args.kind !== "shared_accounts_route_v2") reasons.push("Jupiter's swap is not its shared-accounts route, the only kind we accept (in the other your wallet signs for each pool step).");
    if (args.inAmount !== BigInt(action.amountRaw)) reasons.push("Jupiter's swap instruction sells a different amount than its quote.");
    if (args.quotedOutAmount !== quoted) reasons.push("Jupiter's swap instruction quotes a different output than its answer.");
    if (args.slippageBps > cap) reasons.push("Jupiter's swap instruction allows more slippage than our cap.");
    if (args.slippageBps !== b.slippageBps) reasons.push("Jupiter's swap instruction allows different slippage than its answer says.");
    if (args.positiveSlippageBps !== 0) reasons.push("Jupiter's swap instruction would keep part of any better price than quoted; we take none of it.");
    if (args.platformFeeBps !== 0) reasons.push("Jupiter's swap instruction pays a platform fee.");
  }
  return reasons;
}

// ================================================================================================ checkProposal

export type ProposalCheck = { ok: boolean; blocks: GuardrailBlock[] };

/**
 * Re-checks a candidate against the snapshot and the burn and skip rules (defence in depth: run it on the freshest
 * snapshot before a card is built and again at the tap). Every account must still be the wallet's, match what the
 * candidate says about it, and pass the rules; a burn must be of the whole balance, exactly. An exit card must still
 * be held in that amount, sellable, priced, worth our bar, within the slippage cap, and show two warning signs (so the
 * snapshot needs token info and pool stats for the token). An order card's sale passes the same rules, except that in
 * place of the warning signs its standing order (from `orders`) must exist, be active, and still be tripped for that
 * token on this snapshot; a share sale may sell no more than the fresh excess (plus a small tolerance).
 */
export function checkProposal(candidate: Candidate, snapshot: WalletSnapshot, t: Thresholds, orders?: readonly StandingOrder[]): ProposalCheck {
  const blocks: GuardrailBlock[] = [];
  const block = (rule: string, detail: string, ref?: AccountRef) =>
    blocks.push({ kind: candidate.kind, mint: ref?.mint, symbol: ref ? symbolOf(snapshot, ref.mint) : undefined, rule, detail });
  const action = candidate.action;

  if (action.type === "swap_to_usdc") {
    const ref = { mint: action.mint } as AccountRef;
    const label = tokenLabel(snapshot, action.mint);
    if (candidate.kind !== "exit" && candidate.kind !== "order") block("kind_mismatch", `Refused: a ${candidate.kind} card can't carry a swap.`, ref);
    const t2 = clampExitThresholds(t);
    let amount: bigint;
    try {
      amount = BigInt(action.amountRaw);
    } catch {
      amount = 0n;
    }
    if (amount <= 0n) block("swap_amount", `Refused: the card's amount of ${label} to sell is not a positive number.`, ref);
    // The swap sells from one account: one of yours must hold at least the amount, and be sellable.
    const holding = snapshot.accounts
      .filter((a) => a.mint === action.mint && a.owner === snapshot.wallet && toBigInt(a.amountRaw) >= amount)
      .sort((x, y) => (toBigInt(y.amountRaw) > toBigInt(x.amountRaw) ? 1 : -1))[0];
    if (!holding) {
      block("not_held", `Refused: you no longer hold that much ${label}.`, ref);
      return { ok: false, blocks };
    }
    const why = unsellable(holding, snapshot);
    if (why) block("unsellable", `Left alone: ${label} can't be sold here because ${why}.`, ref);
    if (holding.decimals !== action.decimals) block("account_mismatch", `Refused: the card's details for ${label} no longer match the chain.`, ref);
    const cap = swapSlippageCapBps(action.mint, snapshot);
    if (!(action.maxSlippageBps > 0 && action.maxSlippageBps <= cap)) block("slippage_over_cap", `Refused: the card allows ${action.maxSlippageBps / 100}% slippage, above our ${cap / 100}% cap.`, ref);
    const price = snapshot.markets[action.mint]?.priceUsd;
    const value = price == null || !Number.isFinite(price) ? null : (Number(amount) / 10 ** holding.decimals) * uiScale(holding) * price;
    if (value === null) block("no_price", `Kept: CoinGecko has no price for ${label} right now, so we won't sell it.`, ref);
    else if (value < t2.exitMinPositionUsd) block("position_too_small", `Kept: your ${label} is worth ${formatUsd(value)}, under our ${formatUsdRule(t2.exitMinPositionUsd)} bar for exit cards.`, ref);
    if (candidate.kind === "order") {
      const order = candidate.orderId ? orders?.find((o) => o.id === candidate.orderId) : undefined;
      if (!order) block("order_missing", `Refused: the standing order behind this ${label} sale no longer exists.`, ref);
      else if (!order.active) block("order_inactive", `Refused: the standing order behind this ${label} sale is switched off.`, ref);
      else {
        const why = orderSaleStillDue(order, snapshot, action);
        if (why) block("order_not_tripped", `Kept: ${why}, so we won't sell it.`, ref);
      }
      return { ok: blocks.length === 0, blocks };
    }
    const signals = exitSignals(action.mint, snapshot, t);
    if (signals.length < 2) block("signals_gone", `Kept: ${label} no longer shows two warning signs (${signals.length} now), so we won't suggest selling it.`, ref);
    return { ok: blocks.length === 0, blocks };
  }
  if (action.type === "none") return { ok: true, blocks }; // information only: nothing is signed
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

export type DecodedIx = Instruction & { accounts: AccountMeta[]; data: ReadonlyUint8Array };

/**
 * Decodes a v0 transaction for checking: refuses another fee payer or signer, resolves every account (lookup table
 * entries only from `lookupTables`, read from Solana) with its role. Shared by the card and trade checks.
 */
export function decodeForCheck(
  wireBase64: string,
  owner: string,
  lookupTables: Record<string, readonly string[]> | undefined,
  allowLookups: boolean,
): { ok: true; ixs: DecodedIx[]; reasons: string[] } | { ok: false; reasons: string[] } {
  const reasons: string[] = [];
  const refuse = (r: string) => {
    if (!reasons.includes(r)) reasons.push(r);
  };
  const isSwap = allowLookups;
  const swap = lookupTables ? { lookupTables } : undefined;
  let ixs: DecodedIx[];
  try {
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wireBase64));
    const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    if (msg.version !== 0) return { ok: false, reasons: ["It is not a version 0 transaction, which is the only kind we build."] };
    const lookups = msg.addressTableLookups ?? [];
    if (lookups.length > 0 && !isSwap) {
      return { ok: false, reasons: ["It loads accounts from lookup tables, which hides addresses; we never build that."] };
    }
    const keys = [...msg.staticAccounts] as string[];
    const nStatic = keys.length;
    const { numSignerAccounts, numReadonlySignerAccounts, numReadonlyNonSignerAccounts } = msg.header;
    if (keys[0] !== owner) refuse("Someone other than you would pay the fee.");
    if (numSignerAccounts !== 1) refuse(`It needs ${numSignerAccounts} signatures; you must be the only signer.`);
    const signers = Object.keys(tx.signatures);
    if (signers.length !== 1 || signers[0] !== owner) refuse("It asks for a signature from someone other than you.");

    // Accounts loaded from lookup tables come after the static ones: every table's writable entries, then every
    // table's read-only entries. Their addresses come only from what we read from Solana.
    const writableLoaded: string[] = [];
    const readonlyLoaded: string[] = [];
    for (const l of lookups) {
      const table = swap?.lookupTables[l.lookupTableAddress];
      if (!table) return { ok: false, reasons: [`It loads accounts from a lookup table we did not read from Solana (${shortAddress(l.lookupTableAddress)}).`] };
      for (const [indexes, into] of [[l.writableIndexes, writableLoaded], [l.readonlyIndexes, readonlyLoaded]] as const) {
        for (const i of indexes) {
          if (i >= table.length) return { ok: false, reasons: [`It points past the end of a lookup table (${shortAddress(l.lookupTableAddress)}).`] };
          into.push(table[i]);
        }
      }
    }
    const all = [...keys, ...writableLoaded, ...readonlyLoaded];
    const roleOf = (i: number): AccountRole => {
      if (i >= nStatic) return i < nStatic + writableLoaded.length ? AccountRole.WRITABLE : AccountRole.READONLY;
      const signer = i < numSignerAccounts;
      const writable = signer ? i < numSignerAccounts - numReadonlySignerAccounts : i < nStatic - numReadonlyNonSignerAccounts;
      return signer ? (writable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER) : writable ? AccountRole.WRITABLE : AccountRole.READONLY;
    };
    ixs = msg.instructions.map((ix) => {
      // A program must be named directly: Solana never runs a program loaded from a lookup table, nor do we.
      if (ix.programAddressIndex >= nStatic) throw new Error("program loaded from a lookup table");
      const at = (i: number) => {
        if (i >= all.length) throw new Error("account index out of range");
        return all[i];
      };
      return {
        programAddress: at(ix.programAddressIndex) as Address,
        accounts: (ix.accountIndices ?? []).map((i) => ({ address: at(i) as Address, role: roleOf(i) })),
        data: ix.data ?? new Uint8Array(),
      };
    });
  } catch {
    return { ok: false, reasons: ["We could not read the transaction."] };
  }
  return { ok: true, ixs, reasons };
}


/**
 * What a swap check needs that the bytes alone don't say. `swapContext` reads it fresh: lookup table contents from
 * Solana (never from Jupiter's answer), the owner's USDC account, the owner's token accounts and today's price.
 */
export type SwapContext = {
  lookupTables: Record<string, readonly string[]>;
  usdcAccount: string; // the owner's USDC associated token account
  ownerTokenAccounts: string[]; // every token account the owner holds
  priceUsd: number; // CoinGecko's price of the token being sold
  uiScale: number; // raw to shown amount (above 1 only for scaled Token-2022 mints)
  slippageCapBps: number;
};

/**
 * Decodes a built or signed v0 transaction and refuses anything outside the rules for this card's action:
 * programs from the allowed list only; the owner as the only signer and the fee payer; compute settings set
 * explicitly with a capped priority fee; at most 3 assertion-only wallet guard instructions and 1 memo.
 * - Reclaim: only `burnChecked` of the listed accounts and exact amounts and `closeAccount` of listed accounts
 *   refunding to the owner. Revoke: only `revoke` of listed accounts. Neither may use lookup tables.
 * - Exit (swap to USDC, needs `swap`): exactly one Jupiter exact-in shared-accounts swap of the listed amount of the
 *   listed token from one of the owner's accounts into the owner's own USDC account, slippage within the cap, no
 *   platform fee, a quoted output within 10% of CoinGecko's price; optionally one idempotent creation of the owner's
 *   USDC account. Lookup tables are allowed only here, resolved from `swap.lookupTables`, and every rule applies to the
 *   resolved addresses.
 */
export function checkTransaction(wireBase64: string, owner: string, action: CandidateAction, swap?: SwapContext): TransactionCheck {
  if (action.type === "none") return { ok: false, reasons: ["This card is information only, so no transaction is allowed for it."] };
  const reasons: string[] = [];
  const refuse = (r: string) => {
    if (!reasons.includes(r)) reasons.push(r);
  };
  const isSwap = action.type === "swap_to_usdc";

  if (isSwap && !swap) return { ok: false, reasons: ["We can't check a swap without first reading its lookup tables, your USDC account and today's price."] };
  const decoded = decodeForCheck(wireBase64, owner, swap?.lookupTables, isSwap);
  if (!decoded.ok) return decoded;
  for (const r of decoded.reasons) refuse(r);
  const ixs = decoded.ixs;

  const refs = new Map<string, AccountRef>(action.type === "swap_to_usdc" ? [] : action.accounts.map((r: AccountRef) => [r.account, r]));
  let jupiterCount = 0;
  let ataCreates = 0;
  /** The one Jupiter instruction of an exit card: what it sells, where the USDC goes, and how far it may slip. */
  const checkRoute = (ix: DecodedIx) => {
    if (action.type !== "swap_to_usdc" || !swap) return;
    const args = decodeRouteArgs(ix.data);
    if (!args) {
      refuse("It has a Jupiter instruction other than the exact-in swap we accept.");
      return;
    }
    if (args.kind !== "shared_accounts_route_v2") refuse("Its swap is not Jupiter's shared-accounts route, the only kind we accept.");
    const L = args.layout;
    if (ix.accounts.length <= L.program) {
      refuse("Its Jupiter instruction is missing accounts.");
      return;
    }
    const at = (i: number): string => ix.accounts[i].address;
    if (at(L.authority) !== owner) refuse("Its swap is authorised by someone other than you.");
    if (at(L.destination) !== swap.usdcAccount) refuse("Its swap would send the USDC to an account that isn't your USDC account.");
    if (L.destinationOverride !== undefined && ![JUPITER_PROGRAM, swap.usdcAccount].includes(at(L.destinationOverride))) {
      refuse("Its swap would send the USDC to an account that isn't your USDC account.");
    }
    if (at(L.destinationMint) !== USDC_MINT) refuse("Its swap buys something other than USDC.");
    if (at(L.sourceMint) !== action.mint) refuse("Its swap sells a different token than the card names.");
    if (!swap.ownerTokenAccounts.includes(at(L.source))) refuse("Its swap takes tokens from an account that isn't yours.");
    if (![TOKEN, TOKEN_2022].includes(at(L.sourceTokenProgram)) || ![TOKEN, TOKEN_2022].includes(at(L.destinationTokenProgram))) {
      refuse("Its swap names a token program we don't know.");
    }
    if (at(L.program) !== JUPITER_PROGRAM) refuse("Its Jupiter instruction names another program as Jupiter.");
    // Your other token accounts have no place in the route, nor does the System program (without it no step can move
    // your SOL), nor does your wallet beyond authorising the swap: the shared route runs its steps on Jupiter's own
    // accounts, so a step your wallet signs for (as in route_v2) is refused.
    const allowedYours = new Set([at(L.source), at(L.destination)]);
    ix.accounts.forEach((a, i) => {
      if (a.address === owner && i !== L.authority) refuse("Its swap route uses your wallet beyond authorising the swap.");
      if (a.address === SYSTEM) refuse("Its swap route names the System program, which could move your SOL.");
      if (swap.ownerTokenAccounts.includes(a.address) && !allowedYours.has(a.address)) refuse(`Its swap route touches another of your token accounts (${shortAddress(a.address)}).`);
    });
    if (args.inAmount !== BigInt(action.amountRaw)) refuse("Its swap sells a different amount than the card lists.");
    const cap = Math.min(swap.slippageCapBps, action.maxSlippageBps);
    if (args.slippageBps > cap) refuse(`Its swap allows ${args.slippageBps / 100}% slippage, above our ${cap / 100}% cap.`);
    if (args.positiveSlippageBps !== 0) refuse("Its swap keeps part of any better price than quoted; our cards take none of it.");
    if (args.platformFeeBps !== 0) refuse("Its swap pays a platform fee; our cards take no fees.");
    const gap = priceGap((Number(args.inAmount) / 10 ** action.decimals) * swap.uiScale, Number(args.quotedOutAmount) / 10 ** USDC_DECIMALS, swap.priceUsd);
    if (gap === null || gap > MAX_PRICE_GAP) refuse("Its swap's quoted price is more than 10% away from CoinGecko's price.");
  };

  const closed = new Set<string>();
  const burned = new Set<string>();
  let cuLimit: number | null = null;
  let cuPrice: bigint | null = null;
  let actionCount = 0;
  let guards = 0;
  const maxGuards = guardLimit(action.type === "close_accounts" || action.type === "revoke" ? action.accounts.length : 2);
  let memos = 0;
  const PROGRAM_ACCOUNTS = [SYSTEM, TOKEN, TOKEN_2022, ASSOCIATED_TOKEN];

  for (const ix of ixs) {
    const program: string = ix.programAddress;
    if (!(isSwap ? SWAP_PROGRAMS : ALLOWED_PROGRAMS).includes(program)) {
      if (program === SYSTEM) refuse("It calls the System program, which can send your SOL away; our cards never do.");
      else if (isSwap && (program === TOKEN || program === TOKEN_2022)) refuse("It has a token instruction outside the swap; on an exit card your tokens move only inside Jupiter's swap.");
      else refuse(`It calls a program we don't allow (${shortAddress(program)}).`);
      continue;
    }
    if (WALLET_GUARD_PROGRAMS.includes(program)) {
      // A wallet's guard may only assert. Writing or closing its memory pays out of your SOL, and an assertion has no
      // reason to name the System or token programs.
      if (++guards === maxGuards + 1) refuse(`It has more than ${maxGuards} wallet guard instructions.`);
      if (ix.data.length === 0 || GUARD_WRITE_DISCRIMINATORS.includes(ix.data[0])) refuse("It has a wallet guard instruction that writes or closes accounts instead of only checking them.");
      if (ix.accounts.some((a) => PROGRAM_ACCOUNTS.includes(a.address))) refuse("It has a wallet guard instruction that names the System or a token program.");
      continue;
    }
    if (program === MEMO) {
      if (++memos === MAX_MEMO_INSTRUCTIONS + 1) refuse("It carries more than one memo; ours carries only the receipt.");
      continue;
    }
    if (program === ASSOCIATED_TOKEN) {
      if (!isSwap) {
        refuse("It creates a token account; reclaim and revoke cards never do.");
        continue;
      }
      // Only the idempotent creation of your own USDC account, paid by you.
      try {
        if (token.identifyAssociatedTokenInstruction(ix) !== token.AssociatedTokenInstruction.CreateAssociatedTokenIdempotent) {
          refuse("It uses an associated token instruction other than creating your USDC account.");
          continue;
        }
        const p = token.parseCreateAssociatedTokenIdempotentInstruction(ix);
        if (++ataCreates > 1) refuse("It creates more than one token account.");
        if (p.accounts.payer.address !== owner || p.accounts.owner.address !== owner) refuse("It creates a token account for someone other than you.");
        if (p.accounts.mint.address !== USDC_MINT || p.accounts.ata.address !== swap!.usdcAccount || p.accounts.tokenProgram.address !== TOKEN) {
          refuse("It creates a token account other than your USDC account.");
        }
      } catch {
        refuse("It has an associated token instruction we could not read.");
      }
      continue;
    }
    if (program === JUPITER_PROGRAM) {
      actionCount++;
      if (++jupiterCount > 1) refuse("It has more than one Jupiter instruction.");
      checkRoute(ix);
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

/**
 * Reads what `checkTransaction` needs to check a swap: the contents of every lookup table the transaction uses, read
 * from Solana (never Jupiter's word for them), the owner's USDC account, the owner's token accounts from the snapshot,
 * and today's price. Lookup tables only grow; entries already written never change, so what is read here is what runs.
 */
export async function swapContext(
  rpc: Parameters<typeof fetchAddressesForLookupTables>[1],
  wireBase64: string,
  owner: string,
  action: Extract<CandidateAction, { type: "swap_to_usdc" }>,
  snapshot: WalletSnapshot,
): Promise<SwapContext> {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wireBase64));
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  const tables = msg.version === 0 ? (msg.addressTableLookups ?? []).map((l) => l.lookupTableAddress) : [];
  const lookupTables = tables.length ? await fetchAddressesForLookupTables(tables, rpc) : {};
  return swapContextFrom(lookupTables, owner, action, snapshot);
}

/** The same context from lookup table contents the caller has just read from Solana. */
export async function swapContextFrom(
  lookupTables: Record<string, readonly string[]>,
  owner: string,
  action: Extract<CandidateAction, { type: "swap_to_usdc" }>,
  snapshot: WalletSnapshot,
): Promise<SwapContext> {
  const [usdcAccount] = await token.findAssociatedTokenPda({ owner: address(owner), mint: address(USDC_MINT), tokenProgram: token.TOKEN_PROGRAM_ADDRESS });
  const holding = snapshot.accounts.filter((a) => a.mint === action.mint).sort((x, y) => (toBigInt(y.amountRaw) > toBigInt(x.amountRaw) ? 1 : -1))[0];
  return {
    lookupTables,
    usdcAccount,
    ownerTokenAccounts: snapshot.accounts.filter((a) => a.owner === owner).map((a) => a.account),
    priceUsd: snapshot.markets[action.mint]?.priceUsd ?? Number.NaN,
    uiScale: holding ? uiScale(holding) : 1,
    slippageCapBps: swapSlippageCapBps(action.mint, snapshot),
  };
}
