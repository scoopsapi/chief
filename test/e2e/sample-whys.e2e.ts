// Sample mode (?mock=1) answers "Why it moved" on every holding, on the real page in Chrome: the demo and each sample
// wallet, every row (past "Show 1 more"), tapped open, shows Chief's answer at once and never the waiting line (the page
// never asks the server in sample mode). The answer fits the row (no "Prices have moved since"), and "What Chief
// checked" lists its five questions. Rows whose answer names a cause show it under the row, as real wallets do.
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

  for (const [name, wallet] of wallets)
    it(`${name}: every holding's Why it moved shows an answer, never the waiting line`, async () => {
      await context?.close();
      ({ context, page } = await chrome.freshPage({ viewport: { width: 1280, height: 900 } }));
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`${chief.url.origin}/?mock=1&w=${wallet}`);
      await page.locator(".holdings-total").waitFor({ timeout: 20_000 });
      const more = page.locator(".holdings-more button", { hasText: /^Show \d+ more$/ });
      if (await more.count()) await more.click();
      const rows = page.locator(".holdings .holding");
      expect(await rows.count()).toBe(9);
      // Rows whose answer names a cause say it under the row before anything is tapped (MOSSY's one wallet).
      const mossy = rows.filter({ has: page.locator(".h-sym strong", { hasText: /^MOSSY$/ }) });
      expect(await mossy.locator(".h-why-peek").innerText()).toContain("One wallet (EkQu…ma5S) bought $1,648 net");
      for (let i = 0; i < 9; i++) {
        const r = rows.nth(i);
        const sym = (await r.locator(".h-sym strong").innerText()).trim();
        await r.locator(".h-why-btn").click();
        await r.locator(".h-why-main").waitFor({ timeout: 2_000 });
        expect(await r.locator(".h-why-wait").count(), `${sym}: waiting line`).toBe(0);
        expect((await r.locator(".h-why-main").innerText()).trim().length, `${sym}: empty answer`).toBeGreaterThan(0);
        expect(await r.locator(".h-why-stale").count(), `${sym}: shown as an earlier look`).toBe(0);
        expect(await r.locator(".h-why-checked summary").innerText()).toContain("What Chief checked");
        expect(await r.locator(".h-why-btn").innerText()).toBe("Hide");
      }
      await page.waitForTimeout(1500);
      expect(await page.locator(".h-why-wait").count()).toBe(0);
      expect(errors).toEqual([]);
    });
});
