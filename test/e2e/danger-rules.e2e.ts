// "Your rules" on the Danger Zone page, in Chrome, on the follow mock (?mock=1&dz=<sample>): the plain line that rules
// act on Breakout's copies too, adding a rule from the form or in your own words (Chief's restatement and the exact
// rule, then "Are you sure?"), refusals shown plainly, the list's pause/resume/delete each with its own step, adding
// locked behind a new wording while pause and delete stay open, and which journal entries and results were a rule's.
// Same Chrome setup as the other browser files (support/chrome.ts; skipped without Chrome).
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openChrome } from "./support/chrome";
import { startChief, type Chief } from "./support/harness";
import { World } from "./support/world";
import { dangerPage } from "./support/danger-page";

const chrome = await openChrome("danger-rules.e2e.ts");

const R1 = "When any token in the account (Breakout's copies included) is down 20% or more from what the account paid, sell all of it.";
const R2 = "Every Monday at 14:00 UTC, buy $3 of ORBIT with the account's USDC.";
const R3 = "When MOSSY trades at or under $0.0035, buy $3 of it.";
const R4 = "When any token in the account (Breakout's copies included) is up 40% or more from what the account paid, sell 50% of it.";

describe.skipIf(!chrome.available)("Your rules on the Danger Zone page", () => {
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

  const rules = () => page.locator(".dz-rules");
  const row = (text: string) => rules().getByRole("listitem", { name: `Rule: ${text}` });
  const sure = () => page.getByRole("alertdialog", { name: /^Are you sure\?/ });
  const open = async (s: Parameters<ReturnType<typeof dangerPage>["open"]>[0]) => {
    await dangerPage(page, chief).open(s);
    await rules().waitFor();
  };

  it("the section says plainly that rules act on everything, Breakout's copies included; the list shows each rule's state", async () => {
    await open("running");
    await rules().getByText("Rules act on everything the account holds, Breakout's copies included: a stop-loss can sell a copy before Breakout's own exit.", { exact: false }).waitFor();
    await rules().getByText("same limits and through the same swap guard", { exact: false }).waitFor();
    expect(await rules().getByRole("listitem").count()).toBe(5);
    expect(await row(R1).locator(".dz-rule-meta").textContent()).toMatch(/^active repeats Fired 1 time, last \d+ (d|h) ago/);
    expect(await row(R2).textContent()).toContain("Fired 1 time");
    expect(await row(R3).locator(".dz-rule-meta").textContent()).toMatch(/^paused repeats Hasn't fired yet/);
    await row(R3).getByRole("button", { name: "Resume" }).waitFor();
    const r5 = rules().getByRole("listitem").first();
    expect(await r5.textContent()).toMatch(/sell all of TUNDR\. Once, then the rule switches itself off\./);
    expect(await r5.locator(".dz-rule-meta").textContent()).toMatch(/^active once Hasn't fired yet/);
    await rules().getByText("5 of 10 rules.").waitFor();
    // The exact rule, from the rule's own fields.
    await row(R1).getByRole("button", { name: "The exact rule" }).click();
    const exact = await row(R1).locator(".dz-exact").textContent();
    expect(exact).toContain("WatchesEvery token the account holds, Breakout's copies included");
    expect(exact).toContain("WhenA holding is down 20% or more from what the account paid for it");
    expect(exact).toContain("DoesSells all of it into the account's USDC");
    expect(exact).toContain("The price must hold for 2 one-minute checks in a row");
  });

  it("the form: blanks checked, Chief's restatement and the exact rule, then 'Are you sure?' before it is saved", async () => {
    await open("running");
    await rules().getByRole("button", { name: "Add a rule" }).click();
    const form = rules().getByLabel("Rule form");
    await form.getByRole("radio", { name: "Stop-loss from cost" }).click();
    await form.getByRole("button", { name: "Check this rule" }).click();
    await form.getByText("Fill in the percent.").waitFor();
    await form.getByLabel("Down at least (%) from cost").fill("25");
    await form.getByRole("button", { name: "Check this rule" }).click();
    const reading = rules().getByLabel("Chief's reading");
    await reading.locator(".dz-understood").getByText("When any token in the account (Breakout's copies included) is down 25% or more from what the account paid, sell all of it.").waitFor();
    expect(await reading.locator(".dz-exact").textContent()).toContain("WhenA holding is down 25% or more from what the account paid for it");
    expect(await rules().getByRole("listitem").count()).toBe(5); // nothing saved by reading it

    await reading.getByRole("button", { name: "Turn this rule on" }).click();
    await sure().getByText("without asking you each time", { exact: false }).waitFor();
    await sure().getByText("It can sell Breakout's copies too.", { exact: false }).waitFor();
    await sure().getByRole("button", { name: "Go back" }).click();
    expect(await sure().count()).toBe(0);
    expect(await rules().getByRole("listitem").count()).toBe(5);
    await reading.getByRole("button", { name: "Turn this rule on" }).click();
    await sure().getByRole("button", { name: "Yes, turn it on" }).click();
    await rules().getByText("Rule on: When any token in the account (Breakout's copies included) is down 25%", { exact: false }).waitFor();
    await expect.poll(() => rules().getByRole("listitem").count()).toBe(6);
    expect(await rules().getByRole("listitem").first().getAttribute("aria-label")).toContain("down 25% or more");
    await rules().getByText("6 of 10 rules.").waitFor();
  });

  it("the form: a buy can name another token by address; one over the per-trade limit is refused plainly", async () => {
    await open("running");
    await rules().getByRole("button", { name: "Add a rule" }).click();
    const form = rules().getByLabel("Rule form");
    await form.getByRole("radio", { name: "Dip buy" }).click();
    // A buy names one token: "every token" isn't offered, another token by address is.
    const options = await form.getByLabel("Token", { exact: true }).locator("option").allTextContents();
    expect(options).toEqual(["TUNDR", "MOSSY", "ORBIT", "Another token (paste its address)"]);
    await form.getByLabel("Token", { exact: true }).selectOption({ label: "Another token (paste its address)" });
    await form.getByLabel("Token address").fill("not-an-address");
    await form.getByLabel("Price at or under ($)").fill("0.5");
    await form.getByLabel("Buy ($ of USDC)").fill("10");
    await form.getByRole("button", { name: "Check this rule" }).click();
    await form.getByText("Paste the token's address (its mint)", { exact: false }).waitFor();
    await form.getByLabel("Token address").fill("Fa1rWeAtHeRmintXq8vK3nB7cD2eF4gH6jK9mN1pQ5r");
    await form.getByRole("button", { name: "Check this rule" }).click();
    const refused = rules().locator(".dz-refused");
    await refused.getByText("Chief can't take that rule").waitFor();
    await refused.getByText("A rule's buy can't be more than your $5 limit per trade", { exact: false }).waitFor();
    expect(await rules().getByLabel("Chief's reading").count()).toBe(0);
    await form.getByLabel("Buy ($ of USDC)").fill("4");
    await form.getByRole("button", { name: "Check this rule" }).click();
    const reading = rules().getByLabel("Chief's reading");
    await reading.waitFor();
    expect(await reading.locator(".dz-exact").textContent()).toContain("WatchesThis token only (Fa1r…pQ5r)");
    expect(await reading.locator(".dz-exact").textContent()).toContain("DoesBuys $4 of it with the account's USDC");
    expect(await rules().locator(".dz-refused").count()).toBe(0);
  });

  it("every kind of rule in the form comes back as a reading, with the exact rule", async () => {
    await open("running");
    await rules().getByRole("button", { name: "Add a rule" }).click();
    const form = rules().getByLabel("Rule form");
    const fill: [string, [string, string][], string][] = [
      ["Stop-loss from cost", [["Down at least (%) from cost", "30"]], "down 30% or more"],
      ["Take-profit from cost", [["Up at least (%) from cost", "60"]], "up 60% or more"],
      ["Sell under a price", [["Price at or under ($)", "0.002"]], "at or under $0.002"],
      ["Sell over a price", [["Price at or over ($)", "0.004"]], "at or over $0.004"],
      ["Keep a token under X%", [["More than (%) of the account", "30"], ["Trim back to (%)", "20"]], "sell it down to 20% of the account"],
      ["Sell by a date", [["Sell by", "2030-01-04T12:00"]], "sell all of"],
      ["Dip buy", [["Price at or under ($)", "0.003"], ["Buy ($ of USDC)", "3"]], "buy $3 of it"],
      ["Weekly buy", [["Buy ($ of USDC)", "2"]], "buy $2 of TUNDR"],
    ];
    for (const [kind, blanks, says] of fill) {
      await form.getByRole("radio", { name: kind }).click();
      for (const [label, value] of blanks) await form.getByLabel(label, { exact: true }).fill(value);
      await form.getByRole("button", { name: "Check this rule" }).click();
      const reading = rules().getByLabel("Chief's reading");
      await reading.locator(".dz-understood").filter({ hasText: says }).waitFor();
      expect(await reading.locator(".dz-exact dt").allTextContents(), kind).toEqual(expect.arrayContaining(["Watches", "When", "Does", "How often"]));
    }
  });

  it("in your own words: read and restated, or refused with the reason", async () => {
    await open("running");
    await rules().getByRole("button", { name: "Add a rule" }).click();
    await rules().getByRole("tab", { name: "In your own words" }).click();
    const words = rules().getByLabel("The rule in your own words");
    await words.fill("sell half of anything that's up 40% from what I paid");
    await rules().getByRole("button", { name: "Read it" }).click();
    await rules().getByLabel("Chief's reading").locator(".dz-understood").getByText(R4).waitFor();
    await words.fill("make me rich by Christmas");
    expect(await rules().getByLabel("Chief's reading").count()).toBe(0); // changing the words drops the old reading
    await rules().getByRole("button", { name: "Read it" }).click();
    await rules().locator(".dz-refused").getByText("I couldn't read that as one rule I know how to carry out.", { exact: false }).waitFor();
  });

  it("the mock's rule samples: one waiting to be confirmed, one refused", async () => {
    await open("rule-preview");
    await rules().getByLabel("Chief's reading").locator(".dz-understood").getByText("When MOSSY is up 30% or more from what the account paid, sell 33% of it.").waitFor();
    expect(await rules().getByLabel("The rule in your own words").inputValue()).toBe("Take a third off MOSSY if it's up 30% from what I paid");
    await open("rule-refused");
    await rules().locator(".dz-refused").getByText("Chief can't take that rule").waitFor();
  });

  it("pause, resume and delete each have their own 'Are you sure?' step", async () => {
    await open("running");
    await row(R1).getByRole("button", { name: "Pause" }).click();
    await sure().getByText("The rule stops firing until you resume it.", { exact: false }).waitFor();
    await sure().getByRole("button", { name: "Go back" }).click();
    expect(await row(R1).locator(".dz-rule-meta").textContent()).toMatch(/^active/);
    await row(R1).getByRole("button", { name: "Pause" }).click();
    await sure().getByRole("button", { name: "Yes, pause it" }).click();
    await expect.poll(() => row(R1).locator(".dz-rule-meta").textContent()).toMatch(/^paused/);
    await row(R1).getByRole("button", { name: "Resume" }).click();
    await sure().getByRole("button", { name: "Yes, resume it" }).click();
    await expect.poll(() => row(R1).locator(".dz-rule-meta").textContent()).toMatch(/^active/);
    await row(R4).getByRole("button", { name: "Delete" }).click();
    await sure().getByText("The rule is gone for good; its past trades stay in the journal.", { exact: false }).waitFor();
    await sure().getByRole("button", { name: "Yes, delete it" }).click();
    await expect.poll(() => row(R4).count()).toBe(0);
    await rules().getByText("4 of 10 rules.").waitFor();
  });

  it("under a new wording: adding and resuming wait for the warning, pausing and deleting don't", async () => {
    await open("reaccept");
    await page.locator(".dz-gate").waitFor();
    await rules().getByText("Adding or resuming a rule waits until you accept the warning above. Pausing and deleting don't.").waitFor();
    expect(await rules().getByRole("button", { name: "Add a rule" }).count()).toBe(0);
    expect(await row(R3).getByRole("button", { name: "Resume" }).isDisabled()).toBe(true);
    await row(R2).getByRole("button", { name: "Pause" }).click();
    await sure().getByRole("button", { name: "Yes, pause it" }).click();
    await expect.poll(() => row(R2).locator(".dz-rule-meta").textContent()).toMatch(/^paused/);
    await row(R3).getByRole("button", { name: "Delete" }).click();
    await sure().getByRole("button", { name: "Yes, delete it" }).click();
    await expect.poll(() => row(R3).count()).toBe(0);
  });

  it("the journal and results say which trades were a rule's, with the rule, apart from Breakout's", async () => {
    await open("running");
    const log = page.locator(".dz-journal .dz-log-row");
    const orbit = log.filter({ hasText: "Buy ORBIT" });
    expect(await orbit.locator(".dz-src-rule").textContent()).toBe("Your rule");
    expect(await orbit.locator(".dz-log-rule").textContent()).toBe(`Rule: ${R2}`);
    const zapr = log.filter({ hasText: "Sell all ZAPR" });
    expect(await zapr.locator(".dz-src-rule").count()).toBe(1);
    expect(await zapr.locator(".dz-log-rule").textContent()).toBe(`Rule: ${R1}`);
    const dip = log.filter({ hasText: "Buy MOSSY" }).filter({ has: page.locator(".dz-pill-skipped") });
    expect(await dip.locator(".dz-log-rule").textContent()).toBe(`Rule: ${R3}`);
    const tundr = log.filter({ hasText: "Buy TUNDR" });
    expect(await tundr.locator(".dz-src-breakout").textContent()).toBe("Breakout");
    expect(await tundr.locator(".dz-src-rule, .dz-log-rule").count()).toBe(0);

    // Results: the copy your stop-loss sold says so; your rules' own trades are listed apart.
    const results = page.locator(".dz-results");
    const zaprCopy = results.locator(".dz-results-table tbody tr", { hasText: "ZAPR" });
    expect(await zaprCopy.locator(".dz-by-rule").textContent()).toBe(`Your rule sold this copy: ${R1}`);
    expect(await results.locator(".dz-results-table .dz-by-rule").count()).toBe(1);
    const trades = results.getByLabel("Your rules' trades").locator("tbody tr");
    expect(await trades.count()).toBe(2); // the weekly ORBIT buy and the stop-loss sale; the skipped dip buy is no trade
    // (Which is newer depends on the weekday the test runs: the weekly buy is pinned to the last Monday, 14:00 UTC.)
    expect(await trades.filter({ hasText: "ORBIT" }).textContent()).toContain(`${R2}Bought ORBIT · $3.00`);
    const sold = trades.filter({ hasText: "ZAPR" });
    expect(await sold.textContent()).toContain(`${R1}Sold ZAPR · $3.82 back`);
    expect(await sold.textContent()).toContain("a Breakout copy (#415)");
    expect(await trades.locator('a[href^="https://solscan.io/tx/"]').count()).toBe(2);
  });

  it("raised no page errors", () => {
    expect(errors).toEqual([]);
  });
});
