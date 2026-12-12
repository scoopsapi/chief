// Whether a stored "why it moved" can be reused: small on purpose, so the page can import it without the investigator.
import type { HoldingWhy, WhyBasis } from "./types";
import { judge, type UnreadPart } from "./verdict";

/** The version of the rules in why.ts; a look made with older rules is not reused. */
export const WHY_VERSION = 12;
/** A look into the same holding is reused for this long before it is done again. */
export const WHY_FRESH_MS = 3 * 3600_000;

/**
 * Our rule for "is this the price of something bigger?" (a tokenized stock's other versions, or the coin a wrapped token
 * stands for). Complete: whenever the other price moved at least ASSET_MIN_PCT, there is an answer.
 * - "same": the same way, and between half and twice as far as the token: it follows that price.
 * - "beyond": the same way, and more than twice as far: the token did not simply follow it.
 * - "apart": the token moved at least ASSET_MIN_PCT and at least that far (and half its own move) away from the other
 *   price: under half as far the same way, or the other way. (Also when the other moved under ASSET_MIN_PCT.)
 * - "unmoved": the other price moved at least ASSET_MIN_PCT, and the token stayed flat or moved under ASSET_MIN_PCT the
 *   other way: it did not follow that price.
 * The other price under ASSET_MIN_PCT gives no answer, unless the token's own move was "apart" from it.
 */
export const ASSET_MIN_PCT = 3;
export function judgeAgainst(own: number, other: number): "same" | "apart" | "beyond" | "unmoved" | null {
  const sameWay = Math.sign(other) === Math.sign(own) && Math.sign(own) !== 0;
  const big = Math.abs(other) >= ASSET_MIN_PCT;
  if (sameWay && big && Math.abs(other) > 2 * Math.abs(own)) return "beyond";
  if (sameWay && big && Math.abs(other) >= Math.abs(own) / 2) return "same";
  if (sameWay && !big && Math.abs(other) > 2 * Math.abs(own)) return null; // a small move the same way and further: never "apart"
  if (Math.abs(own) >= ASSET_MIN_PCT && Math.abs(own - other) >= Math.max(ASSET_MIN_PCT, Math.abs(own) / 2)) return "apart";
  if (big && !sameWay) return "unmoved"; // the token flat, or under ASSET_MIN_PCT the other way
  return null;
}

/** Our rule for "it moved with the market": SOL itself moved at least ASSET_MIN_PCT, and the token moved the same way,
 * between half and twice as far as SOL. */
export function movedWithMarket(own: number, sol: number): boolean {
  return Math.abs(sol) >= ASSET_MIN_PCT && Math.sign(own) === Math.sign(sol) && Math.abs(own) >= Math.abs(sol) / 2 && Math.abs(own) <= Math.abs(sol) * 2;
}

const QUIET_CODES = new Set(["no_clear_cause", "in_the_news"]);

/** The case file's causes (verdict.ts judge, cause: true): an answer with one of these names what moved the price. */
export const WHY_CAUSE_ANSWERS: ReadonlySet<string> = new Set([
  "liquidity_pulled",
  "thin_trading",
  "one_wallet_sold",
  "one_wallet_bought",
  "sector_move",
  "big_sells_dominate",
  "big_buys_dominate",
  "holders_falling",
  "young_pool",
  "holders_growing",
  "heavy_trading",
]);
/** A comparison with the bigger price it stands for: a coin, or a tokenized stock's other versions (judgeAgainst). */
export const WHY_COMPARISON_ANSWERS: ReadonlySet<string> = new Set(["same", "apart", "beyond", "unmoved"]);
/** Answers that name nothing (and saved whys with no basis whose sentence is one of them). */
const NAMES_NOTHING = /^(no clear cause|nothing (in its|stood out|in what)|a small move for one day|it moved with the (wider )?market)/i;

/**
 * Whether a why names something: a cause the case file found, or a comparison with the coin or stock it stands for.
 * The one test for every surface (the holdings row, the brief, the findings engine): only such a why is shown as a
 * reason; a quiet one ("nothing stood out", "a small move", "moved with the market") is not. A why saved without its
 * basis (no 24-hour move at the look) is judged by its sentence.
 */
export function whyHasCause(why: HoldingWhy | null | undefined): boolean {
  if (!why) return false;
  if (why.basis) return WHY_CAUSE_ANSWERS.has(why.basis.answer) || WHY_COMPARISON_ANSWERS.has(why.basis.answer);
  return !!why.verdict && !NAMES_NOTHING.test(why.verdict.trim());
}

/** The quiet answer, one line, when nothing was found and its trades, holders, news and sector were all read. */
export const WHY_QUIET = "Nothing stood out in its trades, holders, news or sector today.";
/** The same, when a headline sits under it as context (so the line does not say nothing stood out in its news). */
export const WHY_QUIET_WITH_NEWS = "Nothing stood out in its trades, holders or sector today.";
/** The quiet answer when one of those could not be read: it claims nothing about them. */
export const WHY_QUIET_UNREAD = "No clear cause found; some checks could not be read this time.";
/** A news headline is shown under a why only for a day's move at least this large, and only as context. */
export const WHY_NEWS_MIN_PCT = 3;
/**
 * The answer a holding's why leads with: the case file's first cause when it found any, else its first line (which is
 * then "no clear cause" or a headline). The case file and its cards keep judge's own order; only the why leads this way,
 * so a context line ("it moved alone") never leads while a cause sits under it.
 */
export function whyLead<V extends { cause: boolean }>(verdicts: V[]): { lead: V; rest: V[] } {
  const lead = verdicts.find((x) => x.cause) ?? verdicts[0];
  return { lead, rest: verdicts.filter((x) => x !== lead) };
}
/**
 * The answer a holding's why gives for a move of `own` (its 24-hour change), from what it was decided on. The one rule:
 * why.ts decides each look with it, and whyHoldsNow re-applies it to today's move. In order: a comparison with the
 * bigger price ("same", "apart", "beyond"); with nothing token-specific found, SOL's own move for SOL ("sol_market") or
 * moving with SOL ("market"); a small move with no cause ("small"); otherwise the case file's own verdict (its code).
 */
export function answerAt(own: number, b: Omit<WhyBasis, "answer">): string {
  const v = judge({ ...b.evidence, movePct: own }).verdicts;
  const { lead, rest } = whyLead(v);
  const main = lead.code;
  if (b.other) {
    const k = judgeAgainst(own, b.other.pct);
    if (k) return k;
  }
  // Nothing token-specific: no cause, or only that it barely traded (with at most its sector moving the same way).
  const causes = rest.filter((x) => x.cause).map((x) => x.code);
  const quiet = QUIET_CODES.has(main) || (main === "thin_trading" && causes.every((c) => c === "sector_move"));
  // For SOL itself the market is its own move: its row's 24-hour change, the same figure as `own`. (The look used to
  // take the SOL figure the agent passed in; in the app both are read from SOL's own row.)
  const sol = b.isSol ? own : b.sol;
  // A sentence that says nothing stood out is given only when what it names was read (evidence.unread): otherwise the
  // case file's own leading line stands ("No clear cause found", or a headline), which claims nothing about the checks.
  const missing = new Set(b.evidence.unread ?? []);
  const read = (...parts: UnreadPart[]) => parts.every((p) => !missing.has(p));
  if (quiet && sol !== null && Math.abs(sol) >= ASSET_MIN_PCT) {
    // "It moved with the wider market; nothing in its own trades stands out."
    if (b.isSol && read("trades")) return "sol_market";
    // "It moved with the market: ... nothing token-specific stands out." Also needs the token's own identity and, for a
    // tokenized stock or a wrapped coin, the comparison that would have found its own story.
    if (!b.isSol && movedWithMarket(own, sol) && read("info", "trades", "holders", "news", "sector", "liquidity", "coin", "comparison")) return "market";
  }
  // "A small move for one day: nothing in its trades, holders, news or sector stands out."
  if (Math.abs(own) < ASSET_MIN_PCT && main === "no_clear_cause" && read("trades", "holders", "news", "sector")) return "small";
  return main;
}

/**
 * Whether a saved why's sentence may sit beside the holding's 24-hour change now (the summary's line, the closed row's
 * peek, and whether the open row says prices have moved since): it fits the move (whyFits), and the same rule gives
 * the same answer at today's move as it gave at the look (answerAt).
 */
export function whyHoldsNow(w: HoldingWhy | undefined, nowChangePct: number | null, now = Date.now()): boolean {
  if (!whyFits(w, nowChangePct, now)) return false;
  const b = w!.basis;
  if (!b) return true;
  return nowChangePct !== null && answerAt(nowChangePct, b) === b.answer;
}

/** A line that warns a holder rather than explains the price: liquidity pulled, holders leaving. One test, shared by
 * the why (which keeps these under an asset's or coin's answer, first) and the holdings row (which shows one ahead of
 * the answer when the row is closed). "liquidity was pulled" is the wording of whys saved before Dec 12. */
export const WHY_WARNING = /^(money was pulled out of its market|liquidity was pulled|holders are leaving)/i;
/** The warning a closed holdings row shows ahead of the answer, in its short form ("Money was pulled out of its market"): the first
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
