// Setting up the follow account: the deposit and the on-chain limits; then the server builds the first step and the
// page shows exactly what each permission allows and the addresses it names; then "Are you sure?"; then the wallet signs
// ONE step at a time, and each is sent and confirmed on Solana before the next is built. A wallet that simulates as it
// signs (Phantom does) needs the earlier steps on chain first: signing all four up front failed there. A setup left
// part way carries on from the first step not yet on chain (the server reads the chain to decide). The same steps set
// up a plan ("Set your plan"): its own account, the tokens it may buy, and gas SOL for its own trading key.
import { useLayoutEffect, useState, type ChangeEvent } from "react";
import { FOLLOW_DEFAULTS, PLAN_DEFAULTS, PLAN_GAS_LAMPORTS, PLAN_MAX_DEPOSIT_USD, SETUP_STEPS, type FollowSetupProgress } from "../../../core/follow/contract";
import type { DangerActions, FollowFail, FollowSent, FollowStep, PlanActions } from "../../live/types";
import { PlanTokens, type TokenPick } from "./PlanTokens";

const GAS_SOL = Number(PLAN_GAS_LAMPORTS) / 1e9;
import { Addr, AreYouSure, Failure, money, Sent, StepLine } from "./parts";

/** What each step does, in order (src/core/follow/contract.ts SETUP_STEPS). */
export const SETUP_STEP_NAMES = ["the account and your deposit", "the buy permission", "the sell permission", "the account's address table"] as const;

/** Each step's status drawn with the journal's pills (styles.css): confirmed, failed, unknown, the next one. */
const STATUS_PILL: Record<string, string> = { Confirmed: "dz-pill-landed", Failed: "dz-pill-failed", "Not confirmed yet": "dz-pill-unknown", Next: "dz-pill-claimed" };

/** A built step carries a recent blockhash: older than this, it is built again (fresh) before the wallet sees it. */
const FRESH_MS = 40_000;

const num = (s: string) => (/^\d+(\.\d+)?$/.test(s.trim()) ? Number(s.trim()) : NaN);

export function Setup({ actions, under, onDone, feature = "breakout", onBusy }: { actions: DangerActions<unknown> & Partial<Pick<PlanActions, "checkTokens">>; under?: Omit<FollowSetupProgress, "next"> | null; onDone: () => void; feature?: "breakout" | "plan"; onBusy?: (busy: boolean) => void }) {
  const plan = feature === "plan";
  const [deposit, setDeposit] = useState(plan ? String(PLAN_DEFAULTS.depositUsd) : "");
  const [dailyCap, setDailyCap] = useState(String(plan ? PLAN_DEFAULTS.usdcDailyCapUsd : FOLLOW_DEFAULTS.perDayUsd));
  const [perSwap, setPerSwap] = useState(String(plan ? PLAN_DEFAULTS.perSwapMaxUsd : FOLLOW_DEFAULTS.perTradeUsd));
  const [tokens, setTokens] = useState<TokenPick>({ mints: [], ready: false, checks: null });
  // Where the setup stands: from this visit, or (resuming) what the server last knew until the next step is built.
  const [progress, setProgress] = useState<FollowSetupProgress | null>(under && under.done.length ? { ...under, next: null } : null);
  const [builtAt, setBuiltAt] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<FollowStep | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [sigs, setSigs] = useState<Record<number, string>>({});
  const [unknownStep, setUnknownStep] = useState<{ n: number; sent: FollowSent } | null>(null);
  const [finished, setFinished] = useState<FollowSent | null>(null);
  // A signature under way: the sheet around this refuses to close until it is done.
  // Before the paint (a layout effect): the sheet is busy by the time the signing step shows, so Esc then can't close it.
  useLayoutEffect(() => onBusy?.(busy), [busy, onBusy]);

  const d = num(deposit);
  const cap = num(dailyCap);
  const swap = num(perSwap);
  const problem =
    deposit.trim() === ""
      ? null
      : !(d > 0)
        ? "The deposit must be a positive number of dollars."
        : !(cap > 0) || !(swap > 0)
          ? "Both limits must be positive numbers of dollars."
          : swap > cap
            ? "The per-swap maximum can't be above the daily cap."
            : plan && d > PLAN_MAX_DEPOSIT_USD
              ? `During the beta a plan takes at most $${PLAN_MAX_DEPOSIT_USD}.`
              : null;
  const ready = deposit.trim() !== "" && problem === null && (!plan || tokens.ready);
  const named = (m: string) => tokens.checks?.find((c) => c.mint === m)?.symbol ?? null;
  const started = progress !== null && progress.done.length > 0;

  const edit = (f: (v: string) => void) => (e: ChangeEvent<HTMLInputElement>) => {
    f(e.target.value.replace(",", "."));
    setProgress(null);
    setConfirming(false);
    setError(null);
  };

  async function review() {
    setBusy(true);
    setError(null);
    try {
      setProgress(await actions.startSetup({ depositUsd: d, usdcDailyCapUsd: cap, perSwapMaxUsd: swap, ...(plan ? { buyMints: tokens.mints } : {}) }));
      setBuiltAt(Date.now());
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  /** Signs the next step: built fresh first when it is old (or not built yet), then signed, sent and confirmed. */
  async function signNext() {
    if (!progress) return;
    setBusy(true);
    setError(null);
    setUnknownStep(null);
    let p = progress;
    try {
      if (!p.next || Date.now() - builtAt > FRESH_MS) {
        setStep({ kind: "build" });
        p = await actions.startSetup(null);
        setProgress(p);
        setBuiltAt(Date.now());
      }
      if (!p.next) {
        // Every step is on chain already.
        setFinished({ signatures: Object.values(sigs) });
        return;
      }
      const n = p.next.index;
      const r = await actions.setupStep(p, setStep);
      setSigs((s) => ({ ...s, [n]: r.signature }));
      if (r.unknown) {
        setUnknownStep({ n, sent: { signatures: [r.signature], unknown: true } });
        setProgress({ ...r, next: null });
        return;
      }
      setProgress(r);
      setBuiltAt(Date.now());
      if (r.done.length >= r.steps) setFinished({ signatures: [...Object.values(sigs), r.signature] });
    } catch (e) {
      setError(e);
      const f = e as FollowFail;
      // The server built the failed step again; a new try still builds fresh if it has grown old.
      if (f.progress) {
        setProgress(f.progress);
        setBuiltAt(Date.now());
      } else setProgress({ ...p, next: null });
    } finally {
      setStep(null);
      setBusy(false);
      setConfirming(false);
    }
  }

  if (finished) {
    return (
      <section className="dz-setup" aria-labelledby="dz-setup-h">
        <h3 id="dz-setup-h" className="dz-sec-h">
          Set up
        </h3>
        <Sent sent={finished} what={plan ? "your plan is set up on Solana" : "your follow account is set up on Solana"} />
        <div className="card-actions">
          <button className="btn btn-primary" onClick={onDone}>
            {plan ? "Go to your plan" : "Go to the account"}
          </button>
        </div>
      </section>
    );
  }

  const a = progress?.account ?? null;
  const amounts = progress?.amounts ?? { depositUsd: d, usdcDailyCapUsd: cap, perSwapMaxUsd: swap };
  const nextN = progress ? (Array.from({ length: SETUP_STEPS }, (_, i) => i + 1).find((i) => !progress.done.includes(i)) ?? null) : null;
  const failedStep = (error as FollowFail | null)?.setupStep ?? null;
  return (
    <section className="dz-setup" aria-labelledby="dz-setup-h">
      <h3 id="dz-setup-h" className="dz-sec-h">
        {plan ? "Set up your plan" : "Set up your follow account"}
      </h3>
      {plan ? (
        <p className="panel-sub">
          Your wallet creates a Squads smart account it owns, just for this plan, moves the USDC you choose into it (at most ${PLAN_MAX_DEPOSIT_USD} during the beta), and gives the plan's own trading
          key two narrow permissions. The limits and the tokens below are written on chain; your rules come after, inside them. It takes {SETUP_STEPS} transactions, signed one at a time: each is
          confirmed on Solana before the next.
        </p>
      ) : (
        <p className="panel-sub">
          Your wallet creates a Squads smart account it owns, moves the USDC you choose into it, and gives one Chief key two narrow permissions. The limits below are written on chain; Chief's own
          sizing comes after, inside them. It takes {SETUP_STEPS} transactions, signed one at a time: each is confirmed on Solana before the next.
        </p>
      )}

      {!started && (
        <div className="dz-form">
          <label className="dz-field">
            <span>Deposit (USDC from your wallet)</span>
            <input inputMode="decimal" placeholder="e.g. 50" value={deposit} onChange={edit(setDeposit)} aria-label="Deposit in dollars of USDC" />
            {plan && <small>At most ${PLAN_MAX_DEPOSIT_USD} during the beta.</small>}
          </label>
          <label className="dz-field">
            <span>Daily cap on buys (USDC, on chain)</span>
            <input inputMode="decimal" value={dailyCap} onChange={edit(setDailyCap)} aria-label="Daily cap in dollars" />
          </label>
          <label className="dz-field">
            <span>Most per swap (USDC, on chain)</span>
            <input inputMode="decimal" value={perSwap} onChange={edit(setPerSwap)} aria-label="Most per swap in dollars" />
          </label>
        </div>
      )}
      {!started && problem && <p className="err">{problem}</p>}
      {!started && plan && actions.checkTokens && (
        <PlanTokens
          check={actions.checkTokens}
          onChange={(t) => {
            setTokens(t);
            setProgress(null);
            setConfirming(false);
          }}
        />
      )}
      {!started && plan && (
        <p className="dz-text dz-gas">
          <strong>Gas for the plan's trading key:</strong> the setup also sends about {GAS_SOL} SOL from your wallet to the plan's own trading key. It pays that key's fees (and new token accounts), so
          Chief never pays them and no other key ever trades this account. You can top it up later from the plan's page.
        </p>
      )}

      {!progress && (
        <div className="card-actions">
          <button className="btn btn-primary" disabled={!ready || busy} onClick={review}>
            {busy ? "Building…" : "Review what this sets up"}
          </button>
        </div>
      )}

      {progress && a && (
        <div className="dz-summary" aria-label="What this sets up">
          <p className="section-h">What this sets up</p>
          {!started && (a.usdcDailyCapUsd !== cap || a.perSwapMaxUsd !== swap) && (
            <p className="dz-again">
              The server built different limits from what you typed: a daily cap of {money(a.usdcDailyCapUsd)} and {money(a.perSwapMaxUsd)} per swap. These are what you would sign.
            </p>
          )}
          {plan ? (
            <ul className="dz-perms">
              <li>
                <strong>Deposit:</strong> {money(amounts.depositUsd)} of USDC moves from your wallet into the plan's vault, <Addr a={a.vault} />. Creating the accounts also costs a little SOL for rent and
                fees; your wallet shows it before you sign.
              </li>
              <li>
                <strong>Gas:</strong> about {GAS_SOL} SOL goes from your wallet to the plan's trading key, <Addr a={a.chiefKey} n={6} />, for its fees. Chief made this key for this plan alone.
              </li>
              <li>
                <strong>Buy permission:</strong> the trading key may swap the vault's USDC into{" "}
                {(a.buyMints ?? tokens.mints).map((m, i) => (
                  <span key={m}>
                    {i > 0 && ", "}
                    {named(m) ?? "a token"} (<Addr a={m} />)
                  </span>
                ))}{" "}
                and nothing else, only through Jupiter's shared-accounts swap, and everything bought lands back in the vault. At most {money(a.usdcDailyCapUsd)} of USDC a day and{" "}
                {money(a.perSwapMaxUsd)} per swap. The swap guard (<Addr a={a.guardProgram} />) checks each swap on chain, before and after.
              </li>
              <li>
                <strong>Sell permission:</strong> the same kind of swap back into the vault's USDC. Not capped, so a holding can always be sold.
              </li>
              <li>
                <strong>Stop flag</strong> (<Addr a={a.stopFlag} />): only your wallet can raise it. Raised, both permissions freeze on chain.
              </li>
              <li>
                <strong>The trading key</strong> can never withdraw, send tokens anywhere else, or change these permissions.
              </li>
              <li>
                <strong>Your wallet owns the plan's account</strong> (<Addr a={a.settings} />): you can pause, raise the stop flag, withdraw or revoke at any time. It never touches a Breakout account.
              </li>
            </ul>
          ) : (
          <ul className="dz-perms">
              <li>
                <strong>Deposit:</strong> {money(amounts.depositUsd)} of USDC moves from your wallet into the account's vault, <Addr a={a.vault} />. Creating the accounts also costs a little SOL for rent
                and fees; your wallet shows it before you sign.
              </li>
              <li>
                <strong>Buy permission:</strong> the Chief key may swap the vault's USDC into a token, only through Jupiter's shared-accounts swap, and everything bought lands back in the vault. At most{" "}
                {money(a.usdcDailyCapUsd)} of USDC a day and {money(a.perSwapMaxUsd)} per swap. The swap guard (<Addr a={a.guardProgram} />) checks each swap on chain, before and after.
              </li>
              <li>
                <strong>Sell permission:</strong> the same kind of swap back into the vault's USDC. Not capped, so Chief can always sell a copy.
              </li>
              <li>
                <strong>Stop flag</strong> (<Addr a={a.stopFlag} />): only your wallet can raise it. Raised, both permissions freeze on chain.
              </li>
              <li>
                <strong>The Chief key</strong> is <Addr a={a.chiefKey} n={6} />. It can never withdraw, send tokens anywhere else, or change these permissions.
              </li>
              <li>
                <strong>Your wallet owns the account</strong> (<Addr a={a.settings} />): you can pause, raise the stop flag, withdraw or revoke at any time.
              </li>
            </ul>
          )}

          <p className="section-h">The {SETUP_STEPS} steps</p>
          <ol className="dz-steps" aria-label="Setup steps">
            {SETUP_STEP_NAMES.map((name, i) => {
              const n = i + 1;
              const status = progress.done.includes(n) ? "Confirmed" : failedStep === n ? "Failed" : unknownStep?.n === n ? "Not confirmed yet" : n === nextN ? "Next" : "Waiting";
              return (
                <li key={n} className={`dz-step dz-step-${status.toLowerCase().replace(/ /g, "-")}`} data-step={n}>
                  <span className="dz-step-n">Step {n}:</span> <span className="dz-step-name">{name[0].toUpperCase() + name.slice(1)}</span>{" "}
                  <span className={`dz-step-status pill${STATUS_PILL[status] ? ` dz-pill ${STATUS_PILL[status]}` : ""}`}>{status}</span>
                </li>
              );
            })}
          </ol>

          {unknownStep && (
            <>
              <Sent sent={unknownStep.sent} what={`step ${unknownStep.n}`} />
              <div className="card-actions">
                <button className="btn btn-primary" onClick={signNext} disabled={busy}>
                  Check again and carry on
                </button>
              </div>
            </>
          )}

          {!unknownStep && !confirming && nextN !== null && (
            <div className="card-actions">
              {started || failedStep ? (
                <button className="btn btn-primary" onClick={signNext} disabled={busy}>
                  {failedStep === nextN ? `Try step ${nextN} again` : `Sign step ${nextN} of ${SETUP_STEPS}: ${SETUP_STEP_NAMES[nextN - 1]}`}
                </button>
              ) : (
                <button className="btn btn-primary" onClick={() => setConfirming(true)} disabled={busy}>
                  Set it up
                </button>
              )}
              {!started && (
                <button className="btn btn-ghost" onClick={() => setProgress(null)} disabled={busy}>
                  Change the amounts
                </button>
              )}
            </div>
          )}
          {busy && step && !confirming && <StepLine step={step} />}

          {confirming && nextN !== null && (
            <AreYouSure label={plan ? "Set up your plan" : "Set up the follow account"} yes={`Yes, sign step 1 of ${SETUP_STEPS}`} busy={busy} step={step} onYes={signNext} onBack={() => setConfirming(false)}>
              {plan ? (
                <p className="confirm-sum">
                  You move <strong>{money(amounts.depositUsd)} of USDC</strong> and about <strong>{GAS_SOL} SOL</strong> of gas into a plan account Chief will trade from automatically, by your
                  rules, within {money(a.usdcDailyCapUsd)} a day and {money(a.perSwapMaxUsd)} per swap, buying only the tokens you listed. Your wallet asks you to sign {SETUP_STEPS} transactions,
                  one at a time: each is sent and confirmed on Solana before the next is built.
                </p>
              ) : (
                <p className="confirm-sum">
                  You move <strong>{money(amounts.depositUsd)} of USDC</strong> into an account Chief will trade from automatically, within {money(a.usdcDailyCapUsd)} a day and{" "}
                  {money(a.perSwapMaxUsd)} per swap. Your wallet asks you to sign {SETUP_STEPS} transactions, one at a time: each is sent and confirmed on Solana before the next is built.
                </p>
              )}
            </AreYouSure>
          )}
        </div>
      )}

      {error !== null && <Failure error={error} />}
    </section>
  );
}
