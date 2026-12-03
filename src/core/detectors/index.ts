// The detectors for version 1's cards A, B and C. Each is a pure function of the wallet snapshot and our thresholds.
import type { Detector, DetectorResult, Thresholds, WalletSnapshot } from "../types";
import { exit } from "./exit";
import { reclaim } from "./reclaim";
import { revoke } from "./revoke";

export { exit, reclaim, revoke };

export const DETECTORS: Record<"reclaim" | "revoke" | "exit", Detector> = { reclaim, revoke, exit };

/** Runs every detector here and joins their candidates and guardrail blocks. */
export function runDetectors(snapshot: WalletSnapshot, thresholds: Thresholds): DetectorResult {
  const out: DetectorResult = { candidates: [], blocks: [] };
  for (const d of Object.values(DETECTORS)) {
    const r = d(snapshot, thresholds);
    out.candidates.push(...r.candidates);
    out.blocks.push(...r.blocks);
  }
  return out;
}
