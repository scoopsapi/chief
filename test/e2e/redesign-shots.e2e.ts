// Screenshots of the wallet side for review, at a phone (390×844) and a desktop (1440×900), light and dark, into
// test-results/redesign/ (not committed). Skipped unless SHOTS=1:  SHOTS=1 npm run test:e2e -- redesign-shots
// SHOTS_ONLY=<substring> takes only the shots whose name contains it.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { afterAll, beforeAll, describe, it } from "vitest";
import { DEMO_WALLET, SAMPLE_WALLETS } from "../../src/web/config";
import { ROOT, startChief, type Chief } from "./support/harness";
import { openChrome } from "./support/chrome";
import { installWallet } from "./support/fake-wallet";
import { newKey } from "./support/keys";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";

const OUT = join(ROOT, "test-results/redesign");
const on = process.env.SHOTS === "1";
const only = process.env.SHOTS_ONLY ?? "";
const chrome = on ? await openChrome("redesign-shots.e2e.ts") : { available: false, close: async () => {} };

type Size = { name: "phone" | "desktop"; width: number; height: number };
const SIZES: Size[] = [
  { name: "phone", width: 390, height: 844 },
  { name: "desktop", width: 1440, height: 900 },
];
const SCHEMES = ["light", "dark"] as const;

describe.skipIf(!on || !chrome.available)("redesign screenshots", { timeout: 600_000 }, () => {
  let chief: Chief;
  const world = new World();

  beforeAll(async () => {
    mkdirSync(OUT, { recursive: true });
    chief = await startChief(world);
  });
  afterAll(async () => {
    await chief?.close();
    await chrome.close();
  });

  /** One screen, four ways: phone and desktop, light and dark; `go` brings the page to the state. */
  async function shoot(name: string, go: (page: Page, size: Size) => Promise<void>, o: { signIn?: boolean; full?: boolean } = {}) {
    if (only && !name.includes(only)) return;
    for (const size of SIZES)
      for (const scheme of SCHEMES) {
        const { context, page } = await (chrome as Awaited<ReturnType<typeof openChrome>>).freshPage({
          viewport: { width: size.width, height: size.height },
          deviceScaleFactor: size.name === "phone" ? 2 : 1,
          colorScheme: scheme,
          hasTouch: size.name === "phone",
          isMobile: size.name === "phone",
          timezoneId: "America/New_York",
          locale: "en-US",
        });
        try {
          if (o.signIn) {
            const k = await newKey();
            await standardWallet(world, k.address);
            await installWallet(page, [k]);
          }
          await go(page, size);
          await page.waitForTimeout(400);
          await page.screenshot({ path: join(OUT, `${name}-${size.name}${scheme === "dark" ? "-dark" : ""}.png`), fullPage: o.full !== false });
        } finally {
          await context.close();
        }
      }
  }

  const signIn = async (page: Page) => {
    await page.goto(chief.url.href);
    await page.getByRole("button", { name: /^(Sign in with|Connect) Test Wallet$/ }).first().click();
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 30_000 });
  };

  it("takes the screenshots", async () => {
    await shoot("01-home-signed-out", async (page) => {
      await page.goto(chief.url.href);
      await page.locator(".landing").waitFor();
    });
    await shoot("01b-home-wallet-found", async (page) => {
      await page.goto(chief.url.href);
      await page.locator(".landing").waitFor();
    }, { signIn: true });
    await shoot("02-connect-sheet-no-wallet", async (page) => {
      await page.goto(chief.url.href);
      await page.locator(".top-connect").click();
      await page.locator('[data-sheet="connect"]').waitFor();
    }, { full: false });
    await shoot("03-your-wallet", async (page) => {
      await signIn(page);
      await page.waitForTimeout(4000);
    }, { signIn: true });
    await shoot("04-account-sheet", async (page) => {
      await signIn(page);
      await page.locator(".acct-chip").click();
      await page.locator('[data-sheet="account"]').waitFor();
    }, { signIn: true, full: false });
    await shoot("05-mock-demo", async (page) => {
      await page.goto(`${chief.url.origin}/?mock=1&w=${DEMO_WALLET}`);
      await page.locator(".holdings-total").waitFor({ timeout: 20_000 });
      await page.waitForTimeout(1500);
    });
    await shoot("06-sample-wallet-mock", async (page) => {
      await page.goto(`${chief.url.origin}/?mock=1&w=${SAMPLE_WALLETS[0].address}`);
      await page.locator(".holdings-total").waitFor({ timeout: 20_000 });
    });
    await shoot("07-danger-home-mock", async (page) => {
      await page.goto(`${chief.url.origin}/danger?mock=1&dz=running&plan=running`);
      await page.locator("main.danger .skeleton").waitFor({ state: "detached" });
    });
  });
});
