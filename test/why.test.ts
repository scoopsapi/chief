// "Why it moved" for a tokenized stock: did the asset itself move, or only this version of it?
import { describe, expect, it } from "vitest";
import { assetMove } from "../src/core/why";
import type { CoinGecko } from "../src/core/cg";
import type { RwaDetail } from "../src/core/rwa";

const rwa = { mint: "M", rwaId: "micron-technology", name: "Micron Technology", issuer: "xStocks", otherIssuers: ["a", "b", "c"].map((x) => ({ issuer: x, network: "solana", priceUsd: 740, coinId: `micron-${x}` })), priceUsd: 700, referenceUsd: 740, callIds: [] } as unknown as RwaDetail;
const cg = (changes: Record<string, number | null>) => ({ request: async () => ({ data: Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, { usd: 1, usd_24h_change: v }])), call: { id: "cg-40" } }) }) as unknown as CoinGecko;

describe("the asset behind a tokenized stock", () => {
  it("takes the middle of the other versions' 24-hour moves", async () => {
    expect(await assetMove(rwa, cg({ "micron-a": -1.5, "micron-b": -1.9, "micron-c": 0.7 }))).toEqual({ medianPct: -1.5, versions: 3, callId: "cg-40" });
  });
  it("needs at least two versions with a change", async () => {
    expect(await assetMove(rwa, cg({ "micron-a": -1.5, "micron-b": null }))).toBeNull();
  });
});
