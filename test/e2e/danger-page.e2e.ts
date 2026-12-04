// The Danger Zone page (/danger) in Chrome, against the real Worker serving the built page. Most of it runs on the
// follow mock (?mock=1&dz=<sample>), since the follow routes are built elsewhere; the visibility checks also run live:
// signed out, or signed in on a Worker that answers no follow state, there is no link and /danger says only that it
// isn't available. Same Chrome setup as the other browser files (support/chrome.ts; skipped without Chrome).
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ACCEPT_PHRASE } from "../../src/core/follow/contract";
import { openChrome } from "./support/chrome";
import { installWallet } from "./support/fake-wallet";
import { startChief, type Chief } from "./support/harness";
import { newKey } from "./support/keys";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";
import { dangerPage, NOT_AVAILABLE } from "./support/danger-page";

const chrome = await openChrome("danger-page.e2e.ts");

describe.skipIf(!chrome.available)("the Danger Zone page", () => {
  let chief: Chief;
  const world = new World();
  let context: BrowserContext;
  let page: Page;
  const errors: string[] = [];

  beforeAll(async () => {
    chief = await startChief(world);
  });
  afterAll(async () => {
    await chief?.close();
    await chrome.close();
  });
  beforeEach(async () => {
    ({ context, page } = await chrome.freshPage({ viewport: { width: 1280, height: 900 } }));
    page.on("pageerror", (e) => errors.push(e.message));
    return async () => {
      await context.close();
    };
  });

  const dz = () => dangerPage(page, chief);

  it("shows the link only when allowed; anyone else gets one line at /danger and nothing more", async () => {
    const d = dz();
    // The plain mock pages and a wallet that is not allowed: no link.
    for (const q of ["/?mock=1", "/?mock=1&dz=denied"]) {
      await page.goto(`${chief.url.origin}${q}`);
      await page.locator(".landing, .wallet-view").first().waitFor();
      expect(await d.link().count()).toBe(0);
    }
    // Not allowed, straight to /danger: one line, no warning, no forms, no tables.
    await d.open("denied");
    await page.getByText(NOT_AVAILABLE).waitFor();
    await d.nothingElse();

    // Allowed: the link appears and leads to the page (the sample travels with it).
    await page.goto(`${chief.url.origin}/?mock=1&dz=running`);
    await d.link().waitFor();
    await d.link().click();
    await page.waitForURL((u) => u.pathname === "/danger" && u.searchParams.get("dz") === "running");
    await page.getByRole("heading", { name: "Watching Breakout" }).waitFor();
  });

  it("live: signed out, or signed in where the Worker answers no follow state, there is no link and /danger is one line", { timeout: 120_000 }, async () => {
    const d = dz();
    await page.goto(`${chief.url.origin}/danger`);
    await page.getByText(NOT_AVAILABLE).waitFor();
    expect(await d.link().count()).toBe(0);
    await d.nothingElse();

    const key = await newKey();
    await standardWallet(world, key.address);
    await installWallet(page, [key]);
    const asked: number[] = [];
    page.on("response", (r) => new URL(r.url()).pathname === "/api/follow/state" && asked.push(r.status()));
    await page.goto(chief.url.href);
    await page.getByRole("button", { name: "Sign in with Test Wallet" }).click();
    await page.waitForURL((u) => u.searchParams.get("w") === key.address);
    await expect.poll(() => asked.length, { timeout: 15_000 }).toBeGreaterThan(0); // signed in: the header asked
    expect(asked.every((s) => s !== 200)).toBe(true); // this branch's Worker has no follow routes yet
    expect(await d.link().count()).toBe(0);
    await page.goto(`${chief.url.origin}/danger`);
    await page.getByText(NOT_AVAILABLE).waitFor();
    await d.nothingElse();
  });

  it("the warning blocks everything until the box is ticked and the sentence typed exactly", async () => {
    const d = dz();
    await d.open("gate");
    const gate = page.locator(".dz-gate");
    await gate.waitFor();
    for (const t of ["Not financial advice.", "You can lose everything you put in.", "Chief trades without asking you each time.", "It follows one AI trader with a short record.", "Parts of this are unaudited.", "One Chief key can make swaps from the account.", "You can stop at any time."])
      await gate.getByText(t).waitFor();
    expect(await gate.textContent()).toContain(ACCEPT_PHRASE);
    // Nothing past the warning is on the page yet.
    expect(await page.getByText("Set up your follow account").count()).toBe(0);
    expect(await page.getByText("Your controls").count()).toBe(0);
    expect(await page.locator("table").count()).toBe(0);

    const accept = gate.getByRole("button", { name: "Accept" });
    const box = gate.getByRole("checkbox");
    const typed = gate.getByLabel("Type the sentence exactly");
    expect(await accept.isEnabled()).toBe(false);
    await box.check();
    expect(await accept.isEnabled()).toBe(false); // ticked, nothing typed
    for (const wrong of [ACCEPT_PHRASE.toLowerCase(), ACCEPT_PHRASE.slice(0, -1), `${ACCEPT_PHRASE}.`, ` ${ACCEPT_PHRASE}`, "I understand"]) {
      await typed.fill(wrong);
      await gate.getByText("Not exact yet").waitFor();
      expect(await accept.isEnabled()).toBe(false);
    }
    await typed.fill(ACCEPT_PHRASE);
    expect(await gate.getByText("Not exact yet").count()).toBe(0);
    await box.uncheck();
    expect(await accept.isEnabled()).toBe(false); // typed, not ticked
    await box.check();
    expect(await accept.isEnabled()).toBe(true);
    await accept.click();
    await page.getByRole("heading", { name: "Set up your follow account" }).waitFor();
    expect(await page.locator(".dz-gate").count()).toBe(0);
  });

  it("setup: the limits, what each permission allows, an 'Are you sure?' step, then signing in order", async () => {
    const d = dz();
    await d.open("setup");
    const setup = page.locator(".dz-setup");
    await setup.waitFor();
    expect(await setup.getByLabel("Daily cap in dollars").inputValue()).toBe("15"); // FOLLOW_DEFAULTS.perDayUsd
    expect(await setup.getByLabel("Most per swap in dollars").inputValue()).toBe("5"); // FOLLOW_DEFAULTS.perTradeUsd
    const review = setup.getByRole("button", { name: "Review what this sets up" });
    expect(await review.isEnabled()).toBe(false); // no deposit yet
    await setup.getByLabel("Deposit in dollars of USDC").fill("50");
    await setup.getByLabel("Most per swap in dollars").fill("20");
    await setup.getByText("The per-swap maximum can't be above the daily cap.").waitFor();
    expect(await review.isEnabled()).toBe(false);
    await setup.getByLabel("Most per swap in dollars").fill("5");
    await review.click();

    const summary = setup.getByLabel("What this sets up");
    await summary.waitFor();
    for (const t of ["Buy permission:", "Sell permission:", "Stop flag", "The Chief key", "Your wallet owns the account"]) await summary.getByText(t, { exact: false }).first().waitFor();
    const text = (await summary.textContent()) ?? "";
    expect(text).toContain("At most $15.00 of USDC a day and $5.00 per swap");
    expect(text).toContain("It can never withdraw");
    expect(await summary.locator('a[href^="https://solscan.io/account/"]').count()).toBeGreaterThanOrEqual(5); // vault, guard, flag, Chief key, account

    await summary.getByRole("button", { name: /^Set it up/ }).click();
    const sure = page.getByRole("alertdialog", { name: /Are you sure\? Set up/ });
    await sure.getByText("You move $50.00 of USDC").waitFor();
    await sure.getByRole("button", { name: "Go back" }).click();
    expect(await sure.count()).toBe(0);
    await summary.getByRole("button", { name: /^Set it up/ }).click();
    await sure.getByRole("button", { name: "Yes, sign 4 transactions" }).click();
    await sure.getByText(/sign 1 of 4/).waitFor();
    await setup.getByText("Done: your follow account is set up on Solana").waitFor();
    expect(await setup.locator('a[href^="https://solscan.io/tx/"]').count()).toBe(4);
    await setup.getByRole("button", { name: "Go to the account" }).click();
    await page.getByRole("heading", { name: "Watching Breakout" }).waitFor();
  });

  it("a failed setup says honestly what happened to the money", async () => {
    const d = dz();
    const cases: [string, string, RegExp | null][] = [
      ["cancel", "Cancelled in your wallet: nothing was sent", null],
      ["notsent", "Not sent: nothing left your wallet", null],
      ["unknown", "We couldn't confirm it went out", /nothing left your wallet/],
    ];
    for (const [mode, head, never] of cases) {
      await d.open("setup", `&dzfail=${mode}`);
      const setup = page.locator(".dz-setup");
      await setup.getByLabel("Deposit in dollars of USDC").fill("25");
      await setup.getByRole("button", { name: "Review what this sets up" }).click();
      await setup.getByRole("button", { name: /^Set it up/ }).click();
      await page.getByRole("button", { name: /^Yes, sign/ }).click();
      await setup.getByText(head).waitFor();
      if (never) expect(await setup.textContent()).not.toMatch(never);
    }
  });

  it("every control has its own 'Are you sure?' step", async () => {
    const d = dz();
    await d.open("running");
    const controls = page.locator(".dz-controls");
    await controls.waitFor();
    const sure = page.getByRole("alertdialog", { name: /^Are you sure\?/ });

    // Pause: Go back changes nothing; Yes pauses.
    await controls.getByRole("button", { name: "Pause following" }).click();
    await sure.getByText("Chief stops buying.", { exact: false }).waitFor();
    await sure.getByRole("button", { name: "Go back" }).click();
    await page.getByRole("heading", { name: "Watching Breakout" }).waitFor();
    await controls.getByRole("button", { name: "Pause following" }).click();
    await sure.getByRole("button", { name: "Yes, pause following" }).click();
    await page.getByRole("heading", { name: "Paused" }).waitFor();
    await controls.getByRole("button", { name: "Resume following" }).waitFor();

    // The stop flag: signed by the owner's wallet.
    await controls.getByRole("button", { name: "Raise the stop flag" }).click();
    await sure.getByText("Both permissions freeze on chain", { exact: false }).waitFor();
    await sure.getByRole("button", { name: "Yes, raise it and sign" }).click();
    await controls.getByText("Done: the stop flag is raised").waitFor();
    expect(await controls.locator('.trade.done a[href^="https://solscan.io/tx/"]').count()).toBe(1);
    await page.getByRole("heading", { name: "Stopped" }).waitFor();
    await controls.getByRole("button", { name: "Lower the stop flag" }).waitFor();

    // Withdraw: pick a token, all of it, review, then the step.
    await controls.getByRole("button", { name: "Withdraw" }).click();
    await controls.getByRole("radio", { name: "MOSSY" }).click();
    await controls.getByRole("button", { name: "All of it" }).click();
    expect(await controls.getByPlaceholder("Amount of MOSSY").inputValue()).toBe("1201.772004");
    await controls.getByRole("button", { name: "Review" }).click();
    await sure.getByText("Chief can't sell what you withdraw", { exact: false }).waitFor();
    await sure.getByRole("button", { name: "Go back" }).click();
    expect(await sure.count()).toBe(0);
    await controls.getByRole("button", { name: "Withdraw" }).click();
    await controls.getByRole("radio", { name: "USDC" }).click();
    await controls.getByPlaceholder("Amount of USDC").fill("10");
    await controls.getByRole("button", { name: "Review" }).click();
    await sure.getByRole("button", { name: "Yes, withdraw 10 USDC" }).click();
    await controls.getByText("Done: 10 USDC withdrawn to your wallet").waitFor();

    // Revoke: the step says plainly what is lost.
    await controls.getByRole("button", { name: "Revoke Chief's key" }).click();
    await sure.getByText("loses both permissions for good", { exact: false }).waitFor();
    await sure.getByRole("button", { name: "Go back" }).click();
    expect(await sure.count()).toBe(0);
  });

  it("results: Breakout's paper record next to the account's on-chain results, totals for both, and the vault's value", async () => {
    const d = dz();
    await d.open("running");
    const results = page.locator(".dz-results");
    await results.waitFor();
    const head = (await results.locator("thead").textContent()) ?? "";
    expect(head).toContain("Breakout: result (paper)");
    expect(head).toContain("Yours: result (on chain)");
    expect(await results.locator("tbody tr").count()).toBe(6);
    // Totals: Breakout's 4 closed trades lost $40 on $1,000 (−4.0%); the 3 closed copies lost $1.21 on $15 (−8.1%).
    expect(await results.getByLabel("Breakout's total").textContent()).toMatch(/−\$40\.00.*−4\.0% on 4 closed trades of 6/);
    expect(await results.getByLabel("Your total").textContent()).toMatch(/−\$1\.21.*−8\.1% on 3 closed copies · 2 open · 1 missed/);
    // A missed copy says why; a closed copy's numbers link to its transactions.
    await results.locator("tr.dz-missed").getByText("the $15 daily limit was already used", { exact: false }).waitFor();
    const glint = results.locator("tbody tr", { hasText: "GLINT" });
    expect(await glint.textContent()).toMatch(/\+\$41\.00 \(\+16\.4%\)/);
    expect(await glint.locator('a[href^="https://solscan.io/tx/"]').count()).toBe(2);
    expect(await glint.locator('a[href^="https://solscan.io/tx/"]').last().textContent()).toMatch(/\+\$0\.71 \(\+14\.2%\)/);
    // The chart: a line, described for screen readers.
    const chart = results.locator("svg.dz-chart-svg");
    expect(await chart.getAttribute("aria-label")).toMatch(/^The vault's value: \$50\.00 on .*, \$49\.12 on .*; lowest \$48\.79, highest \$50\.71\.$/);
    expect((await chart.locator("path.dz-line").getAttribute("d"))?.split("L").length).toBe(14);
    // Every on-chain link goes to Solscan.
    const hrefs = await page.locator(".danger a[href*='solscan']").evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href));
    expect(hrefs.length).toBeGreaterThan(20);
    expect(hrefs.every((h) => /^https:\/\/solscan\.io\/(tx|account)\/[1-9A-HJ-NP-Za-km-z]{32,88}$/.test(h))).toBe(true);
  });

  it("the other states read plainly: paused, stopped, a problem, and the journal newest first", async () => {
    const d = dz();
    await d.open("paused");
    await page.getByRole("heading", { name: "Paused" }).waitFor();
    await page.getByText("You paused following: no new buys.", { exact: false }).waitFor();
    await d.open("stopped");
    await page.getByRole("heading", { name: "Stopped" }).waitFor();
    await d.open("problem");
    await page.getByRole("heading", { name: "Problem" }).waitFor();
    await page.getByText("Chief couldn't read the account from Solana", { exact: false }).waitFor();
    expect(await page.locator(".dz-log-row").count()).toBe(10);
    const first = await page.locator(".dz-log-row").first().textContent();
    expect(first).toContain("Buy TUNDR");
    expect(first).toContain("landed");
    await page.locator(".dz-log-row", { hasText: "Buy KELPY" }).locator(".dz-pill-skipped").getByText("skipped", { exact: true }).waitFor();
    // The sample switch in the banner moves between states.
    await page.getByRole("group", { name: "Sample state" }).getByRole("button", { name: "Not allowed" }).click();
    await page.getByText(NOT_AVAILABLE).waitFor();
    expect(await d.link().count()).toBe(0);
  });

  it("raised no page errors", () => {
    expect(errors).toEqual([]);
  });
});
