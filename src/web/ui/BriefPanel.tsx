// "Since you last looked": at most three short lines about what changed (Claude's wording, every number filled in by
// code, or plain template lines), never repeating the total the page already leads with, then the market in one line.
// The time span is shown in the reader's own time zone.
import { wholeDollars } from "../../core/detectors/format";
import type { MarketMood } from "../../core/types";
import { useChief } from "../live/ChiefProvider";
import { useNow } from "./shared";
import { Skeleton } from "./kit";
import { briefLines } from "./format";
import { maskSpam, spamSymbols } from "./spam";
import { briefLinesBeyond, headlineOf } from "../findings";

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
  // A mover the headline above already tells gets no second line here.
  const lines = b ? briefLines(briefLinesBeyond(b, headlineOf(state), state.portfolio?.holdings)).map((l) => wholeDollars(maskSpam(l, spam))) : [];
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

/** The market's mood in a plain word, from its fear-and-greed label ("Extreme Fear" → "very fearful"). */
export function moodWord(label: string): string | null {
  const l = label.trim().toLowerCase();
  if (!l) return null;
  const very = /extreme/.test(l) ? "very " : "";
  if (/fear/.test(l)) return `${very}fearful`;
  if (/greed/.test(l)) return `${very}greedy`;
  if (/neutral/.test(l)) return "calm";
  return null;
}

/** "SOL is below its usual level." from the desk's line ("SOL below its 50-day average, +0.8% over 7 days; ..."). */
export function solLevel(why: string): string | null {
  const m = why.match(/\bSOL (?:is |trades |sits )?(below|above) its \d+-day average/i);
  return m ? `SOL is ${m[1]!.toLowerCase()} its usual level.` : null;
}

/** The market in one plain line, credited to Bumpwise Traders; the desk's own words stay in the tooltip. bare: on its
 * own, outside the brief's box. */
function MarketLine({ m, bare = false }: { m: MarketMood; bare?: boolean }) {
  const word = moodWord(m.fearGreedLabel);
  const sol = solLevel(m.why);
  const tip = [m.fearGreed !== null ? `Fear and greed: ${m.fearGreed} of 100 (${m.fearGreedLabel})` : null, m.why].filter(Boolean).join(". ");
  return (
    <p className={`mood ${bare ? "mood-bare" : ""}`} title={tip || undefined}>
      <span className={`mood-dot ${m.label}`} aria-hidden="true" />
      <span>
        <strong>{word ? `Market mood: ${word}.` : "Market mood today."}</strong>
        {sol ? ` ${sol}` : ""} ·{" "}
        <a href="https://bumpwise.dev" target="_blank" rel="noreferrer">
          read by Bumpwise Traders
        </a>
      </span>
    </p>
  );
}
