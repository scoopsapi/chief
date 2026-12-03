// Builds realistic wallet snapshots for detector and policy tests: token accounts in the exact jsonParsed shape
// Helius returns for getTokenAccountsByOwner (run through the real parser), and CoinGecko markets from the recorded
// tokens/multi and pools/multi answers of the Dec 2 live checks.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { getAddressDecoder } from "@solana/kit";
import { parsePoolsMulti, parseTokensMulti, type PoolStats, type TokenInfo, type TokenMarket } from "../../src/core/cg";
import { parseTokenAccounts, type TokenAccount } from "../../src/core/helius";
import type { WalletSnapshot } from "../../src/core/types";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8"));

/** A valid, deterministic address for a label. */
export const addr = (label: string): string => getAddressDecoder().decode(createHash("sha256").update(label).digest());

export const RENT = 2_039_280; // lamports of rent in a classic token account
export const RENT_2022 = 2_074_080; // a Token-2022 account with the immutable-owner extension

export const OWNER = addr("owner");
export const WSOL = "So11111111111111111111111111111111111111112";

// Recorded CoinGecko answers.
export const MARKETS_RECORDED: TokenMarket[] = parseTokensMulti(fixture("tokens-multi.json"));
export const POOLS_RECORDED: PoolStats[] = parsePoolsMulti(fixture("pools-multi.json"));
// The recorded WIF and JUP prices and pools, but as if not listed on CoinGecko: the warning-sign tests need tokens whose
// mint authority and holder concentration count (for established listed tokens they don't; see ESTABLISHED_* below).
const unlisted = (m: TokenMarket): TokenMarket => ({ ...m, coinId: null, marketCapUsd: null, fdvUsd: null });
export const WIF_LISTED = MARKETS_RECORDED.find((m) => m.symbol.includes("WIF"))!;
export const JUP_LISTED = MARKETS_RECORDED.find((m) => m.symbol === "JUP")!;
export const WIF = unlisted(WIF_LISTED); // about $0.13
export const JUP = unlisted(JUP_LISTED); // about $0.22
/** The recorded top-pool stats for a recorded market (a burn needs known liquidity). */
export const poolOf = (m: TokenMarket) => POOLS_RECORDED.find((p) => p.pool === m.topPool)!;

export type AccountSpec = {
  label: string; // makes the account's address
  address?: string; // a real address instead, when a test needs one
  mint: string;
  program?: "token" | "token-2022";
  amount?: bigint;
  decimals?: number;
  lamports?: number;
  state?: "initialized" | "frozen";
  owner?: string;
  delegate?: string;
  delegatedAmount?: bigint;
  closeAuthority?: string;
  native?: boolean;
  uiAmount?: number; // what the chain shows, when it differs from raw/10^decimals (scaled or interest-bearing mints)
  extensions?: { extension: string; state?: Record<string, unknown> }[];
};

/** One account as getTokenAccountsByOwner(jsonParsed) returns it. */
export function rpcAccount(s: AccountSpec) {
  const decimals = s.decimals ?? 6;
  const amount = s.amount ?? 0n;
  const info: Record<string, unknown> = {
    isNative: s.native ?? false,
    mint: s.mint,
    owner: s.owner ?? OWNER,
    state: s.state ?? "initialized",
    tokenAmount: {
      amount: amount.toString(),
      decimals,
      uiAmount: s.uiAmount ?? Number(amount) / 10 ** decimals,
      uiAmountString: String(s.uiAmount ?? Number(amount) / 10 ** decimals),
    },
  };
  if (s.native) info.rentExemptReserve = { amount: String(RENT), decimals: 9, uiAmount: RENT / 1e9, uiAmountString: String(RENT / 1e9) };
  if (s.delegate) {
    info.delegate = s.delegate;
    const d = s.delegatedAmount ?? amount;
    info.delegatedAmount = { amount: d.toString(), decimals, uiAmount: Number(d) / 10 ** decimals, uiAmountString: String(Number(d) / 10 ** decimals) };
  }
  if (s.closeAuthority) info.closeAuthority = s.closeAuthority;
  if (s.extensions) info.extensions = s.extensions;
  const program = s.program ?? "token";
  const base = program === "token-2022" ? RENT_2022 : RENT;
  return {
    pubkey: s.address ?? addr(s.label),
    account: {
      lamports: s.lamports ?? (s.native ? base + Number(amount) : base),
      data: { program: program === "token-2022" ? "spl-token-2022" : "spl-token", parsed: { type: "account", info } },
    },
  };
}

export function accounts(specs: AccountSpec[]): TokenAccount[] {
  const classic = parseTokenAccounts(specs.filter((s) => (s.program ?? "token") === "token").map(rpcAccount), "token");
  const t22 = parseTokenAccounts(specs.filter((s) => s.program === "token-2022").map(rpcAccount), "token-2022");
  return [...classic, ...t22];
}

/** A market entry for a made-up token. */
export function market(mint: string, symbol: string, priceUsd: number | null, reserveUsd: number | null, topPool: string | null = null): TokenMarket {
  return { mint, symbol, name: symbol, priceUsd, reserveUsd, volume24hUsd: null, marketCapUsd: null, fdvUsd: null, coinId: null, topPool };
}

export function snapshot(
  specs: AccountSpec[],
  opts: { markets?: TokenMarket[]; pools?: PoolStats[]; unpriced?: string[]; solUsd?: number | null; info?: TokenInfo[]; wallet?: string } = {},
): WalletSnapshot {
  const markets = opts.markets ?? [];
  const pools = opts.pools ?? [];
  return {
    wallet: opts.wallet ?? OWNER,
    asOf: "2026-12-03T06:00:00.000Z",
    solLamports: 1_500_000_000,
    solUsd: opts.solUsd === undefined ? 140 : opts.solUsd,
    accounts: accounts(specs),
    markets: Object.fromEntries(markets.map((m) => [m.mint, m])),
    pnl: {},
    info: Object.fromEntries((opts.info ?? []).map((i) => [i.mint, i])),
    pools: Object.fromEntries(pools.map((p) => [p.pool, p])),
    callIds: {
      accounts: ["hel-1", "hel-2"],
      sol: "hel-3",
      solUsd: "cg-1",
      markets: Object.fromEntries(markets.map((m) => [m.mint, "cg-2"])),
      pnl: null,
      info: Object.fromEntries((opts.info ?? []).map((i) => [i.mint, "cg-4"])),
      pools: Object.fromEntries(pools.map((p) => [p.pool, "cg-3"])),
    },
    unpriced: opts.unpriced ?? [],
  };
}

/** CoinGecko token info for a made-up or recorded token. */
export function info(mint: string, o: Partial<TokenInfo> = {}): TokenInfo {
  return { mint, gtScore: 70, mintAuthority: "no", freezeAuthority: "no", holderCount: 10_000, top10Pct: 20, developerAddress: null, coinId: null, ...o };
}
