// "Since you last looked": at most three short lines about what changed (Claude's wording, every number filled in by
// code, or plain template lines), never repeating the total the page already leads with, then the market in one line.
// The time span is shown in the reader's own time zone.
import type { MarketMood } from "../../core/types";
import { useChief } from "../live/ChiefProvider";
import { useNow } from "./shared";
import { Skeleton } from "./kit";
import { briefLines } from "./format";
import { maskSpam, spamSymbols } from "./spam";

function sinceText(iso: string, now: number) {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const days = Math.floor((new Date(now).setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86400_000);
  if (days <= 0) return `today, ${time}`;
  if (days === 1) return `yesterday, ${time}`;
  if (days < 7) return `${d.toLocaleDateString([], { weekday: "long" })}, ${time}`;
  return d.toLocaleDateString([], { day: "numeric", month: "long" });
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
  const spam = spamSymbols(state);
  const lines = b ? briefLines(b.lines).map((l) => maskSpam(l, spam)) : [];
  const m = state.market && Date.now() - Date.parse(state.market.at) < 3 * 3600_000 ? state.market : null;
  // A brief with nothing to say beyond the total gets no box: only the market line, when there is one.
  if (b && lines.length === 0) return m ? <MarketLine m={m} bare /> : null;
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
      {m && <MarketLine m={m} />}
    </section>
  );
}

/** The market in one line, credited to Bumpwise Traders. bare: on its own, outside the brief's box. */
function MarketLine({ m, bare = false }: { m: MarketMood; bare?: boolean }) {
  return (
    <p className={`mood ${bare ? "mood-bare" : ""}`} title={m.fearGreed !== null ? `Fear and greed: ${m.fearGreed} of 100` : undefined}>
      <span className={`mood-dot ${m.label}`} aria-hidden="true" />
      <span>
        <strong>Market: {m.fearGreedLabel}</strong> · {m.why.replace(/\.$/, "")} ·{" "}
        <a href="https://bumpwise.dev" target="_blank" rel="noreferrer">
          read by Bumpwise Traders
        </a>
      </span>
    </p>
  );
}
