// "Set your plan" and the top of the Danger Zone, in Chrome, on the mocks (?mock=1&dz=<Breakout sample>&plan=<plan
// sample>): the tiles per kind of wallet and the combined total, the plan's own warning, "closed during the beta" and
// "full", setup with the tokens it may buy (each named by the server's check) and the gas for its own trading key, one
// step at a time; the running plan with its holdings, rules (buys only into its tokens; the rule sheet's market panel),
// journal and controls (Add money within the beta limit, pause, stop all trading, withdraw, remove the key, fees,
// tokens); low fees; and a new wording that keeps the money controls open.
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
  const ruleSheet = () => d().sheet("rule");
  const row = (text: string) => rules().getByRole("listitem", { name: `Rule: ${text}` });
  const sure = () => page.getByRole("alertdialog", { name: /^Are you sure\?/ });
  const plan = () => d().chapter("plan");
  /** Opens "Change tokens", pastes the list, checks it and reviews: the "Are you sure?" is showing. */
  async function changeTokens(list: string[]) {
    const tokens = page.locator(".dz-planTokens");
    await tokens.getByRole("button", { name: "Change tokens" }).click();
    await tokens.getByLabel("Token addresses").fill(list.join("\n"));
    await tokens.getByRole("button", { name: list.length === 1 ? "Check this token" : `Check these ${list.length} tokens` }).click();
    await tokens.getByRole("button", { name: "Review" }).click();
  }
  const status = (title: "Follow Breakout" | "Set your plan") => d().card(title).locator(".dz-card-status").textContent();
  const fees = () => page.locator(".dz-gaspanel h3");

  it("the top: a tile per account for an allowlisted wallet, the plan's alone for any other, each with its status, value and change", async () => {
    await d().openHome("running", "running");
    expect(await page.locator("a.dz-card .dz-card-title").allTextContents()).toEqual(["Follow Breakout", "Set your plan"]);
    expect(await status("Follow Breakout")).toBe("Running");
    expect(await d().card("Follow Breakout").locator(".dz-card-value").textContent()).toBe("$49.12");
    expect(await d().card("Follow Breakout").locator(".dz-card-change").textContent()).toBe("−$0.88 (−1.8%) since you started");
    expect(await status("Set your plan")).toBe("Running");
    expect(await d().card("Set your plan").locator(".dz-card-value").textContent()).toBe("$78.41");
    // The combined total: what Chief trades for you, and what it made (money put in never counts).
    expect(await page.locator(".dz-total-now").textContent()).toBe("$127.53");
    await d().openHome("setup", "running");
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
    await d().openHome("denied", "full");
    expect(await status("Set your plan")).toBe("Full for now");
    await d().openHome("denied", "closed-running");
    expect(await status("Set your plan")).toBe("Running");
    await d().card("Set your plan").getByText("New plans are closed during the beta; yours keeps working.").waitFor();

    await d().card("Set your plan").click();
    await page.waitForURL((u) => u.pathname === "/danger/plan" && u.searchParams.get("plan") === "closed-running");
    await plan().getByText("New plans are closed during the beta; yours keeps working.").waitFor();
  });

  it("closed during the beta with no plan, or plans full: one line in the plan's chapter, the beta's facts, and nothing to act on", async () => {
    for (const [s, line] of [
      ["closed", "Plans are closed during the beta."],
      ["full", "Plans are full for now, check back soon."],
    ] as const) {
      await d().openPlan(s);
      await plan().getByText(line).waitFor();
      // The sample's facts (?mock=1): the default cap, its seats.
      expect(await plan().locator(".dz-beta li").first().innerText()).toBe(s === "full" ? "Open to at most 25 plan accounts, all taken." : "Open to at most 25 plan accounts, 9 taken so far.");
      expect(await plan().getByRole("button").count()).toBe(0);
      expect(await plan().locator("input, textarea, select, .dz-gate, .dz-setup, .dz-rules, .dz-controls, table, svg").count()).toBe(0);
    }
  });

  it("the plan's own warning blocks everything until its own sentence is typed exactly (not Breakout's)", async () => {
    await d().openPlan("gate");
    await d().startSetup("plan");
    const gate = page.locator(".dz-gate");
    // The full list's own headings, in order. ("Not financial advice." also ends a line of the short list above it, so
    // a page-wide getByText found that one before the fold opened and both after: strict mode failed under load.)
    await gate.getByText("Read the full warning").click();
    const heads = gate.locator("ol.dz-warn > li > strong");
    await heads.first().waitFor();
    expect(await heads.allTextContents()).toEqual(["Not financial advice.", "You can lose everything you put in.", "Chief carries out your rules without asking each time.", "This is a beta.", "Parts of this are unaudited.", "The plan has its own trading key.", "You can stop at any time."]);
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
    await d().startSetup("plan");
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
    await expect.poll(() => plan().locator(".dz-ch-pill").textContent()).toBe("Running");
    expect(await plan().locator(".dz-value .dz-value-now").textContent()).toBe("$50.00");
    await rules().getByText("No rules yet.", { exact: false }).waitFor();
    await d().manage("plan");
    expect(await fees().textContent()).toMatch(/^Fees: 0\.0200 SOL/);
    expect(await page.locator(".dz-planTokens .dz-tokenlist li").count()).toBe(3);
  });

  it("running: holdings and value, the rules (buys only into the plan's tokens), and the journal naming each rule", async () => {
    await d().openPlan("running");
    expect(await page.locator(".dz-holdings .sec-aside").textContent()).toBe("$78.41");
    expect(await page.locator(".dz-holdings .dz-hold-sym").allTextContents()).toEqual(["USDC", "ORBIT", "LUMEN", "FERN"]);
    expect(await page.locator(".dz-holdings .dz-hold", { hasText: "ORBIT" }).textContent()).toMatch(/cost \$6\.00.*\$6\.02/);
    expect(await rules().locator(".sec-aside").textContent()).toBe("4 on · 6 of 10");
    // The rules: the plain line, the list, how near each is.
    await rules().getByText("Rules act only on what this plan's account holds", { exact: false }).waitFor();
    expect(await rules().textContent()).not.toContain("Breakout");
    expect(await rules().getByRole("listitem").count()).toBe(6);
    expect(await row(R3).locator(".dz-rule-meta").textContent()).toMatch(/^active repeats Fired 2 times, last \d+ (d|h) ago/);
    expect(await row(R4).locator(".dz-rule-meta").textContent()).toMatch(/^paused repeats Fired 1 time/);
    expect(await row(R3).locator(".dz-rule-near").textContent()).toBe("Every Monday at 14:00 UTC");
    // A buy rule can name only the plan's tokens: no other token, no pasted address.
    await d().addRule();
    const form = ruleSheet().getByLabel("Rule form");
    await form.getByRole("radio", { name: "Dip buy" }).click();
    expect(await form.getByLabel("Token", { exact: true }).locator("option").allTextContents()).toEqual(["ORBIT", "LUMEN", "FERN"]);
    await form.getByText("Only the tokens listed for this plan", { exact: false }).waitFor();
    await form.getByLabel("Price at or under ($)").fill("0.4");
    await form.getByLabel("Buy ($ of USDC)").fill("10");
    await form.getByRole("button", { name: "Check this rule" }).click();
    await ruleSheet().locator(".dz-refused").getByText("A rule's buy can't be more than your $5 limit per trade", { exact: false }).waitFor();
    await form.getByLabel("Buy ($ of USDC)").fill("4");
    await form.getByRole("button", { name: "Check this rule" }).click();
    const reading = ruleSheet().getByLabel("Chief's reading");
    await reading.locator(".dz-understood").getByText("When ORBIT trades at or under $0.4, buy $4 of it.").waitFor();
    expect(await reading.locator(".dz-exact").textContent()).toContain("only a token listed for the plan");
    await reading.getByRole("button", { name: "Turn this rule on" }).click();
    await sure().getByText("within the plan's limits", { exact: false }).waitFor();
    await sure().getByRole("button", { name: "Yes, turn it on" }).click();
    await expect.poll(() => rules().getByRole("listitem").count()).toBe(7);
    await rules().getByText("Rule on: When ORBIT trades at or under $0.4, buy $4 of it.").waitFor();
    // Every kind of sell rule reads too; "every token" means the plan's.
    await d().addRule();
    await ruleSheet().getByLabel("Rule form").getByRole("radio", { name: "Stop-loss from cost" }).click();
    await ruleSheet().getByLabel("Down at least (%) from cost").fill("30");
    await ruleSheet().getByRole("button", { name: "Check this rule" }).click();
    await reading.waitFor();
    expect(await reading.locator(".dz-exact").textContent()).toContain("WatchesEvery token the plan's account holds");
    // In your own words.
    await ruleSheet().getByRole("tab", { name: "In your own words" }).click();
    await ruleSheet().getByLabel("The rule in your own words").fill("sell half of anything that's up 40% from what I paid");
    await ruleSheet().getByRole("button", { name: "Read it" }).click();
    await reading.locator(".dz-understood").getByText(R5).waitFor();
    await d().closeSheet();

    // The journal: each entry names its rule; a deleted rule says so.
    await d().fold("plan", "All activity");
    const log = page.locator(".dz-journal .dz-log-row");
    expect(await log.filter({ hasText: "Sell all PEBL" }).locator(".dz-log-rule").textContent()).toBe(`Rule: ${R1}`);
    expect(await log.filter({ hasText: "Buy ORBIT" }).first().locator(".dz-log-rule").textContent()).toBe(`Rule: ${R3}`);
    expect(await log.filter({ hasText: "Buy PEBL" }).locator(".dz-log-rule").textContent()).toBe("Rule: a rule you've since deleted");
    expect(await page.locator(".dz-journal .dz-src").count()).toBe(0);
  });

  it("the rule sheet's market panel: the token's price, 24 hours and 7 days, the chart with the trigger, and how far the trigger is; refusals in plain words", async () => {
    await d().openPlan("running");
    await d().addRule();
    await ruleSheet().getByLabel("Rule form").getByRole("radio", { name: "Sell under a price" }).click();
    const panel = ruleSheet().locator(".dz-market");
    await panel.getByText("Orbit Protocol").waitFor();
    await panel.getByText("24 hours", { exact: true }).waitFor();
    await panel.getByText("7 days", { exact: true }).waitFor();
    expect(await panel.locator(".dz-market-px").textContent()).toMatch(/^\$0\.000\d+$/);
    await ruleSheet().getByLabel("Price at or under ($)").fill("0.0006");
    await expect.poll(() => panel.locator(".dz-market-gap").textContent()).toMatch(/^ ?Your trigger is \d+% below today's price\./);
    expect(await panel.locator(".dz-market-chart").getAttribute("aria-label")).toMatch(/with your trigger at \$0\.000600\.$/);
    // Another token: its own panel.
    await ruleSheet().getByLabel("Token", { exact: true }).selectOption({ label: "LUMEN" });
    await panel.getByText("Lumen Network").waitFor();
    // The hour's new tokens used up: said plainly; the rule can still be checked.
    await d().openPlan("running", "&marketfail=hour");
    await d().addRule();
    await ruleSheet().getByLabel("Rule form").getByRole("radio", { name: "Sell under a price" }).click();
    await ruleSheet().locator(".dz-market-off").getByText("You've looked at 30 new tokens this hour", { exact: false }).waitFor();
    await ruleSheet().getByRole("button", { name: "Check this rule" }).waitFor();
  });

  it("a plan holding none of its tokens still names them; writing a rule shows their prices now, and Chief's reading opens the token's panel", async () => {
    await d().openPlan("empty"); // set up a moment ago: USDC only, none of its three tokens held
    await d().manage("plan");
    const list = page.locator(".dz-planTokens .dz-tokenlist li");
    await expect.poll(() => list.count()).toBe(3);
    const named = await list.allTextContents();
    expect(named.map((t) => t.split(" ")[0])).toEqual(["ORBIT", "LUMEN", "FERN"]);
    expect(named.join(" ")).not.toContain("No name found");
    expect(named[0]).toContain("Orbit Protocol");
    await d().closeSheet();
    // In your own words: each of the plan's tokens with today's price and 24-hour change, while the rule is typed.
    await d().addRule();
    await ruleSheet().getByRole("tab", { name: "In your own words" }).click();
    const prices = ruleSheet().locator(".dz-prices");
    await expect.poll(() => prices.locator(".dz-price-now").count()).toBe(3);
    expect(await prices.locator(".dz-price-row strong").allTextContents()).toEqual(["ORBIT", "LUMEN", "FERN"]);
    expect(await prices.locator(".dz-price-row").nth(1).textContent()).toMatch(/^LUMEN\$0\.\d{4} [+−]\d+(\.\d)?% 24h$/);
    // Chief names one token: its market panel takes the list's place, with the rule's trigger, as in the form.
    await ruleSheet().getByLabel("The rule in your own words").fill("buy $3 of LUMEN under 0.42");
    await ruleSheet().getByRole("button", { name: "Read it" }).click();
    await ruleSheet().getByLabel("Chief's reading").locator(".dz-understood").getByText("LUMEN", { exact: false }).waitFor();
    const panel = ruleSheet().locator(".dz-market");
    await panel.getByText("Lumen Network").waitFor();
    expect(await panel.locator(".dz-market-chart").getAttribute("aria-label")).toMatch(/with your trigger at \$0\.420/);
    expect(await prices.count()).toBe(0);
    // Typing again: back to the list.
    await ruleSheet().getByLabel("The rule in your own words").fill("sell half of anything up 40%");
    await prices.waitFor();
    // The form with "every token": the same list.
    await ruleSheet().getByRole("tab", { name: "Fill in a form" }).click();
    await ruleSheet().getByLabel("Rule form").getByRole("radio", { name: "Stop-loss from cost" }).click();
    await expect.poll(() => prices.locator(".dz-price-now").count()).toBe(3);
    // A price that can't be read says so, in the server's words.
    await d().openPlan("empty", "&marketfail=hour");
    await d().addRule();
    await ruleSheet().getByRole("tab", { name: "In your own words" }).click();
    await expect.poll(() => prices.locator(".dz-price-off").count()).toBe(3);
    expect(await prices.locator(".dz-price-off").first().textContent()).toMatch(/^No price right now: You've looked at 30 new tokens this hour/);
  });

  it("the mock's rule samples: one waiting to be confirmed, one refused", async () => {
    await d().openPlan("rule-preview");
    await ruleSheet().getByLabel("Chief's reading").locator(".dz-understood").getByText("When LUMEN is up 30% or more from what the account paid, sell 33% of it.").waitFor();
    await d().openPlan("rule-refused");
    await ruleSheet().locator(".dz-refused").getByText("Chief can't take that rule").waitFor();
  });

  it("the controls: pause, stop all trading, withdraw, remove the key, fees and tokens, each with its own 'Are you sure?'", async () => {
    await d().openPlan("running");
    await d().manage("plan");
    const controls = page.locator(".dz-controls");
    for (const b of ["Add money", "Withdraw", "Pause the plan"]) await controls.getByRole("button", { name: b }).waitFor();
    await d().emergency();
    for (const b of ["Stop all trading", "Remove the trading key"]) await controls.getByRole("button", { name: b }).waitFor();
    await controls.getByRole("button", { name: "Pause the plan" }).click();
    await sure().getByText("No rule buys anything while the plan is paused. Rules that sell still run", { exact: false }).waitFor();
    await sure().getByRole("button", { name: "Yes, pause the plan" }).click();
    await plan().getByRole("heading", { name: "Paused" }).waitFor();
    await d().emergency();
    await controls.getByRole("button", { name: "Remove the trading key" }).click();
    await sure().getByText("your rules stop", { exact: false }).waitFor();
    await sure().getByRole("button", { name: "Go back" }).click();
    await controls.getByRole("button", { name: "Withdraw" }).click();
    expect(await controls.getByRole("radiogroup", { name: "Token to withdraw" }).getByRole("radio").allTextContents()).toEqual(["USDC", "ORBIT", "LUMEN", "FERN"]);
    await controls.getByRole("button", { name: "Cancel" }).click();

    // Fees: top up the plan's own trading key (in SOL and dollars).
    const gas = page.locator(".dz-gaspanel");
    expect(await fees().textContent()).toMatch(/^Fees: 0\.0142 SOL \(\$\d+\.\d\d\)$/);
    await gas.getByRole("button", { name: "Top up fees" }).click();
    await sure().getByText("Your wallet sends 0.02 SOL", { exact: false }).waitFor();
    await sure().getByRole("button", { name: "Yes, send 0.02 SOL and sign" }).click();
    await gas.getByText("Done: 0.02 SOL sent to the plan's trading key").waitFor();
    await expect.poll(() => fees().textContent()).toMatch(/^Fees: 0\.0342 SOL/);

    // Tokens: a new list, checked, confirmed, in two steps (remove the old list, then the new list); then a buy rule
    // for a token no longer listed is refused.
    const tokens = page.locator(".dz-planTokens");
    await changeTokens([PLAN_TOKENS.ORBIT, PLAN_TOKENS.LUMEN]);
    await sure().getByText("first the old list is removed, then the new list is put in place. Between them the plan can't buy, but it can still sell.", { exact: false }).waitFor();
    await sure().getByRole("button", { name: "Yes, change them and sign" }).click();
    await tokens.getByText("Done: the plan may now buy only ORBIT, LUMEN.").waitFor();
    expect(await tokens.getByLabel("Token change steps").locator("li").allTextContents()).toEqual(["1 of 2: remove the old list Confirmed", "2 of 2: the new list Confirmed"]);
    await expect.poll(() => tokens.locator(".dz-tokenlist li").count()).toBe(2);
    await d().closeSheet();
    await d().addRule();
    await ruleSheet().getByRole("tab", { name: "In your own words" }).click();
    await ruleSheet().getByLabel("The rule in your own words").fill("buy $3 of FERN every monday");
    await ruleSheet().getByRole("button", { name: "Read it" }).click();
    await ruleSheet().locator(".dz-refused").getByText("This plan may only buy the tokens you listed for it (ORBIT, LUMEN)", { exact: false }).waitFor();
    await d().closeSheet();

    // A rule's own controls.
    await row(R1).getByRole("button", { name: "Pause" }).click();
    await sure().getByRole("button", { name: "Yes, pause it" }).click();
    await expect.poll(() => row(R1).locator(".dz-rule-meta").textContent()).toMatch(/^paused/);
    await row(R5).getByRole("button", { name: "Delete" }).click();
    await sure().getByRole("button", { name: "Yes, delete it" }).click();
    await expect.poll(() => row(R5).count()).toBe(0);
  });

  it("Add money on a plan: the $100 beta limit counts everything put in, said before anything is signed", async () => {
    await d().openPlan("running"); // $80 put in
    await d().manage("plan", true);
    const controls = page.locator(".dz-controls");
    await controls.getByText("You can add up to $20.00 more during the beta: everything put in counts.").waitFor();
    expect(await controls.getByRole("group", { name: "Quick amounts" }).getByRole("button").allTextContents()).toEqual(["$10.00"]);
    await controls.getByLabel("Amount in dollars of USDC").fill("30");
    await controls.getByText("You can add at most $20.00 more: everything put in counts toward the $100 limit during the beta.").waitFor();
    expect(await controls.getByRole("button", { name: "Review" }).isEnabled()).toBe(false);
    await controls.getByLabel("Amount in dollars of USDC").fill("20");
    await controls.getByRole("button", { name: "Review" }).click();
    await sure().getByRole("button", { name: "Yes, add $20.00 and sign" }).click();
    await controls.getByText("Done: $20.00 of USDC added to the account").waitFor();
    // Now at the limit: Add money says so, plainly.
    await controls.getByRole("button", { name: "Add money" }).click();
    await controls.locator(".dz-deposit").getByText("This account already has the most it may: $100 put in during the beta.").waitFor();
  });

  it("changing tokens: between the two steps the plan can't buy but can sell, and the page says so until the new list lands", async () => {
    await d().openPlan("running", "&tokfail=2");
    await d().manage("plan");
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
    await d().manage("plan");
    await changeTokens([PLAN_TOKENS.LUMEN]);
    await sure().getByRole("button", { name: "Yes, change them and sign" }).click();
    await tokens.getByText("Sent: waiting for Solana to confirm").waitFor();
    expect(await tokens.getByLabel("Token change steps").locator("li").allTextContents()).toEqual(["1 of 2: remove the old list Sent, not confirmed yet", "2 of 2: the new list Waiting"]);
    expect(await tokens.getByText(/^Done:/).count()).toBe(0);
  });

  it("the Manage sheet won't close while fees or a token change are being signed; a half-done change stays on the chapter with its next step", async () => {
    await d().openPlan("running");
    await d().manage("plan");
    const gas = page.locator(".dz-gaspanel");
    await gas.getByRole("button", { name: "Top up fees" }).click();
    await sure().getByRole("button", { name: "Yes, send 0.02 SOL and sign" }).click();
    // Esc and × during the signature (its step line showing): the sheet stays, and says why.
    await page.locator(".sign-step").first().waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".sheet .sheet-x").click();
    await page.getByText("Finish or cancel in your wallet first.").waitFor();
    await gas.getByText("Done: 0.02 SOL sent to the plan's trading key").waitFor(); // the outcome is not lost
    expect(await d().sheet("manage-plan").count()).toBe(1);

    // A token change: step 1 lands, step 2 can't be built; the sheet is closed. The chapter still says so.
    await d().openPlan("running", "&tokfail=2");
    await d().manage("plan");
    await changeTokens([PLAN_TOKENS.ORBIT]);
    await sure().getByRole("button", { name: "Yes, change them and sign" }).click();
    // Esc while step 1 is being signed: refused too.
    await page.locator(".dz-planTokens").getByText(/^Step 1 of 2/).waitFor();
    await page.keyboard.press("Escape");
    await page.getByText("Finish or cancel in your wallet first.").waitFor();
    await page.locator(".dz-planTokens .dz-between").waitFor();
    await d().closeSheet();
    const notice = plan().locator(".notice", { hasText: "Your token change is half done" });
    await notice.getByText("The plan can't buy until you sign step 2 of 2; it can still sell.", { exact: false }).waitFor();
    await notice.getByRole("button", { name: "Finish the change" }).click();
    // The sheet opens on the half-done change (from the plan's state), and step 2 finishes it.
    const tokens = page.locator(".dz-planTokens");
    await tokens.locator(".dz-between").getByRole("button", { name: "Sign 2 of 2: the new list" }).click();
    await tokens.getByText("Done: the plan may now buy only ORBIT.").waitFor();
    await d().closeSheet();
    await plan().getByText("Your token change is half done").waitFor({ state: "detached" }); // gone once the plan reloads
  });

  it("an owner action that lands and fails on chain, or isn't confirmed yet, is never shown as done", async () => {
    await d().openPlan("running", "&planfail=onchain");
    await d().manage("plan");
    const gas = page.locator(".dz-gaspanel");
    await gas.getByRole("button", { name: "Top up fees" }).click();
    await sure().getByRole("button", { name: "Yes, send 0.02 SOL and sign" }).click();
    await gas.getByText("It reached Solana but failed: nothing changed").waitFor();
    expect(await gas.getByText(/^Done:/).count()).toBe(0);
    expect(await fees().textContent()).toMatch(/^Fees: 0\.0142 SOL/);
    await d().openPlan("running", "&planfail=pending");
    await d().manage("plan");
    await d().emergency();
    await page.locator(".dz-controls").getByRole("button", { name: "Stop all trading" }).click();
    await sure().getByRole("button", { name: "Yes, stop all trading and sign" }).click();
    await page.locator(".dz-controls").getByText("Sent: waiting for Solana to confirm").waitFor();
    expect(await page.locator(".dz-controls").getByText(/^Done:/).count()).toBe(0);
  });

  it("the limits panel: the plan's own sizing, saved and clamped by the server, and rule buys follow it", async () => {
    await d().openPlan("running");
    await d().manage("plan");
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
    await d().closeSheet();
    // A rule's buy now follows the new $3 limit.
    await d().addRule();
    const form = ruleSheet().getByLabel("Rule form");
    await form.getByRole("radio", { name: "Weekly buy" }).click();
    await form.getByLabel("Buy ($ of USDC)").fill("4");
    await form.getByRole("button", { name: "Check this rule" }).click();
    await ruleSheet().locator(".dz-refused").getByText("A rule's buy can't be more than your $3 limit per trade", { exact: false }).waitFor();
  });

  it("low on fees: the problem says so, a banner offers the top-up, and a top-up clears it", async () => {
    await d().openPlan("problem");
    await plan().getByRole("heading", { name: "Needs a look" }).waitFor();
    await page.getByText("out of SOL for fees", { exact: false }).waitFor();
    await plan().getByText("Trading fees running low").waitFor();
    await d().fold("plan", "All activity");
    await page.locator(".dz-log-row.dz-log-note").getByText("too little for the next swap's fees", { exact: false }).waitFor();
    await plan().getByRole("button", { name: "Top up fees" }).click(); // the banner's button opens Manage
    const gas = page.locator(".dz-gaspanel");
    await gas.getByText("It's running low: top it up so your rules can keep trading.").waitFor();
    await gas.getByRole("button", { name: "Top up fees" }).click();
    await sure().getByRole("button", { name: "Yes, send 0.02 SOL and sign" }).click();
    await expect.poll(() => plan().locator(".dz-ch-pill").textContent()).toBe("Running");
    await d().closeSheet();
    expect(await plan().getByText("Trading fees running low").count()).toBe(0);
  });

  it("a new wording: setup, adding money and adding rules wait; pause, stop, withdraw, remove the key, fees, and pausing or deleting a rule don't", async () => {
    await d().openPlan("reaccept");
    await plan().getByText("No rule buys anything until you read it again and accept.", { exact: false }).waitFor();
    await plan().getByRole("button", { name: "Read it again" }).click();
    await page.locator(".dz-gate").getByText("setting up, adding rules and resuming them wait until you accept", { exact: false }).waitFor();
    await d().closeSheet();
    await d().manage("plan");
    for (const b of ["Pause the plan", "Withdraw"]) await page.locator(".dz-controls").getByRole("button", { name: b }).waitFor();
    await d().emergency();
    for (const b of ["Stop all trading", "Remove the trading key"]) await page.locator(".dz-controls").getByRole("button", { name: b }).waitFor();
    await page.locator(".dz-gaspanel").getByRole("button", { name: "Top up fees" }).waitFor();
    await d().closeSheet();
    await rules().getByText("Adding or resuming a rule waits until you accept the warning.", { exact: false }).waitFor();
    expect(await rules().getByRole("button", { name: "Add a rule" }).count()).toBe(0);
    expect(await row(R4).getByRole("button", { name: "Resume" }).isDisabled()).toBe(true);
    await row(R3).getByRole("button", { name: "Pause" }).click();
    await sure().getByRole("button", { name: "Yes, pause it" }).click();
    await expect.poll(() => row(R3).locator(".dz-rule-meta").textContent()).toMatch(/^paused/);
    // Only new buying waits: what the plan holds and its activity stay in view.
    await plan().locator(".dz-holdings").waitFor();
    await plan().locator(".dz-activity").waitFor();
  });

  it("the plan's other states read plainly: key removed, the Solana allowance used up, set up with nothing yet", async () => {
    await d().openPlan("revoked");
    await plan().getByRole("heading", { name: "Key removed" }).waitFor();
    expect(await plan().getByRole("button", { name: "Add money to your plan" }).isDisabled()).toBe(true);
    await d().openPlan("helius-out");
    await expect.poll(() => plan().locator(".dz-ch-pill").textContent()).toBe("Running");
    await plan().getByText("The desks' daily Solana allowance is used up", { exact: false }).waitFor();
    await d().openPlan("empty");
    await plan().getByText("No rules yet.", { exact: false }).waitFor();
    await plan().getByText("Nothing yet. The first entry appears when one of your rules fires.").waitFor();
    expect(await plan().locator(".dz-hold-sym").allTextContents()).toEqual(["USDC"]);
  });

  it("raised no page errors", () => {
    expect(errors).toEqual([]);
  });
});
