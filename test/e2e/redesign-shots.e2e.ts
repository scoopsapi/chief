// Screenshots of every wallet-side screen and state for review, at a phone (390×844) and a desktop (1440×900), light
// and dark, into test-results/redesign/ (not committed). Skipped unless SHOTS=1:
//   SHOTS=1 npm run test:e2e -- redesign-shots        SHOTS_ONLY=<substring> takes only the shots whose name has it.
// Live states use the real Worker and the fake world; card, trade and alert steps use sample data (?mock=1).
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { afterAll, beforeAll, describe, it } from "vitest";
import { DEMO_WALLET, SAMPLE_WALLETS } from "../../src/web/config";
import { ROOT, startChief, type Chief } from "./support/harness";
import { openChrome } from "./support/chrome";
import { installWallet } from "./support/fake-wallet";
import { newKey } from "./support/keys";
import { addUsdcAndImpostor, standardWallet } from "./support/wallets";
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
type Opts = { signIn?: boolean; wallets?: number; full?: boolean; noWallet?: boolean };

describe.skipIf(!on || !chrome.available)("redesign screenshots", { timeout: 1_800_000 }, () => {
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
  async function shoot(name: string, go: (page: Page, size: Size) => Promise<void>, o: Opts = {}) {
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
          if (o.signIn || o.wallets) {
            const keys = [];
            for (let i = 0; i < (o.wallets ?? 1); i++) {
              const k = await newKey();
              await standardWallet(world, k.address);
              keys.push(k);
            }
            await installWallet(page, keys);
          }
          await go(page, size);
          await page.waitForTimeout(500);
          // A full-page capture draws the sticky header where the page was scrolled to: start from the top.
          await page.evaluate(() => scrollTo(0, 0));
          await page.waitForTimeout(150);
          await page.screenshot({ path: join(OUT, `${name}-${size.name}${scheme === "dark" ? "-dark" : ""}.png`), fullPage: o.full !== false });
        } catch (e) {
          console.warn(`${name} ${size.name} ${scheme}: ${(e as Error).message.split("\n")[0]}`);
        } finally {
          await context.close();
        }
      }
  }

  const signIn = async (page: Page) => {
    await page.goto(chief.url.href);
    await page.getByRole("button", { name: /^Connect Test Wallet$/ }).first().click();
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 30_000 });
  };
  const settled = async (page: Page) => {
    await page.locator("#inbox-h").waitFor({ timeout: 30_000 });
    await page.waitForTimeout(2500);
  };
  const mockDemo = async (page: Page) => {
    await page.goto(`${chief.url.origin}/?mock=1&w=${DEMO_WALLET}`);
    await page.locator(".holdings-total").waitFor({ timeout: 20_000 });
    await page.waitForTimeout(800);
  };
  const fold = (page: Page, name: string) => page.locator("details.fold").filter({ has: page.locator("summary", { hasText: name }) });

  it("takes the screenshots", async () => {
    // ---- home, signed out
    await shoot("01-home-no-wallet", async (page) => {
      await page.goto(chief.url.href);
      await page.locator(".landing").waitFor();
    });
    await shoot("01b-home-wallet-found", async (page) => {
      await page.goto(chief.url.href);
      await page.getByRole("button", { name: "Connect Test Wallet" }).waitFor();
    }, { wallets: 1 });
    await shoot("01c-home-paste-error", async (page) => {
      await page.goto(chief.url.href);
      await page.locator("#paste").fill("not-an-address");
      await page.getByRole("button", { name: "Look", exact: true }).click();
      await page.getByText("That doesn't look like a Solana address.").waitFor();
    }, { full: false });
    await shoot("01d-home-more-examples", async (page) => {
      await page.goto(chief.url.href);
      await page.locator("details.home-more > summary").click();
      await page.locator(".samples").waitFor();
    });
    await shoot("01e-not-found", async (page) => {
      await page.goto(`${chief.url.origin}/nothing-here`);
      await page.locator(".home-404").waitFor();
    }, { full: false });
    await shoot("01f-phone-code-sheet", async (page) => {
      await page.goto(chief.url.href);
      await page.getByRole("button", { name: "Open Chief on your phone" }).click();
      await page.locator('[data-sheet="phone"] svg.qr').waitFor();
    }, { wallets: 1, full: false });
    await shoot("02-connect-sheet-no-wallet", async (page) => {
      await page.goto(chief.url.href);
      await page.locator(".top-connect").click();
      await page.locator('[data-sheet="connect"]').waitFor();
      await page.waitForTimeout(400);
    }, { full: false });
    await shoot("02b-connect-sheet-wallet", async (page) => {
      await page.goto(chief.url.href);
      await page.locator(".top-connect").click();
      await page.locator('[data-sheet="connect"]').waitFor();
    }, { wallets: 1, full: false });

    // ---- your wallet, signed in (live, fake world)
    await shoot("03-wallet-first-look", async (page) => {
      await page.goto(chief.url.href);
      await page.getByRole("button", { name: "Connect Test Wallet" }).click();
      await page.waitForURL((u) => u.searchParams.get("k") === "own");
      await page.waitForTimeout(700);
    }, { signIn: true, full: false });
    await shoot("03b-your-wallet", async (page) => {
      await signIn(page);
      await settled(page);
    }, { signIn: true });
    await shoot("03c-your-wallet-why-open", async (page) => {
      await signIn(page);
      await settled(page);
      await page.locator(".card-why").last().click();
      await page.locator(".why").waitFor();
    }, { signIn: true });
    await shoot("03d-your-wallet-folds-open", async (page) => {
      await signIn(page);
      await settled(page);
      for (const s of await page.locator(".wallet-side details.fold > summary").all()) await s.click();
      await page.waitForTimeout(600);
    }, { signIn: true });
    await shoot("03e-holding-why-asking", async (page) => {
      await signIn(page);
      await settled(page);
      await page.locator(".holding", { hasText: "JUP" }).locator(".h-why-btn").click();
      await page.locator(".h-why-wait, .h-why").first().waitFor();
    }, { signIn: true });
    await shoot("03f-not-this-one", async (page) => {
      await signIn(page);
      await settled(page);
      await page.getByRole("button", { name: "Not this one" }).first().click();
      await page.locator(".reject").waitFor();
    }, { signIn: true, full: false });
    await shoot("03g-hidden-tokens", async (page) => {
      const k = await newKey();
      await standardWallet(world, k.address);
      await addUsdcAndImpostor(world, k.address);
      await installWallet(page, [k]);
      await signIn(page);
      await settled(page);
      await page.locator(".holdings-spam summary").click();
    });
    await shoot("03h-hidden-tokens-show-anyway", async (page) => {
      const k = await newKey();
      await standardWallet(world, k.address);
      await addUsdcAndImpostor(world, k.address);
      await installWallet(page, [k]);
      await signIn(page);
      await settled(page);
      await page.locator(".holdings-spam summary").click();
      await page.getByRole("button", { name: "Show anyway" }).click();
    });
    await shoot("04-account-sheet", async (page) => {
      await signIn(page);
      await page.locator(".acct-chip").click();
      await page.locator('[data-sheet="account"]').waitFor();
    }, { signIn: true, full: false });
    await shoot("05-trade-sheet-pick", async (page) => {
      await signIn(page);
      await settled(page);
      await page.locator(".qa", { hasText: "Trade" }).click();
      await page.locator('[data-sheet="trade"]').waitFor();
    }, { signIn: true, full: false });
    await shoot("05b-trade-sheet-amount", async (page) => {
      await signIn(page);
      await settled(page);
      await page.locator(".holding", { hasText: "JUP" }).locator(".h-trade-btn").click();
      await page.getByPlaceholder("Amount of JUP").fill("25");
    }, { signIn: true, full: false });
    await shoot("06-cleanup-sheet", async (page) => {
      await signIn(page);
      await settled(page);
      await page.locator(".qa", { hasText: "Clean up" }).click();
      await page.getByRole("button", { name: "Review and pick" }).click();
      await page.locator(".pick").waitFor();
    }, { signIn: true, full: false });
    await shoot("06b-cleanup-are-you-sure", async (page) => {
      await signIn(page);
      await settled(page);
      await page.locator(".qa", { hasText: "Clean up" }).click();
      await page.getByRole("button", { name: "Review and pick" }).click();
      await page.locator(".pick-burn .pick-row input").first().check();
      await page.getByRole("button", { name: /^Review \d+ of \d+$/ }).click();
      await page.getByText("Are you sure?").waitFor();
    }, { signIn: true, full: false });
    await shoot("06c-cleanup-done", async (page) => {
      await signIn(page);
      await settled(page);
      await page.locator(".qa", { hasText: "Clean up" }).click();
      await page.getByRole("button", { name: "Review and pick" }).click();
      await page.getByRole("button", { name: /^Review \d+ of \d+$/ }).click();
      await page.getByRole("button", { name: /^Yes, / }).click();
      await page.locator('article[aria-label^="Signed:"]').waitFor({ timeout: 30_000 });
    }, { signIn: true, full: false });
    await shoot("07-alerts-sheet-preview", async (page) => {
      await signIn(page);
      await settled(page);
      await page.locator(".qa", { hasText: "Add alert" }).click();
      await page.getByLabel("Your alert").fill("Keep at least 1 SOL for fees");
      await page.getByRole("button", { name: "Preview" }).click();
      await page.locator(".order-preview").waitFor({ timeout: 20_000 });
    }, { signIn: true, full: false });

    // ---- sample data (?mock=1): every card kind, trades, alerts
    await shoot("08-example-demo-mock", mockDemo);
    await shoot("08b-mock-trade-quote", async (page) => {
      await mockDemo(page);
      await page.locator(".h-trade-btn").first().click();
      await page.getByRole("button", { name: "25%" }).click();
      await page.getByRole("button", { name: "Get quote" }).click();
      await page.locator(".trade-quote").waitFor({ timeout: 10_000 });
      await page.locator("details.trade-meta > summary").click();
    }, { full: false });
    await shoot("08c-mock-trade-are-you-sure", async (page) => {
      await mockDemo(page);
      await page.locator(".h-trade-btn").first().click();
      await page.getByRole("button", { name: "50%" }).click();
      await page.getByRole("button", { name: "Get quote" }).click();
      await page.getByRole("button", { name: /^Review/ }).click({ timeout: 10_000 });
      await page.getByText("Are you sure?").waitFor();
    }, { full: false });
    await shoot("08d-mock-trade-done", async (page) => {
      await mockDemo(page);
      await page.locator(".h-trade-btn").first().click();
      await page.getByRole("button", { name: "25%" }).click();
      await page.getByRole("button", { name: "Get quote" }).click();
      await page.getByRole("button", { name: /^Review/ }).click({ timeout: 10_000 });
      await page.getByRole("button", { name: /^Yes, / }).click();
      await page.locator(".trade.done").waitFor({ timeout: 20_000 });
    }, { full: false });
    await shoot("08e-mock-card-signed", async (page) => {
      await mockDemo(page);
      await page.locator(".card-sign").first().click();
      await page.locator('article[aria-label^="Signed:"]').first().waitFor({ timeout: 20_000 });
    });
    await shoot("08f-mock-card-set-aside", async (page) => {
      await mockDemo(page);
      await page.getByRole("button", { name: "Not this one" }).first().click();
      await page.getByRole("radio", { name: "Too small" }).click();
      await page.getByRole("button", { name: "Set it aside" }).click();
      await page.locator('article[aria-label^="Set aside:"]').waitFor({ timeout: 10_000 });
    });
    await shoot("08g-mock-alerts-and-memory", async (page) => {
      await mockDemo(page);
      await fold(page, "Alerts").locator("summary").click();
      await page.locator(".order-list").waitFor();
    });
    await shoot("08h-mock-insight-why", async (page) => {
      await mockDemo(page);
      for (const b of await page.locator(".card-why").all()) await b.click();
      for (const s of await page.locator(".why details.fold > summary").all()) await s.click();
    });
    await shoot("09-example-sample-mock", async (page) => {
      await page.goto(`${chief.url.origin}/?mock=1&w=${SAMPLE_WALLETS[0].address}`);
      await page.locator(".holdings-total").waitFor({ timeout: 20_000 });
    });
    await shoot("09b-looked-up-live", async (page) => {
      const k = await newKey();
      await standardWallet(world, k.address);
      await page.goto(`${chief.url.origin}/?w=${k.address}`);
      await chief.waitForState(`peek-${k.address}`, (s) => s.lastRun?.stage === "done", 30_000);
      await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 20_000 });
      await page.waitForTimeout(1500);
    });
    await shoot("09c-agent-unreachable", async (page) => {
      await page.routeWebSocket(/\/agents\//, (ws) => ws.close());
      await page.goto(`${chief.url.origin}/?w=${SAMPLE_WALLETS[1].address}`);
      await page.getByText("Agent unreachable").waitFor({ timeout: 20_000 });
    }, { full: false });

    // ---- receipt
    await shoot("10-receipt-verified", async (page) => {
      await signIn(page);
      await settled(page);
      await page.locator(".qa", { hasText: "Clean up" }).click();
      await page.getByRole("button", { name: "Review and pick" }).click();
      await page.getByRole("button", { name: /^Review \d+ of \d+$/ }).click();
      await page.getByRole("button", { name: /^Yes, / }).click();
      await page.locator('article[aria-label^="Signed:"]').getByRole("link", { name: "Receipt" }).click({ timeout: 30_000 });
      await page.locator(".rcpt-badges").getByText("Verified ✓").waitFor({ timeout: 20_000 });
      await page.locator("details.fold > summary", { hasText: "How this is verified" }).click();
    }, { signIn: true });
    const signedReceipt = async (page: Page) => {
      await signIn(page);
      await settled(page);
      await page.locator(".qa", { hasText: "Clean up" }).click();
      await page.getByRole("button", { name: "Review and pick" }).click();
      await page.getByRole("button", { name: /^Review \d+ of \d+$/ }).click();
      await page.getByRole("button", { name: /^Yes, / }).click();
      const link = page.locator('article[aria-label^="Signed:"]').getByRole("link", { name: "Receipt" });
      await link.waitFor({ timeout: 30_000 });
      return new URL((await link.getAttribute("href"))!, chief.url);
    };
    await shoot("10c-receipt-record-only", async (page) => {
      const href = await signedReceipt(page);
      await page.goto(`${href.origin}${href.pathname}`);
      await page.locator(".rcpt-badges").getByText("Record matches ✓").waitFor({ timeout: 20_000 });
    }, { signIn: true, full: false });
    await shoot("10d-receipt-failed-on-solana", async (page) => {
      const href = await signedReceipt(page);
      world.txErrors.set(href.searchParams.get("tx")!, { InstructionError: [2, { Custom: 1 }] });
      await page.goto(href.href);
      await page.getByRole("heading", { name: "It reached Solana but failed" }).waitFor({ timeout: 20_000 });
      await page.locator(".rcpt-top details > summary").click();
    }, { signIn: true, full: false });
    await shoot("10e-receipt-unreadable-tx", async (page) => {
      const href = await signedReceipt(page);
      await page.goto(`${href.origin}${href.pathname}?tx=${"5".repeat(88)}`);
      await page.locator(".rcpt-badges").getByText("Couldn't check everything").waitFor({ timeout: 30_000 });
    }, { signIn: true, full: false });
    await shoot("10b-receipt-not-found", async (page) => {
      await page.goto(`${chief.url.origin}/r/${DEMO_WALLET}/nope-123`);
      await page.locator(".rcpt-error").waitFor({ timeout: 20_000 });
    }, { full: false });

    // ---- How Chief works, and the budget-out notice
    await shoot("11-how-chief-works", async (page) => {
      await page.goto(`${chief.url.origin}/how`);
      await page.locator(".how-h").waitFor();
    });
    await shoot("12-resting-budget-out", async (page) => {
      const b = await chief.budget();
      const u = await b.usage();
      if (u.coingecko_credits.spent < u.coingecko_credits.cap) await b.record("coingecko_credits", u.coingecko_credits.cap - u.coingecko_credits.spent);
      await page.goto(chief.url.href);
      await page.locator(".budget-notice").waitFor({ timeout: 20_000 });
    }, { full: false });
  });
});
