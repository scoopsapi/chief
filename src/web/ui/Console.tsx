import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { GuardrailBlock, RunStage, RunSummary } from "../../core/types";
import type { CallRecord, InFlightCall } from "../live/types";
import { isInvestigation } from "../live/types";
import { useChief } from "../live/ChiefProvider";
import { CgAttribution, SourceTag, useNow, useView } from "./shared";
import { age, ago, clock, eventText, movePct, ms, windowText } from "./format";
import { errorText } from "../wallet";
import { refreshLimits } from "../limits";
import { ExampleFreeNote, LimitNote } from "./Limits";
import { isExampleWallet } from "../config";

const STAGES: { id: RunStage; label: string }[] = [
  { id: "look", label: "Look" },
  { id: "detect", label: "Detect" },
  { id: "decide", label: "Decide" },
  { id: "build", label: "Build" },
  { id: "remember", label: "Remember" },
];
const TRIGGER: Record<RunSummary["trigger"], string> = { schedule: "regular check", run_now: "run now", peek: "read-only look", event: "woke on a move" };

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
export function Path({ p }: { p: string }) {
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

const statusText = (s: CallRecord["status"]) => (typeof s === "number" ? String(s) : s);
const isBad = (c: CallRecord) => c.status === "timeout" || c.status === "error" || (typeof c.status === "number" && c.status >= 400);

export function CallRow({ c, now, focused }: { c: CallRecord; now: number; focused: boolean }) {
  const inv = isInvestigation(c);
  const bad = isBad(c);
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
        {/* Claude's own calls carry the model and what it cost; failures carry the provider's reason. */}
        {c.note && (c.source === "claude" || bad) && <span className="row-note">{c.note}</span>}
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

/** Several calls to one endpoint (e.g. 22 batches of token prices) shown as one row that opens into the calls. */
export function CallGroup({ calls, now, focused }: { calls: CallRecord[]; now: number; focused: string | null }) {
  const [open, setOpen] = useState(false);
  const holdsFocus = focused !== null && calls.some((c) => c.id === focused);
  const expanded = open || holdsFocus;
  // Stay open after the highlight fades, so the call a chip pointed at does not vanish again.
  useEffect(() => {
    if (holdsFocus) setOpen(true);
  }, [holdsFocus]);
  const first = calls[0]!;
  const bad = calls.filter(isBad).length;
  const cached = calls.filter((c) => c.cached).length;
  const slowest = Math.max(...calls.map((c) => c.ms));
  // "prices and liquidity for 30 tokens" ×22 → "prices and liquidity for 631 tokens"
  const m = first.label.match(/^(.*?)(\d+)(\s+\w+)$/);
  const total = m ? calls.reduce((n, c) => n + Number(c.label.match(/(\d+)\s+\w+$/)?.[1] ?? 0), 0) : 0;
  const label = m ? `${m[1]}${total}${m[3]}` : first.label;
  return (
    <li className={`group ${expanded ? "group-open" : ""}`}>
      <button type="button" className="row row-group" onClick={() => setOpen((o) => !o)} aria-expanded={expanded}>
        <SourceTag source={first.source} />
        <span className="row-main">
          <span className="row-label">
            {label} <span className="group-n">{calls.length} calls</span>
          </span>
          <span className="row-path mono">
            <span className="row-id">
              {first.id} … {calls[calls.length - 1]!.id}
            </span>{" "}
            <Path p={first.path} />
          </span>
        </span>
        <span className="row-meta mono">
          <span className={`row-status ${bad ? "is-bad" : ""}`}>{bad ? `${bad} failed` : "all ok"}</span>
          <span className="row-ms">{cached === calls.length ? "cache" : `≤ ${ms(slowest)}`}</span>
          <span className="row-age">{age(first.at, now)}</span>
        </span>
        <span className="group-chev" aria-hidden="true">
          ▾
        </span>
      </button>
      {expanded && (
        <ol className="group-rows">
          {calls.map((c) => (
            <CallRow key={c.id} c={c} now={now} focused={focused === c.id} />
          ))}
        </ol>
      )}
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
        <span className="row-status">{waited > 2500 ? "waiting" : "asking"}</span>
        <span className="row-ms">{ms(Math.max(0, waited))}</span>
        <span className="row-age">{waited > 2500 ? "slow, still waiting" : ""}</span>
      </div>
    </li>
  );
}

/** Guardrail blocks grouped by rule: a run on a busy wallet can hold back a hundred tokens or more. */
export function Blocks({ blocks }: { blocks: GuardrailBlock[] }) {
  const [all, setAll] = useState(false);
  const groups = useMemo(() => {
    const m = new Map<string, GuardrailBlock[]>();
    for (const b of blocks) m.set(b.rule, [...(m.get(b.rule) ?? []), b]);
    return [...m.values()].sort((a, b) => b.length - a.length);
  }, [blocks]);
  const shown = all ? groups : groups.slice(0, 4);
  return (
    <li className="blocks">
      <p className="blocks-h">
        Held back by our rules · {blocks.length} token{blocks.length === 1 ? "" : "s"}
      </p>
      <ul>
        {shown.map((g) => (
          <li key={g[0]!.rule} className="block">
            <span className="block-x" aria-hidden="true">
              ✕
            </span>
            <span>
              {g[0]!.detail}
              {g.length > 1 && <span className="block-more"> And {g.length - 1} more like it.</span>}
            </span>
          </li>
        ))}
      </ul>
      {groups.length > 4 && (
        <button type="button" className="btn btn-link blocks-toggle" onClick={() => setAll((a) => !a)} aria-expanded={all}>
          {all ? "Fewer" : `${groups.length - 4} more kind${groups.length - 4 > 1 ? "s" : ""} of hold`}
        </button>
      )}
    </li>
  );
}

type Item = { kind: "call"; c: CallRecord } | { kind: "group"; calls: CallRecord[] };

/** Calls to the same endpoint with the same kind of label (three or more) fold into one group, placed at the first. */
export function fold(calls: CallRecord[]): Item[] {
  const key = (c: CallRecord) => `${c.source} ${c.path} ${c.label.replace(/\d+/g, "#")}`;
  const counts = new Map<string, number>();
  for (const c of calls) counts.set(key(c), (counts.get(key(c)) ?? 0) + 1);
  const items: Item[] = [];
  const placed = new Map<string, CallRecord[]>();
  for (const c of calls) {
    const k = key(c);
    if ((counts.get(k) ?? 0) < 3) {
      items.push({ kind: "call", c });
      continue;
    }
    const g = placed.get(k);
    if (g) g.push(c);
    else {
      const list = [c];
      placed.set(k, list);
      items.push({ kind: "group", calls: list });
    }
  }
  return items;
}

export function Console() {
  const { state, actions, source, kind, wallet } = useChief();
  const { focused } = useView();
  const running = !!state?.currentRun;
  const now = useNow(running ? 100 : 5000);
  const run = state?.currentRun ?? state?.lastRun ?? null;
  const inFlight = running ? (state?.inFlight ?? []) : [];
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // While a run plays, every call shows on its own so the console visibly fills; finished runs fold repeats.
  const items = useMemo<Item[]>(() => (running ? (run?.calls ?? []).map((c) => ({ kind: "call" as const, c })) : fold(run?.calls ?? [])), [running, run?.calls]);

  // While a run plays, keep the newest call in view inside the console (desktop, where the list scrolls on its own).
  const list = useRef<HTMLOListElement>(null);
  const rowCount = (run?.calls.length ?? 0) + inFlight.length + (run?.blocks.length ?? 0);
  useEffect(() => {
    const el = list.current;
    if (running && el && el.scrollHeight > el.clientHeight + 4) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [running, rowCount]);
  useEffect(() => {
    if (running) setNote(null);
  }, [running]);

  async function runNow() {
    setAsking(true);
    setNote(null);
    try {
      const r = await actions.runNow();
      if (!r.started) setNote(r.reason ? `Not started: ${r.reason}.` : "Not started.");
    } catch (e) {
      setNote(`Run now failed: ${errorText(e)}`);
    } finally {
      setAsking(false);
      void refreshLimits();
    }
  }

  const head = (
    <header className="console-head">
      <div>
        <h2 id="console-h" className="panel-h">
          Run console
        </h2>
        {run && (
          <p className="console-sub">
            {running ? (
              <>
                <span className="live-dot" aria-hidden="true" /> Running now · {run.event ? `woke on ${eventText(run.event)}` : TRIGGER[run.trigger]} · {ms(now - Date.parse(run.startedAt))} ·{" "}
                <span className="mono">
                  {run.calls.length} answered{inFlight.length ? ` · ${inFlight.length} waiting` : ""}
                </span>
              </>
            ) : (
              <>
                Last run {ago(run.finishedAt ?? run.startedAt, now)} · {run.trigger === "event" && run.event ? `woke on ${eventText(run.event)}` : TRIGGER[run.trigger]} · {clock(run.startedAt)}
              </>
            )}
          </p>
        )}
      </div>
      {(source === "live" || source === "mock") && (
        <div className="console-run">
          <button className="btn btn-small" onClick={runNow} disabled={running || asking}>
            {running ? "Running…" : asking ? "Starting…" : "Run now"}
          </button>
          {source === "live" && (kind !== "own" && isExampleWallet(wallet) ? <ExampleFreeNote /> : <LimitNote k={kind === "own" ? "run_now" : "looks"} />)}
        </div>
      )}
    </header>
  );

  const wake =
    run?.trigger === "event" && run.event ? (
      <p className={`wake ${run.event.changePct < 0 ? "wake-down" : ""}`}>
        <span className="wake-pulse" aria-hidden="true" />
        <span>
          <strong>Woke on a move.</strong> {run.event.symbol ?? "A token"} moved <span className="wake-pct">{movePct(run.event.changePct)}</span> in {windowText(run.event.windowMinutes)}, so I
          looked now instead of waiting for the next check.
        </span>
      </p>
    ) : null;

  if (!run) {
    return (
      <section className={`panel console ${asking ? "is-running" : ""}`} aria-labelledby="console-h">
        {head}
        <p className="muted console-empty">{source === "connecting" ? "Connecting to the agent…" : asking ? "Starting the first run…" : "No run yet. Run now starts the first look."}</p>
        {note && (
          <p className="console-note" role="status">
            {note}
          </p>
        )}
      </section>
    );
  }

  // Blocks come from the detect stage, so they sit just before Claude's first call (decide), or at the end.
  const firstAi = items.findIndex((it) => it.kind === "call" && it.c.source === "claude");
  const blocksAt = firstAi === -1 ? items.length : firstAi;
  const cgCredits = run.calls.filter((c) => c.source === "coingecko").reduce((n, c) => n + c.credits, 0);
  const helCredits = run.calls.filter((c) => c.source === "helius").reduce((n, c) => n + c.credits, 0);
  const blocks = run.blocks.length > 0 ? <Blocks blocks={run.blocks} /> : null;

  return (
    <section className={`panel console ${running ? "is-running" : ""}`} aria-labelledby="console-h">
      {head}
      {wake}
      <StageTrack stage={run.stage} live={running} />
      <p className="sr-only" aria-live="polite">
        {running ? `Stage: ${run.stage}` : `Run finished: ${run.headline ?? ""}`}
      </p>
      {note && (
        <p className="console-note" role="status">
          {note}
        </p>
      )}

      <ol className="rows" aria-label="Calls in this run" ref={list}>
        {items.map((it, i) => (
          <Fragment key={it.kind === "call" ? it.c.id : `g-${it.calls[0]!.id}`}>
            {i === blocksAt && blocks}
            {it.kind === "call" ? <CallRow c={it.c} now={now} focused={focused === it.c.id} /> : <CallGroup calls={it.calls} now={now} focused={focused} />}
          </Fragment>
        ))}
        {blocksAt === items.length && blocks}
        {inFlight.map((c) => (
          <WaitingRow key={c.id} c={c} now={now} />
        ))}
        {running && inFlight.length === 0 && (
          <li className="row row-think" aria-hidden="true">
            <span className="think-dots">
              <span />
              <span />
              <span />
            </span>
            <span className="row-label muted">{run.stage === "detect" ? "Checking every token against our rules…" : run.stage === "remember" ? "Saving the run…" : "Working…"}</span>
          </li>
        )}
      </ol>

      {!running && (
        <div className="console-sum">
          {run.headline && <p className="console-headline">{run.headline}</p>}
          {run.error && <p className="err">{run.error}</p>}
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
