import { describe, expect, it } from "vitest";
import { exitSignals, isEstablished } from "../src/core/policy";
import { DEFAULT_THRESHOLDS } from "../src/core/types";
import { info, JUP_LISTED, snapshot } from "./support/wallet";

describe("established tokens (regression: exit cards on JLP, JupSOL and INF)", () => {
  it("do not count mint authority or holder concentration as warning signs", () => {
    const s = snapshot([{ label: "jup", mint: JUP_LISTED.mint, amount: 1_000_000_000n }], { markets: [JUP_LISTED], info: [info(JUP_LISTED.mint, { mintAuthority: "yes", top10Pct: 95 })] });
    expect(isEstablished(JUP_LISTED.mint, s)).toBe(true);
    expect(exitSignals(JUP_LISTED.mint, s, DEFAULT_THRESHOLDS).map((x) => x.code)).toEqual([]);
  });
  it("still count a low trust score", () => {
    const s = snapshot([{ label: "jup", mint: JUP_LISTED.mint, amount: 1_000_000_000n }], { markets: [JUP_LISTED], info: [info(JUP_LISTED.mint, { gtScore: 5 })] });
    expect(exitSignals(JUP_LISTED.mint, s, DEFAULT_THRESHOLDS).map((x) => x.code)).toEqual(["low_gt_score"]);
  });
});
