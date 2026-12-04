// The exact rule, field by field, in plain words: what the page shows under Chief's restatement before the owner
// confirms, and in the list. Written from the rule's own fields (never from Chief's wording), so the two can be compared.
import { RULE_HOLD_CHECKS, RULE_REARM_PCT, type FollowRule, type JournalEntry } from "../../../core/follow/contract";
import type { RuleDraft } from "../../live/types";
import { shortAddr } from "../format";

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const utc = (iso: string) => new Date(iso).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });

export function describeRule(r: RuleDraft): { k: string; v: string }[] {
  const t = r.trigger;
  const a = r.action;
  const name = r.scope.kind === "token" ? (r.scope.symbol ?? shortAddr(r.scope.mint)) : null;
  const watches = r.scope.kind === "any_token" ? "Every token the plan's account holds" : r.scope.symbol ? `${r.scope.symbol} only (${shortAddr(r.scope.mint)})` : `This token only (${shortAddr(r.scope.mint)})`;
  const when =
    t.kind === "drawdown_from_cost"
      ? `A holding is down ${t.pct}% or more from what the account paid for it`
      : t.kind === "gain_from_cost"
        ? `A holding is up ${t.pct}% or more from what the account paid for it`
        : t.kind === "price_below"
          ? `${name}'s price is at or under $${t.usd} (CoinGecko)`
          : t.kind === "price_above"
            ? `${name}'s price is at or over $${t.usd} (CoinGecko)`
            : t.kind === "max_share"
              ? `A holding is more than ${t.pct}% of the account's value`
              : t.kind === "at_time"
                ? `At ${utc(t.at)}`
                : `Every ${WEEKDAYS[t.weekday]} at ${String(t.hourUtc).padStart(2, "0")}:00 UTC`;
  const does =
    a.kind === "sell" ? (a.sharePct >= 100 ? "Sells all of it into the account's USDC" : `Sells ${a.sharePct}% of it into the account's USDC`) : a.kind === "trim_to" ? `Sells it down to ${a.pct}% of the account's value` : `Buys $${a.usd} of it with the account's USDC`;
  const again = r.once
    ? "Once: the rule switches itself off after it fires"
    : t.kind === "weekly"
      ? "Every week"
      : t.kind === "at_time"
        ? "Once"
        : a.kind === "buy"
          ? `Again only after the price has gone back above the line by ${RULE_REARM_PCT}%`
          : "Once per holding; again for a token only after it was sold out and bought again";
  const rows = [
    { k: "Watches", v: watches },
    { k: "When", v: when },
    { k: "Does", v: does },
    { k: "How often", v: again },
  ];
  if (t.kind === "price_below" || t.kind === "price_above" || t.kind === "drawdown_from_cost" || t.kind === "gain_from_cost" || t.kind === "max_share")
    rows.push({ k: "Our checks", v: `The price must hold for ${RULE_HOLD_CHECKS} one-minute checks in a row, and the swap's quote must be within 10% of CoinGecko's price` });
  if (a.kind === "buy") rows.push({ k: "Limits", v: "Within the plan's per-trade and per-day limits, only a token listed for the plan, with the same token checks and sell test as any buy" });
  return rows;
}

/** Whose a journal entry is: one of your rules, or Breakout's (the default when the desk didn't say). */
export function sourceOf(j: JournalEntry, rules: FollowRule[]): { kind: "rule"; rule: FollowRule | null } | { kind: "breakout" } {
  if (j.source !== "rule") return { kind: "breakout" };
  return { kind: "rule", rule: rules.find((r) => r.id === j.ruleId) ?? null };
}
