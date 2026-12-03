// The look stage: gather everything the detectors need about one wallet, from Solana (via Helius) and CoinGecko.
// Every part soft-fails on its own: a missing piece is recorded and the run goes on with what it has.
import type { CallLog } from "./calls";
import { CallError } from "./calls";
import type { CoinGecko, PnlEntry, PoolStats, TokenInfo, TokenMarket } from "./cg";
import type { Helius } from "./helius";
import type { WalletSnapshot } from "./types";

export type LookResult = { snapshot: WalletSnapshot; problems: string[] };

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
  if (solUsd.status === "fulfilled") {
    snapshot.solUsd = solUsd.value.priceUsd;
    snapshot.callIds.solUsd = solUsd.value.call.id;
  } else problems.push(`SOL price: ${errText(solUsd.reason)}`);
  if (pnl.status === "fulfilled") {
    for (const t of pnl.value.tokens) snapshot.pnl[t.mint] = t as PnlEntry;
    snapshot.callIds.pnl = pnl.value.call.id;
  } else problems.push(`profit and loss: ${errText(pnl.reason)}`);

  // 2. Market data for every token the wallet still holds an amount of.
  const held = [...new Set(snapshot.accounts.filter((a) => a.amountRaw > 0n).map((a) => a.mint))];
  if (held.length) {
    const m = await deps.cg.tokensMulti(held);
    const byMintCall = new Map<string, string>();
    // tokensMulti batches in order; map each returned token to the call of its batch.
    let i = 0;
    for (const call of m.calls) {
      const batch = held.slice(i, i + 30);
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

  // 3. Safety details and pool stats only where a detector needs them (the caller decides which tokens).
  const infoMints = (opts.infoForMints?.(snapshot.accounts, snapshot.markets) ?? []).slice(0, opts.maxInfo ?? 6);
  const infoResults = await Promise.allSettled(infoMints.map((mint) => deps.cg.tokenInfo(mint)));
  infoResults.forEach((r, idx) => {
    if (r.status === "fulfilled") {
      snapshot.info[infoMints[idx]] = r.value.info as TokenInfo;
      snapshot.callIds.info[infoMints[idx]] = r.value.call.id;
    } else problems.push(`token info: ${errText(r.reason)}`);
  });
  const pools = [...new Set(infoMints.map((mint) => snapshot.markets[mint]?.topPool).filter((p): p is string => Boolean(p)))];
  if (pools.length) {
    try {
      const p = await deps.cg.poolsMulti(pools);
      for (const s of p.pools) {
        snapshot.pools[s.pool] = s as PoolStats;
        snapshot.callIds.pools[s.pool] = p.call.id;
      }
    } catch (e) {
      problems.push(`pool stats: ${errText(e)}`);
    }
  }

  snapshot.asOf = new Date().toISOString();
  return { snapshot, problems };
}
