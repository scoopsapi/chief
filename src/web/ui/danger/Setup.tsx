// Setting up the follow account: the deposit and the on-chain limits, then the server builds the transactions and the
// page shows exactly what each permission allows and the addresses it names, then "Are you sure?", then the wallet signs
// each transaction in order and the server checks and sends them.
import { useEffect, useState, type ChangeEvent } from "react";
import { FOLLOW_DEFAULTS } from "../../../core/follow/contract";
import type { FollowActions, FollowSent, FollowSetupBuilt, FollowStep } from "../../live/types";
import { Addr, AreYouSure, Failure, money, Sent } from "./parts";

/** Built transactions carry a recent blockhash: after this long the page asks to build them again. */
const BUILT_LIFE_S = 60;

const num = (s: string) => (/^\d+(\.\d+)?$/.test(s.trim()) ? Number(s.trim()) : NaN);

export function Setup({ actions, onDone }: { actions: FollowActions; onDone: () => void }) {
  const [deposit, setDeposit] = useState("");
  const [dailyCap, setDailyCap] = useState(String(FOLLOW_DEFAULTS.perDayUsd));
  const [perSwap, setPerSwap] = useState(String(FOLLOW_DEFAULTS.perTradeUsd));
  const [built, setBuilt] = useState<FollowSetupBuilt | null>(null);
  const [builtAt, setBuiltAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<FollowStep | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [sent, setSent] = useState<FollowSent | null>(null);

  useEffect(() => {
    if (!built) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [built]);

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
            : null;
  const ready = deposit.trim() !== "" && problem === null;
  const left = built ? Math.max(0, BUILT_LIFE_S - Math.floor((now - builtAt) / 1000)) : 0;

  const edit = (f: (v: string) => void) => (e: ChangeEvent<HTMLInputElement>) => {
    f(e.target.value.replace(",", "."));
    setBuilt(null);
    setConfirming(false);
    setError(null);
  };

  async function build() {
    setBusy(true);
    setError(null);
    setBuilt(null);
    try {
      const b = await actions.buildSetup({ depositUsd: d, usdcDailyCapUsd: cap, perSwapMaxUsd: swap });
      setBuilt(b);
      setBuiltAt(Date.now());
      setNow(Date.now());
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  async function sign() {
    if (!built) return;
    setBusy(true);
    setError(null);
    try {
      setSent(await actions.signSetup(built, setStep));
    } catch (e) {
      setError(e);
      setBuilt(null); // whatever happened, a second try builds fresh transactions
    } finally {
      setStep(null);
      setBusy(false);
      setConfirming(false);
    }
  }

  if (sent) {
    return (
      <section className="panel dz-setup" aria-labelledby="dz-setup-h">
        <h2 id="dz-setup-h" className="panel-h">
          Set up
        </h2>
        <Sent sent={sent} what="your follow account is set up on Solana" />
        <div className="card-actions">
          <button className="btn btn-primary" onClick={onDone}>
            {sent.unknown ? "Check again" : "Go to the account"}
          </button>
        </div>
      </section>
    );
  }

  const a = built?.account;
  return (
    <section className="panel dz-setup" aria-labelledby="dz-setup-h">
      <h2 id="dz-setup-h" className="panel-h">
        Set up your follow account
      </h2>
      <p className="panel-sub">
        Your wallet creates a Squads smart account it owns, moves the USDC you choose into it, and gives one Chief key two narrow permissions. The limits below are written on chain; Chief's own
        sizing comes after, inside them.
      </p>

      <div className="dz-form">
        <label className="dz-field">
          <span>Deposit (USDC from your wallet)</span>
          <input inputMode="decimal" placeholder="e.g. 50" value={deposit} onChange={edit(setDeposit)} aria-label="Deposit in dollars of USDC" />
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
      {problem && <p className="err">{problem}</p>}

      {!built && (
        <div className="card-actions">
          <button className="btn btn-primary" disabled={!ready || busy} onClick={build}>
            {busy ? "Building…" : "Review what this sets up"}
          </button>
        </div>
      )}

      {built && a && (
        <div className="dz-summary" aria-label="What this sets up">
          <p className="section-h">What this sets up</p>
          {(a.usdcDailyCapUsd !== cap || a.perSwapMaxUsd !== swap) && (
            <p className="dz-again">
              The server built different limits from what you typed: a daily cap of {money(a.usdcDailyCapUsd)} and {money(a.perSwapMaxUsd)} per swap. These are what you would sign.
            </p>
          )}
          <ul className="dz-perms">
            <li>
              <strong>Deposit:</strong> {money(d)} of USDC moves from your wallet into the account's vault, <Addr a={a.vault} />. Creating the accounts also costs a little SOL for rent and fees;
              your wallet shows it before you sign.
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
          {!confirming && (
            <div className="card-actions">
              {left > 0 ? (
                <button className="btn btn-primary" onClick={() => setConfirming(true)}>
                  Set it up ({left}s)
                </button>
              ) : (
                <button className="btn btn-primary" onClick={build} disabled={busy}>
                  Built over a minute ago: build again
                </button>
              )}
              <button className="btn btn-ghost" onClick={() => setBuilt(null)}>
                Change the amounts
              </button>
            </div>
          )}
          {confirming && (
            <AreYouSure
              label="Set up the follow account"
              yes={left === 0 ? "Built over a minute ago" : `Yes, sign ${built.transactions.length} transactions`}
              disabled={left === 0}
              busy={busy}
              step={step}
              onYes={sign}
              onBack={() => setConfirming(false)}
            >
              <p className="confirm-sum">
                You move <strong>{money(d)} of USDC</strong> into an account Chief will trade from automatically, within {money(a.usdcDailyCapUsd)} a day and {money(a.perSwapMaxUsd)} per swap.
                Your wallet asks you to sign {built.transactions.length} transactions, one after another; nothing is sent until all are signed.
              </p>
            </AreYouSure>
          )}
        </div>
      )}

      {error !== null && <Failure error={error} />}
    </section>
  );
}
