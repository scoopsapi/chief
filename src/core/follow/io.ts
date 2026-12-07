// What the desk needs from the outside world, as one interface, so the same desk runs inside the Durable Object (real
// Solana, Jupiter and CoinGecko, every call counted against the daily Budget) and in Node tests (fakes).
import type { BuildParams, JupBuild } from "../jupiter";
import type { SendOutcome } from "../solana";
import type { MarketFacts, MintFacts } from "./rules";
import type { RuleReader } from "./ownerRules";

export type Simulated = { ok: boolean; unitsConsumed: number | null; why: string | null };
/** A signature's status on Solana: landed (ok or failed on chain), or not found yet. */
export type SigStatus = { found: false } | { found: true; ok: boolean };

export interface DeskIo {
  now(): number;
  /** Bumpwise's public site.json, read fresh. Throws when it can't be read. */
  fetchSite(): Promise<unknown>;
  /** Dollar prices for tokens (CoinGecko). `budgetOut` when the day's CoinGecko budget is used up (then no call). */
  prices(mints: string[]): Promise<{ prices: Record<string, number>; budgetOut: boolean; at?: Record<string, number> }>;
  /** CoinGecko's facts about one token, and its price. Null facts when CoinGecko has none. */
  marketFacts(mint: string): Promise<{ facts: MarketFacts | null; priceUsd: number | null; symbol: string | null; name?: string | null; budgetOut: boolean }>;
  /** The mint account from Solana: authorities, decimals, token program, Token-2022 features. */
  mintAccount(mint: string): Promise<MintFacts | null>;
  /** Jupiter's /swap/v2/build. Throws when there is no route. */
  jupiter(p: BuildParams): Promise<JupBuild>;
  simulate(wireBase64: string): Promise<Simulated>;
  /** Sends a signed transaction and watches for it (sendAndWatch). */
  send(wireBase64: string, signature: string): Promise<SendOutcome>;
  status(signature: string): Promise<SigStatus>;
  /** A recent blockhash (for a transaction the desk builds itself: a plan's gas sent back). */
  latestBlockhash?(): Promise<{ blockhash: string; lastValidBlockHeight: bigint }>;
  /** Whether a blockhash can still land a transaction; null when Solana didn't answer. */
  blockhashValid(blockhash: string): Promise<boolean | null>;
  /** Plans: takes `n` token checks from this network's daily share (when `network` is given), then the global daily cap
   * (all wallets): true, or which one is used up. */
  planChecks?(n: number, network?: string): Promise<true | "network" | "all">;
  /** Plans: a verdict on a token anyone checked recently (null: none kept). A token's verdict depends on the token
   * alone, so a kept one serves every wallet and costs nothing again. rememberCheck keeps a fresh one for `keep`: "day"
   * (to the end of the UTC day) or that many seconds (never past the end of the day). The desk keeps a pass from
   * complete reads for the day, a refusal from complete reads for minutes, and nothing from an incomplete read.
   * Absent: every check is fresh. */
  checkedToday?(mint: string): Promise<TokenVerdict | null>;
  rememberCheck?(mint: string, verdict: TokenVerdict, keep: "day" | number): Promise<void>;
  /** Whether the desks' daily Solana (Helius) allowance has room; absent: always. Sales never ask. */
  heliusRoom?(): Promise<boolean>;
  /** An address's SOL balance in lamports (plans: the trading key's gas); null when it couldn't be read. */
  solBalance?(address: string): Promise<bigint | null>;
  /** Reads an owner's rule written in words (Claude, within the per-wallet and global Claude caps). Absent: words can't be read. */
  readonly ruleReader?: RuleReader<unknown>;
  /** The Chief key's public address, and its signature on a transaction (base64 wire in, signed wire out). */
  readonly chiefKey: string;
  sign(wireBase64: string): Promise<{ wire: string; signature: string }>;
  /** How much USDC (raw) the setup's first transaction (`signature`) put into `vault`'s USDC account, read from that
   * transaction on Solana; null when it can't be read. For accounts set up before deposits were recorded. */
  setupDeposit?(signature: string, vault: string): Promise<bigint | null>;
}

/** A plan's token check, as it is kept for the day: passed or not, why not, and the token's names. */
export type TokenVerdict = { ok: boolean; why: string | null; symbol: string | null; name: string | null };
