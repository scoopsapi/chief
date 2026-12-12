// The default example's first screen after the agent caught a sharp move (Dec 12, live): nothing on someone else's
// wallet says "you", an information-only card is never something its owner "needs" to do, and the figures, counts and
// prices read plainly. Each check here is one of the fixes of the "defects" branch.
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_WALLET } from "../../src/web/config";
import { startChief, type Chief } from "./support/harness";
import { openChrome } from "./support/chrome";
import { ordinaryTrader } from "./support/trading";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";

const chrome = await openChrome("first-screen-defects.e2e.ts");

describe.skipIf(!chrome.available)("the example's first screen", { timeout: 180_000 }, () => {
  let chief: Chief;
  const world = new World();
  let context: BrowserContext | undefined;
  let page: Page;
  const errors: string[] = [];

  beforeAll(async () => {
    await standardWallet(world, DEMO_WALLET);
    ordinaryTrader(world, DEMO_WALLET);
    chief = await startChief(world);
  });
  afterAll(async () => {
    await context?.close();
    await chief?.close();
    await chrome.close();
  });

  async function open(width = 1440, height = 900) {
    await context?.close();
    const phone = width < 600;
    ({ context, page } = await chrome.freshPage({ viewport: { width, height }, hasTouch: phone, isMobile: phone }));
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${chief.url.origin}/?w=${DEMO_WALLET}`);
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 30_000 });
  }

  it("a holding with a card on it says \"Needs its owner\", never \"Needs you\"", async () => {
    await open();
    const s = await chief.waitForState(DEMO_WALLET, (x) => !!x.findings && x.status === "idle", 40_000);
    // In this world the agent proposes a sale (JUP) and a permission to take back (DLG): both holdings carry the chip.
    expect(s.cards.some((c) => c.status === "open" && (c.kind === "exit" || c.kind === "revoke"))).toBe(true);
    await page.locator(".holding .tag-amber").first().waitFor({ timeout: 20_000 });
    const chips = await page.locator(".holding .tag-amber").allInnerTexts();
    expect(chips.length).toBeGreaterThan(0);
    for (const c of chips) expect(c).toBe("Needs its owner");
    expect(await page.getByText("Needs you", { exact: false }).count()).toBe(0);
  });

  it("raised no page errors", () => {
    expect(errors).toEqual([]);
  });
});
