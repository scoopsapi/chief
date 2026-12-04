// The Breakout page (/danger/breakout) in Chrome, against the real Worker serving the built page. Most of it runs on
// the follow mock (?mock=1&dz=<sample>); the visibility checks also run live: signed out there is no link and no page;
// signed in, every wallet gets the Danger Zone link, but only an allowlisted one gets Breakout's card and page.
// Same Chrome setup as the other browser files (support/chrome.ts; skipped without Chrome).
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
import { newChiefKey } from "./support/follow";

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

  it("Breakout only for an allowlisted wallet: its card on the home, its page; anyone else gets one line there and nothing more", async () => {
    const d = dz();
    // The plain mock pages: no Danger Zone link (the public demo stays as it was).
    await page.goto(`${chief.url.origin}/?mock=1`);
    await page.locator(".landing").waitFor();
    expect(await d.link().count()).toBe(0);
    // Not allowlisted: the link (every signed-in wallet has it) leads to a home with the plan's card only.
    await page.goto(`${chief.url.origin}/?mock=1&dz=denied&plan=setup`);
    await d.link().click();
    await page.waitForURL((u) => u.pathname === "/danger" && u.searchParams.get("dz") === "denied");
    await d.card("Set your plan").waitFor();
    expect(await d.card("Follow Breakout").count()).toBe(0);
    // ...and straight to /danger/breakout: one line, no warning, no forms, no tables.
    await d.open("denied");
    await page.getByText(NOT_AVAILABLE).waitFor();
    await d.nothingElse();

    // Allowlisted: Breakout's card leads to its page (the samples travel with it); no rules on it anywhere.
    await page.goto(`${chief.url.origin}/?mock=1&dz=running&plan=running`);
    await d.link().click();
    await d.card("Follow Breakout").click();
    await page.waitForURL((u) => u.pathname === "/danger/breakout" && u.searchParams.get("dz") === "running");
    await page.getByRole("heading", { name: "Watching Breakout" }).waitFor();
    expect(await page.locator(".dz-rules").count()).toBe(0);
    expect(await page.getByText("Your rules").count()).toBe(0);
    expect(await page.locator(".dz-log-rule, .dz-src").count()).toBe(0);
    // Back to the home.
    await page.getByRole("link", { name: "‹ Danger Zone" }).click();
    await page.waitForURL((u) => u.pathname === "/danger");
    await d.card("Follow Breakout").waitFor();
  });

  it("live: signed out there is no link and no Danger Zone; signed in off the allowlist, the link and the plan's card, no Breakout", { timeout: 120_000 }, async () => {
    const d = dz();
    await page.goto(`${chief.url.origin}/danger`);
    await page.getByText("Sign in with your wallet to use the Danger Zone.").waitFor();
    expect(await d.link().count()).toBe(0);
    await d.nothingElse();
    await page.goto(`${chief.url.origin}/danger/breakout`);
    await page.getByText(NOT_AVAILABLE).waitFor();
    await d.nothingElse();

    const key = await newKey();
    await standardWallet(world, key.address);
    await installWallet(page, [key]);
    const asked: { status: number; allowed: unknown }[] = [];
    page.on("response", async (r) => {
      if (new URL(r.url()).pathname !== "/api/follow/state") return;
      asked.push({ status: r.status(), allowed: ((await r.json().catch(() => ({}))) as { allowed?: unknown }).allowed });
    });
    await page.goto(chief.url.href);
    await page.getByRole("button", { name: "Sign in with Test Wallet" }).click();
    await page.waitForURL((u) => u.searchParams.get("w") === key.address);
    await d.link().waitFor({ timeout: 15_000 }); // every signed-in wallet
    await d.link().click();
    await page.waitForURL((u) => u.pathname === "/danger");
    await d.card("Set your plan").waitFor();
    // Until the plan routes are on this Worker its card says so; after, it says where the plan stands.
    expect(await d.card("Set your plan").locator(".dz-card-status").textContent()).toMatch(/^(Not available right now|Not set up|Closed during the beta)$/);
    expect(asked).toContainEqual({ status: 200, allowed: false }); // the desk's answer for a wallet off the allowlist
    expect(await d.card("Follow Breakout").count()).toBe(0);
    await page.goto(`${chief.url.origin}/danger/breakout`);
    await page.getByText(NOT_AVAILABLE).waitFor();
    await d.nothingElse();
  });

  it("live: a wallet on the allowlist gets Breakout's card, and its page opens on the warning from the real desk", { timeout: 120_000 }, async () => {
    const key = await newKey();
    // The desk's own test setup (support/follow.ts): a throwaway Chief key and the fake chain; no follow account yet.
    const listed = await startChief(world, { secrets: { FOLLOW_WALLETS: key.address, FOLLOW_CHIEF_KEY: (await newChiefKey()).secret, FOLLOW_FAKE_CHAIN: "1" } });
    try {
      await standardWallet(world, key.address);
      await installWallet(page, [key]);
      await page.goto(listed.url.href);
      await page.getByRole("button", { name: "Sign in with Test Wallet" }).click();
      await page.waitForURL((u) => u.searchParams.get("w") === key.address);
      const d = dangerPage(page, listed);
      await d.link().waitFor({ timeout: 15_000 });
      await d.link().click();
      await page.waitForURL((u) => u.pathname === "/danger");
      expect(await d.card("Follow Breakout").locator(".dz-card-status").textContent()).toBe("Not set up");
      await d.card("Follow Breakout").click();
      await page.waitForURL((u) => u.pathname === "/danger/breakout");
      await page.locator(".dz-gate").waitFor();
      expect(await page.getByText("Sample data.").count()).toBe(0);
      expect(await page.locator(".dz-setup, .dz-controls").count()).toBe(0);
    } finally {
      await listed.close();
    }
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

  it("setup: the limits, what each permission allows, an 'Are you sure?' step, then one step signed and confirmed at a time", async () => {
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

    const steps = summary.getByLabel("Setup steps");
    expect(await steps.locator(".dz-step-status").allTextContents()).toEqual(["Next", "Waiting", "Waiting", "Waiting"]);
    await summary.getByRole("button", { name: "Set it up" }).click();
    const sure = page.getByRole("alertdialog", { name: /Are you sure\? Set up/ });
    await sure.getByText("You move $50.00 of USDC").waitFor();
    await sure.getByText("one at a time: each is sent and confirmed on Solana before the next is built").waitFor();
    await sure.getByRole("button", { name: "Go back" }).click();
    expect(await sure.count()).toBe(0);
    await summary.getByRole("button", { name: "Set it up" }).click();
    await sure.getByRole("button", { name: "Yes, sign step 1 of 4" }).click();
    await expect.poll(() => steps.locator(".dz-step-status").allTextContents()).toEqual(["Confirmed", "Next", "Waiting", "Waiting"]);
    for (const [n, name] of [[2, "the buy permission"], [3, "the sell permission"], [4, "the account's address table"]] as const) {
      await summary.getByRole("button", { name: `Sign step ${n} of 4: ${name}` }).click();
      if (n < 4) await expect.poll(() => steps.locator(".dz-step-status").nth(n - 1).textContent()).toBe("Confirmed");
    }
    await setup.getByText("Done: your follow account is set up on Solana").waitFor();
    expect(await setup.locator('a[href^="https://solscan.io/tx/"]').count()).toBe(4);
    await setup.getByRole("button", { name: "Go to the account" }).click();
    await page.getByRole("heading", { name: "Watching Breakout" }).waitFor();
  });

  it("a failed setup says honestly what happened to the money", async () => {
    const d = dz();
    const cases: [string, string, RegExp | null][] = [
      ["cancel", "Step 1 of 4: Cancelled in your wallet: nothing was sent", null],
      ["notsent", "Step 1 of 4: Not sent: nothing left your wallet", null],
      ["unknown", "We couldn't confirm it went out", /nothing left your wallet/],
      // Phantom's refusal: an Error whose message lost the wallet's own object; the page shows the words underneath.
      ["simfail", "Step 1 of 4: Not signed: nothing was sent", /\[object Object\]/],
    ];
    for (const [mode, head, never] of cases) {
      await d.open("setup", `&dzfail=${mode}`);
      const setup = page.locator(".dz-setup");
      await setup.getByLabel("Deposit in dollars of USDC").fill("25");
      await setup.getByRole("button", { name: "Review what this sets up" }).click();
      await setup.getByRole("button", { name: "Set it up" }).click();
      await page.getByRole("button", { name: /^Yes, sign/ }).click();
      await setup.getByText(head).waitFor();
      if (never) expect(await setup.textContent()).not.toMatch(never);
      if (mode === "simfail") await setup.getByText("Transaction simulation failed: AccountNotInitialized (sample data) (code -32603)").waitFor();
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

    // Withdraw: only what the vault holds (vaultBalances), Max is exactly that, and more is refused before review.
    await controls.getByRole("button", { name: "Withdraw" }).click();
    expect(await controls.getByRole("radiogroup", { name: "Token to withdraw" }).getByRole("radio").allTextContents()).toEqual(["USDC", "TUNDR", "MOSSY"]);
    await controls.getByText("The vault holds 40.31 USDC (about $40.31).").waitFor();
    await controls.getByPlaceholder("Amount of USDC").fill("40.32");
    await controls.getByText("That's more than the vault holds.").waitFor();
    expect(await controls.getByRole("button", { name: "Review" }).isEnabled()).toBe(false);
    await controls.getByRole("button", { name: "Max" }).click();
    expect(await controls.getByPlaceholder("Amount of USDC").inputValue()).toBe("40.31");
    expect(await controls.getByText("That's more than the vault holds.").count()).toBe(0);
    await controls.getByRole("radio", { name: "MOSSY" }).click();
    await controls.getByText("The vault holds 600.886 MOSSY (about $4.20) for an open copy.", { exact: false }).waitFor();
    await controls.getByRole("button", { name: "Max" }).click();
    expect(await controls.getByPlaceholder("Amount of MOSSY").inputValue()).toBe("600.886002");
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
    const head = (await results.locator(".dz-results-table thead").textContent()) ?? "";
    expect(head).toContain("Breakout: result (paper)");
    expect(head).toContain("Yours: result (on chain)");
    expect(await results.locator(".dz-results-table tbody tr").count()).toBe(6);
    // Totals: Breakout's 4 closed trades lost $40 on $1,000 (−4.0%); the 3 closed copies lost $1.21 on $15 (−8.1%).
    expect(await results.getByLabel("Breakout's total").textContent()).toMatch(/−\$40\.00.*−4\.0% on 4 closed trades of 6/);
    expect(await results.getByLabel("Your total").textContent()).toMatch(/−\$1\.21.*−8\.1% on 3 closed copies · 2 open · 1 missed/);
    // A missed copy says why; a closed copy's numbers link to its transactions.
    await results.locator("tr.dz-missed").getByText("the $15 daily limit was already used", { exact: false }).waitFor();
    const glint = results.locator("tbody tr", { hasText: "GLINT" });
    expect(await glint.textContent()).toMatch(/\+\$41\.00 \(\+16\.4%\)/);
    // realizedUsd is proceeds: $5.71 came back on $5.00, so the result is +$0.71, never +$5.71.
    const result = glint.locator("a", { hasText: "+$0.71 (+14.2%)" });
    expect(await result.getAttribute("href")).toMatch(/^https:\/\/solscan\.io\/tx\//);
    expect(await glint.locator(".dz-back").textContent()).toMatch(/^\$5\.71 back: /);
    expect(await glint.textContent()).not.toContain("+$5.71");
    expect(new Set(await glint.locator('a[href^="https://solscan.io/tx/"]').evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href))).size).toBe(2); // the buy and the sale
    // An open copy partly sold: no result yet, only what came back so far.
    const mossy = results.locator("tbody tr", { hasText: "MOSSY" });
    expect(await mossy.locator("td").nth(4).textContent()).toMatch(/^open\$2\.40 back so far: /);
    // The chart: a line, described for screen readers.
    const chart = results.locator("svg.dz-chart-svg");
    expect(await chart.getAttribute("aria-label")).toMatch(/^The vault's value: \$50\.00 on .*, \$49\.12 on .*; lowest \$48\.79, highest \$50\.71\.$/);
    expect((await chart.locator("path.dz-line").getAttribute("d"))?.split("L").length).toBe(14);
    // Every on-chain link goes to Solscan.
    const hrefs = await page.locator(".danger a[href*='solscan']").evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href));
    expect(hrefs.length).toBeGreaterThan(20);
    expect(hrefs.every((h) => /^https:\/\/solscan\.io\/(tx|account)\/[1-9A-HJ-NP-Za-km-z]{32,88}$/.test(h))).toBe(true);
  });

  it("the journal: newest first, a note is plain words (never an outcome), an unknown says to check Solscan", async () => {
    const d = dz();
    await d.open("paused");
    await page.getByRole("heading", { name: "Paused" }).waitFor();
    await page.getByText("You paused following: no new buys.", { exact: false }).waitFor();
    await d.open("stopped");
    await page.getByRole("heading", { name: "Stopped" }).waitFor();
    await d.open("problem");
    await page.getByRole("heading", { name: "Problem" }).waitFor();
    await page.getByText("Chief couldn't read the account from Solana", { exact: false }).waitFor();
    expect(await page.locator(".dz-log-row").count()).toBe(13); // the running sample's 12 and the lost sale on top
    const first = page.locator(".dz-log-row").first();
    expect(await first.textContent()).toContain("Sell part TUNDR");
    await first.locator(".dz-pill-unknown").getByText("we couldn't confirm it went out, check Solscan").waitFor();
    expect(await first.locator('a[href^="https://solscan.io/tx/"]').count()).toBe(1);
    const note = page.locator(".dz-log-row").nth(1);
    expect(await note.textContent()).toMatch(/Note\s*Today's \$15 of buys is used up/);
    expect(await note.locator(".dz-pill, a").count()).toBe(0); // no outcome pill, no transaction
    expect(await note.textContent()).not.toMatch(/no transaction|landed|Buy TUNDR/);
    expect(await page.locator(".dz-log-row").nth(2).textContent()).toContain("Buy TUNDR");
    expect(await page.locator(".dz-log-row", { hasText: "Sell part MOSSY" }).textContent()).toContain("$2.40 back");
    await page.locator(".dz-log-row", { hasText: "Buy KELPY" }).locator(".dz-pill-skipped").getByText("skipped", { exact: true }).waitFor();
    // The sample switch in the banner moves between states.
    await page.getByRole("group", { name: "Sample state" }).getByRole("button", { name: "Not allowed" }).click();
    await page.getByText(NOT_AVAILABLE).waitFor();
  });

  it("a new wording brings the warning back, but the money controls stay reachable", async () => {
    const d = dz();
    await d.open("reaccept");
    const gate = page.locator(".dz-gate");
    await gate.getByText("The wording below changed since you last accepted it", { exact: false }).waitFor();
    await gate.getByText("Your money controls are below this warning and stay open either way", { exact: false }).waitFor();
    expect(await gate.getByRole("button", { name: "Accept" }).isEnabled()).toBe(false);
    // Following waits: no settings, no results, no journal; the controls, status and vault are there.
    for (const sel of [".dz-settings", ".dz-results", ".dz-journal", ".dz-setup"]) expect(await page.locator(sel).count(), sel).toBe(0);
    await page.getByRole("heading", { name: "Your money controls stay open without accepting" }).waitFor();
    await page.locator(".dz-vault").waitFor();
    await page.locator(".dz-status").getByText("No new copies until you accept the new wording above.").waitFor();
    const controls = page.locator(".dz-controls");
    for (const b of ["Pause following", "Raise the stop flag", "Withdraw", "Revoke Chief's key"]) await controls.getByRole("button", { name: b }).waitFor();
    await controls.getByRole("button", { name: "Raise the stop flag" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Yes, raise it and sign" }).click();
    await controls.getByText("Done: the stop flag is raised").waitFor();
    await controls.getByRole("button", { name: "Withdraw" }).click();
    await controls.getByRole("button", { name: "Max" }).click();
    await controls.getByRole("button", { name: "Review" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Yes, withdraw 40.31 USDC" }).click();
    await controls.getByText("Done: 40.31 USDC withdrawn to your wallet").waitFor();
  });

  it("raised no page errors", () => {
    expect(errors).toEqual([]);
  });
});
