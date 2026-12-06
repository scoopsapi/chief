// The desk's rules that need no network: sizing, the buy-side token rules, the price rule, the sell ladder, the
// strange-sell hold, crumbs, the backstops and the owner's settings. Pure functions, tested in Node.
//
// Adapted from the author's private follow build (bumpwise-follow, src/exec/rules.mjs and the co-signer's backstop
// values), copied here with the author's permission. Changes from the original: sizing is in dollars from
// FollowSettings and charges no fee (Chief takes none); the token facts come from Solana and CoinGecko instead of
// Jupiter's token search; the price rule is always enforced (a ticket is at most 5 minutes old).
import { getBase58Decoder } from "@solana/kit";
import { USDC_MINT } from "../jupiter";
import { FOLLOW_DEFAULTS, type FollowPlan, type FollowSettings } from "./contract";

export const WSOL_MINT = "So11111111111111111111111111111111111111112";

// ------------------------------------------------------------------------------------------------ sizing

/** One buy's size, in cents, or why it is skipped. Never rounded up to a minimum. */
export type BuySize = { skip: true; reason: string; wantCents: number; cents: number } | { skip: false; cents: number; usdcRaw: bigint; cutBy: string | null; wantCents: number };

/** What limits a buy besides the owner's settings: the account's own on-chain caps, set at setup. */
export type ChainCaps = { perSwapMaxUsd: number | null; usdcDailyCapUsd: number | null };

export const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
export const USDC_RAW_PER_CENT = 10_000n;

/** "14:05 UTC": a time in the next 24 hours, as a journal line says it (stored text, so never "in 3 h"). */
const utcClock = (ms: number) => `${new Date(ms).toISOString().slice(11, 16)} UTC`;

/**
 * The follow build's sizeBuy, in dollars: Breakout's paid amount times the owner's share (or the fixed amount per
 * trade), less what this account already put into the same trade; then cut to the most per trade, the room left under
 * the most held at once, the room left under the day's limit, and the account's on-chain per-swap and daily caps.
 * Below the minimum it is skipped, never rounded up. A limit with no room left at all says so plainly (which limit,
 * and that nothing more is bought until it frees up); "too small" is kept for a size above nothing but under the
 * minimum. When it frees up is said only for the owner's own most per day, from the desk's own 24-hour count of buys
 * (`room.dayBuys`, with `room.now`); never for the on-chain daily limit, whose own window the desk doesn't read.
 */
export function sizeBuy(
  s: FollowSettings,
  traderPaidUsd: number | null,
  room: { openCents: number; dayCents: number; heldCents: number; dayBuys?: { atMs: number; cents: number }[]; now?: number },
  caps: ChainCaps = { perSwapMaxUsd: null, usdcDailyCapUsd: null },
): BuySize {
  const cents = (x: number) => Math.floor(x * 100 + 1e-6);
  let want: number;
  if (s.sharePct === null) want = cents(s.perTradeUsd) - room.heldCents;
  else {
    if (traderPaidUsd === null || !(traderPaidUsd > 0)) return { skip: true, reason: "Breakout's paid amount is not known, so its share can't be worked out", wantCents: 0, cents: 0 };
    want = cents((s.sharePct / 100) * traderPaidUsd) - room.heldCents;
  }
  const min = cents(s.minUsd);
  // When the day's own count frees room for at least the minimum: the oldest buys leave the 24-hour window first.
  const dayFreesAt = (): number | null => {
    if (!room.dayBuys?.length || room.now === undefined) return null;
    const needed = room.dayCents - (cents(s.perDayUsd) - min);
    let freed = 0;
    for (const b of [...room.dayBuys].sort((x, y) => x.atMs - y.atMs)) {
      freed += b.cents;
      if (freed >= needed) return b.atMs + 24 * 3600_000;
    }
    return null;
  };
  // Each limit: its name in the owner's words, the room it leaves, and what to say when it leaves none.
  const limits: [string, number, () => string][] = [
    ["your most per trade", cents(s.perTradeUsd) - room.heldCents, () => `your most per trade (${usd(cents(s.perTradeUsd))}) is already in this trade: nothing more is bought for it`],
    ["your most held at once", cents(s.maxOpenUsd) - room.openCents, () => `your most held at once (${usd(cents(s.maxOpenUsd))}) is used up: nothing more is bought until some of what the account holds is sold`],
    [
      "your most per day",
      cents(s.perDayUsd) - room.dayCents,
      () => {
        const at = dayFreesAt();
        return `your most per day (${usd(cents(s.perDayUsd))}) is used up: nothing more is bought until it frees up${at !== null ? `, after ${utcClock(at)}` : ""}`;
      },
    ],
  ];
  if (caps.perSwapMaxUsd !== null) limits.push(["the account's per-swap limit on chain", cents(caps.perSwapMaxUsd), () => `the account's per-swap limit on chain is ${usd(Math.max(0, cents(caps.perSwapMaxUsd!)))}: nothing can be bought`]);
  if (caps.usdcDailyCapUsd !== null)
    limits.push([
      "the account's daily limit on chain",
      cents(caps.usdcDailyCapUsd) - room.dayCents,
      () => `the account's daily limit on chain (${usd(cents(caps.usdcDailyCapUsd!))}) is used up by its buys in the last 24 hours: nothing more is bought until it frees up`,
    ]);
  let c = want;
  let cutBy: string | null = null;
  let usedUp: (() => string) | null = null;
  for (const [name, cap, said] of limits) {
    if (cap < c) {
      c = Math.max(0, cap);
      cutBy = name;
      usedUp = said;
    }
  }
  // Nothing left and no limit cut it (the size asked for was already none): the limit that leaves nothing says why.
  if (c <= 0 && !usedUp) usedUp = limits.find(([, cap]) => cap <= 0)?.[2] ?? null;
  if (c < min) {
    const reason = c <= 0 && usedUp ? usedUp() : cutBy ? `too small: ${cutBy} leaves ${usd(c)}, under your minimum ${usd(min)}` : `too small: ${usd(Math.max(0, c))} is under your minimum ${usd(min)}`;
    return { skip: true, reason, wantCents: want, cents: Math.max(0, c) };
  }
  return { skip: false, cents: c, usdcRaw: BigInt(c) * USDC_RAW_PER_CENT, cutBy, wantCents: want };
}

// ------------------------------------------------------------------------------------------------ settings

/** The widest settings the desk accepts; anything outside is clamped. The account's on-chain caps bound them too. */
export const SETTINGS_LIMITS = { minUsd: 1, maxPerTradeUsd: 250, maxOpenUsd: 1_000, maxPerDayUsd: 1_000 } as const;

const finite = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const cents2 = (v: number) => Math.round(v * 100) / 100;

/** The owner's settings made safe: every number finite and inside SETTINGS_LIMITS and the account's caps. */
export function clampSettings(input: unknown, caps: ChainCaps = { perSwapMaxUsd: null, usdcDailyCapUsd: null }): FollowSettings {
  const s = (input ?? {}) as Partial<Record<keyof FollowSettings, unknown>>;
  const perSwap = caps.perSwapMaxUsd ?? SETTINGS_LIMITS.maxPerTradeUsd;
  const perTradeUsd = cents2(clamp(finite(s.perTradeUsd, FOLLOW_DEFAULTS.perTradeUsd), SETTINGS_LIMITS.minUsd, Math.min(SETTINGS_LIMITS.maxPerTradeUsd, perSwap)));
  const minUsd = cents2(clamp(finite(s.minUsd, FOLLOW_DEFAULTS.minUsd), SETTINGS_LIMITS.minUsd, perTradeUsd));
  const maxOpenUsd = cents2(clamp(finite(s.maxOpenUsd, FOLLOW_DEFAULTS.maxOpenUsd), perTradeUsd, SETTINGS_LIMITS.maxOpenUsd));
  const dayCap = Math.min(SETTINGS_LIMITS.maxPerDayUsd, caps.usdcDailyCapUsd ?? SETTINGS_LIMITS.maxPerDayUsd);
  const perDayUsd = cents2(clamp(finite(s.perDayUsd, FOLLOW_DEFAULTS.perDayUsd), Math.min(perTradeUsd, dayCap), dayCap));
  const share = s.sharePct === null || s.sharePct === undefined ? null : finite(s.sharePct, NaN);
  const sharePct = share === null || !Number.isFinite(share) || share <= 0 ? null : cents2(Math.min(100, share));
  return { perTradeUsd, sharePct, minUsd, maxOpenUsd, perDayUsd, paused: s.paused === true };
}

// ------------------------------------------------------------------------------------------------ token rules

/** A short named list that may keep issuer controls, each with a reason (the follow build's SEALED list). */
export const SEALED: Record<string, string> = {
  [USDC_MINT]: "USDC: the coin every swap is priced in; its issuer controls are known",
  [WSOL_MINT]: "SOL (wrapped): the chain's own coin",
};
/** Token-2022 features that let an issuer take, pause, tax or redirect transfers (spl-token-2022 ExtensionType numbers). */
export const BAD_EXTENSIONS: Record<number, string> = {
  1: "transfer fee",
  4: "confidential transfers",
  6: "default account state (accounts can start frozen)",
  9: "non-transferable",
  12: "permanent delegate (the issuer can take tokens)",
  14: "transfer hook (the issuer can redirect or block transfers)",
  26: "pausable",
};
/** Token-2022 features that change nothing about who can move the tokens. Any other unknown feature is refused. */
export const OK_EXTENSIONS: Record<number, string> = {
  3: "mint close authority",
  10: "interest-bearing display",
  18: "metadata pointer",
  19: "metadata",
  20: "group pointer",
  21: "group",
  22: "group member pointer",
  23: "group member",
  25: "scaled display amount",
};
/** Token-2022 features plans refuse (their amounts on screen drift from what is held). */
export const PLAN_REFUSED_EXTENSIONS: Record<number, string> = {
  10: "interest-bearing (the amount shown grows by itself, so sizes and values would be wrong)",
  25: "scaled display amount (the amount shown is scaled by the issuer, so sizes and values would be wrong)",
};
/** A thin token must clear all of these; a deep one (all of DEEP) skips them. */
export const THIN = { liquidityUsd: 50_000, ageHours: 24, holders: 1_000, top10Pct: 35 } as const;
export const DEEP = { liquidityUsd: 1_000_000, ageDays: 30, holders: 10_000 } as const;
const STOCK_CATEGORY = /stock|equit|rwa|xstock|ondo/i;

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

/** What Solana itself says about a mint. The authorities' addresses, a transfer fee's largest rate and a default
 * account state are read too (Breakout copies' token rules use them). */
export type MintFacts = {
  program: string;
  mintAuthority: boolean;
  freezeAuthority: boolean;
  decimals: number;
  extensions: number[];
  mintAuthorityKey?: string | null;
  freezeAuthorityKey?: string | null;
  /** Token-2022 transfer fee (extension 1): the larger of its older and newer rates, in basis points. */
  transferFeeBps?: number | null;
  /** Token-2022 default account state (extension 6): 2 means new accounts start frozen. */
  defaultAccountState?: number | null;
};

/** The follow build's mintFacts: reads a mint account's raw data (authorities, decimals, Token-2022 features). */
export function mintFacts(ownerProgram: string, data: Uint8Array): MintFacts | null {
  if (ownerProgram !== TOKEN_PROGRAM && ownerProgram !== TOKEN_2022_PROGRAM) return null;
  if (data.length < 82) return null;
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const key = (on: boolean, at: number) => (on ? getBase58Decoder().decode(data.slice(at, at + 32)) : null);
  const mintOn = v.getUint32(0, true) === 1;
  const freezeOn = v.getUint32(46, true) === 1;
  const facts: MintFacts = { program: ownerProgram, mintAuthority: mintOn, freezeAuthority: freezeOn, decimals: data[44], extensions: [], mintAuthorityKey: key(mintOn, 4), freezeAuthorityKey: key(freezeOn, 50), transferFeeBps: null, defaultAccountState: null };
  if (ownerProgram === TOKEN_2022_PROGRAM && data.length > 166 && data[165] === 1) {
    // Token-2022: account type 1 (mint) at byte 165, then type-length-value entries.
    let at = 166;
    while (at + 4 <= data.length) {
      const type = v.getUint16(at, true);
      const len = v.getUint16(at + 2, true);
      if (type === 0 && len === 0) break;
      facts.extensions.push(type);
      const body = at + 4;
      // TransferFeeConfig: two authorities (64), withheld amount (8), then the older and newer fees, each epoch (8),
      // maximum fee (8), basis points (2).
      if (type === 1 && len >= 108 && body + 108 <= data.length) facts.transferFeeBps = Math.max(v.getUint16(body + 88, true), v.getUint16(body + 106, true));
      if (type === 6 && len >= 1 && body < data.length) facts.defaultAccountState = data[body];
      at += 4 + len;
    }
  }
  return facts;
}

/** What CoinGecko says about a token (all optional: a missing fact refuses a thin token). */
export type MarketFacts = { liquidityUsd: number | null; poolCreatedAt: string | null; holders: number | null; top10Pct: number | null; categories: string[] };
export type TokenClass = "sealed" | "deep" | "thin";
export type TokenVerdict = { ok: boolean; cls: TokenClass; refusals: string[] };

/** The follow build's judgeToken, from the chain and CoinGecko. Plain-words refusals; ok only when there are none. */
export function judgeToken(mint: string, chain: MintFacts | null, market: MarketFacts | null, now = Date.now(), o: { plan?: boolean } = {}): TokenVerdict {
  if (SEALED[mint]) return { ok: true, cls: "sealed", refusals: [] };
  const refusals: string[] = [];
  // A plan sizes buys, values holdings and checks its rules on the token's amounts as held: a token whose shown amount
  // drifts from what is held (interest-bearing, scaled display) would make those wrong, so plans don't buy it.
  if (o.plan && chain) for (const e of chain.extensions) if (PLAN_REFUSED_EXTENSIONS[e]) refusals.push(`not for plans: Token-2022 ${PLAN_REFUSED_EXTENSIONS[e]}`);
  if (!chain) refusals.push("missing fact: the mint could not be read on Solana");
  if (!market) refusals.push("missing fact: CoinGecko has no details for this token");
  if (chain) {
    if (chain.mintAuthority) refusals.push("not clean: someone can still mint more");
    if (chain.freezeAuthority) refusals.push("not clean: someone can still freeze it");
    for (const e of chain.extensions) {
      if (BAD_EXTENSIONS[e]) refusals.push(`not clean: Token-2022 ${BAD_EXTENSIONS[e]}`);
      else if (!OK_EXTENSIONS[e]) refusals.push(`missing fact: unknown Token-2022 feature ${e}`);
    }
  }
  if (!market) return { ok: false, cls: "thin", refusals };
  const stock = market.categories.filter((c) => STOCK_CATEGORY.test(c));
  if (stock.length) refusals.push(`tokenized stock: CoinGecko lists it under ${stock.join(", ")}`);
  const ageH = market.poolCreatedAt && Number.isFinite(Date.parse(market.poolCreatedAt)) ? (now - Date.parse(market.poolCreatedAt)) / 3.6e6 : null;
  const deep = market.liquidityUsd !== null && market.liquidityUsd > DEEP.liquidityUsd && ageH !== null && ageH > DEEP.ageDays * 24 && market.holders !== null && market.holders > DEEP.holders;
  if (!deep) {
    if (market.liquidityUsd === null) refusals.push("missing fact: liquidity");
    else if (market.liquidityUsd < THIN.liquidityUsd) refusals.push(`thin: liquidity about $${Math.round(market.liquidityUsd / 1000)}K, under the $50K floor`);
    if (ageH === null) refusals.push("missing fact: age");
    else if (ageH < THIN.ageHours) refusals.push(`thin: ${Math.round(ageH)} hours old, under 24`);
    if (market.holders === null) refusals.push("missing fact: holders");
    else if (market.holders < THIN.holders) refusals.push(`thin: ${market.holders} holders, under 1,000`);
    if (market.top10Pct === null) refusals.push("missing fact: top ten holders");
    else if (market.top10Pct > THIN.top10Pct) refusals.push(`thin: top ten holders ${Math.round(market.top10Pct)}%, over 35%`);
  }
  return { ok: refusals.length === 0, cls: deep ? "deep" : "thin", refusals };
}

// ------------------------------------------------------------------------------------------------ Breakout copies

// Issuers whose authorities a Breakout copy accepts. Mirrors Bumpwise's engine allowlist (addresses only); update when
// it changes. Breakout copies only: plans keep their own token rules.
const COINBASE = ["CTQE6PMesbH4szKR9Nk5moj9WWUr9MVGP734wYX9wy3p", "DSFAkPhfrSR95J9oq9Sh8rUetbj5vgFmwiSuHw6rAVnz"];
const WORMHOLE = ["BCD75RNBHrJJpW4dXVagL5mPjzRLnVZq4YirJdjEYMV7"];
const ZEC_NEAR_BRIDGE = ["FvULawNPGBbuwYus74ECaQoV1oH9Tk6XPN7VPN51NYds"];
const HYPE_BRIDGE = ["3X46pk5u5gLfppNRyPF5PcKyuHYrA2pHnyJK5HRLPzfi"];

/** Wrapped and bridged majors: the mint and freeze authority may be set, as long as every one set is one of the
 * issuer's keys; any other key refuses. Keyed by mint. */
export const BRIDGED_ISSUERS: Readonly<Record<string, { token: string; issuer: string; keys: readonly string[] }>> = {
  cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij: { token: "cbBTC", issuer: "coinbase", keys: COINBASE },
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs": { token: "WETH (Wormhole)", issuer: "wormhole", keys: WORMHOLE },
  KgV1GvrHQmRBY8sHQQeUKwTm2r2h8t4C8qt12Cw1HVE: { token: "WAVAX (Wormhole)", issuer: "wormhole", keys: WORMHOLE },
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh": { token: "WBTC (Wormhole)", issuer: "wormhole", keys: WORMHOLE },
  J3NKxxXZcnNiMjKw9hYb2K4LUxgwB6t1FtPtQVsv3KFr: { token: "SPX (Wormhole)", issuer: "wormhole", keys: WORMHOLE },
  A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS: { token: "ZEC", issuer: "zec-near-bridge", keys: ZEC_NEAR_BRIDGE },
  "3ZLekZYq2qkZiSpnSvabjit34tUkjSwD1JFuW9as9wBG": { token: "wNEAR", issuer: "zec-near-bridge", keys: ZEC_NEAR_BRIDGE },
  "98sMhvDwXj1RQi5c5Mndm3vPe9cBqPrbLaufMXFNMh5g": { token: "HYPE", issuer: "hype-bridge", keys: HYPE_BRIDGE },
};

/** Program minters: the mint authority may be set only as exactly the issuer's key; a freeze authority still refuses.
 * Keyed by mint. */
export const PROGRAM_MINTERS: Readonly<Record<string, { token: string; issuer: string; key: string }>> = {
  oreoU2P8bN6jkk3jbaiVxYnG1dCXcYxwhwyK9jSybcp: { token: "ORE", issuer: "ore-minter", key: "BiN8KJqtGanTmHzgTyJA3ALwLaqygt5KzRydH7gX5rf4" },
  orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE: { token: "ORCA", issuer: "orca-minter", key: "GwH3Hiv5mACLX3ufTw1pFsrhSPon5tdw252DBs4Rx4PV" },
};
/** A Token-2022 transfer fee above this refuses a Breakout copy. */
export const BREAKOUT_MAX_TRANSFER_FEE_BPS = 100;
/** A Breakout copy's buy: at most this slippage, and a round trip at our size may lose at most this much. */
export const BREAKOUT_BUY_SLIPPAGE_BPS = 100;
export const BREAKOUT_DEPTH_LIMIT_PCT = 1;

/**
 * A Breakout copy's token rules. A published Breakout buy has already cleared Breakout's own range, so its pick is
 * trusted: no market tests here (liquidity, age, holders, top ten, category), and missing market facts never refuse.
 * What stays is what Solana says about the mint: mint and freeze authority off (a pinned issuer excepted), and none of
 * the Token-2022 features the engine refuses. The class only sets where a sale's slippage starts (as before).
 */
export function judgeBreakout(mint: string, chain: MintFacts | null, market: MarketFacts | null, now = Date.now()): TokenVerdict {
  if (SEALED[mint]) return { ok: true, cls: "sealed", refusals: [] };
  const refusals: string[] = [];
  if (!chain) refusals.push("the mint could not be read on Solana");
  else {
    // Each authority that is set must be off, or belong to the mint's listed issuer: a bridged major's keys (mint or
    // freeze), a program minter's key (mint only).
    const bridged = BRIDGED_ISSUERS[mint];
    const minter = PROGRAM_MINTERS[mint];
    const mintOk = !chain.mintAuthority || (!!bridged && bridged.keys.includes(chain.mintAuthorityKey ?? "")) || (!!minter && chain.mintAuthorityKey === minter.key);
    const freezeOk = !chain.freezeAuthority || (!!bridged && bridged.keys.includes(chain.freezeAuthorityKey ?? ""));
    if (!mintOk) refusals.push("someone can still mint more of it");
    if (!freezeOk) refusals.push("someone can still freeze it");
    const has = (e: number) => chain.extensions.includes(e);
    if (has(14)) refusals.push("Token-2022 transfer hook (the issuer can redirect or block transfers)");
    if (has(12)) refusals.push("Token-2022 permanent delegate (the issuer can take tokens)");
    if (has(26)) refusals.push("Token-2022 pausable (the issuer can stop transfers)");
    if (has(9)) refusals.push("Token-2022 non-transferable");
    if (has(6) && chain.defaultAccountState === 2) refusals.push("Token-2022 default account state: new accounts start frozen");
    if (has(1) && (chain.transferFeeBps ?? Number.POSITIVE_INFINITY) > BREAKOUT_MAX_TRANSFER_FEE_BPS) refusals.push(`Token-2022 transfer fee over ${BREAKOUT_MAX_TRANSFER_FEE_BPS / 100}%${chain.transferFeeBps != null ? ` (${chain.transferFeeBps / 100}%)` : ""}`);
  }
  // Where a sale's slippage starts: deep when CoinGecko says so, else thin (the cautious start). Never a refusal.
  const ageH = market?.poolCreatedAt && Number.isFinite(Date.parse(market.poolCreatedAt)) ? (now - Date.parse(market.poolCreatedAt)) / 3.6e6 : null;
  const deep = !!market && market.liquidityUsd !== null && market.liquidityUsd > DEEP.liquidityUsd && ageH !== null && ageH > DEEP.ageDays * 24 && market.holders !== null && market.holders > DEEP.holders;
  return { ok: refusals.length === 0, cls: deep ? "deep" : "thin", refusals };
}

// ------------------------------------------------------------------------------------------------ the price rule

export const PRICE_LIMIT_PCT = { deep: 1.5, thin: 3, sealed: 1.5 } as const;

/**
 * Our price at our size (USDC spent per whole token) must be at most 1.5% (thin 3%) above Breakout's fill, and above
 * Breakout's stop.
 */
export function priceCheck(o: { usdcRaw: bigint; outRaw: bigint; decimals: number; traderPrice: number | null; stop: number | null; cls: TokenClass; against?: string }) {
  const against = o.against ?? "Breakout's fill";
  const ours = Number(o.usdcRaw) / 1e6 / (Number(o.outRaw) / 10 ** o.decimals);
  const limitPct = PRICE_LIMIT_PCT[o.cls];
  const fails: string[] = [];
  if (o.traderPrice === null || !(o.traderPrice > 0)) fails.push(`${against} is not known`);
  const abovePct = o.traderPrice ? (ours / o.traderPrice - 1) * 100 : NaN;
  if (abovePct > limitPct) fails.push(`our price is ${abovePct.toFixed(2)}% above ${against} (limit ${limitPct}%)`);
  if (o.stop !== null && ours <= o.stop) fails.push(`our price ${ours.toPrecision(6)} is at or under Breakout's stop ${o.stop.toPrecision(6)}`);
  if (!Number.isFinite(ours) || !(ours > 0)) fails.push("Jupiter's route gives no usable price");
  return { ours, abovePct, limitPct, ok: fails.length === 0, fails };
}

/** A round trip at our size (buy, then sell the buy's minimum back) may lose at most this much (the depth test). */
export const DEPTH_LIMIT_PCT = (cls: TokenClass) => (cls === "thin" ? 4 : 3);

// ------------------------------------------------------------------------------------------------ slippage and sells

export const buySlippageBps = (cls: TokenClass) => (cls === "thin" ? 300 : 100);
export const sellStartBps = (cls: TokenClass) => (cls === "thin" ? 500 : 300);
/** The sell permission's on-chain slippage limit: a sell never asks for more. */
export const SELL_CEILING_BPS = 1000;
/** The network fee per sell try, in lamports: first try, then 200K, 1M, 3M (and stays at 3M). */
export const PRIORITY_LADDER = [0, 200_000, 1_000_000, 3_000_000] as const;
export type SellLadder = { step: number; priorityLamports: number; slippageBps: number; quotedOut: bigint | null };
export const firstSellTry = (cls: TokenClass): SellLadder => ({ step: 0, priorityLamports: PRIORITY_LADDER[0], slippageBps: sellStartBps(cls), quotedOut: null });

/** Next try: the network fee rises first; slippage widens to the ceiling only if the fresh quote moved more than 1% against us. */
export function nextSellTry(prev: SellLadder, freshOut: bigint | null): SellLadder {
  const step = Math.min(prev.step + 1, PRIORITY_LADDER.length - 1);
  const moved = prev.quotedOut && freshOut ? Number(prev.quotedOut - freshOut) / Number(prev.quotedOut) : 0;
  return { step, priorityLamports: PRIORITY_LADDER[step], slippageBps: moved > 0.01 ? SELL_CEILING_BPS : prev.slippageBps, quotedOut: freshOut };
}

/**
 * A sell at a strange price: a quote more than 30% under both our own buy price and the stored stop is held (not sent)
 * for at most two tries, with a note; then it is sold anyway. A sell is never refused.
 */
export const STRANGE_SELL_PCT = 30;
export const STRANGE_SELL_HOLDS = 2;
export function strangeSell(o: { quotedOutRaw: bigint; amountRaw: bigint; costUsd: number; heldRaw: bigint; stopUsd: number | null; decimals: number }) {
  const quote = Number(o.quotedOutRaw) / 1e6 / (Number(o.amountRaw) / 10 ** o.decimals); // dollars per whole token
  const ours = o.heldRaw > 0n ? o.costUsd / (Number(o.heldRaw) / 10 ** o.decimals) : null;
  const under = (ref: number | null) => (ref && ref > 0 ? (1 - quote / ref) * 100 : null);
  const underOurs = under(ours);
  const underStop = under(o.stopUsd);
  const strange = underOurs !== null && underOurs > STRANGE_SELL_PCT && (underStop === null || underStop > STRANGE_SELL_PCT);
  return { strange, underOursPct: underOurs, underStopPct: underStop };
}

/** What a sale leaves behind can be a few units: under 0.5% of a position is not a position, and is never sold. */
export const isCrumbs = (left: bigint, of: bigint) => left * 200n < of;

// ------------------------------------------------------------------------------------------------ timing

/** A buy ticket older than this is not bought; a second try only inside this from the first. */
export const BUY_MAX_AGE_MS = 5 * 60_000;
export const BUY_TRIES = 2;
/** A sell that has not landed after this gets an urgent journal note (and keeps trying). */
export const SELL_URGENT_MS = 5 * 60_000;
/** Sell tries per desk pass; the next pass (a minute later) carries on. */
export const SELL_TRIES_PER_PASS = 3;

// ------------------------------------------------------------------------------------------------ backstops

/** The co-signer's backstop values in the follow build (design section 3). All sell only. */
export const BACKSTOP = { stopGapPct: 2, stopChecks: 3, pastLimitMs: 60 * 60_000, silenceMs: 90 * 60_000 } as const;

/** Whether a live price is at least 2% under the stored stop (one check). */
export const underStop = (priceUsd: number, plan: FollowPlan | null) => !!plan?.stopUsd && plan.stopUsd > 0 && priceUsd <= plan.stopUsd * (1 - BACKSTOP.stopGapPct / 100);

/** 60 minutes past the stored time limit with no exit seen. */
export const pastTimeLimit = (nowMs: number, plan: FollowPlan | null) => {
  const at = plan?.exitBy ? Date.parse(plan.exitBy) : NaN;
  return Number.isFinite(at) && nowMs > at + BACKSTOP.pastLimitMs;
};
