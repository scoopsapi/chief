// The Breakout chapter of the Danger Zone (/danger, /danger/breakout) in Chrome, against the real Worker serving the
// built page. Most of it runs on the follow mock (?mock=1&dz=<sample>); the visibility checks also run live: signed out
// there is no link and Breakout shows only its public record; signed in, every wallet gets the Danger Zone link, but only
// an allowlisted one gets Breakout's tile, chapter and following.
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
import { dangerPage, SAFE_CLAIM } from "./support/danger-page";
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
  const sure = () => page.getByRole("alertdialog", { name: /^Are you sure\?/ });

  it("Breakout only for an allowlisted wallet: its tile and chapter; anyone else gets Breakout's public record, following invite-only, and nothing more", async () => {
    const d = dz();
    // The plain mock pages: no Danger Zone link (the public demo stays as it was).
    await page.goto(`${chief.url.origin}/?mock=1`);
    await page.locator(".landing").waitFor();
    expect(await d.link().count()).toBe(0);
    // Not allowlisted: the link (every signed-in wallet has it) leads to the Danger Zone with the plan's tile only.
    await page.goto(`${chief.url.origin}/?mock=1&dz=denied&plan=setup`);
    await d.link().click();
    await page.waitForURL((u) => u.pathname === "/danger" && u.searchParams.get("dz") === "denied");
    await d.card("Set your plan").waitFor();
    expect(await d.card("Follow Breakout").count()).toBe(0);
    // ...and straight to /danger/breakout: Breakout's public record, following locked; no warning, no forms, no tables.
    await d.open("denied");
    await d.publicOnly();
    expect(await d.chapter("breakout").locator(".dz-ptrade").count()).toBeGreaterThan(0); // its published trades
    // Newest first by the time each row shows (bought, or sold).
    const shown = (await d.chapter("breakout").locator(".dz-ptrade").evaluateAll((els) => els.map((e) => e.getAttribute("data-at") ?? ""))).map((t) => Date.parse(t));
    for (let i = 1; i < shown.length; i++) expect(shown[i - 1]).toBeGreaterThanOrEqual(shown[i]);

    // Allowlisted: Breakout's tile leads to its chapter (the samples travel with it); no rules in it anywhere.
    await page.goto(`${chief.url.origin}/?mock=1&dz=running&plan=running`);
    await d.link().click();
    await d.card("Follow Breakout").click();
    await page.waitForURL((u) => u.pathname === "/danger/breakout" && u.searchParams.get("dz") === "running");
    const b = d.chapter("breakout");
    await expect.poll(() => b.locator(".dz-ch-pill").textContent()).toBe("Following");
    expect(await b.locator(".dz-state").count()).toBe(0); // all well: the pill and one line, no status block
    expect(await b.locator(".dz-rules").count()).toBe(0);
    expect(await b.getByText("Your rules").count()).toBe(0);
    await d.fold("breakout", "All activity");
    expect(await b.locator(".dz-log-rule, .dz-src").count()).toBe(0);
    // One page: the plan's tile is on it too, and leads to the plan's chapter.
    await d.card("Set your plan").click();
    await page.waitForURL((u) => u.pathname === "/danger/plan");
    await expect.poll(() => d.chapter("plan").locator(".dz-ch-pill").textContent()).toBe("Running");
  });

  it("live: signed out there is no link, and Breakout shows only its public record; signed in off the allowlist, the link and the plan's tile, no Breakout account", { timeout: 120_000 }, async () => {
    const d = dz();
    await page.goto(`${chief.url.origin}/danger`);
    await page.getByText("Sign in with your wallet to use the Danger Zone.").waitFor();
    expect(await d.link().count()).toBe(0);
    await d.publicOnly();
    // Plans aren't configured in this Worker (no PLAN_KEY_WRAP): said before any sign-in, with the beta's facts.
    await d.chapter("plan").getByText("New plans aren't open yet.").waitFor();
    expect(await d.chapter("plan").getByText("Sign in with your wallet to set a plan.").count()).toBe(0);
    await d.chapter("plan").locator(".dz-beta").getByText("A beta, built for a hackathon").waitFor();
    await page.goto(`${chief.url.origin}/danger/breakout`);
    await d.publicOnly();

    const key = await newKey();
    await standardWallet(world, key.address);
    await installWallet(page, [key]);
    const asked: { status: number; allowed: unknown }[] = [];
    page.on("response", async (r) => {
      if (new URL(r.url()).pathname !== "/api/follow/state") return;
      asked.push({ status: r.status(), allowed: ((await r.json().catch(() => ({}))) as { allowed?: unknown }).allowed });
    });
    await page.goto(chief.url.href);
    await page.getByRole("button", { name: "Connect Test Wallet" }).click();
    await page.waitForURL((u) => u.searchParams.get("w") === key.address);
    await d.link().waitFor({ timeout: 15_000 }); // every signed-in wallet
    await d.link().click();
    await page.waitForURL((u) => u.pathname === "/danger");
    await d.card("Set your plan").waitFor();
    // Until the plan routes are on this Worker its tile says so; after, it says where the plan stands.
    expect(await d.card("Set your plan").locator(".dz-card-status").textContent()).toMatch(/^(Not available right now|Not set up|Closed during the beta)$/);
    expect(asked).toContainEqual({ status: 200, allowed: false }); // the desk's answer for a wallet off the allowlist
    expect(await d.card("Follow Breakout").count()).toBe(0);
    await d.publicOnly();
    await page.goto(`${chief.url.origin}/danger/breakout`);
    await d.publicOnly();
  });

  it("live: a wallet on the allowlist gets Breakout's tile, and following opens on the warning from the real desk", { timeout: 120_000 }, async () => {
    const key = await newKey();
    // The desk's own test setup (support/follow.ts): a throwaway Chief key and the fake chain; no follow account yet.
    const listed = await startChief(world, { secrets: { FOLLOW_WALLETS: key.address, FOLLOW_CHIEF_KEY: (await newChiefKey()).secret, FOLLOW_FAKE_CHAIN: "1" } });
    try {
      await standardWallet(world, key.address);
      await installWallet(page, [key]);
      await page.goto(listed.url.href);
      await page.getByRole("button", { name: "Connect Test Wallet" }).click();
      await page.waitForURL((u) => u.searchParams.get("w") === key.address);
      const d = dangerPage(page, listed);
      await d.link().waitFor({ timeout: 15_000 });
      await d.link().click();
      await page.waitForURL((u) => u.pathname === "/danger");
      expect(await d.card("Follow Breakout").locator(".dz-card-status").textContent()).toBe("Not set up");
      await d.card("Follow Breakout").click();
      await page.waitForURL((u) => u.pathname === "/danger/breakout");
      await d.startSetup("breakout");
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
    await d.startSetup("breakout");
    const gate = page.locator(".dz-gate");
    await gate.waitFor();
    // Five short lines, as shown (the fold still closed): what a stolen key could do, in the words people read.
    for (const t of ["What it does:", "If the key were stolen:", "What you can lose:", "How to stop:", "Unaudited:"]) await gate.getByText(t).waitFor();
    expect(await gate.locator(".dz-warn").count()).toBe(0); // the full text isn't on the page until opened
    const shown = (await gate.locator(".dz-five").textContent()) ?? "";
    expect(shown).toContain("a thief could still drain this account");
    expect(shown).toContain("spend up to your daily cap every day (at most your per-swap maximum each time) buying a thin token they control");
    expect(shown).toContain("Nothing on chain sets a price.");
    expect(shown).not.toMatch(SAFE_CLAIM);
    // The old line, and its variants, are caught.
    for (const bad of ["What it can't do: take money out.", "It can never withdraw your money.", "Chief cannot move your funds anywhere else.", "Your money is safe."]) expect(bad).toMatch(SAFE_CLAIM);
    // The full warning, word for word, one fold away.
    // The full list's own headings, in order. ("Not financial advice." also ends a line of the short list above it, so
    // a page-wide getByText found that one before the fold opened and both after: strict mode failed under load.)
    await gate.getByText("Read the full warning").click();
    const heads = gate.locator("ol.dz-warn > li > strong");
    await heads.first().waitFor();
    expect(await heads.allTextContents()).toEqual(["Not financial advice.", "You can lose everything you put in.", "Chief trades without asking you each time.", "It follows one AI trader with a short record.", "Parts of this are unaudited.", "One Chief key can make swaps from the account.", "You can stop at any time."]);
    expect(await gate.textContent()).toContain(ACCEPT_PHRASE);
    // Nothing past the warning is on the page yet.
    expect(await page.getByText("Set up your follow account").count()).toBe(0);
    expect(await page.locator(".dz-controls").count()).toBe(0);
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
    await d.startSetup("breakout");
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
    const sureSetup = page.getByRole("alertdialog", { name: /Are you sure\? Set up/ });
    await sureSetup.getByText("You move $50.00 of USDC").waitFor();
    await sureSetup.getByText("one at a time: each is sent and confirmed on Solana before the next is built").waitFor();
    await sureSetup.getByRole("button", { name: "Go back" }).click();
    expect(await sureSetup.count()).toBe(0);
    await summary.getByRole("button", { name: "Set it up" }).click();
    await sureSetup.getByRole("button", { name: "Yes, sign step 1 of 4" }).click();
    await expect.poll(() => steps.locator(".dz-step-status").allTextContents()).toEqual(["Confirmed", "Next", "Waiting", "Waiting"]);
    for (const [n, name] of [[2, "the buy permission"], [3, "the sell permission"], [4, "the account's address table"]] as const) {
      await summary.getByRole("button", { name: `Sign step ${n} of 4: ${name}` }).click();
      if (n < 4) await expect.poll(() => steps.locator(".dz-step-status").nth(n - 1).textContent()).toBe("Confirmed");
    }
    await setup.getByText("Done: your follow account is set up on Solana").waitFor();
    // Sample data: the four made-up signatures are shown, never linked to Solscan, and the receipt says it was simulated.
    expect(await setup.locator('a[href*="solscan.io/tx/"]').count()).toBe(0);
    await setup.getByText("Sample data: signing is simulated and nothing is sent. Made-up signatures:", { exact: false }).waitFor();
    await setup.getByRole("button", { name: "Go to the account" }).click();
    await expect.poll(() => d.chapter("breakout").locator(".dz-ch-pill").textContent()).toBe("Following");
    // The setup's deposit is what was put in.
    expect(await d.chapter("breakout").locator(".dz-value-flow").textContent()).toMatch(/^Put in \$50\.00/);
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
      await d.startSetup("breakout");
      const setup = page.locator(".dz-setup");
      await setup.getByLabel("Deposit in dollars of USDC").fill("25");
      await setup.getByRole("button", { name: "Review what this sets up" }).click();
      await setup.getByRole("button", { name: "Set it up" }).click();
      await page.getByRole("button", { name: /^Yes, sign/ }).click();
      await setup.getByText(head).waitFor();
      if (never) expect(await setup.textContent()).not.toMatch(never);
      if (mode === "simfail") {
        // The plain reason first (wallet.ts plainError), then the wallet's own words, so nothing is hidden.
        const why = (await setup.locator(".notsent-why").textContent()) ?? "";
        expect(why).toMatch(/^.+ Your wallet said: "Transaction simulation failed: AccountNotInitialized \(sample data\) \(code -32603\)"$/);
        expect(why.startsWith("Transaction simulation failed")).toBe(false);
      }
    }
  });

  it("every control has its own 'Are you sure?' step", async () => {
    const d = dz();
    await d.open("running");
    await d.manage("breakout");
    const controls = page.locator(".dz-controls");
    await controls.waitFor();
    // Dollars first, every amount with its dollars.
    expect(await controls.locator(".dz-opt-s", { hasText: "Up to" }).textContent()).toBe("Up to $49.12 now40.31 USDC ($40.31) · 1,873 TUNDR ($4.61) · 600.886 MOSSY ($4.20)");
    expect(await controls.locator(".dz-controls-sum").textContent()).toContain("40.31 USDC ($40.31), 1,873 TUNDR ($4.61), 600.886 MOSSY ($4.20)");

    // Pause: Go back changes nothing; Yes pauses.
    await controls.getByRole("button", { name: "Pause following" }).click();
    await sure().getByText("Chief stops buying.", { exact: false }).waitFor();
    await sure().getByRole("button", { name: "Go back" }).click();
    expect(await sure().count()).toBe(0);
    await expect.poll(() => d.chapter("breakout").locator(".dz-ch-pill").textContent()).toBe("Following");
    await controls.getByRole("button", { name: "Pause following" }).click();
    await sure().getByRole("button", { name: "Yes, pause following" }).click();
    await d.chapter("breakout").getByRole("heading", { name: "Paused" }).waitFor();
    await controls.getByRole("button", { name: "Resume following" }).waitFor();

    // Stop all trading (the stop flag): under Emergency, signed by the owner's wallet.
    await d.emergency();
    await controls.getByRole("button", { name: "Stop all trading" }).click();
    await sure().getByText("Both permissions freeze on chain", { exact: false }).waitFor();
    await sure().getByRole("button", { name: "Yes, stop all trading and sign" }).click();
    await controls.getByText("Done: all trading is stopped (the stop flag is raised)").waitFor();
    expect(await controls.locator(".trade.done a").count()).toBe(0); // a made-up signature: no Solscan link
    await controls.locator(".trade.done").getByText("Sample data: signing is simulated and nothing is sent. Made-up signature:", { exact: false }).waitFor();
    await d.chapter("breakout").getByRole("heading", { name: "Stopped" }).waitFor();
    await controls.getByRole("button", { name: "Resume trading" }).waitFor();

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
    await sure().getByText("Chief can't sell what you withdraw", { exact: false }).waitFor();
    await sure().getByRole("button", { name: "Go back" }).click();
    expect(await sure().count()).toBe(0);
    await controls.getByRole("button", { name: "Withdraw" }).click();
    await controls.getByRole("radio", { name: "USDC" }).click();
    await controls.getByPlaceholder("Amount of USDC").fill("10");
    await controls.getByRole("button", { name: "Review" }).click();
    await sure().getByRole("button", { name: "Yes, withdraw 10 USDC" }).click();
    await controls.getByText("Done: 10 USDC withdrawn to your wallet ($10.00)").waitFor();

    // Remove Chief's key (revoke): the step says plainly what is lost.
    await d.emergency();
    await controls.getByRole("button", { name: "Remove Chief's key" }).click();
    await sure().getByText("loses both permissions for good", { exact: false }).waitFor();
    await sure().getByRole("button", { name: "Go back" }).click();
    expect(await sure().count()).toBe(0);
  });

  it("results: Breakout's paper record next to the account's on-chain results, totals for both, and the account's value", async () => {
    const d = dz();
    await d.open("running");
    // The value first, and the two side by side.
    const b = d.chapter("breakout");
    expect(await b.locator(".dz-value .dz-value-now").textContent()).toBe("$49.12");
    await b.getByLabel("You, for real: −1.8%").waitFor();
    await b.getByLabel("Breakout, on paper: −4.0%").waitFor();
    // The chart: a line, described for screen readers.
    const chart = b.locator(".dz-value svg.dz-chart-svg");
    expect(await chart.getAttribute("aria-label")).toMatch(/^The vault's value: \$50\.00 on .*, \$49\.12 on .*; lowest \$48\.79, highest \$50\.71\.$/);
    expect((await chart.locator("path.dz-line").getAttribute("d"))?.split("L").length).toBe(14);
    // Trade by trade, folded.
    expect(await page.locator(".dz-results").count()).toBe(0);
    await d.fold("breakout", "Trade by trade");
    const results = page.locator(".dz-results");
    await results.waitFor();
    const head = (await results.locator(".dz-results-table thead").textContent()) ?? "";
    expect(head).toContain("Breakout: result (paper)");
    expect(head).toContain("Yours: result (on chain)");
    expect(await results.locator(".dz-results-table tbody tr").count()).toBe(6);
    // Totals: Breakout's 4 closed trades lost $40 on $1,000 (−4.0%); the 3 closed copies lost $1.21 on $15 (−8.1%).
    expect(await results.getByLabel("Breakout's total").textContent()).toMatch(/−\$40\.00.*−4\.0% on 4 closed trades of 6/);
    expect(await results.getByLabel("Your total").textContent()).toMatch(/−\$1\.21.*−8\.1% on 3 closed copies · 2 open · 1 missed/);
    // A missed copy says why; a closed copy's numbers are shown (sample signatures are made up, so they aren't linked).
    await results.locator("tr.dz-missed").getByText("the $15 daily limit was already used", { exact: false }).waitFor();
    const glint = results.locator("tbody tr", { hasText: "GLINT" });
    expect(await glint.textContent()).toMatch(/\+\$41\.00 \(\+16\.4%\)/);
    // realizedUsd is proceeds: $5.71 came back on $5.00, so the result is +$0.71, never +$5.71.
    await glint.getByText("+$0.71 (+14.2%)").waitFor();
    expect(await glint.locator(".dz-back").textContent()).toMatch(/^\$5\.71 back: /);
    expect(await glint.textContent()).not.toContain("+$5.71");
    expect(await glint.locator('a[href*="/tx/"]').count()).toBe(0);
    expect(new Set(await glint.locator('span.mono[title$="(made up: sample data)"]').evaluateAll((ss) => ss.map((x) => x.getAttribute("title")))).size).toBe(2); // the buy and the sale
    // An open copy partly sold: no result yet, only what came back so far.
    const mossy = results.locator("tbody tr", { hasText: "MOSSY" });
    expect(await mossy.locator("td").nth(4).textContent()).toMatch(/^open\$2\.40 back so far: /);
    // Every on-chain link goes to Solscan; under sample data no made-up signature is linked at all.
    await d.fold("breakout", "All activity");
    await d.fold("breakout", "Account details");
    const hrefs = await page.locator(".danger a[href*='solscan']").evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href));
    expect(hrefs.length).toBeGreaterThan(0);
    expect(hrefs.every((h) => /^https:\/\/solscan\.io\/account\/[1-9A-HJ-NP-Za-km-z]{32,88}$/.test(h))).toBe(true);
    expect(await page.locator('.danger span.mono[title$="(made up: sample data)"]').count()).toBeGreaterThan(20);
  });

  it("the journal: newest first, a note is plain words (never an outcome), an unknown says to check Solscan", async () => {
    const d = dz();
    await d.open("paused");
    await d.chapter("breakout").getByRole("heading", { name: "Paused" }).waitFor();
    await page.getByText("You paused following: no new buys.", { exact: false }).waitFor();
    await d.open("stopped");
    await d.chapter("breakout").getByRole("heading", { name: "Stopped" }).waitFor();
    await d.open("problem");
    await d.chapter("breakout").getByRole("heading", { name: "Needs a look" }).waitFor();
    await page.getByText("Chief couldn't read the account from Solana", { exact: false }).waitFor();
    // The latest three, in plain words; the lost sale first.
    expect(await page.locator(".dz-latest-row").first().textContent()).toContain("We couldn't confirm a sale of TUNDR went out");
    await d.fold("breakout", "All activity");
    expect(await page.locator(".dz-log-row").count()).toBe(13); // the running sample's 12 and the lost sale on top
    const first = page.locator(".dz-log-row").first();
    expect(await first.textContent()).toContain("Sell part TUNDR");
    await first.locator(".dz-pill-unknown").getByText("we couldn't confirm it went out, check Solscan").waitFor();
    expect(await first.locator("a").count()).toBe(0); // its made-up signature is shown, not linked
    expect(await first.locator('span.mono[title$="(made up: sample data)"]').count()).toBe(1);
    const note = page.locator(".dz-log-row").nth(1);
    expect(await note.textContent()).toMatch(/Note\s*Today's \$15 of buys is used up/);
    expect(await note.locator(".dz-pill, a").count()).toBe(0); // no outcome pill, no transaction
    expect(await note.textContent()).not.toMatch(/no transaction|landed|Buy TUNDR/);
    expect(await page.locator(".dz-log-row").nth(2).textContent()).toContain("Buy TUNDR");
    expect(await page.locator(".dz-log-row", { hasText: "Sell part MOSSY" }).textContent()).toContain("$2.40 back");
    await page.locator(".dz-log-row", { hasText: "Buy KELPY" }).locator(".dz-pill-skipped").getByText("skipped", { exact: true }).waitFor();
    // The sample switch in the banner moves between states.
    await page.getByRole("group", { name: "Sample state" }).getByRole("button", { name: "Not allowed" }).click();
    await d.publicOnly();
  });

  it("a new wording brings the warning back for new copies, but the money controls stay reachable", async () => {
    const d = dz();
    await d.open("reaccept");
    const b = d.chapter("breakout");
    await b.getByText("No new copies until you read it again and accept. Your money controls stay open under Manage.").waitFor();
    await b.getByRole("button", { name: "Read it again" }).click();
    const gate = page.locator(".dz-gate");
    await gate.getByText("The wording below changed since you last accepted it", { exact: false }).waitFor();
    await gate.getByText("Your money controls stay open either way", { exact: false }).waitFor();
    expect(await gate.getByRole("button", { name: "Accept" }).isEnabled()).toBe(false);
    await d.closeSheet();
    // Only new copies wait: no sizing to change, no setup; the controls, the value and the account's details are there.
    for (const sel of [".dz-setup"]) expect(await page.locator(sel).count(), sel).toBe(0);
    await b.locator(".dz-value").waitFor();
    await d.fold("breakout", "Account details");
    await b.locator(".dz-vault").waitFor();
    await d.manage("breakout");
    expect(await page.locator(".dz-settings").count()).toBe(0);
    const controls = page.locator(".dz-controls");
    for (const name of ["Pause following", "Withdraw"]) await controls.getByRole("button", { name }).waitFor();
    // Adding money waits for the new wording too (it buys more); everything that protects money doesn't.
    await controls.getByRole("button", { name: "Add money" }).click();
    await controls.getByText("Adding money waits until you read the new warning and accept it.", { exact: false }).waitFor();
    await controls.getByRole("button", { name: "Close" }).click();
    await d.emergency();
    for (const name of ["Stop all trading", "Remove Chief's key"]) await controls.getByRole("button", { name }).waitFor();
    await controls.getByRole("button", { name: "Stop all trading" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Yes, stop all trading and sign" }).click();
    await controls.getByText("Done: all trading is stopped (the stop flag is raised)").waitFor();
    await controls.getByRole("button", { name: "Withdraw" }).click();
    await controls.getByRole("button", { name: "Max" }).click();
    await controls.getByRole("button", { name: "Review" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Yes, withdraw 40.31 USDC" }).click();
    await controls.getByText("Done: 40.31 USDC withdrawn to your wallet").waitFor();
  });

  it("Add money: choose an amount, review it, approve in the wallet, and it counts as put in, never as a gain", async () => {
    const d = dz();
    await d.open("running");
    const b = d.chapter("breakout");
    expect(await b.locator(".dz-value-flow").textContent()).toMatch(/^Put in \$50\.00/);
    const gainBefore = (await b.locator(".dz-value-change").textContent())!.split(" (")[0]; // the dollars
    await d.manage("breakout", true); // the chapter's Add money opens the sheet at it
    const controls = page.locator(".dz-controls");
    const amount = controls.getByLabel("Amount in dollars of USDC");
    await amount.fill("0.5");
    await controls.getByText("Add at least $1.").waitFor();
    expect(await controls.getByRole("button", { name: "Review" }).isEnabled()).toBe(false);
    await controls.getByRole("button", { name: "$25.00" }).click(); // a quick amount
    expect(await amount.inputValue()).toBe("25");
    await controls.getByRole("button", { name: "Review" }).click();
    await sure().getByText("$25.00 of USDC", { exact: false }).waitFor();
    await sure().getByText("You can lose it. Your wallet signs one transaction.", { exact: false }).waitFor();
    await sure().getByRole("button", { name: "Go back" }).click();
    await controls.getByRole("button", { name: "Add money" }).click();
    await controls.getByLabel("Amount in dollars of USDC").fill("25");
    await controls.getByRole("button", { name: "Review" }).click();
    await sure().getByRole("button", { name: "Yes, add $25.00 and sign" }).click();
    await controls.getByText("Done: $25.00 of USDC added to the account").waitFor();
    expect(await controls.locator(".trade.done a").count()).toBe(0); // a made-up signature: no Solscan link
    await controls.locator(".trade.done").getByText("Sample data: signing is simulated and nothing is sent. Made-up signature:", { exact: false }).waitFor();
    await d.closeSheet();
    // Put in grows; the gain doesn't move; the chart marks it; the activity says so in plain words.
    await expect.poll(() => b.locator(".dz-value-flow").textContent()).toMatch(/^Put in \$75\.00/);
    expect((await b.locator(".dz-value-change").textContent())!.split(" (")[0]).toBe(gainBefore);
    expect(await b.locator(".dz-value svg.dz-chart-svg").getAttribute("aria-label")).toMatch(/Marked: you added \$25\.00 on /);
    await b.locator(".dz-latest-row", { hasText: "You added $25.00" }).waitFor();

    // A failure in the wallet: nothing was sent, and nothing counted.
    await d.open("running", "&dzfail=cancel");
    await d.manage("breakout", true);
    await controls.getByLabel("Amount in dollars of USDC").fill("10");
    await controls.getByRole("button", { name: "Review" }).click();
    await sure().getByRole("button", { name: "Yes, add $10.00 and sign" }).click();
    await controls.getByText("Cancelled in your wallet: nothing was sent").waitFor();
    await d.closeSheet();
    expect(await b.locator(".dz-value-flow").textContent()).toMatch(/^Put in \$50\.00/);
    // After a revoke, money can't be added: said plainly.
    await d.open("revoked");
    expect(await b.getByRole("button", { name: "Add money to Breakout" }).isDisabled()).toBe(true);
    await d.manage("breakout");
    await controls.getByText("The key was removed, so nothing can trade from this account again: money can't be added.", { exact: false }).waitFor();
  });

  it("every state reads plainly: key removed, the Solana allowance used up, the stop flag missing", async () => {
    const d = dz();
    await d.open("revoked");
    await d.chapter("breakout").getByRole("heading", { name: "Key removed" }).waitFor();
    await d.open("helius-out");
    await expect.poll(() => d.chapter("breakout").locator(".dz-ch-pill").textContent()).toBe("Following");
    await d.open("paused");
    await d.chapter("breakout").locator(".dz-state").getByRole("heading", { name: "Paused" }).waitFor(); // news: a status block
    await d.open("helius-out");
    await d.chapter("breakout").getByText("The desks' daily Solana allowance is used up", { exact: false }).waitFor();
    await d.open("flag-missing");
    await d.chapter("breakout").getByRole("heading", { name: "Halted" }).waitFor();
    await page.locator(".dz-flagmissing").getByRole("heading", { name: "The stop flag is missing" }).waitFor();
  });

  it("raised no page errors", () => {
    expect(errors).toEqual([]);
  });
});
