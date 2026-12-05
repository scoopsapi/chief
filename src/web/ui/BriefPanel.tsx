// "Since you last looked": at most three short lines about what changed (Claude's wording, every number filled in by
// code, or plain template lines), never repeating the total the page already leads with, then the market in one line.
// The time span is shown in the reader's own time zone.
import { useChief } from "../live/ChiefProvider";
import { useNow } from "./shared";
import { Skeleton } from "./kit";

function sinceText(iso: string, now: number) {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const days = Math.floor((new Date(now).setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86400_000);
  if (days <= 0) return `today, ${time}`;
  if (days === 1) return `yesterday, ${time}`;
  if (days < 7) return `${d.toLocaleDateString([], { weekday: "long" })}, ${time}`;
  return d.toLocaleDateString([], { day: "numeric", month: "long" });
}

/** A line that only restates the wallet's total ("Your wallet is $283.52."): the page already leads with it. */
const justTheTotal = (l: string) => /^your wallet is \$[\d,]+(\.\d+)?\.?$/i.test(l.trim());

/** The brief's lines, at most three, without repeats or a bare restatement of the total. */
export function briefLines(lines: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const l of lines) {
    const k = l.trim().toLowerCase();
    if (!k || seen.has(k) || justTheTotal(l)) continue;
    seen.add(k);
    out.push(l.trim());
    if (out.length === 3) break;
  }
  return out;
}

export function BriefPanel() {
  const { state, kind } = useChief();
  const now = useNow(60_000);
  const b = state?.brief;
  if (!state)
    return (
      <section className="c-card brief-panel" aria-label="Since you last looked">
        <Skeleton kind="lines" count={3} label="Loading what changed" />
      </section>
    );
  const title = kind !== "own" ? "Over the last 24 hours" : b?.since ? "Since you last looked" : "Your wallet today";
  const lines = b ? briefLines(b.lines) : [];
  const m = state.market && Date.now() - Date.parse(state.market.at) < 3 * 3600_000 ? state.market : null;
  return (
    <section className="c-card brief-panel" aria-labelledby="brief-panel-h">
      <div className="brief-top">
        <h2 id="brief-panel-h" className="brief-t">
          {title}
        </h2>
        {b?.since && kind === "own" && <span className="brief-since">{sinceText(b.since, now)}</span>}
      </div>
      {!b ? (
        <p className="brief-wait">{state.currentRun ? "Chief is looking at this wallet now; this follows in a moment." : "This comes with Chief's first look at this wallet."}</p>
      ) : lines.length === 0 ? (
        <p className="brief-wait">Nothing else stands out.</p>
      ) : (
        <ul className="brief-lines">
          {lines.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ul>
      )}
      {m && (
        <p className="mood" title={m.fearGreed !== null ? `Fear and greed: ${m.fearGreed} of 100` : undefined}>
          <span className={`mood-dot ${m.label}`} aria-hidden="true" />
          <span>
            <strong>Market: {m.fearGreedLabel}</strong> · {m.why.replace(/\.$/, "")} ·{" "}
            <a href="https://bumpwise.dev" target="_blank" rel="noreferrer">
              read by Bumpwise Traders
            </a>
          </span>
        </p>
      )}
    </section>
  );
}
