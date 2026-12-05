import { useEffect, useId, useRef, useState } from "react";
import type { Card, Fact } from "../../core/types";
import { REJECT_REASONS, type RejectReason, type SignResult, type SignStep } from "../live/types";
import { useChief } from "../live/ChiefProvider";
import { ReclaimPicker } from "./ReclaimPicker";
import { CgAttribution, FactChip, oursLabel, SourceTag, useCalls, useFactText, useNow, useView, usesCoinGecko } from "./shared";
import { age, ago, ms, sol, SOURCE_NAME } from "./format";
import { solscanTx } from "../config";
import { errorText } from "../wallet";
import { refreshLimits } from "../limits";
import { LimitNote } from "./Limits";
import { allFacts, CaseFileView, OrderQuote, RwaSheet } from "./CardParts";

const KIND: Record<Card["kind"], { word: string; verb: string }> = {
  reclaim: { word: "Reclaim", verb: "Sign to reclaim" },
  revoke: { word: "Revoke", verb: "Sign to revoke" },
  exit: { word: "Exit", verb: "Sign to exit" },
  trim: { word: "Trim", verb: "Sign to trim" },
  insight: { word: "Why it moved", verb: "Sign to exit" },
  order: { word: "Your order", verb: "Sign to swap to USDC" },
  rwa: { word: "Real-world asset", verb: "Sign" },
};
const SEVERITY: Record<Card["severity"], string> = { high: "Worth doing today", medium: "Worth doing", low: "When you have a minute" };
// Information-only cards ask for attention, not an action.
const SEVERITY_INFO: Record<Card["severity"], string> = { high: "Worth a look today", medium: "Worth a look", low: "For your information" };

/** The card has nothing to sign: it shows "Got it" instead. */
export const isInfoOnly = (card: Card) => card.action.type === "none";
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
  if (a.type === "none") return "Information only: nothing to sign. Got it marks it as seen; it does not teach my memory anything.";
  return `Swaps to USDC through Jupiter with at most ${(a.maxSlippageBps / 100).toFixed(a.maxSlippageBps % 100 ? 1 : 0)}% slippage. Proceeds land in your own account.`;
}

/** Facts the body did not mention, split into our own rules and plain notes, each with a short label. */
function finePrint(facts: Fact[]) {
  const clean = (l: string) => l.replace(/\s*\([^)]*\)\s*/g, " ").trim();
  const rules = facts.filter((f) => f.ours && /^our\s/i.test(f.label)).map((f) => ({ f, name: clean(f.label.split(":")[0]!.replace(/^our\s+/i, "")) }));
  const notes = facts.filter((f) => !(f.ours && /^our\s/i.test(f.label))).map((f) => ({ f, text: clean(f.label), valueFirst: f.unit === "count" }));
  return { rules, notes };
}

/** The run whose log hash went into this card's receipt memo: the agent's own record if it keeps one, else our best match. */
export function receiptRunId(card: Card, lastRun: { id: string; cardIds: string[] } | null | undefined, signedFrom?: string | null): string | null {
  const own = (card as Card & { receiptRunId?: string }).receiptRunId;
  return own ?? signedFrom ?? lastRun?.id ?? null;
}

/** A refusal or wallet error in plain words. */
function plainError(e: string): string {
  if (/user rejected|rejected the request|declined|cancel/i.test(e)) return "You cancelled it in your wallet.";
  if (/wallet changed the transaction/i.test(e)) {
    const detail = e.match(/\(([^)]*)\)/)?.[1];
    return `Your wallet changed part of the transaction after we built it, so we didn't send it${detail ? ` (${detail})` : ""}.`;
  }
  if (/final safety check/i.test(e)) return `Our last safety check refused the signed transaction: ${e.replace(/^our final safety check stopped it: /i, "")}`;
  if (/build this card again/i.test(e)) return "That took too long and the transaction expired. Try again and sign within a minute.";
  return e;
}

export function CardView({ card, canAct, index }: { card: Card; canAct: boolean; index: number }) {
  const { actions, state, agentName, source } = useChief();
  const [signedFrom, setSignedFrom] = useState<string | null>(null);
  const [why, setWhy] = useState(false);
  const [focusFact, setFocusFact] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState<RejectReason | null>(null);
  const [text, setText] = useState("");
  const [step, setStep] = useState<SignStep | null>(null);
  const [result, setResult] = useState<SignResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [maybeSent, setMaybeSent] = useState(false); // the error came after the transaction may have been sent
  const [busy, setBusy] = useState(false);
  const [seen, setSeen] = useState(false);
  const [picking, setPicking] = useState(false);
  const outcomeRef = useRef<HTMLDivElement | null>(null);
  // Whatever happens after signing, bring it into view: success replaces the card, a refusal shows right here.
  useEffect(() => {
    if (error) outcomeRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [error]);
  const pickable = card.action.type === "close_accounts";
  const info = isInfoOnly(card);
  const { parts, unplaced } = useFactText(card.body, card.facts);
  const ids = useId();
  const drawerId = `${ids}-why`;
  const rejectId = `${ids}-reject`;

  const openFact = (f: Fact) => {
    setFocusFact(f.id);
    setWhy(true);
  };

  async function sign(accounts?: string[]) {
    setPicking(false);
    setError(null);
    setMaybeSent(false);
    setBusy(true);
    // The memo is built from the run the agent holds when the card is built: remember it for the receipt link.
    setSignedFrom(state?.lastRun?.id ?? null);
    try {
      const r = await actions.signCard(card.id, setStep, accounts);
      setResult(r);
      if (r.ok === false) setError("Solana confirmed the transaction, but it failed onchain. Nothing was closed or sent; see Solscan for the reason.");
    } catch (e) {
      setMaybeSent(Boolean((e as { maybeSent?: boolean }).maybeSent));
      setError(errorText(e));
    } finally {
      setStep(null);
      setBusy(false);
      void refreshLimits();
    }
  }

  async function dismiss() {
    setError(null);
    setBusy(true);
    try {
      await actions.dismissCard(card.id);
      setSeen(true);
    } catch (e) {
      setError(errorText(e));
    } finally {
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

  // An information-only card that was acknowledged: the agent marks it done (any status but open or rejected).
  if (info && (seen || card.status !== "open")) {
    return (
      <article className="card card-closed card-seen" aria-label={`Seen: ${card.title}`}>
        <p className="kicker">{KIND[card.kind].word} · seen</p>
        <p className="closed-title">{card.title}</p>
        <p className="closed-note">Marked as seen. Nothing moved, and nothing was added to memory.</p>
      </article>
    );
  }

  const signature = card.signature ?? result?.signature;
  const failedOnchain = result?.ok === false && card.status !== "signed";
  if ((card.status === "signed" || signature) && !failedOnchain) {
    const runId = receiptRunId(card, state?.lastRun, signedFrom);
    const pending = result && result.confirmed === false && card.status !== "signed";
    const unknown = Boolean(pending && result?.unknown); // it may or may not have gone out: a caution, never a success
    return (
      <article className={`card card-done${unknown ? " card-unknown" : ""} sev-${card.severity}`} aria-label={`Signed: ${card.title}`}>
        <div className={`stamp${unknown ? " stamp-check" : ""}`} aria-hidden="true">
          {unknown ? "Check" : pending ? "Sent" : "Signed"}
        </div>
        <p className={`kicker${unknown ? " kicker-caution" : ""}`}>
          {KIND[card.kind].word} · {unknown ? "not confirmed yet" : pending ? "sent, confirming" : "done"}
        </p>
        <h3 className="card-title">{card.title}</h3>
        <p className="done-line">
          {pending && result?.unknown ? (
            <>We couldn't confirm whether it went out. Check it on Solscan or in your wallet's activity before signing again. </>
          ) : pending ? (
            <>Sent to Solana; it has not confirmed yet. This usually takes a few seconds. </>
          ) : card.kind === "reclaim" && (result?.lamports || card.simulation?.solChangeLamports) ? (
            <strong>Confirmed on Solana: +{sol(result?.lamports ?? card.simulation!.solChangeLamports!)} SOL back in your wallet. </strong>
          ) : (
            <strong>Confirmed on Solana. </strong>
          )}
          {signature && (
            <a href={result?.solscan ?? solscanTx(signature)} target="_blank" rel="noreferrer">
              View on Solscan ↗
            </a>
          )}
          {signature && runId && (
            <>
              {" · "}
              <a href={`/r/${encodeURIComponent(agentName)}/${encodeURIComponent(runId)}?tx=${encodeURIComponent(signature)}`}>Receipt: what the agent saw ↗</a>
            </>
          )}
        </p>
      </article>
    );
  }

  const facts = allFacts(card);
  // RWA data and case files come from CoinGecko even when a fact's own call is not a cg- call.
  const cg = usesCoinGecko(facts) || card.kind === "rwa";
  const caseFile = card.kind === "insight" || card.caseFile ? card.caseFile : undefined;
  // Facts the case file or the RWA sheet already shows are not repeated as fine print.
  const caseIds = new Set((caseFile?.sections ?? []).flatMap((x) => x.facts.map((f) => `${f.id}|${f.display}`)));
  const fine = card.kind === "rwa" ? [] : unplaced.filter((f) => !caseIds.has(`${f.id}|${f.display}`));
  return (
    <article className={`card sev-${card.severity}`} style={{ animationDelay: `${index * 90}ms` }} aria-labelledby={`${ids}-t`}>
      <header className="card-head">
        <p className="kicker">
          <span className="kind">{KIND[card.kind].word}</span>
          <span className="sev">
            <span className="sev-dot" aria-hidden="true" /> {(info ? SEVERITY_INFO : SEVERITY)[card.severity]}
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
      {card.kind === "order" && <OrderQuote card={card} />}
      {card.kind === "order" && card.orderId && <p className="kicker body-k">What tripped</p>}
      <p className="card-body">
        {parts.map((p, i) => (typeof p === "string" ? <span key={i}>{p}</span> : <FactChip key={i} fact={p} onOpen={openFact} />))}
      </p>
      {caseFile && <CaseFileView card={card} caseFile={caseFile} />}
      {card.kind === "rwa" && <RwaSheet facts={card.facts} unplaced={unplaced} />}
      {fine.length > 0 && <FinePrint facts={fine} onOpen={openFact} />}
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
        <div className="notsent" role="alert" ref={outcomeRef}>
          <p className="notsent-h">{/onchain/i.test(error) ? "It reached Solana but failed" : maybeSent ? "Not confirmed: check your wallet's activity" : "Not sent: nothing left your wallet"}</p>
          <p className="notsent-why">{plainError(error)}</p>
          {canAct && (
            <button className="btn btn-ghost" onClick={() => (pickable ? (setError(null), setPicking(true)) : void sign())} disabled={busy}>
              Try again
            </button>
          )}
        </div>
      )}

      {picking && <ReclaimPicker card={card} onCancel={() => setPicking(false)} onConfirm={(accounts) => void sign(accounts)} />}

      <div className="card-actions" hidden={picking}>
        {info ? (
          <button className="btn btn-primary" onClick={dismiss} disabled={!canAct || busy} aria-describedby={!canAct ? `${ids}-ro` : undefined}>
            Got it
          </button>
        ) : (
          <button className="btn btn-primary" onClick={() => (pickable ? setPicking(true) : void sign())} disabled={!canAct || busy} aria-describedby={!canAct ? `${ids}-ro` : undefined}>
            {pickable ? "Review and pick" : KIND[card.kind].verb}
          </button>
        )}
        <button className="btn btn-ghost" onClick={() => setRejecting((r) => !r)} aria-expanded={rejecting} aria-controls={rejectId} disabled={!canAct || busy}>
          Not this one
        </button>
        <button className="btn btn-link" onClick={() => setWhy((w) => !w)} aria-expanded={why} aria-controls={drawerId}>
          Why?
        </button>
      </div>
      {canAct && !info && source === "live" && <LimitNote k="card_build" />}
      {!canAct && (
        <p className="ro-note" id={`${ids}-ro`}>
          {info ? "Read-only: connect this wallet to mark it seen or set it aside." : "Read-only: connect this wallet to sign or reject."}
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

      {why && <WhyDrawer id={drawerId} card={card} facts={facts} focusFact={focusFact} />}
      {cg && (
        <p className="card-foot">
          <CgAttribution />
        </p>
      )}
    </article>
  );
}

function FinePrint({ facts, onOpen }: { facts: Fact[]; onOpen: (f: Fact) => void }) {
  const { rules, notes } = finePrint(facts);
  return (
    <div className="fine">
      {notes.map(({ f, text, valueFirst }) => (
        <p key={f.id} className="fine-row">
          {valueFirst ? (
            <>
              <FactChip fact={f} onOpen={onOpen} /> <span>{text}</span>
            </>
          ) : (
            <>
              <span>{text}</span> <FactChip fact={f} onOpen={onOpen} />
            </>
          )}
        </p>
      ))}
      {rules.length > 0 && (
        <p className="fine-row fine-rules">
          <span className="fine-k">Our rules</span>
          {rules.map(({ f, name }) => (
            <span key={f.id} className="fine-rule">
              {name} <FactChip fact={f} onOpen={onOpen} />
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

function WhyDrawer({ id, card, facts, focusFact }: { id: string; card: Card; facts: Fact[]; focusFact: string | null }) {
  const calls = useCalls();
  const { focusCall } = useView();
  const now = useNow(5000);
  return (
    <section className="why" id={id} aria-label="Why this card">
      <p className="why-lead">{actionSummary(card)}</p>
      <ul className="why-list">
        {facts.map((f) => (
          <li key={`${f.id}|${f.display}`} className={`why-fact ${focusFact === f.id ? "why-focus" : ""}`}>
            <div className="why-row">
              <span className="why-val">{f.display}</span>
              <span className="why-label">{f.label}</span>
              {f.ours ? <span className="pill pill-ours">{oursLabel(f)}</span> : <span className="why-age">data {age(f.asOf, now)} old</span>}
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
        Wording by {card.wording === "claude" ? "Claude, with every number filled in by our code" : "our template (Claude was not used)"}.
        {card.action.type === "none" ? " There is no transaction on this card." : " Checked by our safety rules when built, and again when you tap."}
      </p>
    </section>
  );
}
