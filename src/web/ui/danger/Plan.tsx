// /danger/plan: "Set your plan", a Danger Zone feature of its own, apart from Breakout: its own account, warning,
// setup, rules, journal and controls. Open to any signed-in wallet. While new plans are closed (beta) and there is no
// plan, the page says only that.
import { useState } from "react";
import { PLAN_ACCEPT_VERSION, PLAN_GAS_LAMPORTS, type PlanState } from "../../../core/follow/contract";
import { USDC_MINT } from "../../../core/jupiter";
import type { FollowSent, FollowStep, PlanActions, TokenCheck } from "../../live/types";
import { ago, shortAddr } from "../format";
import { useNow } from "../shared";
import { Gate } from "./Gate";
import { Addr, AreYouSure, Failure, money, Sent, uiAmount } from "./parts";
import { PlanTokens, type TokenPick } from "./PlanTokens";
import { VaultChart } from "./Results";
import { RulesPanel } from "./Rules";
import { Controls, Journal, VaultPanel } from "./Running";
import { Setup } from "./Setup";

const sol = (lamports: string | bigint) => Number(BigInt(lamports)) / 1e9;
const LOW_GAS = 5_000_000n; // under 0.005 SOL the page asks for a top-up (our rule)

const STATUS: Record<Exclude<PlanState["status"], "not_set_up">, { label: string; text: string }> = {
  running: { label: "Running", text: "Chief carries out your rules from the plan's account, automatically, within its limits." },
  paused: { label: "Paused", text: "You paused the plan: no rule buys anything. Rules that sell still run." },
  stopped: { label: "Stopped", text: "The plan's trading key can't swap. If you raised the stop flag, no rule buys or sells until you lower it." },
  problem: { label: "Problem", text: "Something needs a look." },
};

/** The plan's value now: the latest snapshot, else what its balances are worth. */
export function planValue(s: Pick<PlanState, "vaultValue" | "vaultBalances">): number | null {
  const last = [...s.vaultValue].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).pop();
  if (last) return last.usd;
  const known = s.vaultBalances.filter((b) => b.usd !== null);
  return known.length ? known.reduce((n, b) => n + b.usd!, 0) : null;
}

function PlanStatus({ state, waiting = false }: { state: PlanState; waiting?: boolean }) {
  if (state.status === "not_set_up") return null;
  const s = STATUS[state.status];
  const v = planValue(state);
  return (
    <section className={`panel dz-status dz-status-${state.status === "running" ? "watching" : state.status}`} aria-labelledby="dz-plan-status-h">
      <p className="section-h">Status</p>
      <h2 id="dz-plan-status-h" className="panel-h">
        <span className="dz-dot" aria-hidden="true" /> {s.label}
      </h2>
      <p className="dz-text">{state.status === "problem" && state.problem ? state.problem : s.text}</p>
      {waiting && <p className="dz-again">No rule buys anything until you accept the new wording above.</p>}
      <dl className="dz-facts">
        <div>
          <dt>Value</dt>
          <dd>{v === null ? "unknown" : money(v)}</dd>
        </div>
        <div>
          <dt>Rules</dt>
          <dd>
            {state.rules.filter((r) => r.active).length} active of {state.rules.length}
          </dd>
        </div>
        <div>
          <dt>Gas left</dt>
          <dd>{state.trader ? `${sol(state.trader.solLamports).toFixed(4)} SOL` : "unknown"}</dd>
        </div>
      </dl>
    </section>
  );
}

/** What the plan's account holds now, with what each holding cost (from the plan's own buys). */
function Holdings({ state }: { state: PlanState }) {
  const total = planValue(state);
  return (
    <section className="panel dz-holdings" aria-labelledby="dz-holdings-h">
      <p className="section-h">Holdings</p>
      <h2 id="dz-holdings-h" className="panel-h">
        What the plan holds{total !== null ? `: ${money(total)}` : ""}
      </h2>
      {state.vaultBalances.length === 0 ? (
        <p className="empty">Nothing yet.</p>
      ) : (
        <div className="dz-scroll">
          <table className="dz-table">
            <thead>
              <tr>
                <th scope="col">Token</th>
                <th scope="col">Amount</th>
                <th scope="col">Value</th>
                <th scope="col">Cost</th>
              </tr>
            </thead>
            <tbody>
              {state.vaultBalances.map((b) => {
                const p = state.positions.find((x) => x.mint === b.mint && x.status !== "closed");
                return (
                  <tr key={b.mint}>
                    <td>
                      <strong>{b.symbol ?? shortAddr(b.mint)}</strong>
                      {b.mint !== USDC_MINT && (
                        <div className="muted dz-small">
                          <Addr a={b.mint} />
                        </div>
                      )}
                    </td>
                    <td>{uiAmount(b.amountRaw, b.decimals)}</td>
                    <td>{b.usd === null ? "—" : money(b.usd)}</td>
                    <td>{p ? money(p.costUsd) : b.mint === USDC_MINT ? "" : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {state.vaultValue.length > 1 && <VaultChart points={state.vaultValue} />}
    </section>
  );
}

/** One owner-signed action with its own "Are you sure?" (top up gas, change the tokens). */
function useOwnerAction(actions: PlanActions, onChanged: () => void) {
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<FollowStep | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [sent, setSent] = useState<{ sent: FollowSent; what: string } | null>(null);
  async function run(o: Parameters<PlanActions["owner"]>[0], what: string, then?: () => void) {
    setBusy(true);
    setError(null);
    setSent(null);
    try {
      setSent({ sent: await actions.owner(o, setStep), what });
      then?.();
      onChanged();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
      setStep(null);
    }
  }
  return { busy, step, error, sent, setSent, run };
}

function GasPanel({ state, actions, onChanged }: { state: PlanState; actions: PlanActions; onChanged: () => void }) {
  const [asking, setAsking] = useState(false);
  const a = useOwnerAction(actions, onChanged);
  if (!state.trader) return null;
  const low = BigInt(state.trader.solLamports) < LOW_GAS;
  const add = Number(PLAN_GAS_LAMPORTS) / 1e9;
  return (
    <section className={`panel dz-gaspanel${low ? " dz-low" : ""}`} aria-labelledby="dz-gas-h">
      <p className="section-h">Gas</p>
      <h2 id="dz-gas-h" className="panel-h">
        The trading key's SOL: {sol(state.trader.solLamports).toFixed(4)}
      </h2>
      <p className="dz-text">
        The plan's own trading key, <Addr a={state.trader.address} n={6} />, pays the fees of every swap your rules make from this SOL. Chief never pays them.
        {low && <strong> It's running low: top it up so your rules can keep trading.</strong>}
      </p>
      {!asking && (
        <div className="card-actions">
          <button className="btn" onClick={() => (setAsking(true), a.setSent(null))}>
            Top up gas
          </button>
        </div>
      )}
      {asking && (
        <AreYouSure label="Top up gas" yes={`Yes, send ${add} SOL and sign`} busy={a.busy} step={a.step} onYes={() => void a.run({ kind: "gas", amountRaw: PLAN_GAS_LAMPORTS.toString() }, `${add} SOL sent to the plan's trading key`, () => setAsking(false))} onBack={() => setAsking(false)}>
          <p className="confirm-sum">
            Your wallet sends <strong>{add} SOL</strong> to the plan's trading key, for its fees. It stays with that key; it can't be spent on anything but this plan's swaps and their accounts.
          </p>
        </AreYouSure>
      )}
      {a.sent && <Sent sent={a.sent.sent} what={a.sent.what} onClose={() => a.setSent(null)} />}
      {a.error !== null && <Failure error={a.error} />}
    </section>
  );
}

function TokensPanel({ state, actions, onChanged }: { state: PlanState; actions: PlanActions; onChanged: () => void }) {
  const [changing, setChanging] = useState(false);
  const [pick, setPick] = useState<TokenPick>({ mints: [], ready: false, checks: null });
  const [asking, setAsking] = useState(false);
  const a = useOwnerAction(actions, onChanged);
  const mints = state.account?.buyMints ?? [];
  const name = (m: string, checks?: TokenCheck[] | null) => checks?.find((c) => c.mint === m)?.symbol ?? state.vaultBalances.find((b) => b.mint === m)?.symbol ?? null;
  return (
    <section className="panel dz-planTokens" aria-labelledby="dz-tokens-h">
      <p className="section-h">Tokens it may buy</p>
      <h2 id="dz-tokens-h" className="panel-h">
        The plan buys only these
      </h2>
      <p className="dz-text">Its buy permission allows nothing else, on chain. Rules can still sell anything the plan holds.</p>
      <ul className="dz-tokenlist">
        {mints.map((m) => (
          <li key={m}>
            <strong>{name(m) ?? "No name found"}</strong> <Addr a={m} />
          </li>
        ))}
      </ul>
      {!changing && (
        <div className="card-actions">
          <button className="btn" onClick={() => (setChanging(true), a.setSent(null))}>
            Change tokens
          </button>
        </div>
      )}
      {changing && !asking && (
        <>
          <PlanTokens check={actions.checkTokens} initial={mints} onChange={setPick} />
          <div className="card-actions">
            <button className="btn btn-primary" disabled={!pick.ready} onClick={() => setAsking(true)}>
              Review
            </button>
            <button className="btn btn-ghost" onClick={() => setChanging(false)}>
              Cancel
            </button>
          </div>
        </>
      )}
      {changing && asking && (
        <AreYouSure
          label="Change the tokens"
          yes="Yes, change them and sign"
          busy={a.busy}
          step={a.step}
          onYes={() =>
            void a.run({ kind: "tokens", buyMints: pick.mints }, "the plan's buy permission now names the new tokens", () => {
              setAsking(false);
              setChanging(false);
            })
          }
          onBack={() => setAsking(false)}
        >
          <p className="confirm-sum">
            The plan's buy permission is replaced by one that allows only{" "}
            {pick.mints.map((m, i) => (
              <span key={m}>
                {i > 0 && ", "}
                <strong>{name(m, pick.checks) ?? shortAddr(m)}</strong>
              </span>
            ))}
            . Buy rules for other tokens stop buying. Your wallet signs one transaction.
          </p>
        </AreYouSure>
      )}
      {a.sent && <Sent sent={a.sent.sent} what={a.sent.what} onClose={() => a.setSent(null)} />}
      {a.error !== null && <Failure error={a.error} />}
    </section>
  );
}

export function PlanPage({ state, actions, reload, demoWords }: { state: PlanState; actions: PlanActions; reload: () => void; demoWords?: string }) {
  const now = useNow(60_000);
  const hasPlan = state.status !== "not_set_up" && state.account !== null;
  if (!state.open && !hasPlan) return <p className="dz-na">Plans are closed during the beta.</p>;
  if (state.accepted?.version !== PLAN_ACCEPT_VERSION) {
    // Setup, adding and resuming rules wait for acceptance; the controls that protect money never do.
    return (
      <>
        <Gate accept={actions.accept} feature="plan" again={state.accepted !== null} hasAccount={hasPlan} onAccepted={reload} />
        {hasPlan && state.account && (
          <section className="dz-reaccept-controls" aria-labelledby="dz-keep-h">
            <h2 id="dz-keep-h" className="section-h">
              Your money controls stay open without accepting
            </h2>
            <p className="dz-text">Pausing, the stop flag, withdrawing, revoking and topping up gas only protect your money, so they never wait for the warning above. Pausing and deleting a rule don't either.</p>
            <div className="dz-grid">
              <div className="dz-col">
                <PlanStatus state={state} waiting />
                <Controls state={state} actions={actions} onChanged={reload} feature="plan" />
                <RulesPanel state={state} actions={actions} canAdd={false} onChanged={reload} />
              </div>
              <div className="dz-col dz-side">
                <VaultPanel account={state.account} />
                <GasPanel state={state} actions={actions} onChanged={reload} />
              </div>
            </div>
          </section>
        )}
      </>
    );
  }
  return (
    <>
      <header className="dz-top">
        <p className="kicker kicker-caution">Danger Zone · Set your plan · not financial advice · at your own risk</p>
        <h1 className="dz-h">{hasPlan ? "Your plan, carried out from an account you own." : "Set your plan: your own rules, carried out from an account you own."}</h1>
        <p className="dz-text">You can lose everything in this account. Chief carries out your rules from it automatically, inside the limits its contract enforces, without asking each time.</p>
        {!state.open && hasPlan && <p className="dz-again">New plans are closed during the beta; yours keeps working.</p>}
      </header>
      {!hasPlan ? (
        <Setup actions={actions} under={state.setup} onDone={reload} feature="plan" />
      ) : (
        <div className="dz-grid">
          <div className="dz-col">
            <PlanStatus state={state} />
            <Holdings state={state} />
            <RulesPanel state={state} actions={actions} canAdd onChanged={reload} demoWords={demoWords} />
            <Controls state={state} actions={actions} onChanged={reload} feature="plan" />
            <Journal state={state} empty="Nothing yet. The first entry appears when one of your rules fires." />
          </div>
          <div className="dz-col dz-side">
            <VaultPanel account={state.account!} />
            <GasPanel state={state} actions={actions} onChanged={reload} />
            <TokensPanel state={state} actions={actions} onChanged={reload} />
            <p className="dz-small muted">Set up {ago(state.account!.createdAt, now)}.</p>
          </div>
        </div>
      )}
    </>
  );
}
