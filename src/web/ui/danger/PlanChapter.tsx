// The plan chapter ("Set your plan"): its state, the value first, what it holds, your rules as sentences with how near
// each is to firing, the latest activity, and the account's details (folded). A banner for fees only when they run
// low. Before a plan exists: what a plan does and "Set up a plan", or, plainly, that plans are closed or full, and the
// beta's facts (PlanBetaFacts), the same as a visitor sees before signing in.
import { PLAN_ACCEPT_VERSION, PLAN_GAS_LAMPORTS, PLAN_MAX_DEPOSIT_USD, PLANS_FULL, type FollowRule, type PlanState, type PlansPublic } from "../../../core/follow/contract";
import type { PlanActions } from "../../live/types";
import { Notice } from "../kit";
import { Icon } from "../icons";
import { Activity, AccountDetails, ChapterBody, ChapterHead, StateLine, ValueBlock, type ChapterState } from "./chapter";
import { Addr, FlagMissing, flagMissing, money, wasRevoked } from "./parts";
import { Holdings, LOW_GAS, solDollars } from "./Plan";
import { RulesPanel } from "./Rules";
import type { ManageStart } from "./Sheets";
import { symbolOr, tokenNames } from "./tokenNames";

/** The state line while the Worker has stopped new buys for every plan (PLAN_BUYS_STOPPED). */
export const PLAN_BUYS_STOPPED_LINE = "Chief has stopped new buys for every plan. Buys skipped while this is on are not made up later. Rules that sell still run, and you can withdraw under Manage.";

/** A problem the plan's state line doesn't already say (the daily Solana allowance used up, plans not configured),
 * shown as a quiet notice while the plan runs, buys stopped by Chief included. */
export function planQuietProblem(s: PlanState): string | null {
  const st = planState(s);
  return st && (st.tone === "live" || st.head === "Sells only") && s.problem ? s.problem : null;
}

/** How a plan reads now (the pill and the state line). */
export function planState(s: PlanState): ChapterState | null {
  if (s.status === "not_set_up" || !s.account) return null;
  if (wasRevoked(s))
    return {
      head: "Key removed",
      tone: "revoked",
      text: "You removed the plan's trading key: no rule can trade again. Withdraw what is left, and take the key's fee SOL back, under Manage.",
    };
  if (flagMissing(s.problem))
    return {
      head: "Halted",
      tone: "problem",
      text: s.problem ?? "The stop flag is missing.",
    };
  switch (s.status) {
    case "running":
      // The Worker has stopped new buys for every plan (PLAN_BUYS_STOPPED): said in place of "Running", nothing more.
      if (s.buysStopped) return { head: "Sells only", tone: "paused", text: PLAN_BUYS_STOPPED_LINE };
      return {
        head: "Running",
        tone: "live",
        text: "Chief carries out your rules from the plan's account, automatically, within its limits.",
      };
    case "paused":
      return {
        head: "Paused",
        tone: "paused",
        text: "You paused the plan: no rule buys anything. Rules that sell still run.",
      };
    case "stopped":
      return {
        head: "Stopped",
        tone: "stopped",
        text: "All trading is stopped on chain: no rule buys or sells until you resume trading under Manage → Emergency.",
      };
    default:
      return {
        head: "Needs a look",
        tone: "problem",
        text: s.problem ?? "Something needs a look.",
      };
  }
}

/**
 * What anyone should know before setting up a plan, each taken from the code so it can't drift: the cap and the seats
 * held from the Worker's own settings (GET /api/public/plans; left out until it has answered), the most a plan holds
 * (PLAN_MAX_DEPOSIT_USD) and the trading key's fee SOL (PLAN_GAS_LAMPORTS) from the contract. No promise of safety.
 */
export function PlanBetaFacts({ facts }: { facts: PlansPublic | null | undefined }) {
  const taken = facts?.taken;
  const seats = !facts ? "" : taken == null ? "" : taken === 0 ? ", none taken yet" : taken >= facts.cap ? ", all taken" : `, ${taken} taken so far`;
  return (
    <div className="dz-beta" data-beta>
      <p className="dz-beta-h">A beta, built for a hackathon</p>
      <ul className="dz-beta-list">
        {facts && (
          <li>
            Open to at most {facts.cap} plan accounts{seats}.
          </li>
        )}
        <li>A plan holds at most ${PLAN_MAX_DEPOSIT_USD}: everything you put in counts.</li>
        <li>Chief charges no fee. You pay Solana's network fees and each swap's own costs, and you send the plan's trading key about {Number(PLAN_GAS_LAMPORTS) / 1e9} SOL for its fees.</li>
        <li>Parts of it aren't audited. You can lose what you put in.</li>
      </ul>
    </div>
  );
}

/** Sample plan rules: shown before a plan exists, on /danger signed out, and on the home page. */
export const PLAN_EXAMPLES = ["Sell all of JUP if it trades at or under $0.18.", "Take profit: sell half of a token when it's up 40% from what the plan paid.", "Buy $5 of JTO every Monday at 9:00 AM."];

export function PlanChapter({
  state,
  actions,
  reload,
  onSetup,
  onManage,
  onAddRule,
  added,
  solUsd,
  facts,
}: {
  state: PlanState;
  actions: PlanActions;
  reload: () => void;
  onSetup: () => void;
  onManage: (start: ManageStart) => void;
  onAddRule: () => void;
  added?: string | null;
  solUsd?: number | null;
  /** The plans' public facts (undefined while loading, null when they couldn't be read), for the beta's facts. */
  facts?: PlansPublic | null;
}) {
  const st = planState(state);
  const has = state.status !== "not_set_up" && !!state.account;
  const accepted = state.accepted?.version === PLAN_ACCEPT_VERSION;
  const revoked = wasRevoked(state);
  const low = !!state.trader && BigInt(state.trader.solLamports) < LOW_GAS && !revoked;
  const quietProblem = planQuietProblem(state);
  const closed = !state.open && !has;
  const full = !has && state.open && state.full === true;
  return (
    <section id="dz-plan" className="dz-chapter dz-chapter-plan" aria-labelledby="dz-ch-plan">
      <ChapterHead
        id="dz-ch-plan"
        title={has ? "Your plan" : "Set your plan"}
        line="Your own rules (stop-losses, take-profits, dip buys, weekly buys), carried out from an account your wallet owns."
        state={st}
        actions={
          has ? (
            <>
              <button className="btn btn-primary" onClick={() => onManage(null)}>
                Manage
              </button>
              <button className="btn" onClick={() => onManage("deposit")} disabled={revoked} aria-label="Add money to your plan">
                <Icon name="coins" /> Add money
              </button>
            </>
          ) : closed || full ? undefined : (
            <button className="btn btn-primary" onClick={onSetup}>
              {state.setup && state.setup.done.length ? "Carry on setting up" : `Set up a plan · up to $${PLAN_MAX_DEPOSIT_USD} during the beta`}
            </button>
          )
        }
      />
      {closed && <p className="dz-na">Plans are closed during the beta.</p>}
      {full && <p className="dz-na">{PLANS_FULL}</p>}
      {!has && !closed && !full && (
        <div className="dz-intro">
          {state.setup && state.setup.done.length ? (
            <p className="dz-text">
              Your setup is under way: {state.setup.done.length} of {state.setup.steps} steps are on Solana. Carry on from the next one.
            </p>
          ) : (
            <>
              <p className="dz-small muted">Rules like these, written in a form or in your own words:</p>
              <ul className="c-card flush dz-examples">
                {PLAN_EXAMPLES.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {!has && <PlanBetaFacts facts={facts} />}
      {has && (
        <>
          {!state.open && <p className="dz-again">New plans are closed during the beta; yours keeps working.</p>}
          {!accepted && (
            <Notice
              tone="warn"
              title="The warning's wording changed"
              action={
                <button className="btn btn-small" onClick={onSetup}>
                  Read it again
                </button>
              }
            >
              No rule buys anything until you read it again and accept. Your money controls stay open under Manage; pausing and deleting a rule do too.
            </Notice>
          )}
          <FlagMissing missing={flagMissing(state.problem)} owner={actions.owner} onChanged={reload} />
          {st && st.tone !== "live" && <StateLine state={st} />}
          {state.tokenChange && (
            <Notice
              tone="warn"
              title="Your token change is half done"
              action={
                <button className="btn btn-small btn-primary" onClick={() => onManage(null)}>
                  Finish the change
                </button>
              }
            >
              The old list is removed; the new one isn't in place yet. The plan can't buy until you sign step 2 of 2; it can still sell.
            </Notice>
          )}
          {quietProblem && <Notice tone="rest">{quietProblem}</Notice>}
          {low && state.trader && (
            <Notice
              tone="warn"
              title="Trading fees running low"
              action={
                <button className="btn btn-small btn-primary" onClick={() => onManage(null)}>
                  Top up fees
                </button>
              }
            >
              The plan's trading key has {(Number(BigInt(state.trader.solLamports)) / 1e9).toFixed(4)} SOL
              {solDollars(state.trader.solLamports, solUsd)} left for fees. Buys wait until you top it up; sales keep trying.
            </Notice>
          )}
          <ChapterBody
            main={
              <>
                <ValueBlock label="Money in your plan" money={state.money} series={state.vaultValue} transfers={state.transfers} since={state.account!.createdAt} />
                <Holdings state={state} />
                <RulesPanel state={state} actions={actions} canAdd={accepted && !revoked} onChanged={reload} onAdd={onAddRule} added={added} />
              </>
            }
            side={
              <>
                <Activity journal={state.journal} rules={state.rules as FollowRule[]} names={tokenNames(state)} empty="Nothing yet. The first entry appears when one of your rules fires." />
                <AccountDetails
                  account={state.account!}
                  keyName="Trading key"
                  extra={
                    <>
                      <div>
                        <dt>Tokens it may buy</dt>
                        <dd>
                          {(state.account!.buyMints ?? []).length
                            ? (state.account!.buyMints ?? []).map((m) => symbolOr(tokenNames(state), m)).join(", ")
                            : "none right now"}
                        </dd>
                      </div>
                      {state.trader && (
                        <div>
                          <dt>Trading fees left</dt>
                          <dd>
                            {(Number(BigInt(state.trader.solLamports)) / 1e9).toFixed(4)} SOL{solDollars(state.trader.solLamports, solUsd)}
                            <small>
                              Paid by the plan's key, <Addr a={state.trader.address} />
                            </small>
                          </dd>
                        </div>
                      )}
                    </>
                  }
                />
              </>
            }
          />
        </>
      )}
    </section>
  );
}
