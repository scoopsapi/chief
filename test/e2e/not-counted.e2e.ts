// A holding priced by a market with almost no money in it, through the real Worker (Dec 12: 7.7M DacityCoin shown at
// $11,448 while all its pools held $2.48). It leaves the total, the day change and the list, is shown apart with the
// hidden tokens, gets no exit card, is not watched, and the first look after Chief stops counting it does not read its
// "value" as a loss.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChiefState } from "../../src/core/types";
import { addr } from "../support/wallet";
import { startChief, type Chief } from "./support/harness";
import { newKey } from "./support/keys";
import { World } from "./support/world";

const DAC = "ByVao5RJdXiRYFv6tSiREyyHD56Wd63n4VmwCBDTezLj";
const DAC_PRICE = 11_448 / 7_700_000;
let chief: Chief;
const world = new World();
beforeAll(async () => {
  chief = await startChief(world);
});
afterAll(() => chief?.close());

const sellCards = (s: ChiefState, mint: string) => s.cards.filter((c) => c.status === "open" && c.action.type === "swap_to_usdc" && c.action.mint === mint);

describe("a holding priced by an empty market", () => {
  it("counts while its market holds real money; once its market holds $2.48 it leaves the total, the list, the cards and the watch, and the check-in line reads no loss", async () => {
    world.solChange24hPct = 1;
    await chief.purgeCache();
    const key = await newKey();
    const tok = addr(`mint:notcounted-tok-${key.address}`);
    // 1.5 SOL ($210), 1,000 TOK at $0.50 ($500) and 7.7M DacityCoin ($11,448, +900% today, two warning signs).
    world.setWallet(key.address, [
      { label: "tok", mint: tok, amount: 1_000_000_000n, decimals: 6 },
      { label: "dac", mint: DAC, amount: 7_700_000_000_000n, decimals: 6 },
    ]);
    world.addMarket({ mint: tok, symbol: "TOK", priceUsd: 0.5, reserveUsd: 800_000, change24hPct: 2 }, { mint: DAC, symbol: "DacityCoin", priceUsd: DAC_PRICE, reserveUsd: 1_000_000, change24hPct: 900 });
    world.addInfo({ mint: tok, holders: 20_000, top10Pct: 20, mintAuthority: "no" }, { mint: DAC, top10Pct: 99.8, mintAuthority: "yes" });

    // A market with $1M in it: DacityCoin counts, and its two warning signs raise an exit card.
    const { state: first } = await chief.signInAndFirstRun(key);
    expect(first.lastRun!.stage).toBe("done");
    expect(first.portfolio!.valueUsd).toBe(12_158);
    expect(first.portfolio!.hidden).toEqual([]);
    expect(sellCards(first, DAC)).toHaveLength(1);
    const watchedBefore = first.watch!.tokens;

    // Its market drains to $2.48 (the Dec 12 figure).
    world.addMarket({ mint: DAC, symbol: "DacityCoin", priceUsd: DAC_PRICE, reserveUsd: 2.48, change24hPct: 900 });
    await chief.purgeCache();
    const s = await chief.tick(key.address);
    expect(s.lastRun!.stage).toBe("done");
    const p = s.portfolio!;
    expect(p.valueUsd).toBe(710);
    expect(p.holdings.map((h) => h.mint)).not.toContain(DAC);
    expect(p.hidden!.map((h) => [h.mint, h.valueUsd, h.reserveUsd])).toEqual([[DAC, 11_448, 2.48]]);
    // The day change is SOL's +1% and TOK's +2% only; DacityCoin's +900% is in neither side.
    expect(p.change24hPct).toBe(Math.round(((710 / (210 / 1.01 + 500 / 1.02) - 1) * 100) * 100) / 100);
    expect(sellCards(s, DAC)).toEqual([]);
    expect(s.watch!.tokens).toBe(watchedBefore - 1);
    // The check-in line compares the same holdings: never "−94.2% since the last check".
    expect(s.lastRun!.headline).toMatch(/^Watched 2 holdings · \$710\.00, unchanged since the last check · /);

    // The same empty market for a token CoinGecko lists as a coin (a tokenized stock's case): it counts again, and the
    // check-in line reads no gain either.
    world.addMarket({ mint: DAC, symbol: "DacityCoin", priceUsd: DAC_PRICE, reserveUsd: 2.48, change24hPct: 900, coinId: "dacity-listed" });
    await chief.purgeCache();
    const listed = await chief.tick(key.address);
    expect(listed.lastRun!.stage).toBe("done");
    expect(listed.portfolio!.valueUsd).toBe(12_158);
    expect(listed.portfolio!.hidden).toEqual([]);
    expect(listed.portfolio!.holdings.map((h) => h.mint)).toContain(DAC);
    expect(listed.lastRun!.headline).toMatch(/^Watched 3 holdings · \$12,158\.00, unchanged since the last check · /);
  });
});
