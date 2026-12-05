// Which Danger Zone samples the mock shows under ?mock=1: `dz=<sample>` for Breakout and `plan=<sample>` for the
// plan, in the address. Kept apart from the sample data (mock/follow.ts, mock/plan.ts, loaded only with the Danger Zone
// pages) because the header reads it on every page. Without either, the plain mock pages show no Danger Zone link (the
// public demo stays as it was); on /danger pages both start at their warning.
import { useSyncExternalStore } from "react";

export const FOLLOW_SCENARIOS = ["denied", "gate", "setup", "running", "paused", "stopped", "problem", "flag-missing", "revoked", "helius-out", "reaccept"] as const;
export type FollowScenario = (typeof FOLLOW_SCENARIOS)[number];

export const SCENARIO_LABEL: Record<FollowScenario, string> = {
  denied: "Not allowed",
  gate: "The warning",
  setup: "Not set up",
  running: "Running",
  paused: "Paused",
  stopped: "Stopped",
  problem: "Problem",
  "flag-missing": "Stop flag missing",
  revoked: "Key removed",
  "helius-out": "Solana allowance used up",
  reaccept: "New wording",
};

export const PLAN_SCENARIOS = ["gate", "setup", "running", "paused", "stopped", "problem", "flag-missing", "revoked", "helius-out", "reaccept", "closed", "closed-running", "full", "empty", "rule-preview", "rule-refused"] as const;
export type PlanScenario = (typeof PLAN_SCENARIOS)[number];

export const PLAN_SCENARIO_LABEL: Record<PlanScenario, string> = {
  gate: "The warning",
  setup: "Not set up",
  running: "Running",
  paused: "Paused",
  stopped: "Stopped",
  problem: "Problem (low gas)",
  "flag-missing": "Stop flag missing",
  revoked: "Key removed",
  "helius-out": "Solana allowance used up",
  reaccept: "New wording",
  closed: "Closed, no plan",
  "closed-running": "Closed, plan running",
  full: "Plans full",
  empty: "Set up, nothing yet",
  "rule-preview": "A rule to confirm",
  "rule-refused": "A refused rule",
};

const listeners = new Set<() => void>();
const onDanger = () => /^\/danger(\/|$)/.test(location.pathname);
const param = (name: string) => new URLSearchParams(location.search).get(name);

export function followScenario(): FollowScenario {
  const p = param("dz");
  if (p && (FOLLOW_SCENARIOS as readonly string[]).includes(p)) return p as FollowScenario;
  return onDanger() ? "gate" : "denied";
}

export function planScenario(): PlanScenario | null {
  const p = param("plan");
  if (p && (PLAN_SCENARIOS as readonly string[]).includes(p)) return p as PlanScenario;
  return onDanger() || param("dz") ? "gate" : null;
}

/** Whether the mock shows the Danger Zone at all (the header link): only when a sample was asked for, or on /danger. */
export const mockDangerOn = () => onDanger() || param("dz") !== null || param("plan") !== null;

function setParam(name: string, value: string) {
  const p = new URLSearchParams(location.search);
  p.set(name, value);
  history.replaceState(null, "", `${location.pathname}?${p.toString()}`);
  listeners.forEach((l) => l());
}
/** Switches a sample (the address keeps it, so a reload shows the same one). */
export const setFollowScenario = (s: FollowScenario) => setParam("dz", s);
export const setPlanScenario = (s: PlanScenario) => setParam("plan", s);

/** Tells the header and the pages that the samples changed (also after a navigation that changes the address). */
export const followScenarioChanged = () => listeners.forEach((l) => l());

function useParam<T>(read: () => T): T {
  return useSyncExternalStore((cb) => {
    listeners.add(cb);
    addEventListener("popstate", cb);
    return () => {
      listeners.delete(cb);
      removeEventListener("popstate", cb);
    };
  }, read);
}
export const useFollowScenario = () => useParam(followScenario);
export const usePlanScenario = () => useParam(planScenario);
export const useMockDangerOn = () => useParam(mockDangerOn);
