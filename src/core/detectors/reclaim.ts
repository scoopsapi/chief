// Card A, Reclaim SOL. Every token account holds about 0.002 SOL of rent, returned in full when it is closed. Empty
// accounts are closed; dust (our rule: under $1, or unpriced with no pool of $10k or more) is burned and then closed;
// wrapped SOL is unwrapped by closing it. One candidate holds what fits in one transaction; the rest waits for the
// next run. When they don't all fit, the card leads with the total SOL in every account that can be closed, then says
// which batch this transaction closes and what that batch returns.
import { clampThresholds, heldUi, judgeForReclaim, symbolOf, tokenLabel } from "../policy";
import { packAccounts } from "../tx";
import type { AccountRef, Candidate, Detector, GuardrailBlock } from "../types";
import type { TokenAccount } from "../helius";
import { FactList, formatSol, formatUi, formatUsd, formatUsdRule, ids, LAMPORTS_PER_SOL, stableHash, toBigInt, whose } from "./format";

type Item = { a: TokenAccount; use: "unwrap" | "empty" | "burn"; valueUsd: number | null };
const ORDER = { unwrap: 0, empty: 1, burn: 2 } as const;
/** Our rule for the guardrail log: a holding kept for being worth too much to burn is only logged when it sits near the
 * dust line. A $400k position was never going to be burned, and listing every one would bury the useful lines. */
export const KEPT_LOG_MAX_USD = 25;

export const reclaim: Detector = (snapshot, thresholds, viewer) => {
  const t = clampThresholds(thresholds); // memory may only make the burn rules stricter
  const blocks: GuardrailBlock[] = [];
  const items: Item[] = [];
  for (const a of snapshot.accounts) {
    const v = judgeForReclaim(a, snapshot, t);
    if (v.use === "none") continue;
    if (v.use === "skip") {
      if (v.rule === "burn_value_over_1usd" && (v.valueUsd ?? 0) >= Math.max(KEPT_LOG_MAX_USD, t.dustUsd)) continue;
      blocks.push({ kind: "reclaim", mint: a.mint, symbol: symbolOf(snapshot, a.mint), rule: v.rule, detail: v.detail });
      continue;
    }
    items.push({ a, use: v.use, valueUsd: v.use === "burn" ? v.valueUsd : null });
  }
  if (items.length === 0) return { candidates: [], blocks };

  // Most SOL for the least risk first: unwrap, then empty closes, then burns. Address order inside each group keeps
  // the batch, and so the candidate id, the same across runs while the accounts stay the same.
  items.sort((x, y) => ORDER[x.use] - ORDER[y.use] || (x.a.account < y.a.account ? -1 : x.a.account > y.a.account ? 1 : 0));
  const refOf = (i: Item): AccountRef => ({
    account: i.a.account,
    mint: i.a.mint,
    program: i.a.program,
    amountRaw: i.use === "burn" ? toBigInt(i.a.amountRaw).toString() : "0",
    decimals: i.a.decimals,
    lamports: i.a.lamports,
    symbol: symbolOf(snapshot, i.a.mint),
  });
  const { taken } = packAccounts("close_accounts", items.map(refOf), snapshot.wallet);
  const inTx = items.slice(0, taken.length);
  const remainder = items.length - inTx.length;

  const lamports = inTx.reduce((s, i) => s + i.a.lamports, 0);
  if (lamports / LAMPORTS_PER_SOL < t.reclaimMinSol) return { candidates: [], blocks };

  const empties = inTx.filter((i) => i.use === "empty");
  const burns = inTx.filter((i) => i.use === "burn");
  const unwraps = inTx.filter((i) => i.use === "unwrap");
  const pricedBurns = burns.filter((i) => i.valueUsd !== null);
  const unpricedBurns = burns.filter((i) => i.valueUsd === null);
  const marketCalls = (list: Item[]) => ids(list.map((i) => snapshot.callIds.markets[i.a.mint]));
  const poolCalls = (list: Item[]) =>
    ids(list.map((i) => {
      const pool = snapshot.markets[i.a.mint]?.topPool;
      return pool ? snapshot.callIds.pools[pool] : undefined;
    }));

  const w = whose(viewer);
  const f = new FactList(snapshot.asOf);
  if (remainder > 0) {
    // The total first, as the total: every account that can be closed, not only this transaction's batch.
    const total = items.reduce((s, i) => s + i.a.lamports, 0);
    f.add({
      label: `SOL sitting in all ${items.length} of ${w.your} token accounts that can be closed, in total`,
      value: total / LAMPORTS_PER_SOL,
      unit: "sol",
      display: formatSol(total),
      callIds: ids(snapshot.callIds.accounts),
    });
    if (snapshot.solUsd !== null) {
      const usd = (total / LAMPORTS_PER_SOL) * snapshot.solUsd;
      f.add({ label: "what that total is worth now", value: usd, unit: "usd", display: formatUsd(usd), callIds: ids(snapshot.callIds.accounts, snapshot.callIds.solUsd) });
    }
  }
  f.add({
    label:
      remainder > 0
        ? `SOL returned ${w.toYou} by this transaction, which closes the first ${inTx.length} of them`
        : `SOL returned ${w.toYou} by closing ${inTx.length} token account${inTx.length === 1 ? "" : "s"}`,
    value: lamports / LAMPORTS_PER_SOL,
    unit: "sol",
    display: formatSol(lamports),
    callIds: ids(snapshot.callIds.accounts),
  });
  if (snapshot.solUsd !== null) {
    const usd = (lamports / LAMPORTS_PER_SOL) * snapshot.solUsd;
    f.add({ label: remainder > 0 ? "what this transaction's SOL is worth now" : "what that SOL is worth now", value: usd, unit: "usd", display: formatUsd(usd), callIds: ids(snapshot.callIds.accounts, snapshot.callIds.solUsd) });
  }
  if (empties.length) {
    f.add({ label: "empty token accounts closed", value: empties.length, unit: "count", display: String(empties.length), callIds: ids(snapshot.callIds.accounts) });
  }
  if (unwraps.length) {
    const wrapped = unwraps.reduce((s, i) => s + toBigInt(i.a.amountRaw), 0n);
    f.add({ label: "wrapped SOL turned back into SOL", value: Number(wrapped) / LAMPORTS_PER_SOL, unit: "sol", display: formatSol(Number(wrapped)), callIds: ids(snapshot.callIds.accounts) });
  }
  if (burns.length) {
    f.add({ label: "dust tokens burned, then their accounts closed", value: burns.length, unit: "count", display: String(burns.length), callIds: ids(snapshot.callIds.accounts) });
  }
  if (pricedBurns.length) {
    const usd = pricedBurns.reduce((s, i) => s + (i.valueUsd ?? 0), 0);
    f.add({ label: "total value of the dust burned, at CoinGecko prices", value: usd, unit: "usd", display: formatUsd(usd), callIds: marketCalls(pricedBurns) });
  }
  if (burns.length === 1) {
    const b = burns[0];
    const shown = formatUi(heldUi(b.a), b.a.decimals);
    f.add({ label: `amount of ${tokenLabel(snapshot, b.a.mint)} burned`, value: heldUi(b.a), unit: "tokens", display: `${shown} ${tokenLabel(snapshot, b.a.mint)}`, callIds: ids(snapshot.callIds.accounts) });
  }
  if (pricedBurns.length) {
    f.add({ label: "our dust rule: we only burn holdings worth less than this", value: t.dustUsd, unit: "usd", display: formatUsdRule(t.dustUsd), callIds: [], ours: true });
  }
  if (unpricedBurns.length) {
    f.add({ label: "dust tokens with no CoinGecko price burned", value: unpricedBurns.length, unit: "count", display: String(unpricedBurns.length), callIds: ids(marketCalls(unpricedBurns), poolCalls(unpricedBurns), snapshot.callIds.accounts) });
    f.add({ label: "our pool rule: we never burn an unpriced token with a pool this deep", value: t.burnPoolLiquidityUsd, unit: "usd", display: formatUsdRule(t.burnPoolLiquidityUsd), callIds: [], ours: true });
  }
  if (remainder > 0) {
    f.add({ label: "more accounts to reclaim in a later run (one transaction can't hold them all)", value: remainder, unit: "count", display: String(remainder), callIds: ids(snapshot.callIds.accounts), ours: true });
  }

  const reasonCodes = [
    ...(empties.length ? ["empty_accounts"] : []),
    ...(pricedBurns.length ? ["dust_under_1usd"] : []),
    ...(unpricedBurns.length ? ["dust_unpriced_no_pool"] : []),
    ...(unwraps.length ? ["wrapped_sol"] : []),
  ];
  const mints = [...new Set(inTx.map((i) => i.a.mint))];
  const candidate: Candidate = {
    id: `reclaim:${stableHash(taken.map((r) => r.account))}`,
    kind: "reclaim",
    subject: mints.length === 1 ? { mint: mints[0], symbol: symbolOf(snapshot, mints[0]) } : {},
    severity: lamports / LAMPORTS_PER_SOL >= 0.05 ? "medium" : "low", // by what this transaction returns, as before
    facts: f.facts,
    action: { type: "close_accounts", accounts: taken },
    reasonCodes,
    ...(remainder > 0 ? { remainder } : {}),
  };
  return { candidates: [candidate], blocks };
};
