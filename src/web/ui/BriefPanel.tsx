// "Since you last looked": a few lines about what changed, written by Claude with every number filled in by code (or
// plain template lines when little changed). The time span is shown in the reader's own time zone.
import { useChief } from "../live/ChiefProvider";
import { useNow } from "./shared";

function sinceText(iso: string, now: number) {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const days = Math.floor((new Date(now).setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86400_000);
  if (days <= 0) return `today at ${time}`;
  if (days === 1) return `yesterday at ${time}`;
  if (days < 7) return `${d.toLocaleDateString([], { weekday: "long" })} at ${time}`;
  return d.toLocaleDateString([], { day: "numeric", month: "long" });
}

export function BriefPanel() {
  const { state, kind } = useChief();
  const now = useNow(60_000);
  const b = state?.brief;
  if (!state) return null;
  const title = kind !== "own" ? "Over the last 24 hours" : b?.since ? "Since you last looked" : "Your wallet today";
  return (
    <section className="panel brief-panel" aria-labelledby="brief-panel-h">
      <div className="brief-panel-top">
        <h2 id="brief-panel-h" className="section-h">
          {title}
        </h2>
        {b?.since && kind === "own" && <span className="brief-since">{sinceText(b.since, now)}</span>}
      </div>
      {state.market && Date.now() - Date.parse(state.market.at) < 3 * 3600_000 && (
        <p className="mood">
          <span className={`mood-dot ${state.market.label}`} aria-hidden="true" />
          <strong>The market: {state.market.fearGreedLabel}</strong>
          {state.market.fearGreed !== null && <span className="mood-n">fear and greed {state.market.fearGreed}</span>}
          <span className="mood-why">{state.market.why}</span>
          <a className="mood-src" href="https://bumpwise.dev" target="_blank" rel="noreferrer">
            Market read by Bumpwise Traders
          </a>
        </p>
      )}
      {!b ? (
        <p className="brief-wait">{state.currentRun ? "Looking at your wallet now; the brief follows." : "The brief comes with the first look at this wallet."}</p>
      ) : (
        <>
          <ul className="brief-lines">
            {b.lines.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
          <p className="brief-by">{b.wording === "claude" ? "Written by Claude · every number filled in by code from CoinGecko data" : "Plain wording from our template · numbers from CoinGecko data"}</p>
        </>
      )}
    </section>
  );
}
