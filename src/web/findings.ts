// The page's one adapter to the agent's findings, what it caught over time, and whether a holding's why found a cause.
//
// Until the agent saves findings, each reader falls back to what the state already carries: the trading reading's
// habits for the headline, and the check-ins that woke on a sharp move for what Chief caught.
import type { ChiefState } from "../core/types";
import { tradingIsCurrent } from "../core/tradingFresh";
import { checkInLineForOther } from "../core/checkin";
import { eventText } from "./ui/format";
import { cleanText } from "../core/sanitize";

// The agent's shape (core/types.ts) and the why rule (core/whyFresh.ts), re-exported for the page.
import type { Brief, CaughtItem, FindingKind, Finding, Findings, HoldingRow } from "../core/types";
export type { CaughtItem, FindingKind, Finding, Findings };
export { whyHasCause, WHY_CAUSE_ANSWERS, WHY_COMPARISON_ANSWERS } from "../core/whyFresh";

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

/** The headline findings that tell one holding's move (the last day's, or one the watcher caught), with its cause. */
const MOVE_KINDS = new Set<FindingKind>(["move_cause", "caught_move"]);

/**
 * The brief's lines without a mover the headline already tells: a line that is a mover's finished line (one of the
 * brief's facts, word for word) about a token a move finding in the headline is about. Every other line stays. A brief
 * saved before its facts named their token (Dec 12) is matched by the symbol its fact's label names.
 */
export function briefLinesBeyond(brief: Pick<Brief, "lines" | "facts">, headline: Headline | null, holdings: Pick<HoldingRow, "mint" | "symbol">[] = []): string[] {
  const mints = new Set((headline && !headline.quiet ? headline.items : []).filter((f) => MOVE_KINDS.has(f.kind) && f.mint).map((f) => f.mint!));
  if (!mints.size) return brief.lines;
  const symbols = new Set(holdings.filter((h) => mints.has(h.mint)).map((h) => cleanText(h.symbol ?? "", 16)).filter(Boolean));
  const covered = new Set(
    (brief.facts ?? [])
      .filter((f) => (f.mint ? mints.has(f.mint) : symbols.has(/^what (.+?) did, what that did to /.exec(f.label)?.[1] ?? "\u0000")))
      .map((f) => f.display.trim()),
  );
  return brief.lines.filter((l) => !covered.has(l.trim()));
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

/**
 * How many times Chief has checked this wallet, and since when (the earliest check-in it keeps): every check-in it
 * keeps, split by what started it. The side line, the caught strip and the check-in list all count from this, so they
 * always agree (Dec 12, live: "checked 4 times… woke 2 times" beside "1 regular check and 2 wake-ups").
 */
export function checkedOf(state: ChiefState | null | undefined): { count: number; since: string; regular: number; woke: number; other: number } | null {
  const runs = state?.timeline ?? [];
  if (!runs.length) return null;
  const since = runs.reduce((t, r) => (Date.parse(r.at) < Date.parse(t) ? r.at : t), runs[0]!.at);
  const regular = runs.filter((r) => r.trigger === "schedule").length;
  const woke = runs.filter((r) => r.trigger === "event").length;
  return { count: runs.length, since, regular, woke, other: runs.length - regular - woke };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * What the check-ins were, when they were not all one kind: "1 regular check, 2 wake-ups on a sharp move and 1 other
 * look". Adds up to the count; null when every check-in was the same kind.
 */
export function checkKinds(c: { count: number; regular: number; woke: number; other: number }): string | null {
  const parts = [
    c.regular ? plural(c.regular, "regular check", "regular checks") : "",
    c.woke ? plural(c.woke, "wake-up on a sharp move", "wake-ups on a sharp move") : "",
    c.other ? plural(c.other, "other look", "other looks") : "",
  ].filter(Boolean);
  if (parts.length < 2) return null;
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** The first sentence of a why's answer, and the rest: the opened answer leads with the reason, in one sentence. */
export function firstSentence(text: string): { lead: string; rest: string } {
  const t = text.trim();
  // A full stop that ends a sentence: one followed by a space and a capital, so "$1.5M" or "0.4%" never splits.
  const m = t.match(/^(.+?[.!?])\s+(?=[A-Z“"(])/);
  return m ? { lead: m[1]!, rest: t.slice(m[0].length).trim() } : { lead: t, rest: "" };
}
