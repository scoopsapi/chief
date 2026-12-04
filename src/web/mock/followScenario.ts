// Which Danger Zone sample the follow mock shows under ?mock=1: `dz=<scenario>` in the address. Kept apart from the
// sample data (mock/follow.ts, loaded only with the Danger Zone page) because the header reads it on every page.
// Without `dz`, the plain mock pages show no Danger Zone link (the public demo stays as it was); /danger?mock=1 starts
// at the gate.
import { useSyncExternalStore } from "react";

export const FOLLOW_SCENARIOS = ["denied", "gate", "setup", "running", "paused", "stopped", "problem", "reaccept", "rule-preview", "rule-refused"] as const;
export type FollowScenario = (typeof FOLLOW_SCENARIOS)[number];

export const SCENARIO_LABEL: Record<FollowScenario, string> = {
  denied: "Not allowed",
  gate: "The warning",
  setup: "Not set up",
  running: "Running",
  paused: "Paused",
  stopped: "Stopped",
  problem: "Problem",
  reaccept: "New wording",
  "rule-preview": "A rule to confirm",
  "rule-refused": "A refused rule",
};

const listeners = new Set<() => void>();

export function followScenario(): FollowScenario {
  const p = new URLSearchParams(location.search).get("dz");
  if (p && (FOLLOW_SCENARIOS as readonly string[]).includes(p)) return p as FollowScenario;
  return /^\/danger\/?$/.test(location.pathname) ? "gate" : "denied";
}

/** Switches the sample (the address keeps it, so a reload shows the same one). */
export function setFollowScenario(s: FollowScenario) {
  const p = new URLSearchParams(location.search);
  p.set("dz", s);
  history.replaceState(null, "", `${location.pathname}?${p.toString()}`);
  listeners.forEach((l) => l());
}

/** Tells the header and the page that the sample changed (also after a navigation that changes the address). */
export const followScenarioChanged = () => listeners.forEach((l) => l());

export function useFollowScenario(): FollowScenario {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      addEventListener("popstate", cb);
      return () => {
        listeners.delete(cb);
        removeEventListener("popstate", cb);
      };
    },
    followScenario,
  );
}
