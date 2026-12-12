// Card C, Exit a decaying position. A holding worth at least our position bar ($5 by default) that shows two or more
// warning signs: its main pool down more than 40% in 24 hours, a mint or freeze authority still live (except on a
// tokenized stock, ETF or commodity that CoinGecko's tokenized-asset directory lists: its issuer keeps them by design),
// a GeckoTerminal trust score under 30, or its top 10 holders owning more than 60%. The card sells the whole holding to USDC through
// Jupiter, within our slippage cap (1%, or 3% for pools under $50k). One candidate per token.
import { clampExitThresholds, exitSignals, heldUi, holdingValueUsd, swapSlippageCapBps, symbolOf, tokenLabel, unsellable } from "../policy";
import type { Candidate, Detector, GuardrailBlock } from "../types";
import type { TokenAccount } from "../helius";
import { FactList, formatUi, formatUsd, formatUsdRule, ids, toBigInt, whose } from "./format";
import { thinMarketMints } from "../portfolio";

/** Exposure at or above this many dollars, with two signs, makes the card high severity (three signs always do). */
const HIGH_VALUE_USD = 100;

export const exit: Detector = (snapshot, thresholds, viewer) => {
  const w = whose(viewer);
  const t = clampExitThresholds(thresholds);
  const blocks: GuardrailBlock[] = [];
  const candidates: Candidate[] = [];

  // The largest of your accounts for each token: the one Jupiter sells from (your associated token account).
  const byMint = new Map<string, TokenAccount>();
  for (const a of snapshot.accounts) {
    if (a.owner !== snapshot.wallet || toBigInt(a.amountRaw) === 0n) continue;
    const cur = byMint.get(a.mint);
    if (!cur || toBigInt(a.amountRaw) > toBigInt(cur.amountRaw)) byMint.set(a.mint, a);
  }

  // A holding priced by a market with almost no money in it is not counted (core/spam.ts): its "worth" is no reason
  // for a card.
  const thin = thinMarketMints(snapshot);
  for (const [mint, a] of [...byMint].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))) {
    if (thin.has(mint)) continue;
    const value = holdingValueUsd(a, snapshot);
    if (value === null || value < t.exitMinPositionUsd) continue; // not worth an exit card, or no price to value it
    const signals = exitSignals(mint, snapshot, t);
    if (signals.length < 2) continue;
    const label = tokenLabel(snapshot, mint);
    const why = unsellable(a, snapshot);
    if (why) {
      blocks.push({ kind: "exit", mint, symbol: symbolOf(snapshot, mint), rule: "unsellable", detail: `Left alone: ${label} shows ${signals.length} warning signs, but can't be sold here because ${why}.` });
      continue;
    }

    const f = new FactList(snapshot.asOf);
    const marketCall = snapshot.callIds.markets[mint];
    f.add({ label: `what ${w.your} ${label} is worth now, at CoinGecko's price`, value, unit: "usd", display: formatUsd(value), callIds: ids(snapshot.callIds.accounts, marketCall) });
    f.add({ label: `amount of ${label} ${w.youHold}`, value: heldUi(a), unit: "tokens", display: `${formatUi(heldUi(a), a.decimals)} ${label}`, callIds: ids(snapshot.callIds.accounts) });
    f.add({ label: "warning signs this token shows (of 4 we check)", value: signals.length, unit: "count", display: String(signals.length), callIds: ids(signals.flatMap((s) => s.callIds)), ours: true });
    for (const s of signals) {
      f.add({ label: s.label, value: s.value, unit: s.unit, display: s.display, callIds: s.callIds });
      if (s.rule) f.add({ label: s.rule.label, value: s.rule.value, unit: s.unit === "pct" ? "pct" : "count", display: s.rule.display, callIds: [], ours: true });
    }
    const cap = swapSlippageCapBps(mint, snapshot);
    f.add({ label: "the most the price may slip during the sale (our cap)", value: cap / 100, unit: "pct", display: `${cap / 100}%`, callIds: [], ours: true });
    f.add({ label: "our bar for exit cards: positions worth at least this", value: t.exitMinPositionUsd, unit: "usd", display: formatUsdRule(t.exitMinPositionUsd), callIds: [], ours: true });

    candidates.push({
      id: `exit:${mint}`,
      kind: "exit",
      subject: { mint, symbol: symbolOf(snapshot, mint), name: snapshot.markets[mint]?.name },
      severity: signals.length >= 3 || value >= HIGH_VALUE_USD ? "high" : "medium",
      exposureUsd: value,
      facts: f.facts,
      action: { type: "swap_to_usdc", mint, amountRaw: toBigInt(a.amountRaw).toString(), decimals: a.decimals, maxSlippageBps: cap },
      reasonCodes: signals.map((s) => s.code),
    });
  }
  return { candidates, blocks };
};
