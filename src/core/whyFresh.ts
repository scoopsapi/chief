// Whether a stored "why it moved" can be reused: small on purpose, so the page can import it without the investigator.
import type { HoldingWhy } from "./types";

/** The version of the rules in why.ts; a look made with older rules is not reused. */
export const WHY_VERSION = 7;
/** A look into the same holding is reused for this long before it is done again. */
export const WHY_FRESH_MS = 3 * 3600_000;

/** Our rule for "is this the price of something bigger?" (a tokenized stock's other versions, or the coin a wrapped token
 * stands for): its move counts as the same move when it went the same way, at least ASSET_MIN_PCT, and between half and
 * twice as far as the token's own. The same way but more than twice as far is neither (the token did not simply follow
 * it, and it did not move "only" that much): no comparison answer. Otherwise the token moved on its own market when it
 * moved at least ASSET_MIN_PCT and at least that far (and half its own move) away from it. */
export const ASSET_MIN_PCT = 3;
export function judgeAgainst(own: number, other: number): "same" | "apart" | null {
  const sameWay = Math.sign(other) === Math.sign(own) && Math.sign(own) !== 0;
  if (sameWay && Math.abs(other) > 2 * Math.abs(own)) return null;
  if (sameWay && Math.abs(other) >= ASSET_MIN_PCT && Math.abs(other) >= Math.abs(own) / 2) return "same";
  if (Math.abs(own) >= ASSET_MIN_PCT && Math.abs(own - other) >= Math.max(ASSET_MIN_PCT, Math.abs(own) / 2)) return "apart";
  return null;
}

/** Our rule for "it moved with the market": SOL itself moved at least ASSET_MIN_PCT, and the token moved the same way,
 * between half and twice as far as SOL. */
export function movedWithMarket(own: number, sol: number): boolean {
  return Math.abs(sol) >= ASSET_MIN_PCT && Math.sign(own) === Math.sign(sol) && Math.abs(own) >= Math.abs(sol) / 2 && Math.abs(own) <= Math.abs(sol) * 2;
}

/**
 * Whether a saved why's sentence may sit beside the holding's 24-hour change now (the summary's line, the closed row's
 * peek, and whether the open row says prices have moved since): it fits the move (whyFits), and an answer that came
 * from comparing with something bigger (a coin, a stock's other versions, or SOL for "it moved with the market") still
 * holds against today's figure (the other price as it was at the look).
 */
export function whyHoldsNow(w: HoldingWhy | undefined, nowChangePct: number | null, now = Date.now()): boolean {
  if (!whyFits(w, nowChangePct, now)) return false;
  const a = w!.against;
  if (!a) return true;
  if (nowChangePct === null) return false;
  return a.kind === "market" ? movedWithMarket(nowChangePct, a.pct) : judgeAgainst(nowChangePct, a.pct) === a.kind;
}

/** A line that warns a holder rather than explains the price: liquidity pulled, holders leaving. One test, shared by
 * the why (which keeps these under an asset's or coin's answer, first) and the holdings row (which shows one ahead of
 * the answer when the row is closed). */
export const WHY_WARNING = /^(liquidity was pulled|holders are leaving)/i;
/** The warning a closed holdings row shows ahead of the answer, in its short form ("Liquidity was pulled"): the first
 * warning line under the answer, unless the answer is itself one. */
export function whyWarning(w: HoldingWhy | undefined): string | null {
  if (!w || WHY_WARNING.test(w.verdict)) return null;
  const line = w.also.find((a) => WHY_WARNING.test(a));
  return line ? line.split(":")[0].trim() : null;
}

/** A look made with today's rules. An older one is never shown or quoted: its words follow older rules. */
export const whyIsCurrent = (w: HoldingWhy | undefined): w is HoldingWhy => !!w && w.v === WHY_VERSION;
export const whyIsFresh = (w: HoldingWhy | undefined, now = Date.now()): w is HoldingWhy => !!w && w.v === WHY_VERSION && now - Date.parse(w.at) < WHY_FRESH_MS;

/**
 * Whether a stored look can be shown again for free: still fresh, or made today (UTC) with today's rules. A "Why?" asked
 * by a person is saved for the UTC day; the next day's ask looks again.
 */
export function whyIsSaved(w: HoldingWhy | undefined, now = Date.now()): w is HoldingWhy {
  if (!w || w.v !== WHY_VERSION) return false;
  return now - Date.parse(w.at) < WHY_FRESH_MS || w.at.slice(0, 10) === new Date(now).toISOString().slice(0, 10);
}

/** A stored why is shown beside a holding for at most this long. */
export const WHY_SHOWN_MS = 12 * 3600_000;
/**
 * Moves within this many percentage points of zero have no direction: +0.4% then −0.3% is the same flat day, not a
 * reversal. One point is about the day-to-day wobble of a quiet large token, so a "flip" here is a real change of sign.
 */
export const WHY_FLAT_PCT = 1;
/**
 * The move has drifted from the words when it is more than this many points away from the move they explain AND more
 * than half that move away. Both are needed: 3 points alone would hide "+40% on news" at +36%, which is still that
 * story; half alone would hide "+2%" at +0.9%, a change nobody reads into. Together, "+8.3% with the market" stops
 * showing at +4% or below, and a "+40%" sentence stays until the day's move is under +20% or over +60%.
 */
export const WHY_DRIFT_PCT = 3;
export const WHY_DRIFT_SHARE = 0.5;

/**
 * Whether a stored "why it moved" still fits the holding's 24-hour change now, so it can sit beside it. It does not
 * fit when it is older than WHY_SHOWN_MS, when the move changed direction (both outside the flat band), when the move
 * drifted far from the one the words explain, or when either change is unknown and the words name a number. A display
 * rule only: what is stored, and when a look is made again, are unchanged.
 */
export function whyFits(w: HoldingWhy | undefined, nowChangePct: number | null, now = Date.now()): boolean {
  if (!w) return false;
  const age = now - Date.parse(w.at);
  if (!(age > -5 * 60_000 && age < WHY_SHOWN_MS)) return false; // a few minutes of clock difference is not "the future"
  const then = w.changePct;
  if (then === null || nowChangePct === null) return !/\d/.test(w.verdict);
  if (Math.abs(then) > WHY_FLAT_PCT && Math.abs(nowChangePct) > WHY_FLAT_PCT && Math.sign(then) !== Math.sign(nowChangePct)) return false;
  const drift = Math.abs(nowChangePct - then);
  return !(drift > WHY_DRIFT_PCT && drift > WHY_DRIFT_SHARE * Math.abs(then));
}
