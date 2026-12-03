import { Fragment, useEffect, useRef } from "react";
import type { RunStage, RunSummary } from "../../core/types";
import type { CallRecord, InFlightCall } from "../live/types";
import { isInvestigation } from "../live/types";
import { useChief } from "../live/ChiefProvider";
import { CgAttribution, SourceTag, useNow, useView } from "./shared";
import { age, ago, clock, ms } from "./format";

const STAGES: { id: RunStage; label: string }[] = [
  { id: "look", label: "Look" },
  { id: "detect", label: "Detect" },
  { id: "decide", label: "Decide" },
  { id: "build", label: "Build" },
  { id: "remember", label: "Remember" },
];
const TRIGGER: Record<RunSummary["trigger"], string> = { schedule: "hourly run", run_now: "run now", peek: "read-only look" };

function StageTrack({ stage, live }: { stage: RunStage; live: boolean }) {
  const at = stage === "done" ? STAGES.length : STAGES.findIndex((s) => s.id === stage);
  return (
    <ol className="stages" aria-label="Run stages">
      {STAGES.map((s, i) => {
        const state = stage === "failed" && i === Math.max(0, at) ? "failed" : i < at ? "done" : i === at && live ? "now" : i === at ? "done" : "todo";
        return (
          <li key={s.id} className={`stage stage-${state}`} aria-current={state === "now" ? "step" : undefined}>
            <span className="stage-dot" aria-hidden="true" />
            <span className="stage-label">{s.label}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** Endpoint paths break after each slash on a narrow screen, not mid-word. */
function Path({ p }: { p: string }) {
  const parts = p.split("/");
  return (
    <>
      {parts.map((x, i) => (
        <Fragment key={i}>
          {i > 0 && (
            <>
              /<wbr />
            </>
          )}
          {x}
        </Fragment>
      ))}
    </>
  );
}

function statusText(s: CallRecord["status"]) {
  return typeof s === "number" ? String(s) : s;
}

function CallRow({ c, now, focused }: { c: CallRecord; now: number; focused: boolean }) {
  const inv = isInvestigation(c);
  const bad = c.status === "timeout" || c.status === "error" || (typeof c.status === "number" && c.status >= 400);
  return (
    <li id={`call-${c.id}`} tabIndex={-1} className={`row ${inv ? "row-inv" : ""} ${c.source === "claude" ? "row-ai" : ""} ${bad ? "row-bad" : ""} ${focused ? "row-focus" : ""}`}>
      <SourceTag source={c.source} />
      <div className="row-main">
        <span className="row-label">
          {inv && <span className="inv-badge">Claude asked</span>}
          {c.label}
        </span>
        <span className="row-path mono">
          <span className="row-id">{c.id}</span> <Path p={c.path} />
        </span>
      </div>
      <div className="row-meta mono">
        <span className={`row-status ${bad ? "is-bad" : ""}`}>{statusText(c.status)}</span>
        <span className="row-ms">{c.cached ? "cache" : ms(c.ms)}</span>
        <span className="row-age" title="How old this answer is">
          {c.cached ? `${age(c.at, now)} old` : age(c.at, now)}
        </span>
      </div>
    </li>
  );
}

function WaitingRow({ c, now }: { c: InFlightCall; now: number }) {
  const waited = now - Date.parse(c.startedAt);
  const inv = isInvestigation(c);
  return (
    <li className={`row row-wait ${inv ? "row-inv" : ""} ${c.source === "claude" ? "row-ai" : ""} ${waited > 2500 ? "row-slow" : ""}`}>
      <SourceTag source={c.source} />
      <div className="row-main">
        <span className="row-label">
          {inv && <span className="inv-badge">Claude asked</span>}
          {c.label}
        </span>
        <span className="row-path mono">
          <span className="row-id">{c.id}</span> <Path p={c.path} />
        </span>
        <span className="wait-bar" aria-hidden="true" />
      </div>
      <div className="row-meta mono">
        <span className="row-status">{waited > 2500 ? "waiting" : "…"}</span>
        <span className="row-ms">{ms(Math.max(0, waited))}</span>
        <span className="row-age">{c.note && waited > 2500 ? "slow, still waiting" : ""}</span>
      </div>
    </li>
  );
}

export function Console() {
  const { state, actions, source } = useChief();
  const { focused } = useView();
  const running = !!state?.currentRun;
  const now = useNow(running ? 100 : 5000);
  const run = state?.currentRun ?? state?.lastRun ?? null;
  const inFlight = running ? (state?.inFlight ?? []) : [];
  // While a run plays, keep the newest call in view inside the console (desktop, where the list scrolls on its own).
  const list = useRef<HTMLOListElement>(null);
  const rowCount = (run?.calls.length ?? 0) + inFlight.length + (run?.blocks.length ?? 0);
  useEffect(() => {
    const el = list.current;
    if (running && el && el.scrollHeight > el.clientHeight + 4) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [running, rowCount]);

  if (!run) {
    return (
      <section className="panel console" aria-labelledby="console-h">
        <h2 id="console-h" className="panel-h">
          Run console
        </h2>
        <p className="muted">{source === "connecting" ? "Connecting to the agent…" : "No run yet."}</p>
      </section>
    );
  }

  // Blocks come from the detect stage, so they sit just before Claude's first call (decide), or at the end.
  const firstAi = run.calls.findIndex((c) => c.source === "claude");
  const blocksAt = firstAi === -1 ? run.calls.length : firstAi;
  const cgCredits = run.calls.filter((c) => c.source === "coingecko").reduce((n, c) => n + c.credits, 0);
  const helCredits = run.calls.filter((c) => c.source === "helius").reduce((n, c) => n + c.credits, 0);
  const blocks = (
    <li className="blocks" key="blocks">
      <p className="blocks-h">Refused by our rules</p>
      <ul>
        {run.blocks.map((b, i) => (
          <li key={i} className="block">
            <span className="block-x" aria-hidden="true">
              ✕
            </span>
            {b.detail}
          </li>
        ))}
      </ul>
    </li>
  );

  return (
    <section className={`panel console ${running ? "is-running" : ""}`} aria-labelledby="console-h">
      <header className="console-head">
        <div>
          <h2 id="console-h" className="panel-h">
            Run console
          </h2>
          <p className="console-sub">
            {running ? (
              <>
                <span className="live-dot" aria-hidden="true" /> Running now · {TRIGGER[run.trigger]} · {ms(now - Date.parse(run.startedAt))}
              </>
            ) : (
              <>
                Last run {ago(run.finishedAt ?? run.startedAt, now)} · {TRIGGER[run.trigger]} · {clock(run.startedAt)}
              </>
            )}
          </p>
        </div>
        <button className="btn btn-small" onClick={() => actions.runNow()} disabled={running}>
          {running ? "Running…" : "Run now"}
        </button>
      </header>
      <StageTrack stage={run.stage} live={running} />
      <p className="sr-only" aria-live="polite">
        {running ? `Stage: ${run.stage}` : `Run finished: ${run.headline ?? ""}`}
      </p>

      <ol className="rows" aria-label="Calls in this run" ref={list}>
        {run.calls.map((c, i) => (
          <Fragment key={c.id}>
            {i === blocksAt && run.blocks.length > 0 && blocks}
            <CallRow c={c} now={now} focused={focused === c.id} />
          </Fragment>
        ))}
        {blocksAt === run.calls.length && run.blocks.length > 0 && blocks}
        {inFlight.map((c) => (
          <WaitingRow key={c.id} c={c} now={now} />
        ))}
      </ol>

      {!running && (
        <div className="console-sum">
          {run.headline && <p className="console-headline">{run.headline}</p>}
          {run.skipped.length > 0 && (
            <ul className="skipped">
              {run.skipped.map((s, i) => (
                <li key={i}>
                  {s.count > 1 ? `${s.count} ` : ""}
                  {s.reason}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <footer className="console-foot">
        <span className="mono">
          {run.calls.length} calls · CoinGecko {cgCredits} cr · Helius {helCredits} cr{run.costUsd > 0 ? ` · Claude $${run.costUsd.toFixed(3)}` : ""}
        </span>
        <CgAttribution />
      </footer>
    </section>
  );
}
