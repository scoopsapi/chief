import { useId, useState } from "react";
import type { Card, Fact } from "../../core/types";
import { REJECT_REASONS, type RejectReason, type SignResult, type SignStep } from "../live/types";
import { useChief } from "../live/ChiefProvider";
import { CgAttribution, FactChip, SourceTag, useCalls, useFactText, useNow, useView, usesCoinGecko } from "./shared";
import { age, ago, ms, sol, SOURCE_NAME } from "./format";
import { solscanTx } from "../config";
import { errorText } from "../wallet";

const KIND: Record<Card["kind"], { word: string; verb: string }> = {
  reclaim: { word: "Reclaim", verb: "Sign to reclaim" },
  revoke: { word: "Revoke", verb: "Sign to revoke" },
  exit: { word: "Exit", verb: "Sign to exit" },
  trim: { word: "Trim", verb: "Sign to trim" },
};
const SEVERITY: Record<Card["severity"], string> = { high: "Worth doing today", medium: "Worth doing", low: "When you have a minute" };
const STEP_TEXT: Record<SignStep, string> = {
  connect: "Connecting your wallet…",
  build: "Building a fresh transaction and simulating it…",
  wallet: "Approve it in your wallet",
  send: "Sending through our connection…",
  confirm: "Waiting for Solana to confirm…",
};

function actionSummary(card: Card): string {
  const a = card.action;
  if (a.type === "close_accounts") return "Burns only the dust listed, then closes each account. Every lamport of rent comes back to you.";
  if (a.type === "revoke") return "Removes the delegate from your token account. Your tokens do not move.";
  return `Swaps to USDC through Jupiter with at most ${(a.maxSlippageBps / 100).toFixed(a.maxSlippageBps % 100 ? 1 : 0)}% slippage. Proceeds land in your own account.`;
}

export function CardView({ card, canAct, index }: { card: Card; canAct: boolean; index: number }) {
  const { actions } = useChief();
  const [why, setWhy] = useState(false);
  const [focusFact, setFocusFact] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState<RejectReason | null>(null);
  const [text, setText] = useState("");
  const [step, setStep] = useState<SignStep | null>(null);
  const [result, setResult] = useState<SignResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { parts, unplaced } = useFactText(card.body, card.facts);
  const ids = useId();
  const drawerId = `${ids}-why`;
  const rejectId = `${ids}-reject`;

  const openFact = (f: Fact) => {
    setFocusFact(f.id);
    setWhy(true);
  };

  async function sign() {
    setError(null);
    setBusy(true);
    try {
      const r = await actions.signCard(card.id, setStep);
      setResult(r);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setStep(null);
      setBusy(false);
    }
  }

  async function reject() {
    if (!reason) return;
    setBusy(true);
    try {
      await actions.rejectCard(card.id, reason, text);
      setRejecting(false);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  if (card.status === "rejected") {
    return (
      <article className="card card-closed" aria-label={`Set aside: ${card.title}`}>
        <p className="kicker">{KIND[card.kind].word} · set aside</p>
        <p className="closed-title">{card.title}</p>
        <p className="closed-note">Noted. It's in the memory panel, and the next run will take it into account.</p>
      </article>
    );
  }

  const signature = card.signature ?? result?.signature;
  if (card.status === "signed" || signature) {
    return (
      <article className={`card card-done sev-${card.severity}`} aria-label={`Signed: ${card.title}`}>
        <div className="stamp" aria-hidden="true">
          Signed
        </div>
        <p className="kicker">{KIND[card.kind].word} · done</p>
        <h3 className="card-title">{card.title}</h3>
        <p className="done-line">
          {card.kind === "reclaim" && card.simulation?.solChangeLamports ? <strong>+{sol(card.simulation.solChangeLamports)} SOL back in your wallet. </strong> : null}
          {signature && (
            <a href={result?.solscan ?? solscanTx(signature)} target="_blank" rel="noreferrer">
              View on Solscan ↗
            </a>
          )}
        </p>
      </article>
    );
  }

  const cg = usesCoinGecko(card.facts);
  return (
    <article className={`card sev-${card.severity}`} style={{ animationDelay: `${index * 90}ms` }} aria-labelledby={`${ids}-t`}>
      <header className="card-head">
        <p className="kicker">
          <span className="kind">{KIND[card.kind].word}</span>
          <span className="sev">
            <span className="sev-dot" aria-hidden="true" /> {SEVERITY[card.severity]}
          </span>
        </p>
        {card.wording === "template" && (
          <span className="pill" title="Claude was not used for this wording; it comes from our template">
            Template wording
          </span>
        )}
      </header>
      <h3 className="card-title" id={`${ids}-t`}>
        {card.title}
      </h3>
      <p className="card-body">
        {parts.map((p, i) => (typeof p === "string" ? <span key={i}>{p}</span> : <FactChip key={i} fact={p} onOpen={openFact} />))}
      </p>
      {unplaced.length > 0 && (
        <p className="facts-extra">
          {unplaced.map((f) => (
            <span key={f.id} className="fact-extra">
              <span className="fact-label">{f.label}</span> <FactChip fact={f} onOpen={openFact} />
            </span>
          ))}
        </p>
      )}
      {card.simulation && (
        <p className={`sim ${card.simulation.ok ? "sim-ok" : "sim-bad"}`}>
          <span aria-hidden="true">{card.simulation.ok ? "✓" : "✕"}</span> Simulated {ago(card.simulation.at)}
          {card.simulation.ok ? ", succeeds" : ", fails"}
          {card.simulation.solChangeLamports !== undefined && card.kind === "reclaim" && <> · +{sol(card.simulation.solChangeLamports)} SOL to you</>}
        </p>
      )}

      {step && (
        <p className="sign-step" role="status" aria-live="polite">
          <span className="spinner" aria-hidden="true" /> {STEP_TEXT[step]}
        </p>
      )}
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}

      <div className="card-actions">
        <button className="btn btn-primary" onClick={sign} disabled={!canAct || busy} aria-describedby={!canAct ? `${ids}-ro` : undefined}>
          {KIND[card.kind].verb}
        </button>
        <button className="btn btn-ghost" onClick={() => setRejecting((r) => !r)} aria-expanded={rejecting} aria-controls={rejectId} disabled={!canAct || busy}>
          Not this one
        </button>
        <button className="btn btn-link" onClick={() => setWhy((w) => !w)} aria-expanded={why} aria-controls={drawerId}>
          Why?
        </button>
      </div>
      {!canAct && (
        <p className="ro-note" id={`${ids}-ro`}>
          Read-only: connect this wallet to sign or reject.
        </p>
      )}

      {rejecting && (
        <div className="reject" id={rejectId}>
          <p className="reject-q" id={`${ids}-rq`}>
            What should I remember?
          </p>
          <div className="chips" role="radiogroup" aria-labelledby={`${ids}-rq`}>
            {REJECT_REASONS.map((r) => (
              <button key={r.id} type="button" role="radio" aria-checked={reason === r.id} className={`chip ${reason === r.id ? "chip-on" : ""}`} onClick={() => setReason(r.id)}>
                {r.label}
              </button>
            ))}
          </div>
          <label className="reject-text">
            <span>Anything else? (optional)</span>
            <input value={text} onChange={(e) => setText(e.target.value)} maxLength={200} placeholder="e.g. I'm keeping it for the airdrop" />
          </label>
          <div className="card-actions">
            <button className="btn" onClick={reject} disabled={!reason || busy}>
              Set it aside
            </button>
            <button className="btn btn-link" onClick={() => setRejecting(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {why && <WhyDrawer id={drawerId} card={card} focusFact={focusFact} />}
      {cg && (
        <p className="card-foot">
          <CgAttribution />
        </p>
      )}
    </article>
  );
}

function WhyDrawer({ id, card, focusFact }: { id: string; card: Card; focusFact: string | null }) {
  const calls = useCalls();
  const { focusCall } = useView();
  const now = useNow(5000);
  return (
    <section className="why" id={id} aria-label="Why this card">
      <p className="why-lead">{actionSummary(card)}</p>
      <ul className="why-list">
        {card.facts.map((f) => (
          <li key={f.id} className={`why-fact ${focusFact === f.id ? "why-focus" : ""}`}>
            <div className="why-row">
              <span className="why-val">{f.display}</span>
              <span className="why-label">{f.label}</span>
              {f.ours ? <span className="pill pill-ours">our rule</span> : <span className="why-age">data {age(f.asOf, now)} old</span>}
            </div>
            {f.callIds.length > 0 && (
              <div className="why-calls">
                {f.callIds.map((cid) => {
                  const c = calls.get(cid);
                  return (
                    <button key={cid} type="button" className="why-call" onClick={() => focusCall(cid)} aria-label={`Show call ${cid} in the run console`}>
                      {c && <SourceTag source={c.source} small />}
                      <span className="mono">{cid}</span>
                      {c && <span className="mono why-path">{c.path}</span>}
                      {c && (
                        <span className="why-meta">
                          {c.cached ? "cached" : ms(c.ms)} · {SOURCE_NAME[c.source]}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </li>
        ))}
      </ul>
      <p className="why-foot">
        Wording by {card.wording === "claude" ? "Claude, with every number filled in by our code" : "our template (Claude was not used)"}. Checked by our safety rules when built, and again when you tap.
      </p>
    </section>
  );
}
