// Live case file for WIF against the real CoinGecko API. Runs only with LIVE=1; reads the key from ~/.config/longtail
// and never prints it.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { describe, expect, it } from "vitest";
import { CallLog, noCache } from "../src/core/calls";
import { CoinGecko } from "../src/core/cg";
import { investigate, MAX_CALLS } from "../src/core/investigate";
import type { WalletSnapshot } from "../src/core/types";

const WIF = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";

describe.runIf(process.env.LIVE === "1")("live case file", () => {
  it("investigates WIF", async () => {
    const key = readFileSync(`${homedir()}/.config/longtail/coingecko.key`, "utf8").trim();
    const log = new CallLog(5);
    const cg = new CoinGecko(key, log, noCache);
    const now = new Date();
    const snapshot: WalletSnapshot = {
      wallet: "HYe4vSaEGqQKnDrxWDrk3o5H2gznv7qtij5G6NNG8WHd",
      asOf: now.toISOString(),
      solLamports: 0,
      solUsd: null,
      accounts: [],
      markets: {}, // no market: the investigation finds the top pool itself
      pnl: {},
      info: {},
      pools: {},
      callIds: { accounts: [], sol: null, solUsd: null, markets: {}, pnl: null, info: {}, pools: {} },
      unpriced: [],
    };
    const c = await investigate({ mint: WIF, snapshot, trigger: { kind: "scheduled" } }, { cg });
    const out = [
      `candidate ${c.id} severity=${c.severity} reasons=${c.reasonCodes.join(",")}`,
      ...c.caseFile!.sections.map((s) => `[${s.id}] ${s.status}: ${s.finding}`),
      ...c.facts.map((f) => `${f.id} ${f.label} = ${f.display} (${f.callIds.join(",")})${f.ours ? " ours" : ""}`),
      `calls: ${log.records.length}`,
      ...log.records.map((r) => `${r.id} ${r.path} ${r.status} ${r.ms}ms ${r.credits}cr`),
    ];
    console.log(out.join("\n"));
    expect(log.records.length).toBeLessThanOrEqual(MAX_CALLS);
    expect(c.kind).toBe("insight");
    for (const f of c.facts) expect(f.callIds.length).toBeGreaterThan(0);
    expect(JSON.stringify(log.records)).not.toMatch(/api-key|x-cg-pro/);
    expect(JSON.stringify(c)).not.toContain(key);
  }, 90_000);
});
