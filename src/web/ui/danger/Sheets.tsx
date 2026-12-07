// The Danger Zone's sheets, one at a time, each with its own #hash so Back closes it:
//   Set up    the warning (five short lines, the full text a fold away, the typed sentence), then the amounts (and the
//             tokens, for a plan) and the four signing steps, one at a time.
//   Manage    one per account, named with its value so the two can't be confused: Add money, Withdraw, Pause up front;
//             how much it buys; its limits on chain (Change limits); for a plan, the tokens it may buy and its fees;
//             under Emergency, stop all trading and remove the key. Usable whatever the warning's wording: these protect
//             money (Change limits waits for the current wording, except to finish a change half done).
//   Add a rule  the rule form (or your own words) with the token's market panel and how far the trigger is from today.
// Each flow inside runs Choose -> Review ("Are you sure?") -> Approve in your wallet -> Result, and a sheet can't be
// closed while a signature is under way.
import { useCallback, useMemo, useRef, useState } from "react";
import { ACCEPT_VERSION, PLAN_ACCEPT_VERSION, type FollowRule, type FollowState, type MarketPanel as MarketPanelData, type PlanState } from "../../../core/follow/contract";
import { USDC_MINT } from "../../../core/jupiter";
import type { FollowActions, PlanActions } from "../../live/types";
import { Sheet } from "../kit";
import { Gate } from "./Gate";
import { LimitsPanel } from "./Limits";
import { MarketPanel, PricesNow } from "./MarketPanel";
import { tokenNames } from "./tokenNames";
import { money } from "./parts";
import { GasPanel, PlanLimits, planValue, TokensPanel } from "./Plan";
import { AddRule, type RulePick } from "./Rules";
import { Controls, SettingsPanel } from "./Running";
import { Setup } from "./Setup";

export type Feature = "breakout" | "plan";
export type ManageStart = "deposit" | "withdraw" | "pause" | "stop" | "revoke" | null;

/** The setup: the warning first (until it is accepted at the current wording), then the amounts and the four steps. */
export function SetupSheet({
  feature,
  open,
  onClose,
  state,
  actions,
  reload,
}: {
  feature: Feature;
  open: boolean;
  onClose: () => void;
  state: FollowState | PlanState;
  actions: FollowActions | PlanActions;
  reload: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const version = feature === "plan" ? PLAN_ACCEPT_VERSION : ACCEPT_VERSION;
  const accepted = state.accepted?.version === version;
  const hasAccount = state.status !== "not_set_up" && state.account !== null;
  const title = feature === "plan" ? (hasAccount ? "Your plan's warning" : "Set up your plan") : hasAccount ? "Breakout's warning" : "Follow Breakout";
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={title}
      sub={accepted ? "Signed by your wallet, one step at a time." : "Read this first. Nothing is set up until you accept."}
      hash={`setup-${feature}`}
      busy={busy}
      className="dz-sheet"
    >
      {!accepted ? (
        <Gate
          accept={actions.accept}
          feature={feature}
          again={state.accepted !== null}
          hasAccount={hasAccount}
          onLeave={onClose}
          onAccepted={() => {
            reload();
            if (hasAccount) onClose(); // a new wording accepted: back to the chapter
          }}
        />
      ) : hasAccount ? (
        <p className="dz-text">You've accepted the current wording. Everything is open again.</p>
      ) : (
        <Setup
          actions={actions}
          under={state.setup}
          feature={feature}
          onBusy={setBusy}
          onDone={() => {
            reload();
            onClose();
          }}
        />
      )}
    </Sheet>
  );
}

/** One account's controls, all in one sheet. `start` opens one flow at once (the chapter's Add money). */
export function ManageSheet(
  props:
    | {
        feature: "breakout";
        open: boolean;
        onClose: () => void;
        start: ManageStart;
        state: FollowState;
        actions: FollowActions;
        reload: () => void;
      }
    | {
        feature: "plan";
        open: boolean;
        onClose: () => void;
        start: ManageStart;
        state: PlanState;
        actions: PlanActions;
        reload: () => void;
        solUsd?: number | null;
      },
) {
  // Busy while any part is signing (the controls, the fees, a token change): the sheet then refuses to close.
  const [busyParts, setBusyParts] = useState<Record<string, boolean>>({});
  const busy = Object.values(busyParts).some(Boolean);
  const busyOf = useMemo(() => {
    const of = (k: string) => (b: boolean) => setBusyParts((p) => (p[k] === b ? p : { ...p, [k]: b }));
    return { controls: of("controls"), gas: of("gas"), tokens: of("tokens"), limits: of("limits") };
  }, []);
  const { feature, open, onClose, start, reload } = props;
  const plan = props.feature === "plan";
  const value = plan ? planValue(props.state) : (props.state.money?.nowUsd ?? [...props.state.vaultValue].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).pop()?.usd ?? null);
  const accepted = props.state.accepted?.version === (plan ? PLAN_ACCEPT_VERSION : ACCEPT_VERSION);
  const a = props.state.account;
  const settingsKey = a ? `${a.perSwapMaxUsd}:${a.usdcDailyCapUsd}` : "none";
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={`Manage ${plan ? "your plan" : "Breakout"}${value !== null ? ` · ${money(value)}` : ""}`}
      sub={plan ? "Your plan's own account. Your wallet owns it." : "Your Breakout account. Your wallet owns it."}
      hash={`manage-${feature}`}
      busy={busy}
      className="dz-sheet dz-manage"
    >
      <Controls
        key={`${feature}-${start ?? ""}`}
        state={props.state}
        actions={props.actions}
        onChanged={reload}
        feature={feature}
        start={start}
        canAdd={accepted}
        onBusy={busyOf.controls}
        middle={
          <>
            {/* Keyed on the account's limits: a limits change can lower the settings, and the form then shows what the
                server kept. */}
            {props.feature === "plan" ? (
              <PlanLimits key={settingsKey} state={props.state} actions={props.actions} onSaved={reload} />
            ) : (
              accepted && <SettingsPanel key={settingsKey} state={props.state} actions={props.actions} onSaved={reload} />
            )}
            {props.feature === "plan" ? (
              <LimitsPanel feature="plan" state={props.state} actions={props.actions} onChanged={reload} onBusy={busyOf.limits} canChange={accepted} />
            ) : (
              <LimitsPanel feature="breakout" state={props.state} actions={props.actions} onChanged={reload} onBusy={busyOf.limits} canChange={accepted} />
            )}
            {props.feature === "plan" && (
              <>
                <TokensPanel state={props.state} actions={props.actions} onChanged={reload} onBusy={busyOf.tokens} />
                <GasPanel state={props.state} actions={props.actions} onChanged={reload} solUsd={props.solUsd} onBusy={busyOf.gas} />
              </>
            )}
          </>
        }
      />
    </Sheet>
  );
}

/**
 * Adding a rule: the form or your own words, with the chosen token's market panel above the form (in your own words,
 * once Chief has read which token). Until one token is picked, the plan's tokens with today's prices ("Prices now").
 */
export function RuleSheet({
  open,
  onClose,
  state,
  actions,
  onAdded,
  demoWords,
}: {
  open: boolean;
  onClose: () => void;
  state: PlanState;
  actions: PlanActions;
  onAdded: (r: FollowRule) => void;
  demoWords?: string;
}) {
  const [pick, setPick] = useState<RulePick | null>(null);
  // Each token is asked for once while the sheet is open (the price list and its market panel share the answer); a
  // refusal isn't kept, so asking again later can work.
  const asked = useRef(new Map<string, Promise<MarketPanelData>>());
  const load = useCallback(
    (m: string) => {
      const had = asked.current.get(m);
      if (had) return had;
      const p = actions.market(m);
      asked.current.set(m, p);
      p.catch(() => asked.current.delete(m));
      return p;
    },
    [actions],
  );
  const names = tokenNames(state);
  const priced = [...new Set([...(state.account?.buyMints ?? []), ...state.vaultBalances.filter((b) => b.mint !== USDC_MINT && b.amountRaw !== "0").map((b) => b.mint)])];
  const held = pick?.mint ? (state.vaultBalances.find((b) => b.mint === pick.mint)?.usd ?? null) : null;
  const pos = pick?.mint ? state.positions.find((p) => p.mint === pick.mint && p.status !== "closed") : undefined;
  const bal = pick?.mint ? state.vaultBalances.find((b) => b.mint === pick.mint) : undefined;
  const paid = pos && bal && Number(bal.amountRaw) > 0 ? pos.costUsd / (Number(pos.heldRaw) / 10 ** pos.decimals) : null;
  return (
    <Sheet open={open} onClose={onClose} title="Add a rule" sub="Chief reads it back to you before it turns on." hash="rule" wide className="dz-sheet dz-rule-sheet">
      {pick?.mint ? (
        <MarketPanel key={pick.mint} mint={pick.mint} symbol={pick.symbol ?? names(pick.mint)?.symbol ?? null} triggerUsd={pick.triggerUsd} side={pick.side} load={load} heldUsd={held} paidUsd={paid} />
      ) : (
        open && <PricesNow mints={priced} names={names} load={load} />
      )}
      <AddRule
        state={state}
        actions={actions}
        demoWords={demoWords}
        onPick={setPick}
        onAdded={(r) => {
          onAdded(r);
          onClose();
        }}
      />
      <p className="reassure dz-small">Rules work only inside your plan's account and its limits.</p>
    </Sheet>
  );
}
