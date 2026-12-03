// Live check of tokenized-stock awareness against CoinGecko. Runs only with LIVE=1; reads the CoinGecko key from
// ~/.config/longtail and never prints it. Builds the real index, then makes the card for one real Solana xStock as if a
// wallet held one share (the holding is made up; every price, pool and issuer comes from CoinGecko).
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { describe, expect, it } from "vitest";
import { CallLog, noCache } from "../src/core/calls";
import { CoinGecko } from "../src/core/cg";
import { rwa } from "../src/core/detectors/rwa";
import { rwaFor, rwaIndex } from "../src/core/rwa";
import { DEFAULT_THRESHOLDS } from "../src/core/types";
import { snapshot } from "./support/wallet";

const key = () => readFileSync(`${homedir()}/.config/longtail/coingecko.key`, "utf8").trim();

describe.runIf(process.env.LIVE === "1")("live real-world assets", () => {
  it("builds the index and makes the card for a real Solana xStock", async () => {
    const log = new CallLog(5);
    const cg = new CoinGecko(key(), log, noCache);
    const index = await rwaIndex(cg);
    const entries = Object.entries(index.byMint);
    const byIssuer: Record<string, number> = {};
    for (const [, e] of entries) byIssuer[e.issuer] = (byIssuer[e.issuer] ?? 0) + 1;
    console.log({ solanaTokens: index.solanaTokens, matched: entries.length, unmatched: index.unmatched, failedIssuers: index.failedIssuers, indexCalls: index.records.length, byIssuer });
    expect(entries.length).toBeGreaterThan(100);

    const [mint, entry] = entries.find(([, e]) => e.coinId === "tesla-xstock") ?? entries.find(([, e]) => e.issuerId === "xstocks-ecosystem")!;
    console.log({ xStock: mint, entry });
    expect(entry.issuer).toBe("xStocks");

    const markets = await cg.tokensMulti([mint]);
    const m = markets.tokens.find((t) => t.mint === mint);
    const pools = m?.topPool ? await cg.poolsMulti([m.topPool]) : null;
    const base = snapshot([{ label: "one-share", mint, amount: 100_000_000n, decimals: 8 }], { markets: markets.tokens, pools: pools?.pools ?? [] });
    const s = {
      ...base,
      asOf: new Date().toISOString(),
      callIds: {
        ...base.callIds,
        markets: Object.fromEntries(markets.tokens.map((t) => [t.mint, markets.calls[0]?.id ?? ""])),
        pools: Object.fromEntries((pools?.pools ?? []).map((p) => [p.pool, pools!.call.id])),
      },
    };
    const before = log.records.length;
    const out = await rwaFor([mint], s, cg, index);
    const info = out.rwa[mint];
    console.log({ rwaForCalls: log.records.slice(before).map((r) => `${r.id} ${r.path} ${r.status} ${r.ms}ms`), info: { ...info, otherIssuers: undefined } });
    for (const o of info?.otherIssuers ?? []) console.log(`  other: ${JSON.stringify(o)}`);
    expect(info?.rwaId).toBeTruthy();

    const cards = rwa({ ...s, rwa: out.rwa }, DEFAULT_THRESHOLDS).candidates;
    for (const c of cards) {
      console.log({ id: c.id, severity: c.severity, reasons: c.reasonCodes });
      for (const f of c.facts) console.log(`  ${f.id} ${f.label}: ${f.display}${f.ours ? " (ours)" : ""} [${f.callIds.join(", ")}]`);
    }
    expect(cards).toHaveLength(1);
    console.log({ totalCalls: log.records.length, credits: log.credits("coingecko"), calls: log.records.map((r) => `${r.id} ${r.path} ${r.status}`) });
    expect(JSON.stringify(log.records)).not.toMatch(/api-key|x-cg-pro/);
  }, 180_000);
});
