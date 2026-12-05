// The public receipt for one run: /r/<agentName>/<runId>?tx=<signature>. It fetches the run as the agent stored it,
// recomputes the log hash here in the browser, and, when a signed transaction is named, reads its memo from the chain.
// Three things must agree: the hash we compute, the hash the agent stored, and the 16 characters in the memo.
import { useEffect, useMemo, useState } from "react";
import type { RunSummary } from "../../core/types";
import { fetchRun } from "../api";
import { canonicalRunLog, memoFromChain, memoNamesRun, runLogHash, type Memo } from "../receipt";
import { solscanAccount, solscanTx } from "../config";
import { Blocks, CallGroup, CallRow, fold } from "./Console";
import { CgAttribution, useNow, useView } from "./shared";
import { ago, eventText, ms, shortAddr } from "./format";
import { errorText } from "../wallet";
import { refreshLimits } from "../limits";
import { LimitNote } from "./Limits";

type Check = { state: "pending" } | { state: "ok"; detail: string } | { state: "bad"; detail: string } | { state: "unknown"; detail: string };

function CheckRow({ title, check }: { title: string; check: Check }) {
  const icon = check.state === "ok" ? "✓" : check.state === "bad" ? "✕" : check.state === "pending" ? "…" : "?";
  return (
    <li className={`check check-${check.state}`}>
      <span className="check-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="check-main">
        <span className="check-title">{title}</span>
        <span className="check-detail">{check.state === "pending" ? "Checking…" : check.detail}</span>
      </span>
    </li>
  );
}

export function Receipt({ agentName, runId, tx }: { agentName: string; runId: string; tx: string | null }) {
  const [run, setRun] = useState<RunSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hash, setHash] = useState<string | null>(null);
  const [memo, setMemo] = useState<{ memo: Memo | null; error?: string } | null>(null);
  const [showText, setShowText] = useState(false);
  const { focused } = useView();
  const now = useNow(30_000);

  useEffect(() => {
    let off = false;
    fetchRun(agentName, runId)
      .then(async (r) => {
        if (off) return;
        setRun(r);
        const h = await runLogHash(r);
        if (!off) setHash(h);
      })
      .catch((e) => !off && setError(errorText(e)));
    return () => {
      off = true;
    };
  }, [agentName, runId]);

  useEffect(() => {
    if (!tx) return;
    let off = false;
    memoFromChain(tx)
      .then((m) => !off && setMemo({ memo: m }))
      .catch((e) => !off && setMemo({ memo: null, error: errorText(e) }))
      .finally(() => void refreshLimits());
    return () => {
      off = true;
    };
  }, [tx]);

  const items = useMemo(() => fold(run?.calls ?? []), [run?.calls]);

  if (error) {
    return (
      <main id="main" className="receipt">
        <section className="panel offline" role="alert">
          <p className="kicker">Receipt</p>
          <h1 className="offline-h">This receipt could not be loaded.</h1>
          <p className="offline-p">{error}</p>
          <a className="btn" href="/">
            Back to the start
          </a>
        </section>
      </main>
    );
  }

  const stored = run?.logHash ?? null;
  const hashCheck: Check = !run || !hash ? { state: "pending" } : !stored ? { state: "unknown", detail: "This run has no stored hash to compare with." } : hash === stored ? { state: "ok", detail: "The hash computed in your browser equals the one the agent stored." } : { state: "bad", detail: "The run's log does not produce the hash the agent stored." };
  const memoCheck: Check = !tx
    ? { state: "unknown", detail: "No transaction was named. A signed card's receipt link carries it." }
    : !memo || !hash
      ? { state: "pending" }
      : memo.error
        ? { state: "unknown", detail: `Could not read the transaction from here (${memo.error}). Open it on Solscan and compare its memo with the one below.` }
        : !memo.memo
          ? { state: "bad", detail: "The transaction carries no chief:v1 receipt memo." }
          : !memoNamesRun(memo.memo, runId)
            ? { state: "bad", detail: `The memo names a different run (${memo.memo.runId}).` }
            : hash.startsWith(memo.memo.h16)
              ? { state: "ok", detail: `The memo onchain reads "${memo.memo.raw}", and its hash matches this run.` }
              : { state: "bad", detail: `The memo onchain reads "${memo.memo.raw}", which does not match this run's hash.` };
  const allOk = hashCheck.state === "ok" && (memoCheck.state === "ok" || !tx);
  const anyBad = hashCheck.state === "bad" || memoCheck.state === "bad";

  return (
    <main id="main" className="receipt">
      <section className="brief">
        <p className="kicker">
          Receipt · run <span className="mono receipt-id">{runId}</span>
        </p>
        <h1 className="brief-h">
          {!run ? (
            "Loading the run…"
          ) : anyBad ? (
            "This receipt does not check out."
          ) : allOk ? (
            <>
              Hash matches <em>✓</em>
            </>
          ) : (
            "Checking this receipt…"
          )}
        </h1>
        {run && (
          <p className="brief-sub">
            What the agent saw and decided for{" "}
            <a href={solscanAccount(run.wallet)} target="_blank" rel="noreferrer" className="mono">
              {shortAddr(run.wallet)}
            </a>
            , {ago(run.startedAt, now)} ({new Date(run.startedAt).toLocaleString()}). {run.headline}
          </p>
        )}
      </section>

      <div className="layout">
        <div className="col-main">
          <section className="panel" aria-labelledby="checks-h">
            <h2 id="checks-h" className="panel-h">
              The checks
            </h2>
            <p className="panel-sub">Done here, in your browser, from the run as the agent stored it and the transaction on Solana.</p>
            <ul className="checks">
              <CheckRow title="Run log hash" check={hashCheck} />
              <CheckRow title="Receipt memo in the signed transaction" check={memoCheck} />
            </ul>
            {tx && <LimitNote k="receipt" />}
            {hash && (
              <dl className="hashes mono">
                <dt>computed here</dt>
                <dd>{hash}</dd>
                <dt>stored by the agent</dt>
                <dd>{stored ?? "none"}</dd>
                {memo?.memo && (
                  <>
                    <dt>memo onchain</dt>
                    <dd>{memo.memo.raw}</dd>
                  </>
                )}
              </dl>
            )}
            {tx && (
              <p className="receipt-tx">
                <a href={solscanTx(tx)} target="_blank" rel="noreferrer">
                  The signed transaction on Solscan ↗
                </a>{" "}
                <span className="muted">(look for the memo: chief:v1 run={runId.slice(0, 24)} h={hash ? hash.slice(0, 16) : "…"})</span>
              </p>
            )}
            <details className="how">
              <summary>How the hash is made</summary>
              <p>
                sha256 of <span className="mono">JSON.stringify(&#123; id, wallet, startedAt, calls: calls.map(c =&gt; [c.id, c.path, c.status, c.at]), blocks, cardIds, headline &#125;)</span>.
                Any change to a call, a block, a card or the headline changes it.
              </p>
              {run && (
                <>
                  <button type="button" className="btn btn-link" onClick={() => setShowText((s) => !s)} aria-expanded={showText}>
                    {showText ? "Hide" : "Show"} the exact text that was hashed
                  </button>
                  {showText && <pre className="hashed">{canonicalRunLog(run)}</pre>}
                </>
              )}
            </details>
          </section>

          {run && (
            <section className="panel" aria-labelledby="run-h">
              <h2 id="run-h" className="panel-h">
                The run
              </h2>
              <dl className="facts-grid">
                <dt>Trigger</dt>
                <dd>
                  {run.trigger === "schedule"
                    ? "regular check (every 4 hours)"
                    : run.trigger === "run_now"
                      ? "run now"
                      : run.trigger === "event"
                        ? `woke on a move${run.event ? `: ${eventText(run.event)}` : ""}`
                        : "read-only look"}
                </dd>
                <dt>Took</dt>
                <dd>{run.finishedAt ? ms(Date.parse(run.finishedAt) - Date.parse(run.startedAt)) : "unfinished"}</dd>
                <dt>Cards</dt>
                <dd>{run.cardIds.length}</dd>
                <dt>Held back</dt>
                <dd>{run.blocks.length} tokens</dd>
                <dt>Spend</dt>
                <dd>
                  Claude ${run.costUsd.toFixed(4)} · CoinGecko {run.credits.coingecko} credits · Helius {run.credits.helius} credits
                </dd>
              </dl>
              <p className="card-actions">
                <a className="btn btn-small" href={`/?w=${encodeURIComponent(run.wallet)}`}>
                  Open this wallet's inbox
                </a>
              </p>
            </section>
          )}
        </div>

        <aside className="col-side">
          {run && (
            <section className="panel console" aria-labelledby="calls-h">
              <h2 id="calls-h" className="panel-h">
                Every call in this run
              </h2>
              <p className="console-sub">
                {run.calls.length} calls · {agentName.startsWith("peek-") ? "read-only look" : "agent " + shortAddr(agentName)}
              </p>
              <ol className="rows" aria-label="Calls in this run">
                {items.map((it) =>
                  it.kind === "call" ? <CallRow key={it.c.id} c={it.c} now={now} focused={focused === it.c.id} /> : <CallGroup key={`g-${it.calls[0]!.id}`} calls={it.calls} now={now} focused={focused} />,
                )}
                {run.blocks.length > 0 && <Blocks blocks={run.blocks} />}
              </ol>
              <footer className="console-foot">
                <span className="mono">{run.calls.length} calls</span>
                <CgAttribution />
              </footer>
            </section>
          )}
        </aside>
      </div>
    </main>
  );
}
