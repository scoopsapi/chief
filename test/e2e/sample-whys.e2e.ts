// Sample mode (?mock=1) answers "Why it moved" on every holding, on the real page in Chrome: the demo and each sample
// wallet, every row (past "Show 1 more"), tapped open, shows Chief's answer at once and never the waiting line (the page
// never asks the server in sample mode). The answer fits the row (no "Prices have moved since"), and "What Chief
// checked" lists its five questions. Rows whose answer names a cause show it under the closed row, as real wallets do;
// quiet ones show nothing there. At 375 px those lines never make the page wider than the screen.
// Same setup as trade-price.e2e.ts (Chrome on this machine, skipped without it).
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MOCK_DEMO_WALLET, MOCK_SAMPLE_ADDRESS } from "../../src/web/config";
import { openChrome } from "./support/chrome";
import { startChief, type Chief } from "./support/harness";
import { World } from "./support/world";

const chrome = await openChrome("sample-whys.e2e.ts");

describe.skipIf(!chrome.available)("sample mode answers Why it moved", () => {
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

  const wallets = [
    ["the demo", MOCK_DEMO_WALLET],
    ["dusty", MOCK_SAMPLE_ADDRESS.dusty],
    ["approval", MOCK_SAMPLE_ADDRESS.approval],
    ["decaying", MOCK_SAMPLE_ADDRESS.decaying],
  ] as const;

  const CHECKED = ["Recent trades", "Holders", "News", "Its sector", "Liquidity"];
  /** The answers that name a cause, and the start of the line under each closed row. */
  const PEEKS: Record<string, string> = {
    BONK: "It moved with tokens like it",
    MOSSY: "One wallet (EkQu…ma5S) bought $1,648 net",
    WIF: "It barely traded",
    KELPY: "Money was pulled out of its market",
  };
  const QUIET = ["SOL", "JUP", "POPCAT", "PIXL", "TSLAx"];

  async function open(wallet: string, width: number) {
    await context?.close();
    ({ context, page } = await chrome.freshPage({ viewport: { width, height: width > 600 ? 900 : 812 }, hasTouch: width < 600, isMobile: width < 600 }));
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${chief.url.origin}/?mock=1&w=${wallet}`);
    await page.locator(".holdings-total").waitFor({ timeout: 20_000 });
    const more = page.locator(".holdings-more button", { hasText: /^Show \d+ more$/ });
    if (await more.count()) await more.click();
    const rows = page.locator(".holdings .holding");
    expect(await rows.count()).toBe(9);
    return rows;
  }
  const row = (sym: string) => page.locator(".holdings .holding").filter({ has: page.locator(".h-sym strong", { hasText: new RegExp(`^${sym}$`) }) });

  for (const [name, wallet] of wallets)
    it(`${name}: every holding's Why it moved shows an answer, never the waiting line`, async () => {
      const rows = await open(wallet, 1280);
      // Before anything is tapped: a cause is said under its closed row; a quiet answer says nothing there.
      for (const [sym, start] of Object.entries(PEEKS)) expect((await row(sym).locator(".h-why-peek").innerText()).startsWith(start), sym).toBe(true);
      for (const sym of QUIET) expect(await row(sym).locator(".h-why-peek").count(), sym).toBe(0);
      for (let i = 0; i < 9; i++) {
        const r = rows.nth(i);
        const sym = (await r.locator(".h-sym strong").innerText()).trim();
        await r.locator(".h-why-btn").click();
        await r.locator(".h-why-main").waitFor({ timeout: 2_000 });
        expect(await r.locator(".h-why-wait").count(), `${sym}: waiting line`).toBe(0);
        expect((await r.locator(".h-why-main").innerText()).trim().length, `${sym}: empty answer`).toBeGreaterThan(0);
        expect(await r.locator(".h-why-stale").count(), `${sym}: shown as an earlier look`).toBe(0);
        const checked = r.locator(".h-why-checked");
        expect(await checked.locator("summary").innerText()).toContain("What Chief checked");
        await checked.locator("summary").click();
        await checked.locator("ul.checked li").first().waitFor({ timeout: 2_000 });
        expect(await checked.locator("ul.checked li strong").allInnerTexts(), sym).toEqual(CHECKED.map((t) => `${t}:`));
        expect(await r.locator(".h-why-btn").innerText()).toBe("Hide");
      }
      await page.waitForTimeout(1500);
      expect(await page.locator(".h-why-wait").count()).toBe(0);
      expect(errors).toEqual([]);
    });

  it("at 375 px the lines under the rows and an open answer never make the page wider than the screen", async () => {
    await open(MOCK_DEMO_WALLET, 375);
    const noOverflow = async (what: string) => {
      const w = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, view: innerWidth }));
      expect(w.doc, `${what}: page ${w.doc}px wide on a ${w.view}px screen`).toBeLessThanOrEqual(w.view);
      expect(w.body, `${what}: body`).toBeLessThanOrEqual(w.view);
    };
    for (const sym of Object.keys(PEEKS)) await row(sym).locator(".h-why-peek").waitFor();
    await noOverflow("the closed rows");
    for (const sym of Object.keys(PEEKS)) {
      await row(sym).locator(".h-why-btn").click();
      await row(sym).locator(".h-why-checked summary").click();
      await noOverflow(`${sym}'s open answer`);
    }
    expect(errors).toEqual([]);
  });
});
