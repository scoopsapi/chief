// The limits, shown where they apply: a count under each limited button, a "Your limits" list anyone can open, and a
// plain notice when the day's shared budget is used up. Every number comes from GET /api/limits (src/web/limits.ts).
import { useEffect } from "react";
import { DATA_KINDS, limitLine, limitWorthShowing, localTime, refreshLimits, resetsPhrase, useLimits, type LimitKey } from "../limits";
import { useNow } from "./shared";
import { Icon } from "./icons";

/** Beside Check now on an example wallet (the demo or a sample): opening one is free, so there is no count to show. */
export function ExampleFreeNote() {
  return (
    <p className="limit-note" data-limit="example">
      Example wallets are free to open.
    </p>
  );
}

/**
 * "4 of 10 left this hour, resets at 3:00 PM" beside one limited action, when it matters (limitWorthShowing): a
 * once-a-day action, a low count, or used up. Nothing when the allowance is comfortable or there is no such limit.
 */
export function LimitNote({ k, className = "", unused }: { k: LimitKey; className?: string; unused?: (limit: number) => string }) {
  const v = useLimits();
  const now = useNow(30_000);
  const l = v?.limits.find((x) => x.key === k);
  if (!l || !limitWorthShowing(l, now)) return null;
  // Before any of it is used, `unused` says the limit in plain words ("You can look at up to 3 wallets a day.") in place
  // of a counter ("3 of 3 left today").
  const fresh = !!unused && (l.used === 0 || Date.parse(l.resetsAt) <= now);
  return (
    <p className={`limit-note ${l.used >= l.limit ? "limit-out" : ""} ${className}`} data-limit={k}>
      {fresh ? unused!(l.limit) : limitLine(l, now)}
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
  let title = `Chief is resting until ${at}`;
  if (data.length) {
    const which = data.length === 2 ? "CoinGecko and Helius" : data[0] === "helius_credits" ? "Helius" : "CoinGecko";
    text = `Chief has used today's shared ${which} budget. Looks at wallets, the regular checks, Why? and trade quotes pause until ${at}, when the day's budget starts again.`;
  } else if (!b.lookOthers.open) {
    title = `Looks at other wallets rest until ${at}`;
    text = `Looks at wallets other than your own have used their share of today's budget (${Math.round(b.lookOthers.share * 100)}%). They start again ${at.startsWith("tomorrow") ? at : `at ${at}`}.${v.who === "wallet" ? " Your own wallet keeps working." : " Signed-in owners' own wallets keep working."}`;
  } else if (b.usedUp.includes("claude_usd")) {
    title = `Plain wording until ${at}`;
    text = `Chief has used today's Claude budget, so it writes in plain wording until ${at}. Every number is the same.`;
  }
  if (!text) return null;
  return (
    <div className="budget-wrap" role="status">
      <div className="notice notice-rest">
        <Icon name="clock" />
        <div>
          <p className="notice-t">{title}</p>
          <p className="budget-notice">{text}</p>
        </div>
      </div>
    </div>
  );
}

/** "Your limits": every limit for this person (signed in or not), with its count and reset time, in a list they open. */
export function YourLimits({ me, open }: { me: string | null; open?: boolean }) {
  const v = useLimits();
  const now = useNow(30_000);
  // Signing in or out changes who is counted: read the counts again.
  useEffect(() => {
    void refreshLimits();
  }, [me]);
  if (!v) return null;
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  return (
    <details className="your-limits" open={open || undefined}>
      <summary>Your limits</summary>
      <p className="your-limits-who">
        {v.who === "wallet"
          ? "Counted for your signed-in wallet, by UTC day. Each look, Why? or order reading is saved: opening it again that day is free and not counted. Example wallets are free to open."
          : "Counted for your network (you're not signed in), by UTC day. Each look is saved: opening it again today is free. Example wallets are free to open. Signing in gives you more."}
      </p>
      <ul>
        {v.limits.map((l) => (
          <li key={l.key} data-limit={l.key}>
            <span className="your-limits-k">{l.label}</span> <span>{limitLine(l, now)}</span>
          </li>
        ))}
        <li data-limit="look_others">
          <span className="your-limits-k">Shared budget for looks at other wallets, everyone together</span>{" "}
          <span>
            {pct(Math.min(v.budget.lookOthers.usedShare, v.budget.lookOthers.share))} of {pct(v.budget.lookOthers.share)} used today, {resetsPhrase(v.budget.resetsAt, now)}
          </span>
        </li>
      </ul>
    </details>
  );
}
