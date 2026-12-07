// "Your rules" in the plan mock (?mock=1): sample rules in several states, and a stand-in for the server's preview:
// the valid combinations and limits as src/core/follow/contract.ts states them, a small reader for a few ways of saying
// a rule, and Chief's restatement. The real reading (and the real checks) are the server's; this only drives the page.
import { MAX_RULES, type FollowRule, type PlanState, type RuleScope } from "../../core/follow/contract";
import type { RuleDraft, RulePreview } from "../live/types";
import type { PlanScenario } from "./followScenario";

/** What the mock server's checks read from the plan. */
type Plan = Pick<PlanState, "rules" | "settings" | "vaultBalances" | "account" | "buyTokens">;

const H = 3600_000;
const D = 24 * H;
const iso = (t: number) => new Date(t).toISOString();
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** What the mock types into "in your own words" for the two rule samples. */
export const MOCK_RULE_WORDS: Partial<Record<PlanScenario, string>> = {
  "rule-preview": "Take a third off LUMEN if it's up 30% from what I paid",
  "rule-refused": "Buy the next hot memecoin before everyone else",
};

/** The next `weekday` (0 Sunday) at `hourUtc`, after now. */
function nextWeekday(now: number, weekday: number, hourUtc: number): string {
  const d = new Date(now);
  d.setUTCHours(hourUtc, 0, 0, 0);
  let add = (weekday - d.getUTCDay() + 7) % 7;
  if (add === 0 && d.getTime() <= now) add = 7;
  return iso(d.getTime() + add * D);
}

/** The last `weekday` at `hourUtc` at least a day before now: when the sample weekly buy last fired (a day back keeps
 * the sample journal's newest entries in the same order whatever day it is). */
export function lastWeekday(now: number, weekday: number, hourUtc: number): number {
  const t = Date.parse(nextWeekday(now, weekday, hourUtc)) - 7 * D;
  return now - t < D ? t - 7 * D : t;
}

/** Chief's plain restatement of a rule (the server writes its own; this is the mock's). */
export function restate(d: RuleDraft): string {
  const what = d.scope.kind === "any_token" ? "any token in the plan" : (d.scope.symbol ?? "this token");
  const t = d.trigger;
  const when =
    t.kind === "drawdown_from_cost"
      ? `is down ${t.pct}% or more from what the account paid`
      : t.kind === "gain_from_cost"
        ? `is up ${t.pct}% or more from what the account paid`
        : t.kind === "price_below"
          ? `trades at or under $${t.usd}`
          : t.kind === "price_above"
            ? `trades at or over $${t.usd}`
            : t.kind === "max_share"
              ? `is more than ${t.pct}% of the account's value`
              : "";
  const a = d.action;
  const does = a.kind === "sell" ? (a.sharePct >= 100 ? "sell all of it" : `sell ${a.sharePct}% of it`) : a.kind === "trim_to" ? `sell it down to ${a.pct}% of the account` : `buy $${a.usd} of it`;
  const once = d.once ? " Once, then the rule switches itself off." : "";
  if (t.kind === "weekly") return `Every ${DAYS[t.weekday]} at ${String(t.hourUtc).padStart(2, "0")}:00 UTC, ${does.replace(" of it", ` of ${what}`)} with the account's USDC.${once}`;
  if (t.kind === "at_time") return `On ${new Date(t.at).toUTCString().slice(0, 22)} UTC, ${does.replace(" of it", ` of ${what}`)}.${once}`;
  return `When ${what} ${when}, ${does}.${once}`;
}

function rule(id: string, now: number, created: number, d: RuleDraft, text: string, extra: Partial<FollowRule> = {}): FollowRule {
  return { id, text, understood: restate(d), ...d, active: true, createdAt: iso(now - created), lastFiredAt: null, firedCount: 0, ...extra };
}

const tok = (mint: string, symbol: string): RuleScope => ({ kind: "token", mint, symbol });

/** The plan's sample rules, newest first: a sell-by date not fired yet, a take-profit, a paused dip buy that bought
 * LUMEN once, a weekly buy that fired twice, a once-only buy that switched itself off, and a stop-loss that sold PEBL. */
export function sampleRules(now: number, mint: (sym: string) => string): FollowRule[] {
  const monday = lastWeekday(now, 1, 14);
  return [
    rule("rule-6", now, 2 * H, { scope: tok(mint("FERN"), "FERN"), trigger: { kind: "at_time", at: nextWeekday(now, 5, 20) }, action: { kind: "sell", sharePct: 100 }, once: true }, "Sell FERN by Friday evening"),
    rule("rule-5", now, 4 * D, { scope: { kind: "any_token" }, trigger: { kind: "gain_from_cost", pct: 40 }, action: { kind: "sell", sharePct: 50 }, once: false }, "Take half off anything that's up 40%"),
    rule("rule-4", now, 9 * D, { scope: tok(mint("LUMEN"), "LUMEN"), trigger: { kind: "price_below", usd: 0.42 }, action: { kind: "buy", usd: 5 }, once: false }, "If LUMEN dips under 42 cents, buy $5", {
      active: false,
      lastFiredAt: iso(now - 6 * D),
      firedCount: 1,
    }),
    rule("rule-3", now, now - monday + 8 * D, { scope: tok(mint("ORBIT"), "ORBIT"), trigger: { kind: "weekly", weekday: 1, hourUtc: 14 }, action: { kind: "buy", usd: 3 }, once: false }, "Buy $3 of ORBIT every Monday", {
      lastFiredAt: iso(monday + 20_000),
      firedCount: 2,
    }),
    rule("rule-2", now, 10 * D, { scope: tok(mint("FERN"), "FERN"), trigger: { kind: "price_below", usd: 1.1 }, action: { kind: "buy", usd: 5 }, once: true }, "Buy $5 of FERN under $1.10, just once", {
      active: false,
      lastFiredAt: iso(now - 7.5 * D),
      firedCount: 1,
    }),
    rule("rule-1", now, 11 * D, { scope: { kind: "any_token" }, trigger: { kind: "drawdown_from_cost", pct: 20 }, action: { kind: "sell", sharePct: 100 }, once: false }, "Sell anything that's down 20% from what I paid", {
      lastFiredAt: iso(now - 3.2 * D),
      firedCount: 1,
    }),
  ];
}

// ---------------------------------------------------------------------------------------------- the server's checks

/** The valid combinations and limits from the contract; the reason in plain words when a rule can't be taken. */
export function refusal(d: RuleDraft, s: Plan): string | null {
  const t = d.trigger;
  const a = d.action;
  if (s.rules.length >= MAX_RULES) return `You already have ${MAX_RULES} rules, the most an account can have. Delete one first.`;
  const oneToken = d.scope.kind === "token";
  if (a.kind === "buy") {
    if (t.kind !== "price_below" && t.kind !== "weekly") return "A buy rule can only be a dip buy (price under a line) or a weekly buy.";
    if (!oneToken) return "A buy rule has to name one token.";
    if (!(a.usd > 0)) return "A buy needs an amount in dollars.";
    if (a.usd > s.settings.perTradeUsd) return `A rule's buy can't be more than your $${s.settings.perTradeUsd} limit per trade (Chief's limits, on this page).`;
    if (a.usd > s.settings.perDayUsd) return `A rule's buy can't be more than your $${s.settings.perDayUsd} limit per day.`;
    const allowed = s.account?.buyMints ?? [];
    if (d.scope.kind === "token" && !allowed.includes(d.scope.mint)) {
      const names = allowed.map((m) => s.vaultBalances.find((b) => b.mint === m)?.symbol ?? `${m.slice(0, 4)}…`).join(", ");
      return `This plan may only buy the tokens you listed for it (${names}); its buy permission allows nothing else on chain. Change the plan's tokens first.`;
    }
  } else {
    if (t.kind === "weekly") return "A weekly rule can only buy.";
    if ((t.kind === "price_below" || t.kind === "price_above") && !oneToken) return "A price rule has to name one token: prices differ token by token.";
    if (a.kind === "trim_to" && t.kind !== "max_share") return "Trimming only goes with \"more than a share of the account\".";
    if (t.kind === "max_share" && a.kind !== "trim_to") return "\"More than a share of the account\" goes with trimming it back down.";
    if (a.kind === "sell" && !(a.sharePct >= 1 && a.sharePct <= 100)) return "The share to sell must be between 1% and 100%.";
    if (a.kind === "trim_to" && t.kind === "max_share" && !(a.pct > 0 && a.pct <= t.pct)) return "Trim back to a share no larger than the one that sets it off.";
  }
  if ((t.kind === "drawdown_from_cost" || t.kind === "max_share") && !(t.pct > 0 && t.pct < 100)) return "That percent must be between 0 and 100.";
  if (t.kind === "gain_from_cost" && !(t.pct > 0)) return "The gain must be above 0%.";
  if ((t.kind === "price_below" || t.kind === "price_above") && !(t.usd > 0)) return "The price must be above $0.";
  if (t.kind === "at_time" && !(Date.parse(t.at) > Date.now())) return "That time has already passed.";
  if (t.kind === "weekly" && !(t.weekday >= 0 && t.weekday <= 6 && t.hourUtc >= 0 && t.hourUtc <= 23)) return "Pick a day and an hour (0 to 23, UTC).";
  return null;
}

/** A few ways of saying a rule, read into one shape; null when the words don't make one rule. */
export function readWords(text: string, s: Plan): RuleDraft | null {
  const t = text.toLowerCase();
  // As the server's reader: what the account holds and every token the plan lists, by symbol.
  const held = [...s.vaultBalances, ...(s.buyTokens ?? [])].filter((b) => b.symbol && b.symbol !== "USDC");
  const named = held.find((b) => new RegExp(`\\b${b.symbol!.toLowerCase()}\\b`).test(t));
  const scope: RuleScope = named ? { kind: "token", mint: named.mint, symbol: named.symbol } : { kind: "any_token" };
  const share = /\bhalf\b/.test(t) ? 50 : /\ba third\b/.test(t) ? 33 : /\ba quarter\b/.test(t) ? 25 : Number(/(\d+)%\s+of\s+(it|them|my)/.exec(t)?.[1] ?? 100);
  const once = /\bonce\b|\bjust once\b/.test(t);
  const pct = Number(/(\d+(?:\.\d+)?)\s*%/.exec(t)?.[1] ?? NaN);
  const usd = (re: RegExp) => Number(re.exec(t)?.[1] ?? NaN);
  const day = DAYS.findIndex((d) => t.includes(d.toLowerCase()));
  if (/\bbuy\b/.test(t)) {
    if (!named) return null;
    const amount = usd(/buy\s+\$?(\d+(?:\.\d+)?)/);
    if (/every|weekly/.test(t) && day >= 0) return { scope, trigger: { kind: "weekly", weekday: day, hourUtc: usd(/(\d{1,2})(?::00)?\s*utc/) || 14 }, action: { kind: "buy", usd: amount }, once };
    const line = usd(/(?:under|below)\s+\$?(\d*\.?\d+)/);
    if (line > 0) return { scope, trigger: { kind: "price_below", usd: line }, action: { kind: "buy", usd: amount }, once };
    return null;
  }
  if (/\bdown\b|\bdrops?\b|\bfalls?\b|\bloses?\b/.test(t) && pct > 0) return { scope, trigger: { kind: "drawdown_from_cost", pct }, action: { kind: "sell", sharePct: share }, once };
  if (/\bup\b|\bgains?\b|\brises?\b/.test(t) && pct > 0) return { scope, trigger: { kind: "gain_from_cost", pct }, action: { kind: "sell", sharePct: share }, once };
  if (/more than/.test(t) && pct > 0) return { scope, trigger: { kind: "max_share", pct }, action: { kind: "trim_to", pct }, once };
  const under = usd(/(?:under|below)\s+\$?(\d*\.?\d+)/);
  if (under > 0) return { scope, trigger: { kind: "price_below", usd: under }, action: { kind: "sell", sharePct: share }, once };
  const over = usd(/(?:over|above)\s+\$?(\d*\.?\d+)/);
  if (over > 0) return { scope, trigger: { kind: "price_above", usd: over }, action: { kind: "sell", sharePct: share }, once };
  if (/\bby\b/.test(t) && day >= 0) return { scope, trigger: { kind: "at_time", at: nextWeekday(Date.now(), day, 20) }, action: { kind: "sell", sharePct: share }, once: true };
  return null;
}

let previews = new Map<string, FollowRule>();

/** The mock server's preview: words or a form's shape, read, checked and restated; nothing is saved. */
export function previewMock(input: { text: string } | { rule: RuleDraft }, s: Plan): RulePreview {
  const draft = "text" in input ? readWords(input.text, s) : input.rule;
  if (!draft)
    return {
      ok: false,
      why: "I couldn't read that as one rule I know how to carry out. A rule sells or buys one way: a stop-loss, a take-profit, a price line, a cap on one holding, a sell-by date, a dip buy or a weekly buy. Try the form, or say it like \"sell anything that's down 20% from what I paid\".",
    };
  const no = refusal(draft, s);
  if (no) return { ok: false, why: no };
  const r: FollowRule = { id: `rule-${Date.now().toString(36)}`, text: "text" in input ? input.text : restate(draft), understood: restate(draft), ...draft, active: true, createdAt: iso(Date.now()), lastFiredAt: null, firedCount: 0 };
  const previewId = `preview-${Math.random().toString(36).slice(2, 10)}`;
  previews.set(previewId, r);
  return { ok: true, previewId, rule: r, understood: r.understood };
}

/** Saves exactly the stored preview. */
export function takePreview(previewId: string): FollowRule {
  const r = previews.get(previewId);
  if (!r) throw new Error("That preview has expired; read the rule again.");
  previews = new Map();
  return { ...r, createdAt: iso(Date.now()) };
}
