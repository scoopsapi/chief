// The wallet page's "today" line through the real Worker, in Chrome (Dec 15 outside review): its dollar figure is the
// sum of each counted holding's own 24-hour change, so a holding with no 24-hour change adds nothing to it, and a short
// line says how many holdings were left out. TOK worth $110 after a +10% day and BIG worth $990 with no 24-hour change
// read "+$100.00 (+10.0%) today" before; now "+$10.00 (+0.9%) today". With BIG flat at 0% it read "+$10.03".
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addr } from "../support/wallet";
import { openChrome } from "./support/chrome";
import { startChief, type Chief } from "./support/harness";
import { newKey } from "./support/keys";
import { World } from "./support/world";

const chrome = await openChrome("day-change.e2e.ts");

describe.skipIf(!chrome.available)("the wallet page's change today", { timeout: 150_000 }, () => {
  let chief: Chief;
  const world = new World();
  let context: BrowserContext | undefined;
  let page: Page;
  const errors: string[] = [];

  beforeAll(async () => {
    chief = await startChief(world);
  });
  afterAll(async () => {
    await context?.close();
    await chief?.close();
    await chrome.close();
  });

  /** No SOL; 1,000 TOK at $0.11 ($110, +10% today) and 990 BIG at $1 ($990, `bigPct` today, or none). */
  async function open(bigPct: number | null) {
    const owner = (await newKey()).address;
    const tok = addr(`mint:daychange-tok-${owner}`);
    const big = addr(`mint:daychange-big-${owner}`);
    world.setWallet(owner, [
      { label: "tok", mint: tok, amount: 1_000_000_000n, decimals: 6 },
      { label: "big", mint: big, amount: 990_000_000n, decimals: 6 },
    ], 0);
    world.addMarket({ mint: tok, symbol: "TOK", priceUsd: 0.11, reserveUsd: 5_000_000, change24hPct: 10 }, { mint: big, symbol: "BIG", priceUsd: 1, reserveUsd: 5_000_000, change24hPct: bigPct });
    world.addInfo({ mint: tok, holders: 20_000, top10Pct: 20, mintAuthority: "no" }, { mint: big, holders: 20_000, top10Pct: 20, mintAuthority: "no" });
    await context?.close();
    ({ context, page } = await chrome.freshPage({ viewport: { width: 1280, height: 900 } }));
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${chief.url.origin}/?w=${owner}`);
    await chief.waitForState(`peek-${owner}`, (s) => s.lastRun?.stage === "done", 40_000);
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 30_000 });
    await page.locator(".hero-chg .chg").waitFor({ timeout: 20_000 });
  }

  it("BIG with no 24-hour change: +$10.00 (+0.9%) today, never +$100.00, and a line saying one holding is left out", async () => {
    await open(null);
    expect(await page.locator(".holdings-total").innerText()).toBe("$1,100.00");
    expect((await page.locator(".hero-chg").innerText()).trim()).toBe("+$10.00 (+0.9%) today");
    expect((await page.locator(".hero-left-out").innerText()).trim()).toBe("1 holding has no 24-hour change and is left out of today's move");
  });

  it("BIG flat at 0%: +$10.00 exactly (was +$10.03), the same percent, and no such line", async () => {
    await open(0);
    expect(await page.locator(".holdings-total").innerText()).toBe("$1,100.00");
    expect((await page.locator(".hero-chg").innerText()).trim()).toBe("+$10.00 (+0.9%) today");
    expect(await page.locator(".hero-left-out").count()).toBe(0);
  });

  it("raised no page errors", () => {
    expect(errors).toEqual([]);
  });
});
