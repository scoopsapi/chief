// The page's one adapter to the agent's findings, what it caught over time, and whether a holding's why found a cause.
//
// The agent will save `findings: { at, items }` and `caught` in its state (core/topFinding.ts, chief-eval/finding-shape.md)
// and core will export `whyHasCause` (chief-eval/why-shape.md). Until those land, the types here mirror the expected
// shapes and each reader falls back to what the state already carries: the trading reading's habits for findings, the
// check-ins that woke on a sharp move for what Chief caught, and the why's own answer code for a cause. Swapping to the
// real shapes changes this file only.
import type { ChiefState, HoldingWhy } from "../core/types";
import { tradingIsCurrent } from "../core/tradingFresh";
import { checkInLineForOther } from "../core/checkin";
import { eventText } from "./ui/format";

/** One finding about the whole wallet: a plain sentence with its dollar figure in it, strongest first. */
export type Finding = { id: string; kind: string; line: string; usd: number | null };
/** The agent's saved findings: when they were made, and the items (empty: nothing stands out). */
export type Findings = { at: string; items: Finding[] };
/** Something Chief noticed on this wallet over time, with when. */
export type Caught = { at: string; line: string };

type WithExtras = ChiefState & { findings?: Findings | null; caught?: Caught[] | null };

/** What the first screen leads with. quiet: the agent looked and nothing stands out (say so once). */
export type Headline = { items: Finding[]; quiet: boolean; at: string | null };

/**
 * The headline findings: the agent's own when it saved them, else the trading reading's habits (current wording only).
 * Null when there is nothing to lead with yet (the page then shows no headline, never a guess).
 */
export function headlineOf(state: ChiefState | null | undefined): Headline | null {
  if (!state) return null;
  const s = state as WithExtras;
  if (s.findings && Array.isArray(s.findings.items)) {
    const items = s.findings.items.filter((f) => typeof f.line === "string" && f.line.trim() !== "");
    return { items, quiet: items.length === 0, at: s.findings.at ?? null };
  }
  const t = state.trading;
  if (t && t.status === "ok" && tradingIsCurrent(t) && t.findings.length > 0) {
    return { items: t.findings.map((f) => ({ id: f.id, kind: f.id, line: f.line, usd: null })), quiet: false, at: t.at };
  }
  return null;
}

/**
 * What Chief caught on this wallet, newest first, at most `max`. The agent's own list when it saved one; else the
 * check-ins that woke on a sharp move (with the move itself when the page holds that run in full). `mine`: the reader
 * is the owner (on anyone else's wallet a stored line never says "you").
 */
export function caughtOf(state: ChiefState | null | undefined, mine: boolean, max = 3): Caught[] {
  if (!state) return [];
  const s = state as WithExtras;
  const byNewest = (a: Caught, b: Caught) => Date.parse(b.at) - Date.parse(a.at);
  if (Array.isArray(s.caught)) return s.caught.filter((c) => c.line && c.at).sort(byNewest).slice(0, max);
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

/** Answer codes that name no cause: nothing found, only news, a small move, the market, or the token alone. */
const NO_CAUSE = new Set(["no_clear_cause", "in_the_news", "news_recent", "moved_alone", "sector_moved_more", "small", "market", "sol_market"]);
const FILLER = /^(no clear cause|a small move|small move|nothing in its trades|nothing stood out|it moved with the (wider )?market)/i;

/**
 * Stand-in for core's whyHasCause: whether a holding's why names a cause or a comparison (one wallet, big sells,
 * liquidity, holders, its sector, "SpaceX itself moved"), so its row may show the line. A quiet answer shows none.
 */
export function whyHasCause(w: HoldingWhy | undefined | null): boolean {
  if (!w) return false;
  const code = w.basis?.answer;
  if (code) return !NO_CAUSE.has(code);
  return !FILLER.test(w.verdict.trim());
}

/** The first sentence of a why's answer, and the rest: the opened answer leads with the reason, in one sentence. */
export function firstSentence(text: string): { lead: string; rest: string } {
  const t = text.trim();
  // A full stop that ends a sentence: not inside a number ("$1.5M", "0.4%") or an abbreviation like "e.g.".
  const m = t.match(/^(.+?[.!?])\s+(?=[A-Z“"(])/);
  return m ? { lead: m[1]!, rest: t.slice(m[0].length).trim() } : { lead: t, rest: "" };
}
