// Screenshots of every Danger Zone screen and state for review, at a phone (390×844) and a desktop (1440×900), light
// and dark, into test-results/redesign/ (not committed). Skipped unless SHOTS=1:
//   SHOTS=1 npx vitest run --config vitest.e2e.config.ts test/e2e/redesign-dz-shots.e2e.ts
// SHOTS_ONLY=<substring> takes only the shots whose name contains it. Each shot also checks the page is no wider than
// the screen (no horizontal scroll) and fails if it is.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ROOT, startChief, type Chief } from "./support/harness";
import { openChrome } from "./support/chrome";
import { World } from "./support/world";

const OUT = join(ROOT, "test-results/redesign");
const on = process.env.SHOTS === "1";
const only = process.env.SHOTS_ONLY ?? "";
const chrome = on ? await openChrome("redesign-dz-shots.e2e.ts") : { available: false, close: async () => {} };

type Size = { name: "phone" | "desktop"; width: number; height: number };
const SIZES: Size[] = [
  { name: "phone", width: 390, height: 844 },
  { name: "desktop", width: 1440, height: 900 },
];
const SCHEMES = ["light", "dark"] as const;

describe.skipIf(!on || !chrome.available)("Danger Zone screenshots", { timeout: 1_800_000 }, () => {
  let chief: Chief;
  const world = new World();
  const wide: string[] = [];

  beforeAll(async () => {
    mkdirSync(OUT, { recursive: true });
    chief = await startChief(world);
  });
  afterAll(async () => {
    await chief?.close();
    await chrome.close();
  });

  const settled = async (page: Page) => {
    await page.locator("main.danger .dz-band").waitFor();
    await page.locator("main.danger .skeleton").first().waitFor({ state: "detached", timeout: 15_000 });
  };
  const open = (q: string) => async (page: Page) => {
    await page.goto(`${chief.url.origin}${q}`);
    await settled(page);
  };
  /** Opens a sheet from a button on the page (by its name), then waits for it. */
  const sheet = (q: string, button: RegExp | string, hash: string, then?: (page: Page) => Promise<void>) => async (page: Page) => {
    await open(q)(page);
    await page.getByRole("button", { name: button }).first().click();
    await page.locator(`[data-sheet="${hash}"]`).waitFor();
    await then?.(page);
  };

  async function shoot(name: string, go: (page: Page, size: Size) => Promise<void>, o: { full?: boolean } = {}) {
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
          await go(page, size);
          await page.waitForTimeout(350);
          const sw = await page.evaluate(() => document.documentElement.scrollWidth);
          if (sw > size.width) wide.push(`${name}-${size.name}: ${sw}px`);
          await page.screenshot({ path: join(OUT, `dz-${name}-${size.name}${scheme === "dark" ? "-dark" : ""}.png`), fullPage: o.full ?? !/^(3|4|5|6)\d|^71/.test(name) }); // a sheet: what the screen shows
        } finally {
          await context.close();
        }
      }
  }

  it("takes the screenshots", async () => {
    // The page as a whole.
    await shoot("01-both-running", open("/danger?mock=1&dz=running&plan=running"));
    await shoot("02-signed-out-live", open("/danger"));
    await shoot("03-public-plan-not-set-up", open("/danger?mock=1&dz=denied&plan=setup"));
    await shoot("04-public-plans-closed", open("/danger?mock=1&dz=denied&plan=closed"));
    await shoot("05-public-plans-full", open("/danger?mock=1&dz=denied&plan=full"));
    await shoot("06-loading", async (page) => {
      await page.goto(`${chief.url.origin}/danger?mock=1&dz=running&plan=running&slow=1`);
      await page.locator("main.danger .skeleton").first().waitFor();
    }, { full: false });
    await shoot("07-nothing-set-up", open("/danger?mock=1&dz=setup&plan=setup"));
    // The builder's own account on the public Breakout view (signed out): under the heading, before Breakout's record.
    const builderCard = (q: string) => async (page: Page) => {
      await open(q)(page);
      const card = page.locator(".dz-builder");
      await card.waitFor();
      await page.evaluate(() => window.scrollTo(0, Math.max(0, document.querySelector("#dz-breakout")!.getBoundingClientRect().top + window.scrollY - 84)));
    };
    await shoot("08-public-builder", builderCard("/danger/breakout?mock=1&dz=denied&plan=gate"), { full: false });
    await shoot("09-public-builder-paused", builderCard("/danger/breakout?mock=1&dz=denied&plan=gate&builder=paused"), { full: false });
    // Breakout's states (the plan at its warning, a button).
    for (const s of ["paused", "stopped", "problem", "flag-missing", "revoked", "helius-out", "reaccept"]) await shoot(`10-breakout-${s}`, open(`/danger/breakout?mock=1&dz=${s}&plan=gate`));
    // The plan's states.
    for (const s of ["running", "paused", "stopped", "problem", "flag-missing", "revoked", "helius-out", "reaccept", "closed-running", "empty"]) await shoot(`20-plan-${s}`, open(`/danger/plan?mock=1&dz=denied&plan=${s}`));
    // Setup, warning first.
    await shoot("30-setup-breakout-warning", sheet("/danger/breakout?mock=1&dz=gate&plan=gate", "Follow Breakout", "setup-breakout"));
    await shoot("31-setup-breakout-form", sheet("/danger/breakout?mock=1&dz=setup&plan=gate", "Follow Breakout", "setup-breakout", async (p) => {
      await p.getByLabel("Deposit in dollars of USDC").fill("50");
    }));
    await shoot("32-setup-breakout-review", sheet("/danger/breakout?mock=1&dz=setup&plan=gate", "Follow Breakout", "setup-breakout", async (p) => {
      await p.getByLabel("Deposit in dollars of USDC").fill("50");
      await p.getByRole("button", { name: "Review what this sets up" }).click();
      await p.getByLabel("What this sets up").waitFor();
    }));
    await shoot("33-setup-breakout-are-you-sure", sheet("/danger/breakout?mock=1&dz=setup&plan=gate", "Follow Breakout", "setup-breakout", async (p) => {
      await p.getByLabel("Deposit in dollars of USDC").fill("50");
      await p.getByRole("button", { name: "Review what this sets up" }).click();
      await p.getByRole("button", { name: "Set it up" }).click();
    }));
    await shoot("34-setup-step-failed-not-sent", sheet("/danger/breakout?mock=1&dz=setup&plan=gate&dzfail=notsent", "Follow Breakout", "setup-breakout", async (p) => {
      await p.getByLabel("Deposit in dollars of USDC").fill("25");
      await p.getByRole("button", { name: "Review what this sets up" }).click();
      await p.getByRole("button", { name: "Set it up" }).click();
      await p.getByRole("button", { name: /^Yes, sign/ }).click();
      await p.locator(".notsent").waitFor();
    }));
    await shoot("35-setup-blocked-in-use", sheet("/danger/breakout?mock=1&dz=setup&plan=gate&dzfail=inuse", "Follow Breakout", "setup-breakout", async (p) => {
      await p.getByLabel("Deposit in dollars of USDC").fill("25");
      await p.getByRole("button", { name: "Review what this sets up" }).click();
      await p.getByRole("button", { name: "Set it up" }).click();
      await p.getByRole("button", { name: /^Yes, sign/ }).click();
      await p.locator(".notsent").waitFor();
    }));
    await shoot("36-setup-plan-warning", sheet("/danger/plan?mock=1&dz=denied&plan=gate", /^Set up a plan/, "setup-plan"));
    await shoot("37-setup-plan-tokens", sheet("/danger/plan?mock=1&dz=denied&plan=setup", /^Set up a plan/, "setup-plan", async (p) => {
      const { PLAN_TOKENS } = await import("../../src/web/mock/plan");
      await p.getByLabel("Token addresses").fill([PLAN_TOKENS.ORBIT, PLAN_TOKENS.FAILS].join("\n"));
      await p.getByRole("button", { name: "Check these 2 tokens" }).click();
      await p.locator(".dz-tokenlist").waitFor();
    }));
    // Manage.
    await shoot("40-manage-breakout", sheet("/danger/breakout?mock=1&dz=running&plan=gate", /^Manage$/, "manage-breakout"));
    await shoot("41-add-money-form", sheet("/danger/breakout?mock=1&dz=running&plan=gate", "Add money to Breakout", "manage-breakout", async (p) => {
      await p.getByLabel("Amount in dollars of USDC").fill("25");
    }));
    await shoot("42-add-money-review", sheet("/danger/breakout?mock=1&dz=running&plan=gate", "Add money to Breakout", "manage-breakout", async (p) => {
      await p.getByLabel("Amount in dollars of USDC").fill("25");
      await p.getByRole("button", { name: "Review" }).click();
    }));
    await shoot("43-add-money-done", sheet("/danger/breakout?mock=1&dz=running&plan=gate", "Add money to Breakout", "manage-breakout", async (p) => {
      await p.getByLabel("Amount in dollars of USDC").fill("25");
      await p.getByRole("button", { name: "Review" }).click();
      await p.getByRole("button", { name: /^Yes, add/ }).click();
      await p.getByText(/^Done:/).waitFor();
    }));
    await shoot("44-add-money-plan-limit", sheet("/danger/plan?mock=1&dz=denied&plan=running", "Add money to your plan", "manage-plan", async (p) => {
      await p.getByLabel("Amount in dollars of USDC").fill("30");
    }));
    await shoot("45-withdraw-form", sheet("/danger/breakout?mock=1&dz=running&plan=gate", /^Manage$/, "manage-breakout", async (p) => {
      await p.getByRole("button", { name: "Withdraw" }).click();
    }));
    await shoot("46-emergency", sheet("/danger/breakout?mock=1&dz=running&plan=gate", /^Manage$/, "manage-breakout", async (p) => {
      await p.locator(".dz-emergency > summary").click();
    }));
    await shoot("47-stop-are-you-sure", sheet("/danger/breakout?mock=1&dz=running&plan=gate", /^Manage$/, "manage-breakout", async (p) => {
      await p.locator(".dz-emergency > summary").click();
      await p.getByRole("button", { name: "Stop all trading" }).click();
    }));
    await shoot("48-sign-cancelled", sheet("/danger/breakout?mock=1&dz=running&plan=gate&dzfail=cancel", /^Manage$/, "manage-breakout", async (p) => {
      await p.locator(".dz-emergency > summary").click();
      await p.getByRole("button", { name: "Stop all trading" }).click();
      await p.getByRole("button", { name: "Yes, stop all trading and sign" }).click();
      await p.locator(".notsent").waitFor();
    }));
    await shoot("49-manage-plan", sheet("/danger/plan?mock=1&dz=denied&plan=problem", /^Manage$/, "manage-plan"));
    await shoot("50-manage-revoked", sheet("/danger/plan?mock=1&dz=denied&plan=revoked", /^Manage$/, "manage-plan"));
    // Esc during a signature (signslow=1 holds the wallet step): the sheet stays and says why.
    await shoot("51-manage-plan-busy", sheet("/danger/plan?mock=1&dz=denied&plan=running&signslow=1", /^Manage$/, "manage-plan", async (p) => {
      await p.locator(".dz-gaspanel").getByRole("button", { name: "Top up fees" }).click();
      await p.getByRole("button", { name: /^Yes, send .* SOL and sign$/ }).click();
      await p.locator(".sign-step", { hasText: "wallet" }).first().waitFor();
      await p.keyboard.press("Escape");
      await p.getByText("Finish or cancel in your wallet first.").waitFor();
    }));
    // A token change half done, the sheet closed: the plan chapter says so, with its next step.
    await shoot("52-plan-token-change-half-done", async (page) => {
      const { PLAN_TOKENS } = await import("../../src/web/mock/plan");
      await sheet("/danger/plan?mock=1&dz=denied&plan=running&tokfail=2", /^Manage$/, "manage-plan")(page);
      const tokens = page.locator(".dz-planTokens");
      await tokens.getByRole("button", { name: "Change tokens" }).click();
      await tokens.getByLabel("Token addresses").fill(PLAN_TOKENS.ORBIT);
      await tokens.getByRole("button", { name: "Check this token" }).click();
      await tokens.getByRole("button", { name: "Review" }).click();
      await page.getByRole("button", { name: "Yes, change them and sign" }).click();
      await tokens.locator(".dz-between").waitFor();
      await page.locator(".sheet .sheet-x").click();
      await page.locator(".notice", { hasText: "Your token change is half done" }).scrollIntoViewIfNeeded();
    }, { full: false });
    // Rules.
    await shoot("60-rule-sheet-market", sheet("/danger/plan?mock=1&dz=denied&plan=running", "Add a rule", "rule", async (p) => {
      await p.getByRole("radio", { name: "Sell under a price" }).click();
      await p.getByLabel("Price at or under ($)").fill("0.0009");
      await p.locator(".dz-market-chart").waitFor();
    }));
    await shoot("61-rule-sheet-dip-buy", sheet("/danger/plan?mock=1&dz=denied&plan=running", "Add a rule", "rule", async (p) => {
      await p.getByRole("radio", { name: "Dip buy" }).click();
      await p.getByLabel("Price at or under ($)").fill("0.4");
      await p.locator(".dz-market-chart").waitFor();
    }));
    await shoot("62-rule-market-unavailable", sheet("/danger/plan?mock=1&dz=denied&plan=running&marketfail=hour", "Add a rule", "rule", async (p) => {
      await p.getByRole("radio", { name: "Sell under a price" }).click();
      await p.locator(".dz-market-off").waitFor();
    }));
    await shoot("63-rule-preview", async (page) => {
      await open("/danger/plan?mock=1&dz=denied&plan=rule-preview")(page);
      await page.locator('[data-sheet="rule"] .dz-understood').waitFor();
    });
    await shoot("64-rule-refused", async (page) => {
      await open("/danger/plan?mock=1&dz=denied&plan=rule-refused")(page);
      await page.locator('[data-sheet="rule"] .dz-refused').waitFor();
    });
    // Folds.
    await shoot("70-breakout-folds-open", async (page) => {
      await open("/danger/breakout?mock=1&dz=problem&plan=gate")(page);
      for (const s of ["All activity", "Trade by trade", "Account details"]) await page.locator("#dz-breakout summary", { hasText: s }).first().click();
    });
    await shoot("71-warning-full-text", sheet("/danger/breakout?mock=1&dz=gate&plan=gate", "Follow Breakout", "setup-breakout", async (p) => {
      await p.getByText("Read the full warning").click();
    }));

    expect(wide, "pages wider than the screen").toEqual([]);
  });
});
