// The page's one adapter to the agent's findings, what it caught over time, and whether a holding's why found a cause.
//
// The types below mirror, field for field, what the `findings` branch saves in ChiefState (core/types.ts `Findings`,
// `Finding`, `CaughtItem`; chief-eval/finding-shape.md) and what the `whys-p5p6` branch exports as `whyHasCause`
// (core/whyFresh.ts; chief-eval/why-shape.md). Neither is merged into this branch yet. Once they are, the swap is this
// file alone: import those types and `whyHasCause` from core and delete the copies here.
//
// Until the agent saves findings, each reader falls back to what the state already carries: the trading reading's
// habits for the headline, and the check-ins that woke on a sharp move for what Chief caught.
import type { ChiefState, Fact, HoldingWhy } from "../core/types";
import { tradingIsCurrent } from "../core/tradingFresh";
import { checkInLineForOther } from "../core/checkin";
import { eventText } from "./ui/format";

// ------------------------------------------------------------------------------- the agent's shape (finding-shape.md)

export type FindingKind =
  | "not_counted"
  | "thin_market"
  | "paid_vs_now"
  | "move_cause"
  | "caught_move"
  | "added_to_fallers"
  | "rebuy_after_loss"
  | "hold_losers"
  | "one_token"
  | "stock_moved"
  | "housekeeping"
  | "quiet";

/** One finding about the wallet: finished text written by code (shown as it is), with every number in it a figure. */
export type Finding = {
  kind: FindingKind;
  rule: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  line: string;
  figures: Fact[];
  mint?: string;
  at: string;
  usd?: number;
};
/** 1 to 3 items, strongest first; "nothing stands out" is exactly one item of kind "quiet". */
export type Findings = { at: string; items: Finding[] };

/** What the agent saves of its history: sharp moves the watcher caught (newest first) and its latest checks. */
export type CaughtItem =
  | { kind: "move"; at: string; runId: string; mint: string; symbol: string | null; changePct: number; windowMinutes: number; usd: number | null; why: string | null; cause: boolean }
  | { kind: "check"; at: string; runId: string; headline: string; cards: number };

type WithFindings = ChiefState & { findings?: Findings | null; caught?: CaughtItem[] };

// ------------------------------------------------------------------------------------------------ what the page reads

/** What the first screen leads with. quiet: nothing stands out (its one line says so, once). */
export type Headline = { items: Finding[]; quiet: boolean; at: string | null };
/** One thing Chief caught, as the strip shows it: when, and a plain line. */
export type Caught = { at: string; line: string };

/** The trading reading's habit ids, as the findings' kinds (the stand-in below; never shown). */
const HABIT_KIND: Record<string, FindingKind> = { added_to_fallers: "added_to_fallers", rebuy_after_loss: "rebuy_after_loss", hold_losers: "hold_losers" };

/**
 * The headline findings: the agent's own when it saved them, else the trading reading's habits (current wording only).
 * Null when there is nothing to lead with yet (the page then shows no headline, never a guess).
 */
export function headlineOf(state: ChiefState | null | undefined): Headline | null {
  if (!state) return null;
  const s = state as WithFindings;
  if (s.findings && Array.isArray(s.findings.items)) {
    const items = s.findings.items.filter((f) => typeof f.line === "string" && f.line.trim() !== "");
    if (!items.length) return null;
    const quiet = items.length === 1 && items[0]!.kind === "quiet";
    return { items, quiet, at: s.findings.at ?? null };
  }
  const t = state.trading;
  if (t && t.status === "ok" && tradingIsCurrent(t) && t.findings.length > 0) {
    const items: Finding[] = t.findings.map((f) => ({ kind: HABIT_KIND[f.id] ?? "hold_losers", rule: 3, line: f.line, figures: f.facts, at: t.at }));
    return { items, quiet: false, at: t.at };
  }
  return null;
}

/** "Big buys outweighed big sells: …" from code's lower-case sentence form. */
const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/**
 * What Chief caught on this wallet: its sharp moves, newest first, at most `max`, each with its cause when the case
 * file found one. From the agent's saved list when there is one (checks are not catches: they feed the proof line);
 * else the check-ins that woke on a sharp move. `mine`: the reader is the owner (a stored check-in line about someone
 * else's wallet never says "you").
 */
export function caughtOf(state: ChiefState | null | undefined, mine: boolean, max = 3): Caught[] {
  if (!state) return [];
  const s = state as WithFindings;
  const byNewest = (a: Caught, b: Caught) => Date.parse(b.at) - Date.parse(a.at);
  if (Array.isArray(s.caught)) {
    return s.caught
      .filter((c): c is Extract<CaughtItem, { kind: "move" }> => c.kind === "move")
      .map((c) => {
        const move = eventText({ symbol: c.symbol ?? undefined, mint: c.mint, changePct: c.changePct, windowMinutes: c.windowMinutes });
        return { at: c.at, line: c.cause && c.why ? `${move}: ${capital(c.why.trim())}` : move };
      })
      .sort(byNewest)
      .slice(0, max);
  }
  const runs = [state.lastRun, state.currentRun];
  const said = (line: string) => (mine ? line : checkInLineForOther(line));
  const out: Caught[] = (state.timeline ?? [])
    .filter((r) => r.trigger === "event")
    .map((r) => {
      const ev = runs.find((x) => x?.id === r.runId && x.event)?.event;
      const head = said(r.headline).trim();
      return { at: r.at, line: ev && !head.startsWith(ev.symbol ?? "\u0000") ? `${eventText(ev)}: ${head}` : head || (ev ? eventText(ev) : "A sharp move") };
    });
  // The watcher's last sharp move, when no check-in above is about it.
  const w = state.watch;
  if (w?.lastEventAt && w.lastEvent && w.own !== false && !out.some((c) => Math.abs(Date.parse(c.at) - Date.parse(w.lastEventAt!)) < 30 * 60_000)) {
    out.push({ at: w.lastEventAt, line: w.lastEvent });
  }
  return out.sort(byNewest).slice(0, max);
}

/** How many times Chief has checked this wallet, and since when (the earliest check-in it keeps). */
export function checkedOf(state: ChiefState | null | undefined): { count: number; since: string } | null {
  const runs = state?.timeline ?? [];
  if (!runs.length) return null;
  const since = runs.reduce((t, r) => (Date.parse(r.at) < Date.parse(t) ? r.at : t), runs[0]!.at);
  return { count: runs.length, since };
}

// ------------------------------------------------------------------------- whyHasCause (why-shape.md, a copy for now)

/** The case file's causes: an answer with one of these names what moved the price. */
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
/** A comparison with the bigger price it stands for: a coin, or a tokenized stock's other versions. */
export const WHY_COMPARISON_ANSWERS: ReadonlySet<string> = new Set(["same", "apart", "beyond", "unmoved"]);
const NAMES_NOTHING = /^(no clear cause|nothing (in its|stood out|in what)|a small move for one day|it moved with the (wider )?market)/i;

/**
 * Whether a holding's why names a cause or a comparison, so its row may show the line. A quiet answer ("nothing stood
 * out", a small move, only the market or the news) shows none. A why saved without its basis is judged by its sentence.
 */
export function whyHasCause(why: HoldingWhy | null | undefined): boolean {
  if (!why) return false;
  if (why.basis) return WHY_CAUSE_ANSWERS.has(why.basis.answer) || WHY_COMPARISON_ANSWERS.has(why.basis.answer);
  return !!why.verdict && !NAMES_NOTHING.test(why.verdict.trim());
}

/** The first sentence of a why's answer, and the rest: the opened answer leads with the reason, in one sentence. */
export function firstSentence(text: string): { lead: string; rest: string } {
  const t = text.trim();
  // A full stop that ends a sentence: one followed by a space and a capital, so "$1.5M" or "0.4%" never splits.
  const m = t.match(/^(.+?[.!?])\s+(?=[A-Z“"(])/);
  return m ? { lead: m[1]!, rest: t.slice(m[0].length).trim() } : { lead: t, rest: "" };
}
