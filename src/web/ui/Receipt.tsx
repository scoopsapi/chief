// The receipt for one signed card: /r/<agentName>/<runId>?tx=<signature>. It leads with what you did, in dollars, and
// "Verified ✓"; how it is verified sits in a fold. The checks are unchanged: the browser fetches the run as the agent
// stored it, recomputes its log hash, and reads the signed transaction's memo from the chain. Three things must agree:
// the hash computed here, the hash the agent stored, and the 16 characters in the memo.
import { useEffect, useMemo, useState } from "react";
import type { ReceiptCard, RunSummary } from "../../core/types";
import { fetchRun } from "../api";
import { canonicalRunLog, memoNamesRun, runLogHash, txFromChain, type Memo, type TxRead } from "../receipt";
import { failedTxText } from "../errors";
import { solscanAccount, solscanTx } from "../config";
import { Blocks, CallGroup, CallRow, fold } from "./Console";
import { INSIDE, useNow, useView } from "./shared";
import { ago, eventText, money, ms, shortAddr, sol, tokenAmount } from "./format";
import { errorText } from "../wallet";
import { refreshLimits } from "../limits";
import { LimitNote } from "./Limits";
import { Details, Skeleton } from "./kit";
import { Icon } from "./icons";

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

/** "You sold 100 JUP for about $22.32", from what the signed card did. */
function whatYouDid(r: ReceiptCard | undefined, run: RunSummary | null): string {
  if (!r) return run?.headline ? `Chief's look: ${run.headline}` : "A look at this wallet";
  const sym = r.symbol ?? "tokens";
  const usd = r.usd !== null ? money(r.usd) : null;
  if ((r.kind === "exit" || r.kind === "trim" || r.kind === "order") && r.amount !== null) return `You sold ${tokenAmount(r.amount)} ${sym}${usd ? ` for about ${usd}` : ""} in USDC`;
  if (r.kind === "reclaim" && r.solLamports !== null) return `You got back ${sol(r.solLamports)} SOL${usd ? ` (${usd})` : ""}`;
  if (r.kind === "revoke") return `You removed a permission on your ${sym}${r.amount !== null && usd ? ` (${tokenAmount(r.amount)} ${sym}, ${usd})` : ""}`;
  return r.title;
}

export function Receipt({ agentName, runId, tx }: { agentName: string; runId: string; tx: string | null }) {
  const [run, setRun] = useState<(RunSummary & { receipt?: ReceiptCard }) | null>(null);
  const [error, setError] = useState<{ text: string; status?: number } | null>(null);
  const [hash, setHash] = useState<string | null>(null);
  const [memo, setMemo] = useState<{ memo: Memo | null; failed?: TxRead["failed"]; error?: string } | null>(null);
  const [showText, setShowText] = useState(false);
  const { focused } = useView();
  const now = useNow(30_000);

  useEffect(() => {
    let off = false;
    fetchRun(agentName, runId, tx)
      .then(async (r) => {
        if (off) return;
        setRun(r);
        const h = await runLogHash(r);
        if (!off) setHash(h);
      })
      .catch((e) => !off && setError({ text: errorText(e), status: (e as { status?: number }).status }));
    return () => {
      off = true;
    };
  }, [agentName, runId, tx]);

  useEffect(() => {
    if (!tx) return;
    let off = false;
    txFromChain(tx)
      .then((m) => !off && setMemo({ memo: m.memo, failed: m.failed }))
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
        <section className="c-card rcpt-error" role="alert">
          <span className="ico ico-amber">
            <Icon name={error.status === 403 ? "lock" : "receipt"} />
          </span>
          <h1 className="rcpt-error-h">{error.status === 403 ? "This receipt is private" : error.status === 404 ? "We can't find that receipt" : "The receipt didn't load"}</h1>
          <p className="muted">{error.text}</p>
          <a className="btn btn-primary" href="/">
            Back to Chief
          </a>
        </section>
      </main>
    );
  }

  const stored = run?.logHash ?? null;
  const hashCheck: Check = !run || !hash ? { state: "pending" } : !stored ? { state: "unknown", detail: "This look has no stored fingerprint to compare with." } : hash === stored ? { state: "ok", detail: "The fingerprint your browser worked out equals the one Chief stored." } : { state: "bad", detail: "The record doesn't give the fingerprint Chief stored." };
  const memoCheck: Check = !tx
    ? { state: "unknown", detail: "No transaction was named. A signed card's receipt link carries it." }
    : !memo || !hash
      ? { state: "pending" }
      : memo.error
        ? { state: "unknown", detail: "Chief couldn't read the transaction from here right now. Open it on Solscan and compare its memo with the one below." }
        : !memo.memo
          ? { state: "bad", detail: "The transaction carries no Chief receipt memo." }
          : !memoNamesRun(memo.memo, runId)
            ? { state: "bad", detail: "The memo names a different look." }
            : hash.startsWith(memo.memo.h16)
              ? { state: "ok", detail: "The fingerprint in your signed transaction matches this record." }
              : { state: "bad", detail: "The fingerprint in the transaction doesn't match this record." };
  const anyBad = hashCheck.state === "bad" || memoCheck.state === "bad";
  const pending = hashCheck.state === "pending" || (tx !== null && memoCheck.state === "pending");
  // Verified: the record and the signed transaction's fingerprint both check out. With no transaction named, only the
  // record can be checked: "Record matches". Anything that couldn't be checked ends in a plain final state.
  const verified = hashCheck.state === "ok" && tx !== null && memoCheck.state === "ok";
  const recordOnly = hashCheck.state === "ok" && !tx;
  const allOk = verified || recordOnly;
  const partial = !pending && !anyBad && !allOk;
  const checking = pending;
  const failed = memo?.failed ? failedTxText(memo.failed.err, memo.failed.program) : null;
  const landed = tx !== null && memo !== null && !memo.error;
  const unchecked: string[] = [];
  if (!pending && hashCheck.state === "unknown") unchecked.push("This look has no stored fingerprint, so the record can't be compared with it.");
  if (!pending && tx && memoCheck.state === "unknown") unchecked.push("Chief couldn't read the transaction from Solana just now, so its fingerprint isn't checked. Try again later, or compare the memo on Solscan.");
  const r = run?.receipt;
  const when = r?.at ?? run?.startedAt;

  return (
    <main id="main" className="receipt">
      <a className="rcpt-back" href={run ? `/?w=${encodeURIComponent(run.wallet)}` : "/"}>
        <Icon name="back" />
        {run ? "Open this wallet" : "Back to Chief"}
      </a>
      <section className={`c-card rcpt-top ${anyBad || failed ? "is-bad" : allOk ? "is-ok" : ""}`} aria-live="polite">
        <span className={`rcpt-ok ${anyBad || failed ? "bad" : ""}`} aria-hidden="true">
          <Icon name={anyBad || failed ? "warning" : allOk ? "check" : "receipt"} />
        </span>
        {!run ? (
          <Skeleton kind="lines" count={2} label="Loading the receipt" />
        ) : failed ? (
          <>
            <h1 className="rcpt-h">It reached Solana but failed</h1>
            <p className="rcpt-failed">{failed.text}</p>
            {r?.title && <p className="rcpt-when">{r.title}</p>}
            {failed.code && (
              <details className="notsent-code">
                <summary>Details</summary>
                <span className="mono">{failed.code}</span>
              </details>
            )}
          </>
        ) : (
          <>
            <h1 className="rcpt-h">{whatYouDid(r, run)}</h1>
            {when && <p className="rcpt-when">{new Date(when).toLocaleString([], { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" })}</p>}
          </>
        )}
        <p className="rcpt-badges">
          {landed && !failed && (
            <span className="pill pill-up">
              <Icon name="check" /> Confirmed on Solana
            </span>
          )}
          {failed && <span className="pill pill-down">Reached Solana but failed</span>}
          <span className={`pill ${anyBad ? "pill-down" : allOk ? "pill-up" : partial ? "pill-amber" : ""}`}>
            {anyBad ? "Doesn't check out" : verified && failed ? "Fingerprint matches ✓" : verified ? "Verified ✓" : recordOnly ? "Record matches ✓" : partial ? "Couldn't check everything" : "Checking…"}
          </span>
        </p>
        {partial && unchecked.length > 0 && (
          <div className="rcpt-unchecked">
            {unchecked.map((u) => (
              <p key={u}>{u}</p>
            ))}
          </div>
        )}
      </section>

      {run && (
        <section className="c-card rcpt-facts">
          <dl className="facts">
            {r?.title && (
              <div>
                <dt>The card</dt>
                <dd>{r.title}</dd>
              </div>
            )}
            <div>
              <dt>Wallet</dt>
              <dd>
                <a href={solscanAccount(run.wallet)} target="_blank" rel="noreferrer" className="mono">
                  {shortAddr(run.wallet)} ↗
                </a>
              </dd>
            </div>
            <div>
              <dt>Chief's fee</dt>
              <dd>None</dd>
            </div>
            {run.headline && (
              <div>
                <dt>What Chief saw</dt>
                <dd>{run.headline}</dd>
              </div>
            )}
          </dl>
          {tx && (
            <p className="rcpt-links">
              <a className="btn btn-small" href={solscanTx(tx)} target="_blank" rel="noreferrer">
                View on Solscan <Icon name="external" />
              </a>
            </p>
          )}
        </section>
      )}

      <section className="c-card rcpt-verify">
        <Details summary="How this is verified" sum={checking ? "checking…" : anyBad ? "a check failed" : partial ? "partly checked" : `${tx ? 2 : 1} check${tx ? "s" : ""} passed`} defaultOpen={anyBad}>
          <p className="muted">
            When Chief looks at a wallet it keeps a record of everything it read. A transaction you sign from Chief carries a short fingerprint of that record. Your browser just worked it out again from the record and compared.
          </p>
          <ul className="checks">
            <CheckRow title="The record Chief kept" check={hashCheck} />
            <CheckRow title="The fingerprint in your signed transaction" check={memoCheck} />
          </ul>
          {tx && <LimitNote k="receipt" />}
          {hash && (
            <dl className="hashes mono">
              <dt>worked out here</dt>
              <dd>{hash}</dd>
              <dt>stored by Chief</dt>
              <dd>{stored ?? "none"}</dd>
              {memo?.memo && (
                <>
                  <dt>memo on Solana</dt>
                  <dd>{memo.memo.raw}</dd>
                </>
              )}
            </dl>
          )}
          {tx && (
            <p className="receipt-tx muted">
              Look for the memo on Solscan: chief:v1 run={runId.slice(0, 24)} h={hash ? hash.slice(0, 16) : "…"}
            </p>
          )}
          {run && (
            <>
              <button type="button" className="btn btn-link" onClick={() => setShowText((s) => !s)} aria-expanded={showText}>
                {showText ? "Hide" : "Show"} the exact record that was fingerprinted
              </button>
              {showText && <pre className="hashed">{canonicalRunLog(run)}</pre>}
            </>
          )}
          {run && (
            <dl className="facts rcpt-run">
              <div>
                <dt>What started the look</dt>
                <dd>
                  {run.trigger === "schedule"
                    ? "regular check"
                    : run.trigger === "run_now"
                      ? "Check now"
                      : run.trigger === "event"
                        ? `woke on a sharp move${run.event ? `: ${eventText(run.event)}` : ""}`
                        : "a read-only look"}
                </dd>
              </div>
              <div>
                <dt>Took</dt>
                <dd className="num">{run.finishedAt ? ms(Date.parse(run.finishedAt) - Date.parse(run.startedAt)) : "unfinished"}</dd>
              </div>
              <div>
                <dt>Cards</dt>
                <dd className="num">{run.cardIds.length}</dd>
              </div>
              <div>
                <dt>Held back by Chief's rules</dt>
                <dd className="num">{run.blocks.length} tokens</dd>
              </div>
              <div>
                <dt>When</dt>
                <dd className="num">{ago(run.startedAt, now)}</dd>
              </div>
            </dl>
          )}
        </Details>
      </section>

      {run && INSIDE && (
        <section className="panel console" aria-labelledby="calls-h">
          <h2 id="calls-h" className="panel-h">
            Every call in this look
          </h2>
          <p className="console-sub">
            {run.calls.length} calls · {agentName.startsWith("peek-") ? "read-only look" : "agent " + shortAddr(agentName)} · Claude ${run.costUsd.toFixed(4)} · CoinGecko {run.credits.coingecko} credits · Helius {run.credits.helius} credits
          </p>
          <ol className="rows" aria-label="Calls in this look">
            {items.map((it) =>
              it.kind === "call" ? <CallRow key={it.c.id} c={it.c} now={now} focused={focused === it.c.id} /> : <CallGroup key={`g-${it.calls[0]!.id}`} calls={it.calls} now={now} focused={focused} />,
            )}
            {run.blocks.length > 0 && <Blocks blocks={run.blocks} />}
          </ol>
        </section>
      )}
    </main>
  );
}
