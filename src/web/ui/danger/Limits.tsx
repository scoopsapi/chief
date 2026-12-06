// "Limits on chain" in the Manage sheet, both features: the account's on-chain limits (the most one buy may spend and
// the most all buys may spend a day) and "Change limits", which replaces the buy permission with one carrying the new
// numbers. Choose -> Review ("Are you sure?") -> sign one transaction, or two (the old permission removed first) ->
// Result, as the plan's token change runs. A change half done (the sheet closed, the page reloaded) shows from state.
import { useEffect, useLayoutEffect, useState } from "react";
import { limitBounds, limitsRefusal, type ChainLimits, type FollowState, type PlanState } from "../../../core/follow/contract";
import type { FollowActions, FollowSent, PlanActions, TokenChangeStep } from "../../live/types";
import { AreYouSure, Failure, money, Sent, wasRevoked } from "./parts";

const PART_NAME = ["remove the old buy permission", "the new buy permission"];
const done = (x: FollowSent) => !x.unknown && !x.pending && !x.failed;
/** Dollars typed into a field: a number, or NaN (commas read as points). */
const dollars = (v: string) => (/^\s*\d*[.,]?\d+\s*$/.test(v) ? Number(v.trim().replace(",", ".")) : NaN);

export function LimitsPanel({
  feature,
  state,
  actions,
  onChanged,
  onBusy,
  canChange = true,
}: {
  feature: "breakout" | "plan";
  /** False before the current warning is accepted: the limits show, the change waits (a half-done one can still finish). */
  canChange?: boolean;
  state: FollowState | PlanState;
  actions: FollowActions | PlanActions;
  onChanged: () => void;
  onBusy?: (busy: boolean) => void;
}) {
  const account = state.account;
  const plan = feature === "plan";
  const [changing, setChanging] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  // Before the paint (a layout effect): the sheet is busy by the time the signing step shows, so Esc then can't close it.
  useLayoutEffect(() => onBusy?.(busy), [busy, onBusy]);
  const [perSwap, setPerSwap] = useState(account ? String(account.perSwapMaxUsd) : "");
  const [perDay, setPerDay] = useState(account ? String(account.usdcDailyCapUsd) : "");
  const [prog, setProg] = useState<TokenChangeStep | null>(null);
  type Result = { parts: FollowSent[]; of: number; limits: ChainLimits; was: ChainLimits; settingsAbove: boolean };
  const halfDone = (c: FollowState["limitsChange"]): Result | null =>
    c && account ? { parts: [{ signatures: [] }], of: 2, limits: { usdcDailyCapUsd: c.usdcDailyCapUsd, perSwapMaxUsd: c.perSwapMaxUsd }, was: account, settingsAbove: false } : null;
  const [result, setResult] = useState<Result | null>(() => halfDone(state.limitsChange));
  useEffect(() => {
    if (state.limitsChange && !result) setResult(halfDone(state.limitsChange));
  }, [state.limitsChange]); // eslint-disable-line react-hooks/exhaustive-deps
  const [error, setError] = useState<unknown>(null);
  if (!account) return null;

  const want: ChainLimits = { usdcDailyCapUsd: dollars(perDay), perSwapMaxUsd: dollars(perSwap) };
  const problem = changing ? limitsRefusal(account.feature, account, want) : null;
  const b = limitBounds(account.feature);
  const complete = result !== null && result.parts.length === result.of && result.parts.every(done);
  // The old buy permission is gone and the new one isn't in place: nothing is bought until it is; sales go on.
  const between = result !== null && result.of === 2 && result.parts.length >= 1 && done(result.parts[0]!) && !complete;
  const keyName = plan ? "the plan's trading key" : "Chief's key";
  const settingsName = plan ? "How much your rules may buy" : "How much Chief copies";

  async function run(limits: ChainLimits) {
    setBusy(true);
    setError(null);
    const was = { usdcDailyCapUsd: account!.usdcDailyCapUsd, perSwapMaxUsd: account!.perSwapMaxUsd };
    // Whether any of the owner's own settings sit above the new limits (the server lowers those once it lands).
    const s = state.settings;
    const settingsAbove = s.perTradeUsd > limits.perSwapMaxUsd || s.perDayUsd > limits.usdcDailyCapUsd || s.minUsd > limits.perSwapMaxUsd;
    try {
      const got = await actions.changeLimits(limits, setProg);
      // Finishing after the removal landed: the server builds only the new permission; it is still step 2 of 2.
      const r = between && result ? { parts: [result.parts[0]!, ...got.parts], of: 2 } : got;
      setResult({ ...r, limits, was: between && result ? result.was : was, settingsAbove: between && result ? result.settingsAbove || settingsAbove : settingsAbove });
      if (r.parts.length === r.of && r.parts.every(done)) {
        setAsking(false);
        setChanging(false);
      }
      onChanged();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
      setProg(null);
    }
  }

  const partStatus = (n: number) => {
    const x = result?.parts[n - 1];
    if (!x) return result && result.parts.length < n ? (n === 2 && between ? "Not in place yet" : "Waiting") : "Waiting";
    return x.failed ? "Failed" : x.unknown ? "Not confirmed" : x.pending ? "Sent, not confirmed yet" : "Confirmed";
  };

  return (
    <section className="dz-msec dz-limits" aria-labelledby="dz-chainlimits-h">
      <h3 id="dz-chainlimits-h" className="dz-sec-h">
        Limits on chain
      </h3>
      {state.limitsChange ? (
        <p className="dz-again">Being changed: nothing is bought until the new limits are in place. Sales go on.</p>
      ) : (
        <p className="dz-text">
          {money(account.perSwapMaxUsd)} a swap and {money(account.usdcDailyCapUsd)} of buys a day, enforced on the blockchain. Sales back into USDC are never capped.
        </p>
      )}

      {result && result.of === 2 && (
        <ol className="dz-steps dz-parts" aria-label="Limits change steps">
          {[1, 2].map((n) => {
            const st = partStatus(n);
            return (
              <li key={n} className="dz-step" data-part={n}>
                <span className="dz-step-n">{n} of 2:</span> <span className="dz-step-name">{PART_NAME[n - 1]}</span>{" "}
                <span className={`dz-step-status pill dz-pill ${st === "Confirmed" ? "dz-pill-landed" : st === "Failed" ? "dz-pill-failed" : st === "Waiting" ? "" : "dz-pill-unknown"}`}>{st}</span>
              </li>
            );
          })}
        </ol>
      )}
      {between && result && (
        <div className="notsent dz-between" role="alert">
          <p className="notsent-h">The old limits are removed; the new ones aren't in place yet</p>
          <p className="notsent-why">
            Until they are, nothing is bought, but sales go on. Sign the second step to finish: {money(result.limits.perSwapMaxUsd)} a swap and {money(result.limits.usdcDailyCapUsd)} a day.
          </p>
          <button className="btn btn-primary" disabled={busy} onClick={() => void run(result.limits)}>
            {busy ? "Working…" : "Sign 2 of 2: the new limits"}
          </button>
        </div>
      )}
      {result && result.parts.map((x, i) => (!done(x) ? <Sent key={i} sent={x} what={result.of === 2 ? PART_NAME[i]! : "the new limits"} /> : null))}
      {complete && result && (
        <div className="dz-note" role="status">
          <p>
            Done: the limits on chain are now {money(result.limits.perSwapMaxUsd)} a swap and {money(result.limits.usdcDailyCapUsd)} a day.
          </p>
          <p>
            {result.settingsAbove
              ? `Your own settings above the new limits were lowered to fit. Check them under "${settingsName}".`
              : `Your own settings were not raised. To buy more, raise them under "${settingsName}".`}
          </p>
        </div>
      )}

      {!changing && !between && !state.limitsChange && canChange && !wasRevoked(state) && (
        <div className="card-actions">
          <button className="btn" onClick={() => (setChanging(true), setAsking(false), setResult(null), setError(null), setPerSwap(String(account.perSwapMaxUsd)), setPerDay(String(account.usdcDailyCapUsd)))}>
            Change limits
          </button>
        </div>
      )}
      {changing && !asking && !between && (
        <>
          <div className="dz-form">
            <label className="dz-field">
              <span>Most per swap ($)</span>
              <input inputMode="decimal" value={perSwap} onChange={(e) => setPerSwap(e.target.value)} aria-label="Most per swap ($)" />
              <small>
                {money(b.minUsd)} to {money(b.maxPerSwapUsd)}, and no more than the daily cap
              </small>
            </label>
            <label className="dz-field">
              <span>Most bought a day ($)</span>
              <input inputMode="decimal" value={perDay} onChange={(e) => setPerDay(e.target.value)} aria-label="Most bought a day ($)" />
              <small>
                {money(b.minUsd)} to {money(b.maxDailyCapUsd)}
                {plan ? " while plans are in beta" : ""}
              </small>
            </label>
          </div>
          {problem && <p className="err">{problem.charAt(0).toUpperCase() + problem.slice(1)}.</p>}
          <div className="card-actions">
            <button className="btn btn-primary" disabled={problem !== null} onClick={() => setAsking(true)}>
              Review
            </button>
            <button className="btn btn-ghost" onClick={() => setChanging(false)}>
              Cancel
            </button>
          </div>
        </>
      )}
      {changing && asking && !between && (
        <AreYouSure label="Change the limits on chain" yes="Yes, change them and sign" busy={busy} onYes={() => void run(want)} onBack={() => setAsking(false)}>
          <table className="dz-limits-table" aria-label="Limits now and after">
            <thead>
              <tr>
                <th />
                <th>Now</th>
                <th>After</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">Most per swap</th>
                <td>{money(account.perSwapMaxUsd)}</td>
                <td>
                  <strong>{money(want.perSwapMaxUsd)}</strong>
                </td>
              </tr>
              <tr>
                <th scope="row">Most bought a day</th>
                <td>{money(account.usdcDailyCapUsd)}</td>
                <td>
                  <strong>{money(want.usdcDailyCapUsd)}</strong>
                </td>
              </tr>
            </tbody>
          </table>
          <p className="confirm-sum">
            Signing replaces this account's buy permission with one that has these limits. Your sell permission, your money and who controls the account stay as they are, and {keyName} gets no
            other new power.
          </p>
          {want.usdcDailyCapUsd > account.usdcDailyCapUsd || want.perSwapMaxUsd > account.perSwapMaxUsd ? (
            <p className="confirm-sum">
              Higher limits also put more at risk: if {keyName} were stolen, it could spend up to {money(want.usdcDailyCapUsd)} a day ({money(want.perSwapMaxUsd)} at a time) buying at bad prices.
            </p>
          ) : (
            <p className="confirm-sum">Lower limits also put less at risk if {keyName} were ever stolen.</p>
          )}
          <p className="confirm-sum">
            The new limits start a fresh day on the blockchain: up to {money(want.usdcDailyCapUsd)} can be bought from now, whatever was bought earlier today. Chief's own daily setting still counts the
            last 24 hours.
          </p>
          <p className="confirm-sum">This can take two transactions, signed one after the other: first the old permission is removed, then the new one is put in place. Between them nothing is bought; sales go on.</p>
        </AreYouSure>
      )}
      {prog && (
        <p className="dz-small muted" role="status">
          {prog.of === 2 ? `Step ${prog.part} of 2 (${PART_NAME[prog.part - 1]}): ` : ""}
          {prog.step.kind === "build" ? "building…" : prog.step.kind === "wallet" ? "check your wallet to sign…" : "sending and waiting for Solana to confirm…"}
        </p>
      )}
      {error !== null && <Failure error={error} />}
    </section>
  );
}
