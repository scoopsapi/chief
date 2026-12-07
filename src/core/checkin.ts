// The one line each regular check-in (every 4 hours) leaves in the timeline. Written by code, holdings first, and honest: the agent
// watches and suggests; it never says it cleaned, returned or moved anything, because nothing happens until you sign.
import { formatUsd } from "./detectors/format";
import { cleanText } from "./sanitize";
import type { Card, CardKind, Fact, Portfolio } from "./types";

/** Cards that ask for a decision. Cleanup is housekeeping, and stock notes sit with the holdings: never "needs you". */
export const NEEDS_YOU: ReadonlySet<CardKind> = new Set(["revoke", "exit", "trim", "insight", "order"]);
/** Information about a holding (tokenized stocks): shown with your holdings, not as a decision. */
export const HOLDING_NOTES: ReadonlySet<CardKind> = new Set(["rwa"]);

export const needsYouCount = (cards: Pick<Card, "kind" | "status">[]) => cards.filter((c) => c.status === "open" && NEEDS_YOU.has(c.kind)).length;

const pct = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(1)}%`;

export function checkInLine(o: {
  portfolio: Portfolio | null;
  previousValueUsd: number | null; // the last stored snapshot's value, for "since the last check"
  needsYou: number;
  event?: { symbol?: string; mint: string; changePct: number; windowMinutes: number };
  ordersTripped?: string[];
}): string {
  const parts: string[] = [];
  if (o.event) parts.push(`${cleanText(o.event.symbol ?? "", 16) || `${o.event.mint.slice(0, 4)}…`} ${pct(o.event.changePct)} in ${o.event.windowMinutes} min, so I looked into why`);
  const p = o.portfolio;
  if (p) {
    const n = p.holdings.length + p.more.count;
    const value = p.valueUsd;
    let watched = `Watched ${n} holding${n === 1 ? "" : "s"}`;
    if (value !== null) {
      watched += ` · ${formatUsd(value)}`;
      if (o.previousValueUsd !== null && o.previousValueUsd > 0) {
        const change = (value / o.previousValueUsd - 1) * 100;
        watched += Math.abs(change) < 0.05 ? ", unchanged since the last check" : `, ${pct(change)} since the last check`;
      }
    }
    parts.push(watched);
  }
  for (const t of (o.ordersTripped ?? []).slice(0, 2)) parts.push(`your order “${cleanText(t, 50)}” tripped`);
  parts.push(o.needsYou ? `${o.needsYou} thing${o.needsYou === 1 ? "" : "s"} need${o.needsYou === 1 ? "s" : ""} you` : "nothing needs you");
  return parts.join(" · ");
}

/**
 * What makes a card "the same" for "Got it" and for skipping Claude when nothing changed: its id, and its facts with
 * dollar figures left out (they drift with prices between check-ins) and percentages rounded to the nearest 5.
 */
export function materialKey(id: string, facts: Pick<Fact, "unit" | "value">[]): string {
  const parts = facts
    .filter((f) => f.unit !== "usd" && f.unit !== "date")
    .map((f) => {
      if (typeof f.value !== "number") return String(f.value);
      if (f.unit === "pct") return String(Math.round(f.value / 5) * 5);
      if (f.unit === "sol") return f.value.toPrecision(2);
      return String(f.value);
    });
  return JSON.stringify([id, parts]);
}
