// /danger/plan: "Set your plan", a Danger Zone feature of its own, apart from Breakout: its own account, warning,
// setup, rules, journal and controls. Open to any signed-in wallet. While new plans are closed (beta) and there is no
// plan, the page says only that.
import { useState } from "react";
import { PLAN_ACCEPT_VERSION, PLAN_GAS_LAMPORTS, type PlanState } from "../../../core/follow/contract";
import { USDC_MINT } from "../../../core/jupiter";
import type { FollowSent, FollowStep, PlanActions, TokenChangeStep, TokenCheck } from "../../live/types";
import { errorText } from "../../wallet";
import { ago, shortAddr } from "../format";
import { useNow } from "../shared";
import { Gate } from "./Gate";
import { Addr, AreYouSure, Failure, FlagMissing, flagMissing, money, Sent, uiAmount, wasRevoked } from "./parts";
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

/** About what a plain SOL transfer costs the trading key (the server sends everything above it). */
const TRANSFER_FEE_LAMPORTS = 5_000n;

function GasPanel({ state, actions, onChanged }: { state: PlanState; actions: PlanActions; onChanged: () => void }) {
  const [asking, setAsking] = useState<"top" | "back" | null>(null);
  const a = useOwnerAction(actions, onChanged);
  const [backBusy, setBackBusy] = useState(false);
  const [back, setBack] = useState<(FollowSent & { lamports?: string }) | null>(null);
  const [backError, setBackError] = useState<string | null>(null);
  if (!state.trader) return null;
  const held = BigInt(state.trader.solLamports);
  const low = held < LOW_GAS;
  const add = Number(PLAN_GAS_LAMPORTS) / 1e9;
  const returnable = held > TRANSFER_FEE_LAMPORTS ? held - TRANSFER_FEE_LAMPORTS : 0n;
  // After a revoke the key can't trade any more, so its SOL is of no use to the plan: put the return forward.
  const revoked = wasRevoked(state as PlanState & { revokedAt?: string | null });
  const topUpMax = 1; // SOL: the desk refuses a bigger top-up (src/core/follow/desk.ts PLAN_MAX_GAS_TOPUP_LAMPORTS)
  // While the plan holds anything, its sells (stop-losses included) pay their fees from this SOL.
  const holding = state.vaultBalances.filter((b) => b.mint !== USDC_MINT && b.amountRaw !== "0");

  async function returnGas() {
    setBackBusy(true);
    setBackError(null);
    setBack(null);
    try {
      setBack(await actions.gasBack());
      setAsking(null);
      onChanged();
    } catch (e) {
      setBackError(errorText(e));
    } finally {
      setBackBusy(false);
    }
  }

  return (
    <section className={`panel dz-gaspanel${low && !revoked ? " dz-low" : ""}`} aria-labelledby="dz-gas-h">
      <p className="section-h">Gas</p>
      <h2 id="dz-gas-h" className="panel-h">
        The trading key's SOL: {sol(state.trader.solLamports).toFixed(4)}
      </h2>
      <p className="dz-text">
        The plan's own trading key, <Addr a={state.trader.address} n={6} />, pays the fees of every swap your rules make from this SOL. Chief never pays them.
        {low && !revoked && <strong> It's running low: top it up so your rules can keep trading.</strong>}
      </p>
      {revoked && returnable > 0n && <p className="dz-again">You revoked the trading key, so it can't trade any more and its SOL is no use to the plan: return it to your wallet.</p>}
      {!asking && (
        <div className="card-actions">
          <button className="btn" onClick={() => (setAsking("top"), a.setSent(null), setBack(null))}>
            Top up gas
          </button>
          {returnable > 0n && (
            <button className={`btn${revoked ? " btn-primary" : ""}`} onClick={() => (setAsking("back"), a.setSent(null), setBack(null), setBackError(null))}>
              Return gas to my wallet
            </button>
          )}
        </div>
      )}
      {asking === "top" && (
        <AreYouSure label="Top up gas" yes={`Yes, send ${add} SOL and sign`} busy={a.busy} step={a.step} onYes={() => void a.run({ kind: "gas", amountRaw: PLAN_GAS_LAMPORTS.toString() }, `${add} SOL sent to the plan's trading key`, () => setAsking(null))} onBack={() => setAsking(null)}>
          <p className="confirm-sum">
            Your wallet sends <strong>{add} SOL</strong> to the plan's trading key, for its fees. It belongs to that key: Chief spends it only on this plan's swaps and their accounts, but anyone who
            stole the key could take it, so keep the gas small (at most {topUpMax} SOL per top-up). You can return it to your wallet any time.
          </p>
        </AreYouSure>
      )}
      {asking === "back" && (
        <AreYouSure label="Return gas to my wallet" yes={`Yes, return ${sol(returnable).toFixed(4)} SOL`} busy={backBusy} onYes={() => void returnGas()} onBack={() => setAsking(null)}>
          <p className="confirm-sum">
            About <strong>{sol(returnable).toFixed(4)} SOL</strong>, everything the trading key holds less the fee for this transfer, goes back to your wallet
            {state.account ? (
              <>
                , <Addr a={state.account.owner} />
              </>
            ) : null}
            . It can go nowhere else. Chief signs it with the plan's trading key; your wallet doesn't sign anything. Afterwards your rules can't trade until you top the gas up again.
          </p>
          {!revoked && holding.length > 0 && (
            <p className="confirm-sum dz-gas-warn">
              <strong>The plan still holds {holding.map((b) => b.symbol ?? shortAddr(b.mint)).join(", ")}.</strong> Every sale pays its fee from this gas: without it, your stop-losses and other sell
              rules can't sell. We strongly suggest returning gas only when the plan holds nothing but USDC.
            </p>
          )}
        </AreYouSure>
      )}
      {a.sent && <Sent sent={a.sent.sent} what={a.sent.what} onClose={() => a.setSent(null)} />}
      {a.error !== null && <Failure error={a.error} />}
      {back && <Sent sent={back} what={`${back.lamports ? sol(back.lamports).toFixed(4) : "the"} SOL returned to your wallet`} onClose={() => setBack(null)} />}
      {backError && (
        <div className="notsent" role="alert">
          <p className="notsent-h">Not sent: nothing changed</p>
          <p className="notsent-why">{backError}</p>
        </div>
      )}
    </section>
  );
}

const PART_NAME = ["remove the old list", "the new list"];
const done = (x: FollowSent) => !x.unknown && !x.pending && !x.failed;

function TokensPanel({ state, actions, onChanged }: { state: PlanState; actions: PlanActions; onChanged: () => void }) {
  const [changing, setChanging] = useState(false);
  const [pick, setPick] = useState<TokenPick>({ mints: [], ready: false, checks: null });
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [prog, setProg] = useState<TokenChangeStep | null>(null);
  const [result, setResult] = useState<{ parts: FollowSent[]; of: number; mints: string[]; checks: TokenCheck[] | null } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const mints = state.account?.buyMints ?? [];
  const name = (m: string, checks?: TokenCheck[] | null) => checks?.find((c) => c.mint === m)?.symbol ?? state.vaultBalances.find((b) => b.mint === m)?.symbol ?? null;
  const complete = result !== null && result.parts.length === result.of && result.parts.every(done);
  // The old list is gone and the new one isn't in place: the plan can't buy until it is, but it can still sell.
  const between = result !== null && result.of === 2 && result.parts.length >= 1 && done(result.parts[0]!) && !complete;

  async function run(list: string[], checks: TokenCheck[] | null) {
    setBusy(true);
    setError(null);
    try {
      const got = await actions.changeTokens(list, setProg);
      // Finishing after the removal landed: the server builds only the new list; it is still step 2 of 2.
      const r = between && result ? { parts: [result.parts[0]!, ...got.parts], of: 2 } : got;
      setResult({ ...r, mints: list, checks });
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
    <section className="panel dz-planTokens" aria-labelledby="dz-tokens-h">
      <p className="section-h">Tokens it may buy</p>
      <h2 id="dz-tokens-h" className="panel-h">
        The plan buys only these
      </h2>
      <p className="dz-text">Its buy permission allows nothing else, on chain. Rules can still sell anything the plan holds.</p>
      {mints.length === 0 ? (
        <p className="dz-again">None right now: the plan can't buy until a new list is in place. It can still sell.</p>
      ) : (
        <ul className="dz-tokenlist">
          {mints.map((m) => (
            <li key={m}>
              <strong>{name(m) ?? "No name found"}</strong> <Addr a={m} />
            </li>
          ))}
        </ul>
      )}

      {result && result.of === 2 && (
        <ol className="dz-steps dz-parts" aria-label="Token change steps">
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
      {between && (
        <div className="notsent dz-between" role="alert">
          <p className="notsent-h">The old list is removed; the new one isn't in place yet</p>
          <p className="notsent-why">Until it is, the plan can't buy anything, but it can still sell. Sign the second step to finish.</p>
          <button className="btn btn-primary" disabled={busy} onClick={() => void run(result!.mints, result!.checks)}>
            {busy ? "Working…" : "Sign 2 of 2: the new list"}
          </button>
        </div>
      )}
      {result && result.parts.map((x, i) => (!done(x) ? <Sent key={i} sent={x} what={PART_NAME[i]!} /> : null))}
      {complete && result && (
        <p className="dz-note" role="status">
          Done: the plan may now buy only {result.mints.map((m) => name(m, result.checks) ?? shortAddr(m)).join(", ")}.
        </p>
      )}

      {!changing && !between && (
        <div className="card-actions">
          <button className="btn" onClick={() => (setChanging(true), setResult(null), setError(null))}>
            Change tokens
          </button>
        </div>
      )}
      {changing && !asking && !between && (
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
      {changing && asking && !between && (
        <AreYouSure label="Change the tokens" yes="Yes, change them and sign" busy={busy} onYes={() => void run(pick.mints, pick.checks)} onBack={() => setAsking(false)}>
          <p className="confirm-sum">
            The plan's buy permission is replaced by one that allows only{" "}
            {pick.mints.map((m, i) => (
              <span key={m}>
                {i > 0 && ", "}
                <strong>{name(m, pick.checks) ?? shortAddr(m)}</strong>
              </span>
            ))}
            . This can take two transactions, signed one after the other: first the old list is removed, then the new list is put in place. Between them the plan can't buy, but it can still
            sell. Buy rules for tokens not on the new list stop buying.
          </p>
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

/** The plan's own sizing: Chief's limits on rule buys, saved through /api/plan/settings (the server clamps them). */
function PlanLimits({ state, actions, onSaved }: { state: PlanState; actions: PlanActions; onSaved: () => void }) {
  const s = state.settings;
  const [perTrade, setPerTrade] = useState(String(s.perTradeUsd));
  const [perDay, setPerDay] = useState(String(s.perDayUsd));
  const [maxOpen, setMaxOpen] = useState(String(s.maxOpenUsd));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const nums = [perTrade, perDay, maxOpen].map((v) => (/^\d*\.?\d+$/.test(v.trim()) ? Number(v.trim()) : NaN));
  const bad = nums.some((n) => !(n > 0));

  async function save() {
    const want = { ...state.settings, perTradeUsd: nums[0]!, perDayUsd: nums[1]!, maxOpenUsd: nums[2]! };
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const kept = await actions.saveSettings(want);
      const changed = (["perTradeUsd", "perDayUsd", "maxOpenUsd"] as const).filter((k) => kept[k] !== want[k]);
      setPerTrade(String(kept.perTradeUsd));
      setPerDay(String(kept.perDayUsd));
      setMaxOpen(String(kept.maxOpenUsd));
      const words = { perTradeUsd: "the most per buy", perDayUsd: "the most per day", maxOpenUsd: "the most held" };
      setNote(changed.length ? `Saved, but the server adjusted ${changed.map((k) => words[k]).join(" and ")} to stay inside the plan's limits.` : "Saved.");
      onSaved();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const field = (label: string, value: string, set: (v: string) => void) => (
    <label className="dz-field">
      <span>{label}</span>
      <input inputMode="decimal" value={value} onChange={(e) => (set(e.target.value.replace(",", ".")), setNote(null))} aria-label={label} />
    </label>
  );
  return (
    <section className="panel dz-planLimits" aria-labelledby="dz-limits-h">
      <p className="section-h">Limits</p>
      <h2 id="dz-limits-h" className="panel-h">
        How much your rules may buy
      </h2>
      <p className="panel-sub">
        Chief's own limits on every rule's buy, in dollars. The plan's on-chain caps{state.account ? ` (${money(state.account.usdcDailyCapUsd)} a day, ${money(state.account.perSwapMaxUsd)} per swap)` : ""} bound
        them whatever is saved here. Sells are never limited.
      </p>
      <div className="dz-form">
        {field("Most per buy ($)", perTrade, setPerTrade)}
        {field("Most bought in any 24 hours ($)", perDay, setPerDay)}
        {field("Most held across the plan's tokens ($)", maxOpen, setMaxOpen)}
      </div>
      {bad && <p className="err">Each limit must be a number of dollars above 0.</p>}
      {error && <p className="err">{error}</p>}
      {note && (
        <p className="dz-note" role="status">
          {note}
        </p>
      )}
      <div className="card-actions">
        <button className="btn btn-primary" disabled={bad || busy} onClick={() => void save()}>
          {busy ? "Saving…" : "Save limits"}
        </button>
      </div>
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
                <FlagMissing missing={flagMissing(state.problem)} owner={actions.owner} onChanged={reload} />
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
            <FlagMissing missing={flagMissing(state.problem)} owner={actions.owner} onChanged={reload} />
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
            <PlanLimits state={state} actions={actions} onSaved={reload} />
            <p className="dz-small muted">Set up {ago(state.account!.createdAt, now)}.</p>
          </div>
        </div>
      )}
    </>
  );
}
