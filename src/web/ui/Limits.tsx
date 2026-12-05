// The limits, shown where they apply: a count under each limited button, a "Your limits" list anyone can open, and a
// plain notice when the day's shared budget is used up. Every number comes from GET /api/limits (src/web/limits.ts).
import { useEffect } from "react";
import { DATA_KINDS, limitLine, localTime, refreshLimits, resetsPhrase, useLimits, type LimitKey } from "../limits";
import { useNow } from "./shared";

/** "4 of 10 left this hour, resets at 3:00 PM" for one limited action; nothing when this person has no such limit. */
export function LimitNote({ k, className = "" }: { k: LimitKey; className?: string }) {
  const v = useLimits();
  const now = useNow(30_000);
  const l = v?.limits.find((x) => x.key === k);
  if (!l) return null;
  return (
    <p className={`limit-note ${l.used >= l.limit ? "limit-out" : ""} ${className}`} data-limit={k}>
      {limitLine(l, now)}
    </p>
  );
}

/** Says when Chief resumes after the shared daily budget ran out (or, for visitors, their share of it). */
export function BudgetNotice() {
  const v = useLimits();
  const now = useNow(60_000);
  if (!v) return null;
  const b = v.budget;
  const at = localTime(b.resetsAt, now);
  const data = b.usedUp.filter((k) => DATA_KINDS.includes(k));
  let text: string | null = null;
  if (data.length) {
    const which = data.length === 2 ? "CoinGecko and Helius" : data[0] === "helius_credits" ? "Helius" : "CoinGecko";
    text = `Chief has used today's shared ${which} budget. Looks at wallets, hourly checks, Why? and trade quotes pause until ${at}, when the day's budget starts again.`;
  } else if (v.who === "visitor" && !b.visitors.open) {
    text = `Looks without signing in have used their share of today's budget (${Math.round(b.visitors.share * 100)}%). Sign in with your wallet to keep going, or come back ${at.startsWith("tomorrow") ? at : `at ${at}`}.`;
  } else if (b.usedUp.includes("claude_usd")) {
    text = `Chief has used today's Claude budget, so it writes in plain wording until ${at}. Every number is the same.`;
  }
  if (!text) return null;
  return (
    <p className="budget-notice" role="status">
      {text}
    </p>
  );
}

/** "Your limits": every limit for this person (signed in or not), with its count and reset time, in a list they open. */
export function YourLimits({ me }: { me: string | null }) {
  const v = useLimits();
  const now = useNow(30_000);
  // Signing in or out changes who is counted: read the counts again.
  useEffect(() => {
    void refreshLimits();
  }, [me]);
  if (!v) return null;
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  return (
    <details className="your-limits">
      <summary>Your limits</summary>
      <p className="your-limits-who">
        {v.who === "wallet"
          ? "Counted for your signed-in wallet. Only uses that did work count: a refused request, or an answer that was still fresh, is given back."
          : "Counted for your network (you're not signed in). Signing in gives you more. Only uses that did work count."}
      </p>
      <ul>
        {v.limits.map((l) => (
          <li key={l.key} data-limit={l.key}>
            <span className="your-limits-k">{l.label}</span> <span>{limitLine(l, now)}</span>
          </li>
        ))}
        {v.who === "visitor" && (
          <li data-limit="visitor_share">
            <span className="your-limits-k">Shared budget for people not signed in</span>{" "}
            <span>
              {pct(Math.min(v.budget.visitors.usedShare, v.budget.visitors.share))} of {pct(v.budget.visitors.share)} used today, {resetsPhrase(v.budget.resetsAt, now)}
            </span>
          </li>
        )}
        <li data-limit="new_agents">
          <span className="your-limits-k">New wallets Chief can still start today, for everyone</span>{" "}
          <span>
            {v.budget.newAgents.left} of {v.budget.newAgents.limit}, {resetsPhrase(v.budget.newAgents.resetsAt, now)}
          </span>
        </li>
      </ul>
    </details>
  );
}
