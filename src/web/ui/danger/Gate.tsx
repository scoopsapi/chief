// A Danger Zone feature's warning: nothing past it shows until the owner ticks the box and types the phrase exactly.
// Each feature has its own (Breakout: WARNING with ACCEPT_*; a plan: PLAN_WARNING with PLAN_ACCEPT_*). Raising a version
// (new wording) brings it back; the money controls stay reachable below it.
import { useState } from "react";
import { ACCEPT_PHRASE, ACCEPT_VERSION, PLAN_ACCEPT_PHRASE, PLAN_ACCEPT_VERSION, PLAN_MAX_DEPOSIT_USD } from "../../../core/follow/contract";
import { errorText } from "../../wallet";
import { homeHref } from "./parts";
import { Details } from "../kit";

/** Breakout's warning, point by point. Changing these words means raising ACCEPT_VERSION in the contract. */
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
    text: "This app holds one Chief key. It may make only Jupiter swaps whose output stays in your account. Buys are capped per day and per swap; sells back into USDC are not capped, so a copy can always be sold. The key can never withdraw. But if it were stolen, it could still drain money in practice: it may buy any token, so a thief could spend up to the daily cap every day (at most the per-swap maximum each time) buying a thin token they control at a bad price, and sell your holdings at a bad price, because nothing on chain sets a price floor. Raising the stop flag or revoking the key ends it at once.",
  },
  {
    head: "You can stop at any time.",
    text: "From the wallet that owns the account you can pause following, raise the stop flag (it freezes the Chief key on chain), withdraw your funds, or revoke the key's permissions.",
  },
];

/** The plan's own warning (no Breakout in it). Changing these words means raising PLAN_ACCEPT_VERSION in the contract. */
export const PLAN_WARNING: { head: string; text: string }[] = [
  { head: "Not financial advice.", text: "Nothing here is financial advice. A plan carries out your own rules, at your own risk." },
  { head: "You can lose everything you put in.", text: "Tokens can fall to nothing in minutes, and a rule can buy or sell at a bad moment. Chief doesn't judge your rules; it carries them out." },
  {
    head: "Chief carries out your rules without asking each time.",
    text: "Once the plan is set up, Chief buys and sells automatically from its account, following your rules, inside the limits its contract enforces on chain: the daily cap, the most per swap, and the tokens it may buy.",
  },
  { head: "This is a beta.", text: `During the beta a plan takes at most $${PLAN_MAX_DEPOSIT_USD}, and new plans may close at any time.` },
  {
    head: "Parts of this are unaudited.",
    text: "The swap guard that checks every swap on chain is published in this app's code repository but has not been audited, and neither has Squads' permission feature it relies on (version 0.1).",
  },
  {
    head: "The plan has its own trading key.",
    text: "Chief makes a trading key for this plan alone; you pay its fees by sending it about 0.02 SOL at setup. It may make only Jupiter swaps whose output stays in the plan's account, and buy only the tokens you list. Its buys are capped per day and per swap; sells back into USDC are not, so a holding can always be sold. It can never withdraw from the plan's account. The gas is different: the SOL you send the key for its fees belongs to the key, so anyone who stole the key could take that SOL outright (about 0.02 SOL at setup, up to 1 SOL per top-up); keep that gas small. And a thief could still lose you money in the account: it can buy only the tokens you listed, yet a thief could buy them at a bad price, up to the daily cap every day and the per-swap maximum each time, and sell your holdings at a bad price, because nothing on chain sets a price floor. Raising the stop flag or revoking the key ends the trading at once; only returning the gas to your wallet takes the gas back.",
  },
  {
    head: "You can stop at any time.",
    text: "From the wallet that owns the plan you can pause it, raise the stop flag (it freezes the trading key on chain), withdraw your funds, or revoke the key's permissions.",
  },
];

/**
 * The warning in five short lines, each true of what is on chain (src/core/squads/policy.ts), the same substance as the
 * full text: the buy permission is Jupiter's shared-accounts swap only, paid from the vault's USDC into a token account
 * the vault owns, under a daily spending limit and a per-swap maximum the guard checks, with no token list for Breakout
 * (any token) and the plan's list for a plan; the sell permission is the same swap back into the vault's USDC, never
 * capped; nothing on chain sets a price, so a stolen key could still drain the account through bad trades (and a plan's
 * key holds its own fee SOL); the guard refuses every swap while the stop flag is up. Never claim money can't leave:
 * test/e2e/danger-page.e2e.ts checks these lines as shown. The full warning stays one fold away, word for word.
 */
export const FIVE: Record<"breakout" | "plan", { head: string; text: string }[]> = {
  breakout: [
    { head: "What it does:", text: "Chief's key buys and sells for you through Jupiter, copying Breakout, without asking each time. Every swap lands back in your account." },
    {
      head: "If the key were stolen:",
      text: "a thief could still drain this account. The key may buy any token, so they could spend up to your daily cap every day (at most your per-swap maximum each time) buying a thin token they control at a bad price, and sell what you hold cheaply. Nothing on chain sets a price.",
    },
    { head: "What you can lose:", text: "everything you put in, whether Breakout trades badly or the key is misused. Not financial advice." },
    { head: "How to stop:", text: "pause, stop all trading on chain, withdraw, or remove Chief's key, from your wallet, at any time. Stopping or removing the key ends any trading at once." },
    { head: "Unaudited:", text: "the swap guard and Squads' permission feature haven't been audited." },
  ],
  plan: [
    { head: "What it does:", text: "your plan's own key buys and sells by your rules through Jupiter, only the tokens you list, without asking each time. Every swap lands back in the plan's account." },
    {
      head: "If the key were stolen:",
      text: "a thief could buy your listed tokens at any price, up to your daily cap every day (at most your per-swap maximum each time), and sell what the plan holds cheaply. They could also take the fee SOL you send the key outright (about 0.02 SOL at setup, up to 1 SOL per top-up). Nothing on chain sets a price.",
    },
    { head: "What you can lose:", text: `everything you put in (at most $${PLAN_MAX_DEPOSIT_USD} during the beta), whether a rule fires at a bad moment or the key is misused. Not financial advice.` },
    { head: "How to stop:", text: "pause, stop all trading on chain, withdraw, remove the key or take its fee SOL back, from your wallet, at any time. Stopping or removing the key ends any trading at once." },
    { head: "Unaudited:", text: "the swap guard and Squads' permission feature haven't been audited." },
  ],
};

/** What differs between the two features' warnings. */
export const GATES = {
  breakout: { warning: WARNING, five: FIVE.breakout, phrase: ACCEPT_PHRASE, version: ACCEPT_VERSION, title: "Chief trades real money for you, without asking each time.", waits: "new copies wait" },
  plan: { warning: PLAN_WARNING, five: FIVE.plan, phrase: PLAN_ACCEPT_PHRASE, version: PLAN_ACCEPT_VERSION, title: "A plan trades real money by your rules, without asking each time.", waits: "setting up, adding rules and resuming them wait" },
} as const;

export function Gate({ accept: send, feature = "breakout", again, hasAccount = false, onAccepted, onLeave }: { accept: (version: number, typed: string) => Promise<void>; feature?: keyof typeof GATES; again: boolean; hasAccount?: boolean; onAccepted: () => void; onLeave?: () => void }) {
  const g = GATES[feature];
  const [read, setRead] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const exact = typed === g.phrase;

  async function accept() {
    if (!read || !exact) return;
    setBusy(true);
    setError(null);
    try {
      await send(g.version, typed);
      onAccepted();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="dz-gate" aria-labelledby="dz-gate-h">
      <p className="kicker kicker-caution">Read this first</p>
      <h3 id="dz-gate-h" className="dz-gate-h">
        {g.title}
      </h3>
      {again && (
        <p className="dz-again">
          The wording below changed since you last accepted it. Please read it again{hasAccount ? `: ${g.waits} until you accept. Your money controls stay open either way, under Manage` : ""}.
        </p>
      )}
      <ul className="dz-five">
        {g.five.map((w) => (
          <li key={w.head}>
            <strong>{w.head}</strong> {w.text}
          </li>
        ))}
      </ul>
      <Details summary="Read the full warning" sum={`${g.warning.length} points`} className="dz-fullwarn">
        <ol className="dz-warn">
          {g.warning.map((w) => (
            <li key={w.head}>
              <strong>{w.head}</strong> {w.text}
            </li>
          ))}
        </ol>
      </Details>
      <div className="dz-accept">
        <label className="dz-check">
          <input type="checkbox" checked={read} onChange={(e) => setRead(e.target.checked)} />
          <span>I have read all of this and I accept the risk.</span>
        </label>
        <label className="dz-type">
          <span>
            To continue, type this sentence exactly: <q className="dz-phrase">{g.phrase}</q>
          </span>
          <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} aria-label="Type the sentence exactly" />
        </label>
        {typed !== "" && !exact && <p className="dz-hint">Not exact yet: it must match the sentence word for word.</p>}
        {error && <p className="err">{error}</p>}
        <div className="card-actions">
          <button className="btn btn-primary" disabled={!read || !exact || busy} onClick={accept}>
            {busy ? "Saving…" : "Accept"}
          </button>
          {onLeave ? (
            <button className="btn btn-ghost" onClick={onLeave}>
              Leave
            </button>
          ) : (
            <a className="btn btn-ghost" href={homeHref()}>
              Leave
            </a>
          )}
        </div>
      </div>
    </section>
  );
}
