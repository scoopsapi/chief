// One card that needs you: how much it matters, the title, a sentence or two, what it means in dollars, the sign
// button (in dollars), "Not this one", and "Why?" with the facts, what Chief checked and its rules. Signing, the
// picker, rejecting and the outcomes work exactly as before; only the face changed.
import { useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import type { Card, Fact } from "../../core/types";
import { REJECT_REASONS, type RejectReason, type SignResult, type SignStep } from "../live/types";
import { useChief } from "../live/ChiefProvider";
import { ReclaimPicker } from "./ReclaimPicker";
import { FactChip, INSIDE, oursLabel, SourceTag, useCalls, useFactText, useNow, useView } from "./shared";
import { age, ago, movePct, ms, sol, SOURCE_NAME, windowText } from "./format";
import { solscanTx } from "../config";
import { errorText } from "../wallet";
import { ErrorWhy } from "./ErrorWhy";
import { refreshLimits } from "../limits";
import { LimitNote } from "./Limits";
import { allFacts, CARD_OLD_MS, CaseFileView, dataAgeLine, isOurRule, newestAsOf, OrderQuote, RwaSheet } from "./CardParts";
import { cardMoney, lamportsUsd, solPriceOf } from "./cardMoney";
import { money } from "./format";
import { Details, SheetBusy } from "./kit";
import { maskSpam, spamSymbols } from "./spam";
import { cardForDisplay, tidyMints } from "./labels";
import { Icon } from "./icons";

const KIND: Record<Card["kind"], { word: string; done: string }> = {
  reclaim: { word: "Clean-up", done: "Cleaned up" },
  revoke: { word: "Permission", done: "Removed" },
  exit: { word: "Sale", done: "Sold" },
  trim: { word: "Trim", done: "Trimmed" },
  insight: { word: "Why it moved", done: "Seen" },
  order: { word: "Your alert", done: "Sold" },
  rwa: { word: "Tokenized asset", done: "Seen" },
};
const SEVERITY: Record<Card["severity"], string> = { high: "Worth doing today", medium: "Worth doing", low: "When you have a minute" };
// Information-only cards ask for attention, not an action.
const SEVERITY_INFO: Record<Card["severity"], string> = { high: "Worth a look today", medium: "Worth a look", low: "For your information" };
// On someone else's wallet (read-only): about its owner, never "you", and nothing the reader is asked to do.
const SEVERITY_OTHER: Record<Card["severity"], string> = { high: "Worth its owner's time today", medium: "Worth its owner's time", low: "When its owner has a minute" };
const SEVERITY_INFO_OTHER: Record<Card["severity"], string> = { high: "Worth a look today", medium: "Worth a look", low: "For information" };

/** The card has nothing to sign: it shows "Got it" instead. */
export const isInfoOnly = (card: Card) => card.action.type === "none";
const STEP_TEXT: Record<SignStep, string> = {
  connect: "Connecting your wallet…",
  build: "Building a fresh transaction and testing it…",
  wallet: "Approve it in your wallet",
  send: "Sending it to Solana…",
  confirm: "Waiting for Solana to confirm…",
};

function actionSummary(card: Card, other = false): string {
  const a = card.action;
  if (other) {
    if (a.type === "close_accounts") return "It would burn only the dust its owner picks, then close each account. The small SOL deposit each one holds would come back to this wallet.";
    if (a.type === "revoke") return "It would remove the permission from this wallet's token account. Its tokens wouldn't move.";
    if (a.type === "none") return "Nothing to sign.";
    return `It would sell to USDC through Jupiter, at most ${(a.maxSlippageBps / 100).toFixed(a.maxSlippageBps % 100 ? 1 : 0)}% below the quoted price. The USDC would land in this wallet.`;
  }
  if (a.type === "close_accounts") return "It burns only the dust you pick, then closes each account. The small SOL deposit each one holds comes back to you.";
  if (a.type === "revoke") return "It removes the permission from your token account. Your tokens don't move.";
  if (a.type === "none") return "Nothing to sign. \"Got it\" marks it as seen; Chief doesn't learn anything from it.";
  return `It sells to USDC through Jupiter, at most ${(a.maxSlippageBps / 100).toFixed(a.maxSlippageBps % 100 ? 1 : 0)}% below the quoted price. The USDC lands in your own wallet.`;
}

/** Chief's own rules a card used ("our dust rule: …"), as short names. */
function rulesOf(facts: Fact[]) {
  const clean = (l: string) => l.replace(/\s*\([^)]*\)\s*/g, " ").trim();
  return facts.filter(isOurRule).map((f) => ({ f, name: clean(f.label.split(":")[0]!.replace(/^our\s+/i, "")) }));
}

/** The run whose log hash went into this card's receipt memo: the agent's own record if it keeps one, else our best match. */
export function receiptRunId(card: Card, lastRun: { id: string; cardIds: string[] } | null | undefined, signedFrom?: string | null): string | null {
  const own = (card as Card & { receiptRunId?: string }).receiptRunId;
  return own ?? signedFrom ?? lastRun?.id ?? null;
}

/** Whether a card's kicker says what the section heading over it already says ("For information" twice). */
export const sameAsHeading = (kicker: string, heading: string | undefined) => !!heading && kicker.toLowerCase().replace(/\byour /, "") === heading.toLowerCase().replace(/\byour /, "");

/** heading: the section's own heading, when it has one; a kicker that only repeats it is left out. */
export function CardView({ card: given, canAct, index, heading }: { card: Card; canAct: boolean; index: number; heading?: string }) {
  // Big dollar figures read as whole dollars wherever the card shows them (display only).
  const card = useMemo(() => cardForDisplay(given), [given]);
  const { actions, state, agentName, source } = useChief();
  const sample = source === "mock"; // ?mock=1: the signature is made up, so nothing links to Solana
  const [signedFrom, setSignedFrom] = useState<string | null>(null);
  const [why, setWhy] = useState(false);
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
  const now = useNow(60_000);
  const outcomeRef = useRef<HTMLDivElement | null>(null);
  // Inside a sheet (Clean up), a signature under way keeps the sheet from closing.
  const setSheetBusy = useContext(SheetBusy);
  useEffect(() => {
    setSheetBusy(busy);
    return () => setSheetBusy(false);
  }, [busy, setSheetBusy]);
  // Whatever happens after signing, bring it into view: success replaces the card, a refusal shows right here.
  useEffect(() => {
    if (error) outcomeRef.current?.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [error]);
  const pickable = card.action.type === "close_accounts";
  const info = isInfoOnly(card);
  const spam = spamSymbols(state);
  const all = [...(state?.portfolio?.holdings ?? []), ...(state?.portfolio?.hidden ?? [])];
  const { parts, unplaced } = useFactText(maskSpam(card.body, spam), card.facts);
  const tidy = (t: string) => tidyMints(t, all);
  const ids = useId();
  const drawerId = `${ids}-why`;
  const rejectId = `${ids}-reject`;
  const holdings = state?.portfolio?.holdings ?? [];
  const solPrice = solPriceOf(holdings);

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
        <p className="kicker">Set aside</p>
        <p className="closed-title">{card.title}</p>
        <p className="closed-note">Noted. Chief will remember why (see "What Chief remembers") and takes it into account next time.</p>
      </article>
    );
  }

  // An information-only card that was acknowledged: the agent marks it done (any status but open or rejected).
  if (info && (seen || card.status !== "open")) {
    return (
      <article className="card card-closed card-seen" aria-label={`Seen: ${card.title}`}>
        <p className="kicker">Seen</p>
        <p className="closed-title">{card.title}</p>
        <p className="closed-note">Marked as seen. Nothing moved, and Chief didn't learn anything from it.</p>
      </article>
    );
  }

  const signature = card.signature ?? result?.signature;
  const failedOnchain = result?.ok === false && card.status !== "signed";
  if ((card.status === "signed" || signature) && !failedOnchain) {
    const runId = receiptRunId(card, state?.lastRun, signedFrom);
    const pending = result && result.confirmed === false && card.status !== "signed";
    const unknown = Boolean(pending && result?.unknown); // it may or may not have gone out: a caution, never a success
    const back = result?.lamports ?? card.simulation?.solChangeLamports;
    return (
      <article className={`card card-done${unknown ? " card-unknown" : ""} sev-${card.severity}`} aria-label={`Signed: ${card.title}`}>
        <div className={`stamp${unknown ? " stamp-check" : ""}`} aria-hidden="true">
          {unknown ? "Check" : pending ? "Sent" : "Signed"}
        </div>
        <p className={`kicker${unknown ? " kicker-caution" : ""}`}>
          {KIND[card.kind].done} · {unknown ? "not confirmed yet" : pending ? "sent, confirming" : "done"}
        </p>
        <h3 className="card-title">{card.title}</h3>
        <p className="done-line">
          {pending && result?.unknown ? (
            <>We couldn't confirm whether it went out. Check it on Solscan or in your wallet's activity before signing again. </>
          ) : pending ? (
            <>Sent to Solana; it has not confirmed yet. This usually takes a few seconds. </>
          ) : sample ? (
            <strong>
              {card.kind === "reclaim" && back ? `Simulated: +${sol(back)} SOL${lamportsUsd(back, solPrice) !== null ? ` (${money(lamportsUsd(back, solPrice))})` : ""} back in ${canAct ? "your" : "this"} wallet. ` : ""}
              Sample data: signing is simulated and nothing is sent.{" "}
            </strong>
          ) : card.kind === "reclaim" && back ? (
            <strong>
              Confirmed on Solana: +{sol(back)} SOL{lamportsUsd(back, solPrice) !== null ? ` (${money(lamportsUsd(back, solPrice))})` : ""} back in {canAct ? "your" : "this"} wallet.{" "}
            </strong>
          ) : (
            <strong>Confirmed on Solana. </strong>
          )}
        </p>
        <p className="done-links">
          {signature && runId && !sample && (
            <a className="btn btn-small" href={`/r/${encodeURIComponent(agentName)}/${encodeURIComponent(runId)}?tx=${encodeURIComponent(signature)}`}>
              <Icon name="receipt" />
              Receipt
            </a>
          )}
          {signature && !sample && (
            <a className="btn btn-small btn-ghost" href={result?.solscan ?? solscanTx(signature)} target="_blank" rel="noreferrer">
              View on Solscan ↗
            </a>
          )}
        </p>
      </article>
    );
  }

  const facts = allFacts(card);
  // Figures from an earlier look say so on the face, under the card's sentence (the dollars beside them may be today's).
  const newest = newestAsOf(facts);
  const old = newest !== null && now - Date.parse(newest) > CARD_OLD_MS;
  const caseFile = card.kind === "insight" || card.caseFile ? card.caseFile : undefined;
  const m = cardMoney(card, holdings, solPrice, canAct ? "owner" : "other");
  const signText = pickable ? "Review and pick" : (m?.sign ?? "Sign");
  const kicker = (canAct ? (info ? SEVERITY_INFO : SEVERITY) : info ? SEVERITY_INFO_OTHER : SEVERITY_OTHER)[card.severity];
  return (
    <article className={`card card-open sev-${card.severity}`} style={{ animationDelay: `${index * 70}ms` }} aria-labelledby={`${ids}-t`}>
      {!sameAsHeading(kicker, heading) && (
        <p className="kicker card-sev">
          <span className="sev-dot" aria-hidden="true" /> {kicker}
        </p>
      )}
      <h3 className="card-title" id={`${ids}-t`}>
        {maskSpam(card.title, spam)}
      </h3>
      {/* A card woken by a sharp move says its window, so it never reads against the holdings row's 24-hour change. */}
      {caseFile?.trigger.kind === "move" && (
        <p className="card-window">
          Moved {movePct(caseFile.trigger.changePct)} in {windowText(caseFile.trigger.windowMinutes)}
        </p>
      )}
      {card.kind === "order" && <OrderQuote card={card} />}
      <p className="card-body">{parts.map((p, i) => (typeof p === "string" ? <span key={i}>{tidy(p)}</span> : <FactChip key={i} fact={{ ...p, display: tidy(p.display) }} onOpen={() => setWhy(true)} />))}</p>
      {old && <p className="card-age">{dataAgeLine(newest, now)}</p>}
      {m && (
        <div className="gets">
          <span className="gets-k">{m.k}</span>
          <span className="gets-v">{m.v}</span>
          {m.note && <span className="gets-note">{m.note}</span>}
        </div>
      )}
      {card.kind === "rwa" && <RwaSheet facts={card.facts} unplaced={unplaced} />}

      {step && (
        <p className="sign-step" role="status" aria-live="polite">
          <span className="spinner" aria-hidden="true" /> {STEP_TEXT[step]}
        </p>
      )}
      {error && (
        <div className="notsent" role="alert" ref={outcomeRef}>
          <p className="notsent-h">{/onchain/i.test(error) ? "It reached Solana but failed" : maybeSent ? "Not confirmed: check your wallet's activity" : "Not sent: nothing left your wallet"}</p>
          <ErrorWhy raw={error} />
          {canAct && (
            <button className="btn btn-small" onClick={() => (pickable ? (setError(null), setPicking(true)) : void sign())} disabled={busy}>
              Try again
            </button>
          )}
        </div>
      )}

      {picking && <ReclaimPicker card={card} onCancel={() => setPicking(false)} onConfirm={(accounts) => void sign(accounts)} />}

      <div className="card-actions" hidden={picking}>
        {canAct &&
          (info ? (
            <button className="btn btn-primary card-sign" onClick={dismiss} disabled={busy}>
              Got it
            </button>
          ) : (
            <button className="btn btn-primary card-sign" onClick={() => (pickable ? setPicking(true) : void sign())} disabled={busy}>
              {signText}
            </button>
          ))}
        {canAct && (
          <button className="btn" onClick={() => setRejecting((r) => !r)} aria-expanded={rejecting} aria-controls={rejectId} disabled={busy}>
            Not this one
          </button>
        )}
        <span className="spacer" />
        <button className="btn btn-link card-why" onClick={() => setWhy((w) => !w)} aria-expanded={why} aria-controls={drawerId}>
          {why ? "Hide why" : "Why?"}
        </button>
      </div>
      {canAct && !info && <LimitNote k="card_build" />}
      {!canAct && <p className="ro-note">Only this wallet's owner can act on this.</p>}

      {rejecting && (
        <div className="reject" id={rejectId}>
          <p className="reject-q" id={`${ids}-rq`}>
            What should Chief remember?
          </p>
          <div className="chips" role="radiogroup" aria-labelledby={`${ids}-rq`}>
            {REJECT_REASONS.map((r) => (
              <button key={r.id} type="button" role="radio" aria-checked={reason === r.id} className={`chip ${reason === r.id ? "chip-on" : ""}`} onClick={() => setReason(r.id)}>
                {r.label}
              </button>
            ))}
          </div>
          <div className="field">
            <label htmlFor={`${ids}-rt`}>Anything else? (optional)</label>
            <input id={`${ids}-rt`} value={text} onChange={(e) => setText(e.target.value)} maxLength={200} placeholder="e.g. I'm keeping it for the airdrop" />
          </div>
          <div className="card-actions">
            <button className="btn btn-ink" onClick={reject} disabled={!reason || busy}>
              Set it aside
            </button>
            <button className="btn btn-link" onClick={() => setRejecting(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {why && <WhyDrawer id={drawerId} card={card} facts={facts} caseFile={caseFile} tidy={tidy} other={!canAct} />}
    </article>
  );
}

/** Numbers, prices, percentages and amounts with a unit never wrap; words may. */
const NUMERIC = new Set<Fact["unit"]>(["usd", "pct", "count", "tokens", "sol", "x"]);

function WhyDrawer({ id, card, facts, caseFile, tidy, other }: { id: string; card: Card; facts: Fact[]; caseFile: Card["caseFile"]; tidy: (t: string) => string; other: boolean }) {
  const calls = useCalls();
  const { focusCall } = useView();
  const now = useNow(5000);
  const rules = rulesOf(facts);
  const shown = facts.filter((f) => !isOurRule(f));
  const caseIds = new Set((caseFile?.sections ?? []).flatMap((x) => x.facts.map((f) => `${f.id}|${f.display}`)));
  const own = shown.filter((f) => !caseIds.has(`${f.id}|${f.display}`));
  const newest = newestAsOf(facts);
  return (
    <section className="why" id={id} aria-label="Why Chief suggests this">
      <p className="why-lead">{actionSummary(card, other)}</p>
      {own.length > 0 && (
        <dl className="facts why-facts">
          {own.map((f) => (
            <div key={`${f.id}|${f.display}`}>
              <dt>{tidy(f.label).replace(/\s*\(([^)]*)\)\s*$/, "")}</dt>
              <dd className={NUMERIC.has(f.unit) || /^[−+-]?[$\d]/.test(f.display) ? "num" : undefined}>{tidy(f.display)}</dd>
            </div>
          ))}
        </dl>
      )}
      {/* What Chief checked, and its own rules: kept out of the table above, which is about this wallet. */}
      {(caseFile || rules.length > 0) && (
        <Details summary="What Chief checked" sum={`${(caseFile?.sections.length ?? 0) + (rules.length > 0 ? 1 : 0)}`} className="why-case">
          {caseFile && <CaseFileView card={card} caseFile={caseFile} />}
          {rules.length > 0 && (
            <p className="why-rules">
              <span className="why-k">Chief's rules:</span>{" "}
              {rules.map(({ f, name }, i) => (
                <span key={f.id}>
                  {i > 0 ? "; " : ""}
                  {tidy(name)} <span className="nowrap">{f.display}</span>
                </span>
              ))}
            </p>
          )}
        </Details>
      )}
      {card.simulation && (
        <p className={`why-check ${card.simulation.ok ? "ok" : "bad"}`}>
          <Icon name={card.simulation.ok ? "check" : "x"} />
          {card.simulation.ok ? `Built and tested ${ago(card.simulation.at, now)}: it goes through.` : `Tested ${ago(card.simulation.at, now)}: it would fail, so Chief won't send it as is.`}
          {card.simulation.solChangeLamports !== undefined && card.kind === "reclaim" && card.simulation.ok ? ` About +${sol(card.simulation.solChangeLamports)} SOL ${other ? "to this wallet" : "to you"}.` : ""}
        </p>
      )}
      <p className="why-foot">
        {newest ? `${dataAgeLine(newest, now)} ` : ""}
        {card.wording === "template" ? "Plain wording today." : "Worded by Claude; every number filled in by Chief's code."}
        {card.action.type === "none" ? "" : ` Checked by Chief's safety rules when built, and again when ${other ? "its owner signs" : "you sign"}.`}
      </p>
      {INSIDE && (
        <ul className="why-list">
          {facts.map((f) => (
            <li key={`${f.id}|${f.display}`} className="why-fact">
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
      )}
    </section>
  );
}
