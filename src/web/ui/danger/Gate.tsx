// The Danger Zone's warning: nothing else on the page shows until the owner ticks the box and types the phrase exactly.
// Raising ACCEPT_VERSION (new wording) brings it back for everyone.
import { useState } from "react";
import { ACCEPT_PHRASE, ACCEPT_VERSION } from "../../../core/follow/contract";
import type { FollowActions } from "../../live/types";
import { errorText } from "../../wallet";
import { homeHref } from "./parts";

/** The warning, point by point. Changing these words means raising ACCEPT_VERSION in the contract. */
export const WARNING: { head: string; text: string }[] = [
  { head: "Not financial advice.", text: "Nothing here is financial advice. Anything beyond this page is at your own risk." },
  { head: "You can lose everything you put in.", text: "Tokens like the ones Breakout trades can fall to nothing in minutes, and a copy can do worse than Breakout's own trade did." },
  { head: "Chief trades without asking you each time.", text: "Once it is set up, Chief buys and sells automatically from this account, within the limits you set." },
  {
    head: "It follows one AI trader with a short record.",
    text: "Chief copies Bumpwise Traders' Breakout, an AI trader whose track record is short and was made mostly in a falling market. Its past results say little about what comes next.",
  },
  {
    head: "Parts of this are unaudited.",
    text: "The swap guard that checks every swap on chain is published in this app's code repository but has not been audited, and neither has Squads' permission feature it relies on (version 0.1).",
  },
  {
    head: "One Chief key can make swaps from the account.",
    text: "This app holds one Chief key. It may make only Jupiter swaps whose output stays in your account. Buys are capped per day and per swap; sells back into USDC are not capped, so a copy can always be sold. The key can never withdraw.",
  },
  {
    head: "You can stop at any time.",
    text: "From the wallet that owns the account you can pause following, raise the stop flag (it freezes the Chief key on chain), withdraw your funds, or revoke the key's permissions.",
  },
];

export function Gate({ actions, again, hasAccount = false, onAccepted }: { actions: FollowActions; again: boolean; hasAccount?: boolean; onAccepted: () => void }) {
  const [read, setRead] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const exact = typed === ACCEPT_PHRASE;

  async function accept() {
    if (!read || !exact) return;
    setBusy(true);
    setError(null);
    try {
      await actions.accept(ACCEPT_VERSION, typed);
      onAccepted();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel dz-gate" aria-labelledby="dz-gate-h">
      <p className="kicker kicker-caution">Danger Zone · read this first</p>
      <h1 id="dz-gate-h" className="dz-h">
        Beyond this point, Chief trades real money for you without asking each time.
      </h1>
      {again && (
        <p className="dz-again">
          The wording below changed since you last accepted it. Please read it again{hasAccount ? ": setting up and following wait until you accept. Your money controls are below this warning and stay open either way" : ""}.
        </p>
      )}
      <ol className="dz-warn">
        {WARNING.map((w) => (
          <li key={w.head}>
            <strong>{w.head}</strong> {w.text}
          </li>
        ))}
      </ol>
      <div className="dz-accept">
        <label className="dz-check">
          <input type="checkbox" checked={read} onChange={(e) => setRead(e.target.checked)} />
          <span>I have read all of this and I accept the risk.</span>
        </label>
        <label className="dz-type">
          <span>
            To continue, type this sentence exactly: <q className="dz-phrase">{ACCEPT_PHRASE}</q>
          </span>
          <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} aria-label="Type the sentence exactly" />
        </label>
        {typed !== "" && !exact && <p className="dz-hint">Not exact yet: it must match the sentence word for word.</p>}
        {error && <p className="err">{error}</p>}
        <div className="card-actions">
          <button className="btn btn-primary" disabled={!read || !exact || busy} onClick={accept}>
            {busy ? "Saving…" : "Accept"}
          </button>
          <a className="btn btn-ghost" href={homeHref()}>
            Leave
          </a>
        </div>
      </div>
    </section>
  );
}
