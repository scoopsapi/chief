// The housekeeping counter of SOL recovered, the memory panel and the check-in timeline.
import { useEffect, useRef, useState } from "react";
import type { MemoryRule } from "../../core/types";
import { DEFAULT_THRESHOLDS } from "../../core/types";
import { useChief } from "../live/ChiefProvider";
import { INSIDE, useNow, useView } from "./shared";
import { ago, clock, clockDated, eventText, LAMPORTS, money, until } from "./format";
import { checkInLineForOther } from "../../core/checkin";
import { checkedOf, checkKinds } from "../findings";
import { solPriceOf } from "./cardMoney";
import { solscanTx } from "../config";
import { errorText } from "../wallet";

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Counts from the old value to the new one, so a signed reclaim visibly ticks up. */
function useTicker(target: number, duration = 1400) {
  const [shown, setShown] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    if (from.current === target || reduced()) {
      from.current = target;
      setShown(target);
      return;
    }
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / duration);
      const e = 1 - Math.pow(1 - k, 3);
      setShown(a + (target - a) * e);
      if (k < 1) raf = requestAnimationFrame(step);
      else from.current = target;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, duration]);
  return shown;
}

export function Counter() {
  const { state, source } = useChief();
  const { sources } = useView();
  const lamports = state?.reclaimedLamports ?? 0;
  const shown = useTicker(lamports);
  const prev = useRef(lamports);
  const [delta, setDelta] = useState<number | null>(null);
  useEffect(() => {
    if (lamports > prev.current) {
      setDelta(lamports - prev.current);
      const t = setTimeout(() => setDelta(null), 4000);
      prev.current = lamports;
      return () => clearTimeout(t);
    }
    prev.current = lamports;
  }, [lamports]);
  const lastSigned = [...(state?.cards ?? [])].reverse().find((c) => c.kind === "reclaim" && c.status === "signed" && c.signature);
  const solPrice = solPriceOf(state?.portfolio?.holdings);
  return (
    <section className={`counter ${delta !== null ? "counter-glow" : ""}`} aria-label="SOL you got back with Chief">
      <p className="counter-k">You've got back with Chief</p>
      <p className="counter-v" aria-live="polite">
        <span className="counter-n">{(shown / LAMPORTS).toFixed(4)}</span>
        <span className="counter-u">SOL</span>
        {delta !== null && <span className="counter-delta">+{(delta / LAMPORTS).toFixed(4)}</span>}
      </p>
      {solPrice !== null && lamports > 0 && <p className="counter-usd">{money((lamports / LAMPORTS) * solPrice)} at today's price</p>}
      {sources && <span className="fact-src">our sum of your signed clean-ups (simulateTransaction + confirmed signature)</span>}
      <p className="counter-sub">
        {lastSigned?.signature && source === "mock" ? (
          "Sample data: signing is simulated and nothing is sent."
        ) : lastSigned?.signature ? (
          <a href={solscanTx(lastSigned.signature)} target="_blank" rel="noreferrer">
            Last clean-up on Solscan ↗
          </a>
        ) : (
          "The small SOL deposit in each closed account comes straight back to you."
        )}
      </p>
    </section>
  );
}

const BAR_DEFAULT: Record<string, { def: number; fmt: (v: number) => string }> = {
  "bar:reclaim": { def: DEFAULT_THRESHOLDS.reclaimMinSol, fmt: (v) => `${v.toFixed(4)} SOL` },
  "bar:exit": { def: DEFAULT_THRESHOLDS.exitMinPositionUsd, fmt: (v) => `$${v.toFixed(2)}` },
  "bar:trim": { def: DEFAULT_THRESHOLDS.trimMinMultiple, fmt: (v) => `${v.toFixed(1)}×` },
};

function Rule({ r, now }: { r: MemoryRule; now: number }) {
  const { actions } = useChief();
  const { sources } = useView();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fresh = now - Date.parse(r.createdAt) < 120_000;
  const bar = BAR_DEFAULT[r.key];
  const ratio = bar && r.value ? r.value / bar.def : null;
  return (
    <li className={`rule ${fresh ? "rule-new" : ""}`}>
      <div className="rule-main">
        <p className="rule-text">
          {fresh && <span className="pill pill-new">New</span>}
          {r.text}
        </p>
        <p className="rule-why">
          {r.why}
          {r.until ? ` · for ${until(r.until, now)} more` : ""}
        </p>
        {bar && r.value !== undefined && ratio && (
          <div className="bar" aria-label={`Bar raised from ${bar.fmt(bar.def)} to ${bar.fmt(r.value)}`}>
            {/* Scale: four times the default, so each 1.5× raise visibly pushes the fill further right. */}
            <div className="bar-track">
              <span className="bar-now" style={{ width: `${Math.min(100, (ratio / 4) * 100)}%` }} />
              <span className="bar-def" style={{ left: "25%" }} title="our default" />
            </div>
            <span className="bar-legend mono">
              {bar.fmt(bar.def)} → <strong>{bar.fmt(r.value)}</strong> ({ratio.toFixed(2).replace(/\.?0+$/, "")}×)
            </span>
          </div>
        )}
        {sources && <span className="fact-src">our rule, kept in this wallet's agent · {r.key}</span>}
        {err && <p className="err">{err}</p>}
      </div>
      <button
        className="btn btn-small btn-ghost"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setErr(null);
          try {
            await actions.forgetRule(r.key);
          } catch (e) {
            setErr(errorText(e));
            setBusy(false);
          }
        }}
        aria-label={`Forget: ${r.text}`}
      >
        Forget
      </button>
    </li>
  );
}

export function Memory() {
  const { state } = useChief();
  const now = useNow(10_000);
  const rules = state?.memory ?? [];
  return (
    <section className="memory" aria-labelledby="memory-h">
      <h3 id="memory-h" className="panel-h">
        What Chief remembers
      </h3>
      <p className="panel-sub">From the cards you set aside. Forget any of them whenever you like.</p>
      {rules.length === 0 ? (
        <p className="muted">Nothing yet. When you set a card aside, Chief remembers why here.</p>
      ) : (
        <ul className="rules">
          {rules.map((r) => (
            <Rule key={r.key} r={r} now={now} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** "Watching 34 tokens live": the agent's live watch between its checks every 4 hours, and the last move it noticed. */
export function WatchStatus() {
  const { state } = useChief();
  const { sources } = useView();
  const now = useNow(15_000);
  const w = state?.watch;
  if (!w) return null;
  if (w.mode === "off" || w.tokens === 0)
    return (
      <p className="watch watch-off">
        <span className="watch-dot" aria-hidden="true" /> Chief looks every 4 hours.
      </p>
    );
  return (
    <p className="watch" aria-live="polite">
      <span className="watch-dot" aria-hidden="true" />
      <span>
        Watching {w.tokens} token{w.tokens === 1 ? "" : "s"} live
      </span>
      {w.lastEventAt && (
        <span className="watch-last">
          · last sharp move {ago(w.lastEventAt, now)}
          {w.lastEvent ? `: ${w.lastEvent}` : ""}
        </span>
      )}
      {INSIDE && <span className="watch-mode">{w.mode === "stream" ? "streaming" : "polling"}</span>}
      {sources && <span className="fact-src">the agent's own watch · {w.mode}</span>}
    </p>
  );
}

/**
 * The check-ins. `mine`: the reader is this wallet's owner; on anyone else's wallet a stored line never says "you"
 * (core/checkin.ts checkInLineForOther).
 */
export function Timeline({ mine = true, chart = true }: { mine?: boolean; chart?: boolean }) {
  const { state } = useChief();
  const now = useNow(30_000);
  const [all, setAll] = useState(false);
  const runs = state?.timeline ?? [];
  if (!runs.length)
    return (
      <section className="timeline" aria-labelledby="tl-h">
        <h3 id="tl-h" className="panel-h">
          Check-ins
        </h3>
        <p className="muted">The first check-in will appear here.</p>
      </section>
    );
  const t0 = Math.min(...runs.map((r) => Date.parse(r.at)), now - 3 * 3600_000);
  const span = Math.max(1, now - t0);
  const maxCards = Math.max(1, ...runs.map((r) => r.cards));
  // Newest first, whatever order the runs were stored in.
  const list = [...runs].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const shown = all ? list : list.slice(0, 5);
  // Counted the same way as the side line and the caught strip (checkedOf): every check-in, since the earliest one.
  const checked = checkedOf(state)!;
  const kinds = checkKinds(checked);
  // Timeline entries carry no event detail; the runs the page holds in full do.
  const eventOf = (runId: string) => [state?.currentRun, state?.lastRun].find((x) => x?.id === runId && x.event)?.event;
  const said = (headline: string) => (mine ? headline : checkInLineForOther(headline));
  return (
    <section className="timeline" aria-labelledby="tl-h">
      <h3 id="tl-h" className="panel-h">
        Check-ins
      </h3>
      <p className="panel-sub">
        {`${checked.count} check-in${checked.count > 1 ? "s" : ""} since ${clockDated(checked.since, now)}`}
        {kinds ? `: ${kinds}` : ""}. Each one looks at every holding.
      </p>
      {chart && (
      <>
      <div className="strip" role="img" aria-label={`${runs.length} runs, ${runs.filter((r) => r.cards > 0).length} found something`}>
        {runs.map((r) => {
          const x = ((Date.parse(r.at) - t0) / span) * 100;
          const h = r.cards ? 28 + (r.cards / maxCards) * 72 : 12;
          return (
            <span
              key={r.runId}
              className={`stem ${r.cards ? "stem-on" : ""} ${r.trigger === "event" ? "stem-ev" : ""}`}
              style={{ left: `${x}%`, height: `${h}%` }}
              title={`${clockDated(r.at, now)}${r.trigger === "event" ? " · woke on a move" : ""}: ${said(r.headline)}`}
            />
          );
        })}
        <span className="strip-now" style={{ left: "100%" }} aria-hidden="true" />
      </div>
      <div className="strip-axis mono" aria-hidden="true">
        <span>{clockDated(new Date(t0).toISOString(), now)}</span>
        <span>now</span>
      </div>
      </>
      )}
      <ol className="runs">
        {shown.map((r) => {
          const ev = r.trigger === "event" ? eventOf(r.runId) : undefined;
          return (
            <li key={r.runId} className={`run ${r.cards ? "" : "run-quiet"} ${r.trigger === "event" ? "run-ev" : ""}`}>
              <span className="run-time mono">{clock(r.at)}</span>
              <span className="run-head">
                {r.trigger === "event" && <span className="run-ev-tag">{ev ? `Woke on ${eventText(ev)}` : "Woke on a move"}</span>}
                {said(r.headline)}
              </span>
              <span className="run-meta">
                {r.trigger === "schedule"
                  ? "regular check"
                  : r.trigger === "run_now"
                    ? "checked now"
                    : r.trigger === "event"
                      ? "woke on a move"
                      : "look"}
              </span>
            </li>
          );
        })}
      </ol>
      {list.length > 5 && (
        <button className="btn btn-link" onClick={() => setAll((a) => !a)} aria-expanded={all}>
          {all ? "Show fewer" : `Show all ${list.length}`}
        </button>
      )}
      <p className="sr-only">Latest run {ago(list[0]!.at, now)}.</p>
    </section>
  );
}
