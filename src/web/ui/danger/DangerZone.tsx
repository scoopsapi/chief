// The Danger Zone: one page (plan B), /danger, with /danger/breakout and /danger/plan scrolling to a chapter.
//   1. an amber band: real money, traded automatically inside limits on chain, not financial advice;
//   2. the value first: "Money Chief trades for you" with what it made since you started (never counting money you
//      added or took out), and a tile per account that jumps to its chapter;
//   3. Follow Breakout (allowlisted wallets; anyone else sees Breakout's public record, following invite-only);
//   4. Your plan (any signed-in wallet; plans can be closed or full for new owners, never for existing ones);
//   5. one closing line.
// Every control lives in a sheet (Set up, Manage, Add a rule). The two features never share an account, a sheet or a
// journal. Each talks only to its own routes (api.ts) or, under ?mock=1, to its own mock.
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { PLANS_FULL, type FollowState, type PlansPublic, type PlanState } from "../../../core/follow/contract";
import { fetchBreakoutPublic, fetchPlansPublic, liveFollowActions, livePlanActions } from "../../api";
import type { DangerActions, FollowActions, PlanActions, PublicRecordLoader } from "../../live/types";
import { mockFollowActions, samplePublicRecord } from "../../mock/follow";
import { MOCK_RULE_WORDS } from "../../mock/followRules";
import { FOLLOW_SCENARIOS, PLAN_SCENARIOS, PLAN_SCENARIO_LABEL, SCENARIO_LABEL, setFollowScenario, setPlanScenario, useFollowScenario, usePlanScenario } from "../../mock/followScenario";
import { mockPlanActions, samplePlansPublic } from "../../mock/plan";
import type { Signer } from "../../wallet";
import { errorText } from "../../wallet";
import { Icon } from "../icons";
import { BreakoutChapter, breakoutState, PublicBreakout } from "./Breakout";
import { money, signedMoney, signedPct } from "./parts";
import { planValue } from "./Plan";
import { PlanBetaFacts, PlanChapter, planState, PLAN_EXAMPLES } from "./PlanChapter";
import { ManageSheet, RuleSheet, SetupSheet, type Feature, type ManageStart } from "./Sheets";

export type DangerSub = "home" | "breakout" | "plan";
export const DANGER_PATH: Record<DangerSub, string> = {
  home: "/danger",
  breakout: "/danger/breakout",
  plan: "/danger/plan",
};

const REFRESH_MS = 30_000;
const WSOL = "So11111111111111111111111111111111111111112";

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

function MockBanner() {
  const follow = useFollowScenario();
  const plan = usePlanScenario();
  return (
    <div className="banner dz-banner" role="note">
      <p>
        <strong>Sample data.</strong> Mock mode is on (?mock=1). Addresses, tokens and signatures are made up; signing is simulated and nothing is sent.
      </p>
      <Chips label="Sample state" title="Breakout:" list={FOLLOW_SCENARIOS} names={SCENARIO_LABEL} on={follow} set={setFollowScenario} />
      <Chips label="Plan sample" title="Plan:" list={PLAN_SCENARIOS} names={PLAN_SCENARIO_LABEL} on={plan} set={setPlanScenario} />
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
    if (!actions) {
      if (o.meKnown && !o.me && !o.mock) setState(null);
      return;
    }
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

/** A chapter still loading (the shape of it), or that couldn't be loaded (and a way to try again). */
/**
 * Signed out, in "Set your plan": whether a sign-in can start a plan, known before it from the public facts. Closed or
 * full is said plainly instead of inviting a sign-in that ends at a closed door; open (or unknown: the facts couldn't
 * be read) says how to start. Nothing until the facts have answered.
 */
function PlanDoor({ facts }: { facts: PlansPublic | null | undefined }) {
  if (facts === undefined) return null;
  if (facts && !facts.open) return <p className="dz-na">New plans aren't open yet.</p>;
  if (facts && facts.taken !== null && facts.taken >= facts.cap) return <p className="dz-na">{PLANS_FULL}</p>;
  return <p className="dz-na">Sign in with your wallet to set a plan.</p>;
}

/** The same door in a few words, for the signed-out tile and the plan panel's tag. Null until the facts have answered. */
function planDoorTag(facts: PlansPublic | null | undefined): string | null {
  if (facts === undefined) return null;
  if (facts && !facts.open) return "Not open yet";
  if (facts && facts.taken !== null && facts.taken >= facts.cap) return "Full for now";
  return "Open to anyone signed in";
}

const PANEL: Record<"plan" | "breakout", { label: string; icon: "receipt" | "activity" }> = {
  plan: { label: "Your own rules", icon: "receipt" },
  breakout: { label: "Copy a trader", icon: "activity" },
};

/**
 * One of the two separate things the Danger Zone holds, framed apart from the other: a labelled header (what kind of
 * thing it is, and who can use it when that is worth saying), then its chapter, whatever state that is in.
 */
function Panel({ kind, tag, children }: { kind: "plan" | "breakout"; tag?: string | null; children: ReactNode }) {
  return (
    <div className={`dz-panel dz-panel-${kind}`}>
      <p className="dz-panel-h">
        <span className="ico ico-cobalt">
          <Icon name={PANEL[kind].icon} />
        </span>
        <span className="dz-panel-k">{PANEL[kind].label}</span>
        {tag && <span className="dz-panel-tag">{tag}</span>}
      </p>
      {children}
    </div>
  );
}

/** Signed out: the two things side by side, each with what it is and who can use it; a tap goes to its panel. */
function Door({ id, title, line, tag, onOpen }: { id: "plan" | "breakout"; title: string; line: string; tag: string | null; onOpen: (s: DangerSub) => void }) {
  return (
    <a
      className={`c-card dz-door dz-door-${id}`}
      href={DANGER_PATH[id]}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey) return;
        e.preventDefault();
        onOpen(id);
      }}
    >
      <span className="dz-door-k">{PANEL[id].label}</span>
      <span className="dz-door-t">{title}</span>
      <span className="dz-door-s">{line}</span>
      {tag && <span className="pill dz-door-tag">{tag}</span>}
      <span className="dz-card-open" aria-hidden="true">
        <Icon name="chevron" />
      </span>
    </a>
  );
}

function Loading({ id, title, error, retry }: { id: string; title: string; error: string | null; retry: () => void }) {
  return (
    <section id={id} className="dz-chapter" aria-label={title} aria-busy={!error}>
      <h2 className="dz-ch-h">{title}</h2>
      {!error ? (
        <div className="skeleton dz-skel dz-skel-said" role="status">
          Loading…
        </div>
      ) : (
        <p className="dz-na" role="alert">
          This couldn't be loaded right now ({error}).{" "}
          <button className="btn-link linklike" onClick={retry}>
            Try again
          </button>
        </p>
      )}
    </section>
  );
}

const FOLLOW_STATUS: Record<FollowState["status"], string> = {
  not_set_up: "Not set up",
  watching: "Running",
  paused: "Paused",
  stopped: "Stopped",
  problem: "Problem",
};
const PLAN_STATUS: Record<PlanState["status"], string> = {
  not_set_up: "Not set up",
  running: "Running",
  paused: "Paused",
  stopped: "Stopped",
  problem: "Problem",
};
export const toneOf = (status: string) => (status === "Running" ? "live" : status === "Paused" || status === "Sells only" ? "paused" : status === "Stopped" || status === "Problem" || status === "Key removed" ? "stopped" : "plain");

/** The plan tile's status word: "Sells only" (paused tone) while Chief has stopped new buys for every plan. */
export function planTileStatus(plan: PlanState | null): string {
  if (!plan) return "Not available right now";
  const pSet = plan.status !== "not_set_up" && !!plan.account;
  if (!plan.open && plan.status === "not_set_up") return "Closed during the beta";
  if (plan.full && !pSet) return "Full for now";
  const head = planState(plan)?.head;
  if (head === "Key removed" || head === "Sells only") return head;
  return PLAN_STATUS[plan.status];
}

/** A tile for one account: its value, change and state; it jumps to the account's chapter. */
function Tile(props: {
  id: Exclude<DangerSub, "home">;
  title: string;
  status: string;
  value: number | null;
  change: number | null;
  changePct: number | null;
  note?: ReactNode;
  onOpen: (s: DangerSub) => void;
}) {
  const open = (e: MouseEvent) => {
    e.preventDefault();
    props.onOpen(props.id);
  };
  return (
    <a className={`c-card dz-card dz-card-${props.id}`} href={DANGER_PATH[props.id]} onClick={open} aria-label={`${props.title}: ${props.status}`}>
      <span className="dz-card-top">
        <span className="dz-card-title">{props.title}</span>
        <span className={`pill dz-card-status dz-tone-${toneOf(props.status)}`}>{props.status}</span>
      </span>
      {props.value !== null && <span className="dz-card-value">{money(props.value)}</span>}
      {props.change !== null && (
        <span className={`dz-card-change ${props.change > 0.005 ? "up" : props.change < -0.005 ? "down" : ""}`}>
          {signedMoney(props.change)}
          {props.changePct !== null ? ` (${signedPct(props.changePct)})` : ""} since you started
        </span>
      )}
      {props.note && <span className="dz-card-note">{props.note}</span>}
      <span className="dz-card-open" aria-hidden="true">
        <Icon name="chevron" />
      </span>
    </a>
  );
}

/** The value first: what Chief trades for you across both accounts, and a tile per account. */
function Overview({ follow, plan, onOpen }: { follow: FollowState | null; plan: PlanState | null; onOpen: (s: DangerSub) => void }) {
  const fSet = !!follow?.allowed && follow.status !== "not_set_up" && !!follow.account;
  const pSet = !!plan && plan.status !== "not_set_up" && !!plan.account;
  const fValue = fSet ? (follow!.money?.nowUsd ?? [...follow!.vaultValue].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).pop()?.usd ?? null) : null;
  const pValue = pSet ? planValue(plan!) : null;
  const gain = (m: FollowState["money"]) => (m && m.gainUsd !== null ? m.gainUsd : null);
  const fGain = fSet ? gain(follow!.money) : null;
  const pGain = pSet ? gain(plan!.money) : null;
  const total = fValue === null && pValue === null ? null : (fValue ?? 0) + (pValue ?? 0);
  const totalGain = fGain === null && pGain === null ? null : (fGain ?? 0) + (pGain ?? 0);
  const putIn = (fSet ? (follow!.money?.putInUsd ?? 0) : 0) + (pSet ? (plan!.money?.putInUsd ?? 0) : 0);
  const pctOf = (g: number | null, base: number | undefined) => (g === null || !base ? null : (g / base) * 100);
  const fStatus = follow ? (breakoutState(follow)?.head === "Key removed" ? "Key removed" : FOLLOW_STATUS[follow.status]) : "";
  const pStatus = planTileStatus(plan);
  return (
    <section className="dz-overview" aria-labelledby="dz-h1">
      <h1 id="dz-h1" className="dz-h">
        Danger Zone
      </h1>
      {total !== null ? (
        <div className="dz-total-block">
          <p className="dz-value-k">Money Chief trades for you</p>
          <p className="dz-value-now big-num dz-total-now">{money(total)}</p>
          {totalGain !== null && (
            <p className={`dz-value-change ${totalGain > 0.005 ? "up" : totalGain < -0.005 ? "down" : ""}`}>
              {signedMoney(totalGain)}
              {putIn > 0 ? ` (${signedPct((totalGain / putIn) * 100)})` : ""} since you started
            </p>
          )}
        </div>
      ) : (
        <ul className="dz-three">
          <li>Chief trades for you, without asking each time, from accounts your wallet owns.</li>
          <li>Limits per day and per trade are written on the blockchain; only your wallet can take money out.</li>
          <li>You can lose everything you put in. Not financial advice.</li>
        </ul>
      )}
      <div className="dz-cards">
        {follow?.allowed && (
          <Tile
            id="breakout"
            title="Follow Breakout"
            status={fStatus}
            value={fValue}
            change={fGain}
            changePct={pctOf(fGain, follow.money?.putInUsd)}
            onOpen={onOpen}
            note={!fSet ? "Allowlisted wallets only." : undefined}
          />
        )}
        {plan && (
          <Tile
            id="plan"
            title="Set your plan"
            status={pStatus}
            value={pValue}
            change={pGain}
            changePct={pctOf(pGain, plan.money?.putInUsd)}
            onOpen={onOpen}
            note={!plan.open && pSet ? "New plans are closed during the beta; yours keeps working." : undefined}
          />
        )}
      </div>
    </section>
  );
}

type SheetOpen = { kind: "setup"; feature: Feature } | { kind: "manage"; feature: Feature; start: ManageStart } | { kind: "rule" } | null;

export function DangerZone({
  sub,
  me,
  meKnown,
  mock,
  getSigner,
  onOpen,
}: {
  sub: DangerSub;
  me: string | null;
  meKnown: boolean;
  mock: boolean;
  getSigner: () => Promise<Signer>;
  onOpen: (s: DangerSub) => void;
}) {
  const followScenario = useFollowScenario(); // the samples only change under ?mock=1
  const planScenario = usePlanScenario();
  const followActions = useMemo<FollowActions | null>(() => (mock ? mockFollowActions() : me ? liveFollowActions(getSigner, me) : null), [mock, me, getSigner]);
  const planActions = useMemo<PlanActions | null>(() => (mock ? mockPlanActions() : me ? livePlanActions(getSigner, me) : null), [mock, me, getSigner]);
  const publicRecord = useMemo<PublicRecordLoader>(() => {
    if (!mock) return fetchBreakoutPublic;
    const b = new URLSearchParams(location.search).get("builder");
    return async () => samplePublicRecord(Date.now(), b === "none" || b === "paused" ? b : "live");
  }, [mock]);
  // Whether new plans are open, the cap and the seats held: known before a sign-in (GET /api/public/plans).
  const [plansFacts, setPlansFacts] = useState<PlansPublic | null | undefined>(undefined);
  useEffect(() => {
    if (mock) {
      setPlansFacts(samplePlansPublic(planScenario));
      return;
    }
    let live = true;
    fetchPlansPublic().then(
      (f) => live && setPlansFacts(f),
      () => live && setPlansFacts(null),
    );
    return () => {
      live = false;
    };
  }, [mock, planScenario]);
  const follow = useFeature(followActions, {
    mock,
    me,
    meKnown,
    sample: followScenario,
  });
  const plan = useFeature(planActions, {
    mock,
    me,
    meKnown,
    sample: planScenario,
  });
  const [sheet, setSheet] = useState<SheetOpen>(null);
  const [added, setAdded] = useState<string | null>(null);
  const [solUsd, setSolUsd] = useState<number | null>(null);
  const demoWords = mock && planScenario ? MOCK_RULE_WORDS[planScenario] : undefined;

  useEffect(() => {
    document.title = sub === "plan" ? "Your plan · Danger Zone · Chief by Bumpwise" : sub === "breakout" ? "Follow Breakout · Danger Zone · Chief by Bumpwise" : "Danger Zone · Chief by Bumpwise";
    return () => {
      document.title = "Chief by Bumpwise";
    };
  }, [sub]);

  // The mock's rule samples open the rule sheet at once, as if the owner had typed and sent their words.
  useEffect(() => {
    if (demoWords && plan.state?.account) setSheet({ kind: "rule" });
  }, [demoWords, plan.state?.account]);

  // SOL in dollars for the plan's fees (CoinGecko, saved for everyone; a saved answer is free).
  const trader = plan.state?.trader?.address ?? null;
  useEffect(() => {
    if (!trader || !planActions) return;
    let live = true;
    planActions.market(WSOL).then(
      (p) => live && setSolUsd(p.priceUsd),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [trader, planActions]);

  // /danger/breakout and /danger/plan scroll to their chapter once it has loaded.
  const ready = follow.state !== undefined && plan.state !== undefined;
  const scrolled = useRef<string | null>(null);
  useEffect(() => {
    if (!ready || sub === "home" || scrolled.current === sub) return;
    scrolled.current = sub;
    document.getElementById(`dz-${sub}`)?.scrollIntoView({ block: "start" });
  }, [ready, sub]);
  useEffect(() => {
    if (sub === "home") scrolled.current = null;
  }, [sub]);

  const signedOut = !mock && meKnown && !me;
  const close = () => setSheet(null);
  const fState = follow.state;
  const pState = plan.state;

  let breakout: ReactNode;
  if (signedOut || fState === null || (fState && !fState.allowed)) breakout = <PublicBreakout load={publicRecord} signedIn={!signedOut && fState !== null} />;
  else if (fState === undefined || !followActions) breakout = <Loading id="dz-breakout" title="Follow Breakout" error={follow.loadError} retry={() => void follow.reload()} />;
  else
    breakout = (
      <BreakoutChapter
        state={fState}
        actions={followActions}
        reload={() => void follow.reload()}
        onSetup={() => setSheet({ kind: "setup", feature: "breakout" })}
        onManage={(start) => setSheet({ kind: "manage", feature: "breakout", start })}
      />
    );

  let planNode: ReactNode;
  if (signedOut || pState === null)
    planNode = (
      <section id="dz-plan" className="dz-chapter dz-chapter-plan" aria-labelledby="dz-ch-plan">
        <h2 id="dz-ch-plan" className="dz-ch-h">
          Set your plan
        </h2>
        <p className="dz-ch-line">Your own rules (stop-losses, take-profits, dip buys, weekly buys), carried out from an account your wallet owns.</p>
        <div className="dz-intro">
          <p className="dz-small muted">Rules like these, written in a form or in your own words:</p>
          <ul className="c-card flush dz-examples">
            {PLAN_EXAMPLES.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </div>
        <PlanDoor facts={plansFacts} />
        <PlanBetaFacts facts={plansFacts} />
      </section>
    );
  else if (pState === undefined || !planActions) planNode = <Loading id="dz-plan" title="Your plan" error={plan.loadError} retry={() => void plan.reload()} />;
  else
    planNode = (
      <PlanChapter
        key={planScenario ?? ""}
        state={pState}
        actions={planActions}
        reload={() => void plan.reload()}
        onSetup={() => setSheet({ kind: "setup", feature: "plan" })}
        onManage={(start) => setSheet({ kind: "manage", feature: "plan", start })}
        onAddRule={() => (setAdded(null), setSheet({ kind: "rule" }))}
        added={added}
        solUsd={solUsd}
        facts={plansFacts}
      />
    );

  return (
    <main id="main" className="danger">
      {mock && <MockBanner />}
      <div className="dz-band" role="note">
        <Icon name="warning" />
        <p>
          <strong>Danger Zone</strong> · Real money, traded automatically inside limits on chain. Not financial advice.
        </p>
      </div>
      {signedOut ? (
        <section className="dz-overview" aria-labelledby="dz-h1">
          <h1 id="dz-h1" className="dz-h">
            Danger Zone
          </h1>
          <p className="dz-na">Sign in with your wallet to use the Danger Zone.</p>
          <p className="dz-small muted">Two separate things live here. Both are shown below; Breakout's public record needs no sign-in.</p>
          <div className="dz-cards dz-doors">
            <Door id="plan" title="Set your plan" line="Rules you write, carried out for you from an account your wallet owns." tag={planDoorTag(plansFacts)} onOpen={onOpen} />
            <Door id="breakout" title="Follow Breakout" line="Each new trade of Breakout, an AI trader by Bumpwise Traders, copied into an account your wallet owns." tag="Invite-only for now" onOpen={onOpen} />
          </div>
        </section>
      ) : fState === undefined || pState === undefined ? (
        <section className="dz-overview" aria-busy="true">
          <h1 className="dz-h">Danger Zone</h1>
          <div className="skeleton dz-skel dz-skel-said" role="status">
            Loading…
          </div>
        </section>
      ) : (
        <Overview follow={fState ?? null} plan={pState ?? null} onOpen={onOpen} />
      )}
      {/* Said before the two panels, where it explains them. */}
      <p className="dz-closing">Each account is separate: its own money, its own key, its own limits. Your wallet owns both and is the only one that can take money out.</p>
      <div className="dz-chapters">
        {signedOut ? (
          <>
            <Panel kind="plan" tag={planDoorTag(plansFacts)}>
              {planNode}
            </Panel>
            <Panel kind="breakout" tag="Invite-only for now">
              {breakout}
            </Panel>
          </>
        ) : (
          <>
            <Panel kind="breakout" tag={fState && !fState.allowed ? "Invite-only for now" : null}>
              {breakout}
            </Panel>
            <Panel kind="plan">{planNode}</Panel>
          </>
        )}
      </div>

      {sheet?.kind === "setup" && sheet.feature === "breakout" && fState && followActions && (
        <SetupSheet feature="breakout" open onClose={close} state={fState} actions={followActions} reload={() => void follow.reload()} />
      )}
      {sheet?.kind === "setup" && sheet.feature === "plan" && pState && planActions && (
        <SetupSheet feature="plan" open onClose={close} state={pState} actions={planActions} reload={() => void plan.reload()} />
      )}
      {sheet?.kind === "manage" && sheet.feature === "breakout" && fState && followActions && (
        <ManageSheet feature="breakout" open onClose={close} start={sheet.start} state={fState} actions={followActions} reload={() => void follow.reload()} />
      )}
      {sheet?.kind === "manage" && sheet.feature === "plan" && pState && planActions && (
        <ManageSheet feature="plan" open onClose={close} start={sheet.start} state={pState} actions={planActions} reload={() => void plan.reload()} solUsd={solUsd} />
      )}
      {sheet?.kind === "rule" && pState && planActions && (
        <RuleSheet
          open
          onClose={close}
          state={pState}
          actions={planActions}
          demoWords={demoWords}
          onAdded={(r) => {
            setAdded(r.understood);
            void plan.reload();
          }}
        />
      )}
    </main>
  );
}
