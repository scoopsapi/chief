// The one line each regular check-in (every 4 hours) leaves in the timeline. Written by code, holdings first, and honest: the agent
// watches and suggests; it never says it cleaned, returned or moved anything, because nothing happens until you sign.
import { formatUsd } from "./detectors/format";
import { cleanText } from "./sanitize";
import type { Card, CardKind, Fact, Portfolio } from "./types";

/**
 * Kinds of card that can ask for a decision. Cleanup is housekeeping, and "why it moved" and stock notes are information:
 * never "needs you". A card of these kinds still needs nothing when it has nothing to sign (an alert that only reports).
 */
export const NEEDS_YOU: ReadonlySet<CardKind> = new Set(["revoke", "exit", "trim", "order"]);

/** A card that needs its owner: one that asks for a decision, with a transaction to sign. Information never does. */
export const needsOwner = (c: Pick<Card, "kind" | "action">) => NEEDS_YOU.has(c.kind) && c.action.type !== "none";
/** A card that is information only (why it moved, a stock note, an alert that only reports): "For information". */
export const isInformation = (c: Pick<Card, "kind" | "action">) => c.kind !== "reclaim" && !needsOwner(c);

export const needsYouCount = (cards: Pick<Card, "kind" | "status" | "action">[]) => cards.filter((c) => c.status === "open" && needsOwner(c)).length;

const pct = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(1)}%`;

export function checkInLine(o: {
  portfolio: Portfolio | null;
  previousValueUsd: number | null; // the last stored snapshot's value, for "since the last check"
  needsYou: number;
  event?: { symbol?: string; mint: string; changePct: number; windowMinutes: number };
  ordersTripped?: string[];
  /** Whose wallet it is: someone else's (an example, a look at a pasted wallet) never reads "you". Default: the owner. */
  viewer?: "owner" | "other";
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
  const other = o.viewer === "other";
  for (const t of (o.ordersTripped ?? []).slice(0, 2)) parts.push(`${other ? "its" : "your"} order “${cleanText(t, 50)}” tripped`);
  const who = other ? OWNER_WORDS : "you";
  parts.push(o.needsYou ? `${o.needsYou} thing${o.needsYou === 1 ? "" : "s"} need${o.needsYou === 1 ? "s" : ""} ${who}` : `nothing needs ${who}`);
  return parts.join(" · ");
}

/** Who a check-in line names on someone else's wallet, as the page says it ("Only this wallet's owner can do this."). */
const OWNER_WORDS = "this wallet's owner";

/**
 * A check-in line as someone else's wallet shows it: lines stored before checkInLine took a viewer end in "nothing
 * needs you" or "N things need you" (and could say "your order"). Only those fixed endings, written by code, change.
 */
export function checkInLineForOther(line: string): string {
  return line
    .replace(/ · nothing needs you$/, ` · nothing needs ${OWNER_WORDS}`)
    .replace(/ · (\d+) (things?) (needs?) you$/, (_m, n: string, t: string, v: string) => ` · ${n} ${t} ${v} ${OWNER_WORDS}`)
    .replace(/(^| · )your order “/g, "$1its order “");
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
