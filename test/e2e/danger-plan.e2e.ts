// "Set your plan" and the Danger Zone home, in Chrome, on the mocks (?mock=1&dz=<Breakout sample>&plan=<plan sample>):
// the home's cards per kind of wallet, the plan's own warning, "closed during the beta", setup with the tokens it may
// buy (each named by the server's check) and the gas for its own trading key, one step at a time; the running plan with
// its holdings, rules (buys only into its tokens), journal and controls (pause, stop flag, withdraw, revoke, gas,
// tokens); a low-gas problem; and a new wording that keeps the money controls open.
// Same Chrome setup as the other browser files (support/chrome.ts; skipped without Chrome).
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ACCEPT_PHRASE, PLAN_ACCEPT_PHRASE, PLAN_MAX_BUY_MINTS, SETUP_STEPS } from "../../src/core/follow/contract";
import { PLAN_TOKENS } from "../../src/web/mock/plan";
import { openChrome } from "./support/chrome";
import { startChief, type Chief } from "./support/harness";
import { World } from "./support/world";
import { dangerPage } from "./support/danger-page";

const chrome = await openChrome("danger-plan.e2e.ts");

const R1 = "When any token in the plan is down 20% or more from what the account paid, sell all of it.";
const R3 = "Every Monday at 14:00 UTC, buy $3 of ORBIT with the account's USDC.";
const R4 = "When LUMEN trades at or under $0.42, buy $5 of it.";
const R5 = "When any token in the plan is up 40% or more from what the account paid, sell 50% of it.";

describe.skipIf(!chrome.available)("the Danger Zone home and Set your plan", () => {
  let chief: Chief;
  let context: BrowserContext;
  let page: Page;
  const errors: string[] = [];

  beforeAll(async () => {
    chief = await startChief(new World());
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

  const d = () => dangerPage(page, chief);
  const rules = () => page.locator(".dz-rules");
  const row = (text: string) => rules().getByRole("listitem", { name: `Rule: ${text}` });
  const sure = () => page.getByRole("alertdialog", { name: /^Are you sure\?/ });
  /** Opens "Change tokens", pastes the list, checks it and reviews: the "Are you sure?" is showing. */
  async function changeTokens(list: string[]) {
    const tokens = page.locator(".dz-planTokens");
    await tokens.getByRole("button", { name: "Change tokens" }).click();
    await tokens.getByLabel("Token addresses").fill(list.join("\n"));
    await tokens.getByRole("button", { name: list.length === 1 ? "Check this token" : `Check these ${list.length} tokens` }).click();
    await tokens.getByRole("button", { name: "Review" }).click();
  }
  const status = (title: "Follow Breakout" | "Set your plan") => d().card(title).locator(".dz-card-status").textContent();

  it("the home: two separate cards for an allowlisted wallet, the plan's alone for any other, each with its status and value", async () => {
    await d().openHome("running", "running");
    expect(await page.locator("a.dz-card .dz-card-title").allTextContents()).toEqual(["Follow Breakout", "Set your plan"]);
    expect(await status("Follow Breakout")).toBe("Running");
    expect(await d().card("Follow Breakout").locator(".dz-card-value").textContent()).toBe("$49.12");
    expect(await status("Set your plan")).toBe("Running");
    expect(await d().card("Set your plan").locator(".dz-card-value").textContent()).toBe("$78.41");
    await d().card("Follow Breakout").getByText("Allowlisted wallets only.", { exact: false }).waitFor();

    await d().openHome("denied", "setup");
    expect(await page.locator("a.dz-card .dz-card-title").allTextContents()).toEqual(["Set your plan"]);
    expect(await status("Set your plan")).toBe("Not set up");
    expect(await d().card("Set your plan").locator(".dz-card-value").count()).toBe(0);

    await d().openHome("paused", "stopped");
    expect(await status("Follow Breakout")).toBe("Paused");
    expect(await status("Set your plan")).toBe("Stopped");
    await d().openHome("denied", "closed");
    expect(await status("Set your plan")).toBe("Closed during the beta");
    await d().openHome("denied", "closed-running");
    expect(await status("Set your plan")).toBe("Running");
    await d().card("Set your plan").getByText("New plans are closed during the beta; yours keeps working.").waitFor();

    await d().card("Set your plan").click();
    await page.waitForURL((u) => u.pathname === "/danger/plan" && u.searchParams.get("plan") === "closed-running");
    await page.getByText("New plans are closed during the beta; yours keeps working.").waitFor();
  });

  it("closed during the beta with no plan: one line and nothing else", async () => {
    await d().openPlan("closed");
    await page.getByText("Plans are closed during the beta.").waitFor();
    await d().nothingElse();
  });

  it("the plan's own warning blocks everything until its own sentence is typed exactly (not Breakout's)", async () => {
    await d().openPlan("gate");
    const gate = page.locator(".dz-gate");
    for (const t of ["Not financial advice.", "You can lose everything you put in.", "Chief carries out your rules without asking each time.", "This is a beta.", "Parts of this are unaudited.", "The plan has its own trading key.", "You can stop at any time."])
      await gate.getByText(t).waitFor();
    const text = (await gate.textContent()) ?? "";
    expect(text).toContain("at most $100");
    expect(text).toContain("about 0.02 SOL");
    expect(text).toContain("the tokens it may buy");
    expect(text).toContain("at your own risk");
    expect(text).not.toContain("Breakout");
    expect(text).toContain(PLAN_ACCEPT_PHRASE);
    expect(await page.locator(".dz-setup, .dz-rules, .dz-controls, table").count()).toBe(0);

    const accept = gate.getByRole("button", { name: "Accept" });
    await gate.getByRole("checkbox").check();
    await gate.getByLabel("Type the sentence exactly").fill(ACCEPT_PHRASE); // Breakout's sentence is not the plan's
    await gate.getByText("Not exact yet").waitFor();
    expect(await accept.isEnabled()).toBe(false);
    await gate.getByLabel("Type the sentence exactly").fill(PLAN_ACCEPT_PHRASE);
    await accept.click();
    await page.getByRole("heading", { name: "Set up your plan" }).waitFor();
  });

  it("setup: the $100 beta cap, the tokens it may buy (named, or refused by the checks), the gas, then each step signed in turn", async () => {
    await d().openPlan("setup");
    const setup = page.locator(".dz-setup");
    const deposit = setup.getByLabel("Deposit in dollars of USDC");
    expect(await deposit.inputValue()).toBe("20"); // PLAN_DEFAULTS
    expect(await setup.getByLabel("Daily cap in dollars").inputValue()).toBe("10");
    expect(await setup.getByLabel("Most per swap in dollars").inputValue()).toBe("5");
    const review = setup.getByRole("button", { name: "Review what this sets up" });
    expect(await review.isEnabled()).toBe(false); // no tokens yet
    await deposit.fill("101");
    await setup.getByText("During the beta a plan takes at most $100.").waitFor();
    await deposit.fill("50");

    const tokens = setup.getByLabel("Token addresses");
    await tokens.fill("not-a-token");
    await setup.getByText(`"not-a-token" isn't a token address`, { exact: false }).waitFor();
    await tokens.fill("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
    await setup.getByText("USDC is what the plan holds", { exact: false }).waitFor();
    await tokens.fill(Array.from({ length: PLAN_MAX_BUY_MINTS + 1 }, (_, i) => PLAN_TOKENS.ORBIT.slice(0, -1) + "123456789"[i]).join("\n"));
    await setup.getByText(`At most ${PLAN_MAX_BUY_MINTS} tokens during the beta.`).waitFor();

    await tokens.fill([PLAN_TOKENS.ORBIT, PLAN_TOKENS.LUMEN, PLAN_TOKENS.NAMELESS, PLAN_TOKENS.FAILS].join("\n"));
    expect(await review.isEnabled()).toBe(false); // not checked yet
    await setup.getByRole("button", { name: "Check these 4 tokens" }).click();
    const list = setup.locator(".dz-tokenlist");
    await list.getByRole("listitem", { name: "Token ORBIT" }).getByText("Orbit Protocol").waitFor();
    await list.getByRole("listitem", { name: "Token LUMEN" }).getByText("Lumen Network").waitFor();
    expect(await list.getByRole("listitem", { name: `Token ${PLAN_TOKENS.NAMELESS}` }).textContent()).toMatch(/^No name found.*Check this address yourself before you go on\.$/);
    await list.getByRole("listitem", { name: "Token RUGGD" }).getByText("Fails the token checks", { exact: false }).waitFor();
    await setup.getByText("Remove the token that fails the checks to go on.").waitFor();
    expect(await review.isEnabled()).toBe(false);
    await tokens.fill([PLAN_TOKENS.ORBIT, PLAN_TOKENS.LUMEN, PLAN_TOKENS.NAMELESS].join("\n"));
    await setup.getByRole("button", { name: "Check these 3 tokens" }).click();
    await list.getByRole("listitem", { name: "Token ORBIT" }).waitFor();
    // The gas, explained before anything is built.
    await setup.locator(".dz-gas").getByText("about 0.02 SOL from your wallet to the plan's own trading key", { exact: false }).waitFor();

    await review.click();
    const summary = setup.getByLabel("What this sets up");
    await summary.waitFor();
    const said = (await summary.textContent()) ?? "";
    expect(said).toContain("$50.00 of USDC moves from your wallet into the plan's vault");
    expect(said).toContain("about 0.02 SOL goes from your wallet to the plan's trading key");
    expect(said).toMatch(/swap the vault's USDC into ORBIT \(.+\), LUMEN \(.+\), a token \(.+\) and nothing else/);
    expect(said).toContain("It never touches a Breakout account.");
    await summary.getByRole("button", { name: "Set it up" }).click();
    await sure().getByText("about 0.02 SOL of gas", { exact: false }).waitFor();
    await sure().getByText("buying only the tokens you listed", { exact: false }).waitFor();
    await sure().getByRole("button", { name: `Yes, sign step 1 of ${SETUP_STEPS}` }).click();
    for (let n = 2; n <= SETUP_STEPS; n++) await setup.getByRole("button", { name: new RegExp(`^Sign step ${n} of ${SETUP_STEPS}`) }).click();
    await setup.getByText("Done: your plan is set up on Solana").waitFor();
    await setup.getByRole("button", { name: "Go to your plan" }).click();
    await page.getByRole("heading", { name: "Running" }).waitFor();
    expect(await page.locator(".dz-status").textContent()).toMatch(/Value\$50\.00.*Gas left0\.0200 SOL/);
    await rules().getByText("No rules yet.").waitFor();
    expect(await page.locator(".dz-planTokens .dz-tokenlist li").count()).toBe(3);
  });

  it("running: holdings and value, the rules (buys only into the plan's tokens), and the journal naming each rule", async () => {
    await d().openPlan("running");
    expect(await page.locator(".dz-holdings h2").textContent()).toBe("What the plan holds: $78.41");
    expect(await page.locator(".dz-holdings tbody tr td:first-child strong").allTextContents()).toEqual(["USDC", "ORBIT", "LUMEN", "FERN"]);
    expect(await page.locator(".dz-holdings tbody tr", { hasText: "ORBIT" }).textContent()).toContain("$6.02$6.00");
    expect(await page.locator(".dz-status").textContent()).toMatch(/Rules4 active of 6/);
    // The rules: the plain line, the list.
    await rules().getByText("Rules act only on what this plan's account holds", { exact: false }).waitFor();
    expect(await rules().textContent()).not.toContain("Breakout");
    expect(await rules().getByRole("listitem").count()).toBe(6);
    expect(await row(R3).locator(".dz-rule-meta").textContent()).toMatch(/^active repeats Fired 2 times, last \d+ (d|h) ago/);
    expect(await row(R4).locator(".dz-rule-meta").textContent()).toMatch(/^paused repeats Fired 1 time/);
    // A buy rule can name only the plan's tokens: no other token, no pasted address.
    await rules().getByRole("button", { name: "Add a rule" }).click();
    const form = rules().getByLabel("Rule form");
    await form.getByRole("radio", { name: "Dip buy" }).click();
    expect(await form.getByLabel("Token", { exact: true }).locator("option").allTextContents()).toEqual(["ORBIT", "LUMEN", "FERN"]);
    await form.getByText("Only the tokens listed for this plan", { exact: false }).waitFor();
    await form.getByLabel("Price at or under ($)").fill("0.4");
    await form.getByLabel("Buy ($ of USDC)").fill("10");
    await form.getByRole("button", { name: "Check this rule" }).click();
    await rules().locator(".dz-refused").getByText("A rule's buy can't be more than your $5 limit per trade", { exact: false }).waitFor();
    await form.getByLabel("Buy ($ of USDC)").fill("4");
    await form.getByRole("button", { name: "Check this rule" }).click();
    const reading = rules().getByLabel("Chief's reading");
    await reading.locator(".dz-understood").getByText("When ORBIT trades at or under $0.4, buy $4 of it.").waitFor();
    expect(await reading.locator(".dz-exact").textContent()).toContain("only a token listed for the plan");
    await reading.getByRole("button", { name: "Turn this rule on" }).click();
    await sure().getByText("within the plan's limits", { exact: false }).waitFor();
    await sure().getByRole("button", { name: "Yes, turn it on" }).click();
    await expect.poll(() => rules().getByRole("listitem").count()).toBe(7);
    // Every kind of sell rule reads too; "every token" means the plan's.
    await rules().getByRole("button", { name: "Add a rule" }).click();
    await form.getByRole("radio", { name: "Stop-loss from cost" }).click();
    await form.getByLabel("Down at least (%) from cost").fill("30");
    await form.getByRole("button", { name: "Check this rule" }).click();
    await reading.waitFor();
    expect(await reading.locator(".dz-exact").textContent()).toContain("WatchesEvery token the plan's account holds");
    // In your own words.
    await rules().getByRole("tab", { name: "In your own words" }).click();
    await rules().getByLabel("The rule in your own words").fill("sell half of anything that's up 40% from what I paid");
    await rules().getByRole("button", { name: "Read it" }).click();
    await reading.locator(".dz-understood").getByText(R5).waitFor();

    // The journal: each entry names its rule; a deleted rule says so.
    const log = page.locator(".dz-journal .dz-log-row");
    expect(await log.filter({ hasText: "Sell all PEBL" }).locator(".dz-log-rule").textContent()).toBe(`Rule: ${R1}`);
    expect(await log.filter({ hasText: "Buy ORBIT" }).first().locator(".dz-log-rule").textContent()).toBe(`Rule: ${R3}`);
    expect(await log.filter({ hasText: "Buy PEBL" }).locator(".dz-log-rule").textContent()).toBe("Rule: a rule you've since deleted");
    expect(await page.locator(".dz-journal .dz-src").count()).toBe(0);
  });

  it("the mock's rule samples: one waiting to be confirmed, one refused", async () => {
    await d().openPlan("rule-preview");
    await rules().getByLabel("Chief's reading").locator(".dz-understood").getByText("When LUMEN is up 30% or more from what the account paid, sell 33% of it.").waitFor();
    await d().openPlan("rule-refused");
    await rules().locator(".dz-refused").getByText("Chief can't take that rule").waitFor();
  });

  it("the controls: pause, stop flag, withdraw, revoke, gas and tokens, each with its own 'Are you sure?'", async () => {
    await d().openPlan("running");
    const controls = page.locator(".dz-controls");
    for (const b of ["Pause the plan", "Raise the stop flag", "Withdraw", "Revoke the trading key"]) await controls.getByRole("button", { name: b }).waitFor();
    await controls.getByRole("button", { name: "Pause the plan" }).click();
    await sure().getByText("No rule buys anything while the plan is paused. Rules that sell still run", { exact: false }).waitFor();
    await sure().getByRole("button", { name: "Yes, pause the plan" }).click();
    await page.getByRole("heading", { name: "Paused" }).waitFor();
    await controls.getByRole("button", { name: "Revoke the trading key" }).click();
    await sure().getByText("your rules stop", { exact: false }).waitFor();
    await sure().getByRole("button", { name: "Go back" }).click();
    await controls.getByRole("button", { name: "Withdraw" }).click();
    expect(await controls.getByRole("radiogroup", { name: "Token to withdraw" }).getByRole("radio").allTextContents()).toEqual(["USDC", "ORBIT", "LUMEN", "FERN"]);
    await controls.getByRole("button", { name: "Cancel" }).click();

    // Gas: top up the plan's own trading key.
    const gas = page.locator(".dz-gaspanel");
    expect(await gas.locator("h2").textContent()).toBe("The trading key's SOL: 0.0142");
    await gas.getByRole("button", { name: "Top up gas" }).click();
    await sure().getByText("Your wallet sends 0.02 SOL to the plan's trading key", { exact: false }).waitFor();
    await sure().getByRole("button", { name: "Yes, send 0.02 SOL and sign" }).click();
    await gas.getByText("Done: 0.02 SOL sent to the plan's trading key").waitFor();
    await expect.poll(() => gas.locator("h2").textContent()).toBe("The trading key's SOL: 0.0342");

    // Tokens: a new list, checked, confirmed, in two steps (remove the old list, then the new list); then a buy rule
    // for a token no longer listed is refused.
    const tokens = page.locator(".dz-planTokens");
    await changeTokens([PLAN_TOKENS.ORBIT, PLAN_TOKENS.LUMEN]);
    await sure().getByText("first the old list is removed, then the new list is put in place. Between them the plan can't buy, but it can still sell.", { exact: false }).waitFor();
    await sure().getByRole("button", { name: "Yes, change them and sign" }).click();
    await tokens.getByText("Done: the plan may now buy only ORBIT, LUMEN.").waitFor();
    expect(await tokens.getByLabel("Token change steps").locator("li").allTextContents()).toEqual(["1 of 2: remove the old list Confirmed", "2 of 2: the new list Confirmed"]);
    await expect.poll(() => tokens.locator(".dz-tokenlist li").count()).toBe(2);
    await rules().getByRole("button", { name: "Add a rule" }).click();
    await rules().getByRole("tab", { name: "In your own words" }).click();
    await rules().getByLabel("The rule in your own words").fill("buy $3 of FERN every monday");
    await rules().getByRole("button", { name: "Read it" }).click();
    await rules().locator(".dz-refused").getByText("This plan may only buy the tokens you listed for it (ORBIT, LUMEN)", { exact: false }).waitFor();

    // A rule's own controls.
    await row(R1).getByRole("button", { name: "Pause" }).click();
    await sure().getByRole("button", { name: "Yes, pause it" }).click();
    await expect.poll(() => row(R1).locator(".dz-rule-meta").textContent()).toMatch(/^paused/);
    await row(R5).getByRole("button", { name: "Delete" }).click();
    await sure().getByRole("button", { name: "Yes, delete it" }).click();
    await expect.poll(() => row(R5).count()).toBe(0);
  });

  it("changing tokens: between the two steps the plan can't buy but can sell, and the page says so until the new list lands", async () => {
    await d().openPlan("running", "&tokfail=2");
    const tokens = page.locator(".dz-planTokens");
    await changeTokens([PLAN_TOKENS.ORBIT]);
    await sure().getByRole("button", { name: "Yes, change them and sign" }).click();
    const between = tokens.locator(".dz-between");
    await between.getByText("The old list is removed; the new one isn't in place yet").waitFor();
    await between.getByText("Until it is, the plan can't buy anything, but it can still sell.", { exact: false }).waitFor();
    expect(await tokens.getByLabel("Token change steps").locator("li").allTextContents()).toEqual(["1 of 2: remove the old list Confirmed", "2 of 2: the new list Not in place yet"]);
    await tokens.getByText("None right now: the plan can't buy until a new list is in place. It can still sell.").waitFor();
    expect(await tokens.getByRole("button", { name: "Change tokens" }).count()).toBe(0);
    await between.getByRole("button", { name: "Sign 2 of 2: the new list" }).click();
    await tokens.getByText("Done: the plan may now buy only ORBIT.").waitFor();
    await expect.poll(() => tokens.locator(".dz-tokenlist li").allTextContents()).toEqual([expect.stringMatching(/^ORBIT /)]);
    expect(await tokens.getByText("None right now", { exact: false }).count()).toBe(0);
    expect(await tokens.getByLabel("Token change steps").locator("li").allTextContents()).toEqual(["1 of 2: remove the old list Confirmed", "2 of 2: the new list Confirmed"]);
    expect(await tokens.locator(".dz-between").count()).toBe(0);

    // The first step sent but not confirmed: never shown as done, and step 2 isn't started.
    await d().openPlan("running", "&tokfail=pending");
    await changeTokens([PLAN_TOKENS.LUMEN]);
    await sure().getByRole("button", { name: "Yes, change them and sign" }).click();
    await tokens.getByText("Sent: waiting for Solana to confirm").waitFor();
    expect(await tokens.getByLabel("Token change steps").locator("li").allTextContents()).toEqual(["1 of 2: remove the old list Sent, not confirmed yet", "2 of 2: the new list Waiting"]);
    expect(await tokens.getByText(/^Done:/).count()).toBe(0);
  });

  it("an owner action that lands and fails on chain, or isn't confirmed yet, is never shown as done", async () => {
    await d().openPlan("running", "&planfail=onchain");
    const gas = page.locator(".dz-gaspanel");
    await gas.getByRole("button", { name: "Top up gas" }).click();
    await sure().getByRole("button", { name: "Yes, send 0.02 SOL and sign" }).click();
    await gas.getByText("It reached Solana but failed: nothing changed").waitFor();
    expect(await gas.getByText(/^Done:/).count()).toBe(0);
    expect(await gas.locator("h2").textContent()).toBe("The trading key's SOL: 0.0142");
    await d().openPlan("running", "&planfail=pending");
    await page.locator(".dz-controls").getByRole("button", { name: "Raise the stop flag" }).click();
    await sure().getByRole("button", { name: "Yes, raise it and sign" }).click();
    await page.locator(".dz-controls").getByText("Sent: waiting for Solana to confirm").waitFor();
    expect(await page.locator(".dz-controls").getByText(/^Done:/).count()).toBe(0);
  });

  it("the limits panel: the plan's own sizing, saved and clamped by the server, and rule buys follow it", async () => {
    await d().openPlan("running");
    const limits = page.locator(".dz-planLimits");
    expect(await limits.getByLabel("Most per buy ($)").inputValue()).toBe("5");
    expect(await limits.getByLabel("Most bought in any 24 hours ($)").inputValue()).toBe("10");
    expect(await limits.getByLabel("Most held across the plan's tokens ($)").inputValue()).toBe("50");
    await limits.getByText("($10.00 a day, $5.00 per swap)", { exact: false }).waitFor();
    await limits.getByLabel("Most per buy ($)").fill("9");
    await limits.getByRole("button", { name: "Save limits" }).click();
    await limits.getByText("Saved, but the server adjusted the most per buy to stay inside the plan's limits.").waitFor();
    expect(await limits.getByLabel("Most per buy ($)").inputValue()).toBe("5");
    await limits.getByLabel("Most per buy ($)").fill("3");
    await limits.getByLabel("Most bought in any 24 hours ($)").fill("");
    await limits.getByText("Each limit must be a number of dollars above 0.").waitFor();
    expect(await limits.getByRole("button", { name: "Save limits" }).isEnabled()).toBe(false);
    await limits.getByLabel("Most bought in any 24 hours ($)").fill("8");
    await limits.getByRole("button", { name: "Save limits" }).click();
    await limits.getByText("Saved.").waitFor();
    // A rule's buy now follows the new $3 limit.
    await rules().getByRole("button", { name: "Add a rule" }).click();
    const form = rules().getByLabel("Rule form");
    await form.getByRole("radio", { name: "Weekly buy" }).click();
    await form.getByLabel("Buy ($ of USDC)").fill("4");
    await form.getByRole("button", { name: "Check this rule" }).click();
    await rules().locator(".dz-refused").getByText("A rule's buy can't be more than your $3 limit per trade", { exact: false }).waitFor();
  });

  it("low on gas: the problem says so, and a top-up clears it", async () => {
    await d().openPlan("problem");
    await page.getByRole("heading", { name: "Problem" }).waitFor();
    await page.getByText("out of SOL for fees", { exact: false }).waitFor();
    const gas = page.locator(".dz-gaspanel");
    await gas.getByText("It's running low: top it up so your rules can keep trading.").waitFor();
    await page.locator(".dz-log-row.dz-log-note").getByText("too little for the next swap's fees", { exact: false }).waitFor();
    await gas.getByRole("button", { name: "Top up gas" }).click();
    await sure().getByRole("button", { name: "Yes, send 0.02 SOL and sign" }).click();
    await page.getByRole("heading", { name: "Running" }).waitFor();
  });

  it("a new wording: setup and adding rules wait; pause, stop flag, withdraw, revoke, gas, and pausing or deleting a rule don't", async () => {
    await d().openPlan("reaccept");
    const gate = page.locator(".dz-gate");
    await gate.getByText("setting up, adding rules and resuming them wait until you accept", { exact: false }).waitFor();
    await page.locator(".dz-status").getByText("No rule buys anything until you accept the new wording above.").waitFor();
    for (const b of ["Pause the plan", "Raise the stop flag", "Withdraw", "Revoke the trading key"]) await page.locator(".dz-controls").getByRole("button", { name: b }).waitFor();
    await page.locator(".dz-gaspanel").getByRole("button", { name: "Top up gas" }).waitFor();
    await rules().getByText("Adding or resuming a rule waits until you accept the warning above.", { exact: false }).waitFor();
    expect(await rules().getByRole("button", { name: "Add a rule" }).count()).toBe(0);
    expect(await row(R4).getByRole("button", { name: "Resume" }).isDisabled()).toBe(true);
    await row(R3).getByRole("button", { name: "Pause" }).click();
    await sure().getByRole("button", { name: "Yes, pause it" }).click();
    await expect.poll(() => row(R3).locator(".dz-rule-meta").textContent()).toMatch(/^paused/);
    expect(await page.locator(".dz-holdings, .dz-journal, .dz-planTokens").count()).toBe(0);
  });

  it("raised no page errors", () => {
    expect(errors).toEqual([]);
  });
});
