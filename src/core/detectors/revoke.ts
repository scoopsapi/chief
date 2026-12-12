// Card B, Revoke a forgotten approval. A token account with a delegate lets that address move up to the delegated
// amount without asking again. CoinGecko prices what the delegate could move now; unpriced exposure says so.
// Accounts the reclaim card closes (empty, dust, wrapped SOL) are left to that card: closing removes the approval too.
import { judgeForReclaim, symbolOf, tokenLabel, uiScale } from "../policy";
import { packAccounts } from "../tx";
import type { AccountRef, Candidate, Detector, GuardrailBlock } from "../types";
import type { TokenAccount } from "../helius";
import { FactList, formatUi, formatUsd, ids, shortAddress, stableHash, toBigInt, uiAmount, whose } from "./format";

/** At most this many accounts get a fact of their own; the totals cover the rest. */
const MAX_ACCOUNT_FACTS = 5;
/** Exposure at or above this many dollars makes the card high severity. */
const HIGH_EXPOSURE_USD = 100;

type Item = { a: TokenAccount; movable: bigint; usd: number | null };

export const revoke: Detector = (snapshot, t, viewer) => {
  const w = whose(viewer);
  const blocks: GuardrailBlock[] = [];
  const items: Item[] = [];
  for (const a of snapshot.accounts) {
    if (!a.delegate) continue;
    if (a.owner !== snapshot.wallet) continue;
    if (a.state === "frozen") {
      blocks.push({ kind: "revoke", mint: a.mint, symbol: symbolOf(snapshot, a.mint), rule: "frozen_account", detail: `Left alone: ${w.your} ${tokenLabel(snapshot, a.mint)} account has an approval, but it is frozen by the token's issuer, so the approval can't be revoked.` });
      continue;
    }
    const closing = judgeForReclaim(a, snapshot, t).use;
    if (closing === "empty" || closing === "burn" || closing === "unwrap") continue; // the reclaim card closes it
    const balance = toBigInt(a.amountRaw);
    const delegated = toBigInt(a.delegatedAmountRaw);
    const movable = delegated < balance ? delegated : balance;
    const price = snapshot.markets[a.mint]?.priceUsd ?? null;
    items.push({ a, movable, usd: price === null || !Number.isFinite(price) ? null : uiAmount(movable, a.decimals) * uiScale(a) * price });
  }
  if (items.length === 0) return { candidates: [], blocks };

  // Address order keeps the batch and the id stable across runs while the approvals stay the same.
  items.sort((x, y) => (x.a.account < y.a.account ? -1 : x.a.account > y.a.account ? 1 : 0));
  const refs: AccountRef[] = items.map((i) => ({
    account: i.a.account,
    mint: i.a.mint,
    program: i.a.program,
    amountRaw: "0", // nothing is burned; a revoke only removes the approval
    decimals: i.a.decimals,
    lamports: i.a.lamports,
    symbol: symbolOf(snapshot, i.a.mint),
  }));
  const { taken } = packAccounts("revoke", refs, snapshot.wallet);
  const inTx = items.slice(0, taken.length);
  const remainder = items.length - inTx.length;

  const f = new FactList(snapshot.asOf);
  f.add({ label: "token accounts with an approval to revoke", value: inTx.length, unit: "count", display: String(inTx.length), callIds: ids(snapshot.callIds.accounts) });
  const priced = inTx.filter((i) => i.usd !== null);
  const unpriced = inTx.filter((i) => i.usd === null && i.movable > 0n);
  const totalUsd = priced.reduce((s, i) => s + (i.usd ?? 0), 0);
  if (priced.length) {
    f.add({
      label: "what the delegates could move now, at CoinGecko prices",
      value: totalUsd,
      unit: "usd",
      display: formatUsd(totalUsd),
      callIds: ids(snapshot.callIds.accounts, priced.map((i) => snapshot.callIds.markets[i.a.mint])),
    });
  }
  // The largest exposures first, priced ones before unpriced.
  const ranked = [...inTx].sort((x, y) => (y.usd ?? -1) - (x.usd ?? -1));
  for (const i of ranked.slice(0, MAX_ACCOUNT_FACTS)) {
    const sym = tokenLabel(snapshot, i.a.mint);
    const ui = uiAmount(i.movable, i.a.decimals) * uiScale(i.a);
    const amount = `${formatUi(ui, i.a.decimals)} ${sym}`;
    if (i.usd !== null) {
      f.add({
        label: `a delegate (${shortAddress(i.a.delegate!)}) can move this much of ${w.your} ${sym}`,
        value: i.usd,
        unit: "usd",
        display: `${formatUsd(i.usd)} of ${sym}`,
        callIds: ids(snapshot.callIds.accounts, snapshot.callIds.markets[i.a.mint]),
      });
    } else {
      f.add({
        label: `a delegate (${shortAddress(i.a.delegate!)}) can move this much of ${w.your} ${sym}; CoinGecko has no price for it`,
        value: ui,
        unit: "tokens",
        display: `${amount} (no price)`,
        callIds: ids(snapshot.callIds.accounts, snapshot.callIds.markets[i.a.mint]),
      });
    }
  }
  if (remainder > 0) {
    f.add({ label: "more approvals to revoke in a later run (one transaction can't hold them all)", value: remainder, unit: "count", display: String(remainder), callIds: ids(snapshot.callIds.accounts), ours: true });
  }

  const mints = [...new Set(inTx.map((i) => i.a.mint))];
  const candidate: Candidate = {
    id: `revoke:${stableHash(inTx.map((i) => `${i.a.account}:${i.a.delegate}`))}`,
    kind: "revoke",
    subject: mints.length === 1 ? { mint: mints[0], symbol: symbolOf(snapshot, mints[0]) } : {},
    severity: totalUsd >= HIGH_EXPOSURE_USD ? "high" : totalUsd >= 1 || unpriced.length > 0 ? "medium" : "low",
    exposureUsd: totalUsd,
    facts: f.facts,
    action: { type: "revoke", accounts: taken },
    reasonCodes: ["delegate_set", ...(unpriced.length ? ["delegate_unpriced"] : [])],
    ...(remainder > 0 ? { remainder } : {}),
  };
  return { candidates: [candidate], blocks };
};
