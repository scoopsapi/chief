// The Danger Zone: /danger is its home for any signed-in wallet, with one card per feature, each with its own account:
// "Follow Breakout" (allowlisted wallets only: /danger/breakout) and "Set your plan" (any signed-in wallet:
// /danger/plan). The two never share an account, a page or a journal. Each talks only to its own routes (api.ts) or,
// under ?mock=1, to its own mock.
import { useCallback, useEffect, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { ACCEPT_VERSION, type FollowState, type PlanState } from "../../../core/follow/contract";
import { liveFollowActions, livePlanActions } from "../../api";
import type { DangerActions, FollowActions, PlanActions } from "../../live/types";
import { mockFollowActions } from "../../mock/follow";
import { MOCK_RULE_WORDS } from "../../mock/followRules";
import { FOLLOW_SCENARIOS, PLAN_SCENARIOS, PLAN_SCENARIO_LABEL, SCENARIO_LABEL, setFollowScenario, setPlanScenario, useFollowScenario, usePlanScenario } from "../../mock/followScenario";
import { mockPlanActions } from "../../mock/plan";
import type { Signer } from "../../wallet";
import { errorText } from "../../wallet";
import { Gate } from "./Gate";
import { FlagMissing, flagMissing, money } from "./parts";
import { PlanPage, planValue } from "./Plan";
import { Results } from "./Results";
import { Controls, Journal, Positions, SettingsPanel, StatusPanel, VaultPanel } from "./Running";
import { Setup } from "./Setup";

export type DangerSub = "home" | "breakout" | "plan";
export const DANGER_PATH: Record<DangerSub, string> = { home: "/danger", breakout: "/danger/breakout", plan: "/danger/plan" };

const REFRESH_MS = 30_000;
export const NOT_AVAILABLE = "The Danger Zone isn't available for this wallet.";

function Chips<T extends string>({ label, title, list, names, on, set }: { label: string; title: string; list: readonly T[]; names: Record<T, string>; on: T | null; set: (s: T) => void }) {
  return (
    <div className="chips" role="group" aria-label={label}>
      <span className="dz-chips-k">{title}</span>
      {list.map((s) => (
        <button key={s} className={`chip ${s === on ? "chip-on" : ""}`} aria-pressed={s === on} onClick={() => set(s)}>
          {names[s]}
        </button>
      ))}
    </div>
  );
}

function MockBanner({ sub }: { sub: DangerSub }) {
  const follow = useFollowScenario();
  const plan = usePlanScenario();
  return (
    <div className="banner dz-banner" role="note">
      <p>
        <strong>Sample data.</strong> Mock mode is on (?mock=1). Addresses, tokens and signatures are made up; signing is simulated and nothing is sent.
      </p>
      {sub !== "plan" && <Chips label="Sample state" title="Breakout:" list={FOLLOW_SCENARIOS} names={SCENARIO_LABEL} on={follow} set={setFollowScenario} />}
      {sub !== "breakout" && <Chips label="Plan sample" title="Plan:" list={PLAN_SCENARIOS} names={PLAN_SCENARIO_LABEL} on={plan} set={setPlanScenario} />}
    </div>
  );
}

/** One feature's state: loaded on open, again every 30 s while visible (live), and after every change. */
function useFeature<S>(actions: DangerActions<S> | null, o: { mock: boolean; me: string | null; meKnown: boolean; sample: unknown }) {
  const [state, setState] = useState<S | null | undefined>(undefined); // undefined: still loading
  const [loadError, setLoadError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    if (!actions) return;
    try {
      setState(await actions.state());
      setLoadError(null);
    } catch (e) {
      setLoadError(errorText(e));
    }
  }, [actions]);
  useEffect(() => {
    if (!actions) return;
    if (o.mock) {
      setState(undefined);
      void reload();
      return;
    }
    if (!o.meKnown) return;
    if (!o.me) {
      setState(null);
      return;
    }
    void reload();
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void reload();
    }, REFRESH_MS);
    return () => clearInterval(t);
  }, [actions, o.mock, o.me, o.meKnown, o.sample, reload]);
  return { state, loadError, reload };
}

function Loading({ error, retry }: { error: string | null; retry: () => void }) {
  if (!error) return <div className="skeleton" aria-hidden="true" />;
  return (
    <p className="dz-na" role="alert">
      This couldn't be loaded right now ({error}).{" "}
      <button className="btn-link linklike" onClick={retry}>
        Try again
      </button>
    </p>
  );
}

const FOLLOW_STATUS: Record<FollowState["status"], string> = { not_set_up: "Not set up", watching: "Running", paused: "Paused", stopped: "Stopped", problem: "Problem" };
const PLAN_STATUS: Record<PlanState["status"], string> = { not_set_up: "Not set up", running: "Running", paused: "Paused", stopped: "Stopped", problem: "Problem" };

function FeatureCard(props: { id: DangerSub; title: string; line: string; status: string; tone: string; value: number | null; onOpen: (s: DangerSub) => void; note?: ReactNode }) {
  const open = (e: MouseEvent) => {
    e.preventDefault();
    props.onOpen(props.id);
  };
  return (
    <a className={`panel dz-card dz-card-${props.id}`} href={DANGER_PATH[props.id]} onClick={open} aria-label={`${props.title}: ${props.status}`}>
      <span className="dz-card-title">{props.title}</span>
      <span className="dz-card-line">{props.line}</span>
      <span className="dz-card-facts">
        <span className={`pill dz-card-status dz-pill-${props.tone}`}>{props.status}</span>
        {props.value !== null && <span className="dz-card-value">{money(props.value)}</span>}
      </span>
      {props.note && <span className="dz-card-note">{props.note}</span>}
      <span className="dz-card-open">Open ›</span>
    </a>
  );
}

const toneOf = (status: string) => (status === "Running" ? "landed" : status === "Paused" ? "claimed" : status === "Stopped" || status === "Problem" ? "failed" : "plain");

function Home({ follow, plan, onOpen }: { follow: FollowState | null; plan: PlanState | null; onOpen: (s: DangerSub) => void }) {
  const followValue = follow ? ([...follow.vaultValue].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).pop()?.usd ?? null) : null;
  // plan null: it couldn't be loaded (the card still opens the plan page, which says why and offers to try again).
  const planClosed = plan !== null && !plan.open && plan.status === "not_set_up";
  const planStatus = !plan ? "Not available right now" : planClosed ? "Closed during the beta" : PLAN_STATUS[plan.status];
  return (
    <>
      <header className="dz-top">
        <p className="kicker kicker-caution">Danger Zone · not financial advice · at your own risk</p>
        <h1 className="dz-h">The Danger Zone</h1>
        <p className="dz-text">Separate features, each with its own account that your wallet owns. You can lose everything you put in.</p>
      </header>
      <div className="dz-cards">
        {follow?.allowed && (
          <FeatureCard
            id="breakout"
            title="Follow Breakout"
            line="Chief copies Bumpwise Traders' Breakout, an AI trader, automatically from an account you own. Allowlisted wallets only."
            status={FOLLOW_STATUS[follow.status]}
            tone={toneOf(FOLLOW_STATUS[follow.status])}
            value={follow.status === "not_set_up" ? null : followValue}
            onOpen={onOpen}
          />
        )}
        <FeatureCard
          id="plan"
          title="Set your plan"
          line="Your own rules (stop-loss, take-profit, dip buys, weekly buys and more), carried out automatically from an account you own."
          status={planStatus}
          tone={toneOf(planStatus)}
          value={!plan || plan.status === "not_set_up" ? null : planValue(plan)}
          onOpen={onOpen}
          note={plan && !plan.open && !planClosed ? "New plans are closed during the beta; yours keeps working." : undefined}
        />
      </div>
    </>
  );
}

/** /danger/breakout: the Breakout follow, as before, without any owner rules (rules live only on plans). */
function BreakoutView({ state, actions, reload }: { state: FollowState; actions: FollowActions; reload: () => void }) {
  if (state.accepted?.version !== ACCEPT_VERSION) {
    // Setup and following wait for acceptance; the controls that protect money never do.
    const hasAccount = state.status !== "not_set_up" && state.account !== null;
    return (
      <>
        <Gate accept={actions.accept} again={state.accepted !== null} hasAccount={hasAccount} onAccepted={reload} />
        {hasAccount && state.account && (
          <section className="dz-reaccept-controls" aria-labelledby="dz-keep-h">
            <h2 id="dz-keep-h" className="section-h">
              Your money controls stay open without accepting
            </h2>
            <p className="dz-text">Pausing, the stop flag, withdrawing and revoking only protect your money, so they never wait for the warning above.</p>
            <div className="dz-grid">
              <div className="dz-col">
                <FlagMissing missing={flagMissing(state.problem)} owner={actions.owner} onChanged={reload} />
                <StatusPanel state={state} waiting />
                <Controls state={state} actions={actions} onChanged={reload} />
              </div>
              <div className="dz-col dz-side">
                <VaultPanel account={state.account} />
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
        <p className="kicker kicker-caution">Danger Zone · not financial advice · at your own risk</p>
        <h1 className="dz-h">{state.status === "not_set_up" ? "Follow Breakout from an account you own." : "Following Breakout, from an account you own."}</h1>
        <p className="dz-text">You can lose everything in this account. Chief trades from it automatically, within your limits, without asking each time.</p>
      </header>
      {state.status === "not_set_up" || !state.account ? (
        <Setup actions={actions} under={state.setup} onDone={reload} />
      ) : (
        <div className="dz-grid">
          <div className="dz-col">
            <FlagMissing missing={flagMissing(state.problem)} owner={actions.owner} onChanged={reload} />
            <StatusPanel state={state} />
            <Controls state={state} actions={actions} onChanged={reload} />
            <Positions state={state} />
            <Results state={state} />
            <Journal state={state} />
          </div>
          <div className="dz-col dz-side">
            <VaultPanel account={state.account} />
            <SettingsPanel state={state} actions={actions} onSaved={reload} />
          </div>
        </div>
      )}
    </>
  );
}

export function DangerZone({ sub, me, meKnown, mock, getSigner, onOpen }: { sub: DangerSub; me: string | null; meKnown: boolean; mock: boolean; getSigner: () => Promise<Signer>; onOpen: (s: DangerSub) => void }) {
  const followScenario = useFollowScenario(); // the samples only change under ?mock=1
  const planScenario = usePlanScenario();
  const followActions = useMemo<FollowActions | null>(() => (sub === "plan" ? null : mock ? mockFollowActions() : me ? liveFollowActions(getSigner, me) : null), [sub, mock, me, getSigner]);
  const planActions = useMemo<PlanActions | null>(() => (sub === "breakout" ? null : mock ? mockPlanActions() : me ? livePlanActions(getSigner, me) : null), [sub, mock, me, getSigner]);
  const follow = useFeature(followActions, { mock, me, meKnown, sample: followScenario });
  const plan = useFeature(planActions, { mock, me, meKnown, sample: planScenario });

  useEffect(() => {
    document.title = sub === "plan" ? "Set your plan · Chief of Staff" : sub === "breakout" ? "Follow Breakout · Chief of Staff" : "Danger Zone · Chief of Staff";
    return () => {
      document.title = "Chief of Staff";
    };
  }, [sub]);

  const signedOut = !mock && meKnown && !me;
  const back = (
    <a
      className="dz-backlink"
      href={DANGER_PATH.home}
      onClick={(e) => {
        e.preventDefault();
        onOpen("home");
      }}
    >
      ‹ Danger Zone
    </a>
  );

  let body: ReactNode;
  if (sub === "home") {
    if (signedOut) body = <p className="dz-na">Sign in with your wallet to use the Danger Zone.</p>;
    // Breakout failing to load never hides the plan card: its card only shows once the server says allowed.
    // Neither feature failing to load hides the other's card; Breakout's shows only once the server says allowed.
    else if ((plan.state === undefined && !plan.loadError) || (follow.state === undefined && !follow.loadError)) body = <div className="skeleton" aria-hidden="true" />;
    else if (plan.state === null) body = <p className="dz-na">Sign in with your wallet to use the Danger Zone.</p>;
    else body = <Home follow={follow.state ?? null} plan={plan.state ?? null} onOpen={onOpen} />;
  } else if (sub === "breakout") {
    if (signedOut || follow.state === null || (follow.state && !follow.state.allowed)) body = <p className="dz-na">{NOT_AVAILABLE}</p>;
    else if (follow.state === undefined || !followActions) body = <Loading error={follow.loadError} retry={() => void follow.reload()} />;
    else body = <BreakoutView state={follow.state} actions={followActions} reload={() => void follow.reload()} />;
  } else {
    if (signedOut || plan.state === null) body = <p className="dz-na">Sign in with your wallet to set a plan.</p>;
    else if (plan.state === undefined || !planActions) body = <Loading error={plan.loadError} retry={() => void plan.reload()} />;
    else body = <PlanPage key={planScenario ?? ""} state={plan.state} actions={planActions} reload={() => void plan.reload()} demoWords={mock && planScenario ? MOCK_RULE_WORDS[planScenario] : undefined} />;
  }

  return (
    <main id="main" className="danger">
      {mock && <MockBanner sub={sub} />}
      {sub !== "home" && !signedOut && back}
      {body}
    </main>
  );
}
