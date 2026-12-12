// The look stage: gather everything the detectors need about one wallet, from Solana (via Helius) and CoinGecko.
// Every part soft-fails on its own: a missing piece is recorded and the run goes on with what it has.
import type { CallLog } from "./calls";
import { CallError } from "./calls";
import type { CoinGecko, PnlEntry, PoolStats, TokenInfo, TokenMarket } from "./cg";
import type { Helius } from "./helius";
import type { WalletSnapshot } from "./types";
import { QUOTE_MINTS, STABLE_MINTS } from "./behavior";

const SMALL_HOLDING_USD = 5; // fetch pool stats for holdings under this, so dust can be judged on evidence
const MAX_POOL_CALLS = 4;
const WSOL_MINT = "So11111111111111111111111111111111111111112";

export type LookResult = { snapshot: WalletSnapshot; problems: string[] };

/** Held tokens (any amount) with no profit and loss entry, other than SOL and the stablecoins (no buy price is wanted). */
export function heldWithoutPnl(s: Pick<WalletSnapshot, "accounts" | "pnl">): string[] {
  const held = new Set(s.accounts.filter((a) => a.amountRaw > 0n && !a.isNative).map((a) => a.mint));
  return [...held].filter((m) => m !== WSOL_MINT && !QUOTE_MINTS.has(m) && !STABLE_MINTS.has(m) && !s.pnl[m]);
}

/**
 * The first page's entries, plus the second page's tokens the first did not have. One entry per token, never two: a
 * token on both pages keeps the first page's (the same token's same figures, whichever order they came in), so no
 * total counts it twice. `byMint` names the call behind each entry.
 */
export function mergePnl(first: Record<string, PnlEntry>, firstCall: string, more: readonly PnlEntry[], moreCall: string): { pnl: Record<string, PnlEntry>; byMint: Record<string, string> } {
  const pnl: Record<string, PnlEntry> = { ...first };
  const byMint: Record<string, string> = Object.fromEntries(Object.keys(first).map((m) => [m, firstCall]));
  for (const t of more) {
    if (pnl[t.mint]) continue;
    pnl[t.mint] = t;
    byMint[t.mint] = moreCall;
  }
  return { pnl, byMint };
}

const errText = (e: unknown) => (e instanceof CallError ? `${e.record.label}: ${e.record.status}` : (e as Error).message);

export async function look(
  wallet: string,
  deps: { helius: Helius; cg: CoinGecko; log: CallLog },
  opts: { infoForMints?: (accounts: WalletSnapshot["accounts"], markets: Record<string, TokenMarket>) => string[]; maxInfo?: number } = {},
): Promise<LookResult> {
  const problems: string[] = [];
  const snapshot: WalletSnapshot = {
    wallet,
    asOf: new Date().toISOString(),
    solLamports: 0,
    solUsd: null,
    accounts: [],
    markets: {},
    pnl: {},
    info: {},
    pools: {},
    callIds: { accounts: [], sol: null, solUsd: null, markets: {}, pnl: null, info: {}, pools: {} },
    unpriced: [],
  };

  // 1. Solana itself: every token account (Helius cannot be skipped: without it there is nothing to look at).
  const [accounts, sol, solUsd, pnl] = await Promise.allSettled([
    deps.helius.tokenAccounts(wallet),
    deps.helius.solBalance(wallet),
    deps.cg.solPriceUsd(),
    deps.cg.walletPnl(wallet),
  ]);
  if (accounts.status === "fulfilled") {
    snapshot.accounts = accounts.value.accounts;
    snapshot.callIds.accounts = accounts.value.calls.map((c) => c.id);
  } else {
    problems.push(`token accounts: ${errText(accounts.reason)}`);
    throw new Error("could not read the wallet's token accounts from Solana");
  }
  if (sol.status === "fulfilled") {
    snapshot.solLamports = sol.value.lamports;
    snapshot.callIds.sol = sol.value.call.id;
  } else problems.push(`SOL balance: ${errText(sol.reason)}`);
  // SOL's 24-hour change comes only from this call (CoinGecko's main market data): when it fails or has none, the change
  // is unknown (null), never the onchain price call's figure for wrapped SOL (some pool's).
  snapshot.solChange24hPct = null;
  if (solUsd.status === "fulfilled") {
    snapshot.solUsd = solUsd.value.priceUsd;
    snapshot.solChange24hPct = solUsd.value.change24hPct;
    snapshot.callIds.solUsd = solUsd.value.call.id;
  } else problems.push(`SOL price: ${errText(solUsd.reason)}`);
  if (pnl.status === "fulfilled") {
    for (const t of pnl.value.tokens) snapshot.pnl[t.mint] = t as PnlEntry;
    snapshot.callIds.pnl = pnl.value.call.id;
    snapshot.pnlCoverage = { totalTokens: pnl.value.totalTokens, read: pnl.value.tokens.length, partial: pnl.value.partial };
    // 1b. A busy wallet's first page holds its best realized tokens, so tokens it still holds can fall off it: one more
    // page with the held tokens first (1 credit), only when the first was partial and left a held token out.
    const missing = pnl.value.partial && heldWithoutPnl(snapshot).length > 0;
    if (missing) {
      try {
        const more = await deps.cg.walletPnl(wallet, "unrealized_pnl_usd_desc");
        const merged = mergePnl(snapshot.pnl, pnl.value.call.id, more.tokens, more.call.id);
        snapshot.pnl = merged.pnl;
        snapshot.callIds.pnlHeld = more.call.id;
        snapshot.callIds.pnlByMint = merged.byMint;
        snapshot.pnlCoverage = { totalTokens: pnl.value.totalTokens ?? more.totalTokens, read: Object.keys(merged.pnl).length, partial: true };
      } catch (e) {
        problems.push(`profit and loss, held tokens first: ${errText(e)}`);
      }
    }
  } else problems.push(`profit and loss: ${errText(pnl.reason)}`);

  // 2. Market data for every token the wallet still holds an amount of.
  const held = [...new Set(snapshot.accounts.filter((a) => a.amountRaw > 0n).map((a) => a.mint))];
  // SOL itself, through the wrapped SOL mint, so a move in SOL can be looked into like any token's.
  const lookup = snapshot.solLamports > 0 && !held.includes(WSOL_MINT) ? [WSOL_MINT, ...held] : held;
  if (lookup.length) {
    const m = await deps.cg.tokensMulti(lookup);
    const byMintCall = new Map<string, string>();
    // tokensMulti batches in order; map each returned token to the call of its batch.
    let i = 0;
    for (const call of m.calls) {
      const batch = lookup.slice(i, i + 30);
      for (const mint of batch) byMintCall.set(mint, call.id);
      i += 30;
    }
    for (const t of m.tokens) {
      snapshot.markets[t.mint] = t;
      snapshot.callIds.markets[t.mint] = byMintCall.get(t.mint) ?? m.calls[0]?.id ?? "";
    }
    // "Unpriced" means CoinGecko answered for that batch and had no market for the mint. Mints left out by the call
    // cap or by a failed batch are NOT unpriced: nobody looked, so no rule may treat them as worthless.
    const notLooked = new Set(m.leftOut);
    snapshot.unpriced = held.filter((mint) => !snapshot.markets[mint] && !notLooked.has(mint));
    if (m.leftOut.length) problems.push(`${m.leftOut.length} tokens not looked up (call limit or errors)`);
  }

  // 2b. Price and 24-hour change for the priced holdings, largest first, in one batched call (two at most). Wrapped SOL
  // is asked too, for a price only when the SOL price call above failed; its change here is never used (see 1).
  const byValue = held
    .filter((mint) => snapshot.markets[mint]?.priceUsd != null)
    .map((mint) => {
      const amount = snapshot.accounts.filter((a) => a.mint === mint).reduce((n, a) => n + Math.max(a.uiAmount, Number(a.amountRaw) / 10 ** a.decimals), 0);
      return { mint, usd: amount * (snapshot.markets[mint]!.priceUsd as number) };
    })
    .sort((x, y) => y.usd - x.usd)
    .map((x) => x.mint);
  try {
    const p = await deps.cg.tokenPrices([WSOL_MINT, ...byValue.filter((m) => m !== WSOL_MINT)].slice(0, 200));
    snapshot.prices = p.prices;
    snapshot.priceCallIds = p.calls.filter((c) => c.status === 200).map((c) => c.id);
  } catch (e) {
    problems.push(`24-hour prices: ${errText(e)}`);
  }

  // 3. Safety details and pool stats only where a detector needs them (the caller decides which tokens).
  const infoMints = (opts.infoForMints?.(snapshot.accounts, snapshot.markets) ?? []).slice(0, opts.maxInfo ?? 6);
  const infoResults = await Promise.allSettled(infoMints.map((mint) => deps.cg.tokenInfo(mint)));
  infoResults.forEach((r, idx) => {
    if (r.status === "fulfilled") {
      snapshot.info[infoMints[idx]] = r.value.info as TokenInfo;
      (snapshot.categories ??= {})[infoMints[idx]] = r.value.info.categories ?? [];
      snapshot.callIds.info[infoMints[idx]] = r.value.call.id;
    } else problems.push(`token info: ${errText(r.reason)}`);
  });
  // Pool stats for the tokens a detector may act on: those it asked info for, and every small holding, because a
  // dust burn needs evidence that the token's top pool is shallow (no evidence, no burn).
  const small = snapshot.accounts
    .filter((a) => a.amountRaw > 0n)
    .filter((a) => {
      const price = snapshot.markets[a.mint]?.priceUsd;
      return price != null && Math.max(a.uiAmount, Number(a.amountRaw) / 10 ** a.decimals) * price < SMALL_HOLDING_USD;
    })
    .map((a) => a.mint);
  const pools = [...new Set([...infoMints, ...small].map((mint) => snapshot.markets[mint]?.topPool).filter((p): p is string => Boolean(p)))].slice(0, 30 * MAX_POOL_CALLS);
  const batches: string[][] = [];
  for (let i = 0; i < pools.length; i += 30) batches.push(pools.slice(i, i + 30));
  const poolResults = await Promise.allSettled(batches.map((b) => deps.cg.poolsMulti(b)));
  poolResults.forEach((r) => {
    if (r.status === "fulfilled") {
      for (const s of r.value.pools) {
        snapshot.pools[s.pool] = s as PoolStats;
        snapshot.callIds.pools[s.pool] = r.value.call.id;
      }
    } else problems.push(`pool stats: ${errText(r.reason)}`);
  });

  snapshot.asOf = new Date().toISOString();
  return { snapshot, problems };
}
