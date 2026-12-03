// Bumpwise Traders' public desk: the market read and trade notes the brief may use, cleaned and kept fresh.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseDesk } from "../src/core/bumpwise";

const SITE = JSON.parse(readFileSync(new URL("./fixtures/bumpwise-site.json", import.meta.url), "utf8"));
const AT = Date.parse(SITE.market.at);

describe("Bumpwise Traders' public desk", () => {
  it("reads the market mood while it is fresh, with dollar signs taken out of its text", () => {
    const d = parseDesk(SITE, AT + 60_000);
    expect(d.market).toMatchObject({ label: "bear", fearGreed: 13, fearGreedLabel: "Extreme Fear" });
    expect(d.market!.why).toMatch(/^SOL below its 50-day average/);
    expect(d.market!.why).not.toContain("$");
    expect(parseDesk(SITE, AT + 4 * 3600_000).market).toBeNull(); // over 3 hours old: not used
  });

  it("keeps the latest note per token: what held on a win, what failed on a loss", () => {
    const d = parseDesk(SITE, AT);
    const stonk = d.notes["6GmAFSYs4gk3FDao5FzzySQpPZaWsa4rUJHacpMpUNgx"];
    expect(stonk).toMatchObject({ symbol: "STONK", trader: "Breakout", outcome: "Hit its target" });
    expect(stonk.note).toMatch(/^Hourly closes held above/); // the winning trade (the later one), so what held
    const useless = d.notes["Dz9mQ9NzkBcCsuGPFJ3r1bS4wgqKMHBPiVuniW8Mbonk"];
    expect(useless.pnlPct).toBeLessThan(0);
    expect(useless.note).toMatch(/^No follow-through/); // a loss, so what failed
  });

  it("drops old notes and anything that isn't a token address", () => {
    expect(Object.keys(parseDesk(SITE, AT + 20 * 86400_000).notes)).toEqual([]);
    expect(parseDesk({ trades: [{ mint: "not-a-mint", closed_at: SITE.market.at, lesson: { held: "x" } }] }, AT).notes).toEqual({});
    expect(parseDesk(null, AT)).toEqual({ market: null, notes: {} });
  });
});
