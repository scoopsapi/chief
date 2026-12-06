// "Change limits" on the page, in Chrome, on the mocks (?mock=1): the account's on-chain limits in the Manage sheet,
// the numbers checked as they are typed, the "Are you sure?" with now and after and what signing does, one signature
// (Breakout) or two (limfail=two), the half-done state (limfail=half) finished from the same panel, a refusal before
// anything is signed, the settings form showing what the server kept after a lowering, and no "Change limits" before
// the current wording is accepted or after a revoke. With LIMITS_SHOTS_DIR set, the key moments are saved as screenshots.
// Same Chrome setup as the other browser files (support/chrome.ts; skipped without Chrome).
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openChrome } from "./support/chrome";
import { dangerPage, SAFE_CLAIM } from "./support/danger-page";
import { startChief, type Chief } from "./support/harness";
import { World } from "./support/world";

const chrome = await openChrome("danger-limits-page.e2e.ts");
const SHOTS = process.env.LIMITS_SHOTS_DIR ?? "";

describe.skipIf(!chrome.available)("Change limits on the page", () => {
  let chief: Chief;
  let context: BrowserContext;
  let page: Page;
  const errors: string[] = [];

  beforeAll(async () => {
    chief = await startChief(new World());
    if (SHOTS) mkdirSync(SHOTS, { recursive: true });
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
  const panel = () => page.locator(".dz-limits");
  const sure = () => page.getByRole("alertdialog", { name: /^Are you sure\? Change the limits on chain/ });
  const shot = async (name: string) => {
    if (SHOTS) await panel().screenshot({ path: join(SHOTS, `limits-${name}.png`) });
  };

  it("Breakout: shows the limits, checks the numbers, says what signing does, signs once, and says the settings weren't raised", async () => {
    await d().open("running");
    await d().manage("breakout");
    expect(await panel().locator(".dz-text").textContent()).toBe("$5.00 a swap and $15.00 of buys a day, enforced on the blockchain. Sales back into USDC are never capped.");
    await shot("1-shown");
    await panel().getByRole("button", { name: "Change limits" }).click();
    const swap = panel().getByLabel("Most per swap ($)");
    const day = panel().getByLabel("Most bought a day ($)");
    expect(await swap.inputValue()).toBe("5");
    expect(await day.inputValue()).toBe("15");
    const review = panel().getByRole("button", { name: "Review" });
    // The same numbers, then each bound, said as they are typed; Review waits.
    expect(await panel().locator(".err").textContent()).toBe("These are already the account's limits: nothing to change.");
    expect(await review.isEnabled()).toBe(false);
    await swap.fill("300");
    await day.fill("500");
    expect(await panel().locator(".err").textContent()).toBe("The most per swap must be between $1 and $250.");
    await swap.fill("60");
    await day.fill("50");
    expect(await panel().locator(".err").textContent()).toBe("The most per swap can't be more than the daily cap.");
    await swap.fill("15");
    await day.fill("50");
    expect(await panel().locator(".err").count()).toBe(0);
    await shot("2-choose");
    await review.click();
    const said = (await sure().textContent()) ?? "";
    expect(said).toContain("Most per swap$5.00$15.00");
    expect(said).toContain("Most bought a day$15.00$50.00");
    expect(said).toContain("Signing replaces this account's buy permission with one that has these limits. Your sell permission, your money and who controls the account stay as they are.");
    expect(said).toContain("From then on, if Chief's key were stolen, it could spend up to $50.00 a day ($15.00 at a time) buying at bad prices.");
    expect(said).toContain("The new limits start a fresh day on the blockchain: up to $50.00 can be bought from the moment they are in place, whatever was bought earlier today. Chief's own daily setting still counts the last 24 hours.");
    expect(said).not.toMatch(/less at risk/);
    expect(said).toContain("first the old permission is removed, then the new one is put in place. Between them nothing is bought; sales go on.");
    expect(said).not.toMatch(SAFE_CLAIM);
    await shot("3-review");
    await sure().getByRole("button", { name: "Yes, change them and sign" }).click();
    const done = panel().locator(".dz-note");
    await done.waitFor();
    expect(await done.textContent()).toBe('Done: the limits on chain are now $15.00 a swap and $50.00 a day.Your own settings were not raised. To buy more, raise them under "How much Chief copies".');
    await expect.poll(() => panel().locator(".dz-text").textContent()).toBe("$15.00 a swap and $50.00 of buys a day, enforced on the blockchain. Sales back into USDC are never capped.");
    await shot("4-done");
    expect(errors).toEqual([]);
  });

  it("lowering: the settings form then shows what was kept", async () => {
    await d().open("running");
    await d().manage("breakout");
    const perTrade = page.locator(".dz-settings").getByLabel("Each copied buy ($)");
    const before = await perTrade.inputValue();
    expect(before).toBe("5");
    await panel().getByRole("button", { name: "Change limits" }).click();
    await panel().getByLabel("Most per swap ($)").fill("2");
    await panel().getByLabel("Most bought a day ($)").fill("10");
    await panel().getByRole("button", { name: "Review" }).click();
    await sure().getByRole("button", { name: "Yes, change them and sign" }).click();
    await panel().locator(".dz-note").waitFor();
    expect(await panel().locator(".dz-note").textContent()).toContain('Your own settings above the new limits were lowered to fit. Check them under "How much Chief copies".');
    await expect.poll(() => page.locator(".dz-settings").getByLabel("Each copied buy ($)").inputValue()).toBe("2");
  });

  it("two signatures: the removal, then the new permission; half done is shown and finished from the same panel", async () => {
    await d().open("running", "&limfail=half");
    await d().manage("breakout");
    await panel().getByRole("button", { name: "Change limits" }).click();
    await panel().getByLabel("Most per swap ($)").fill("15");
    await panel().getByLabel("Most bought a day ($)").fill("50");
    await panel().getByRole("button", { name: "Review" }).click();
    await sure().getByRole("button", { name: "Yes, change them and sign" }).click();
    const between = panel().locator(".dz-between");
    await between.waitFor();
    expect(await between.textContent()).toContain("The old limits are removed; the new ones aren't in place yet");
    expect(await between.textContent()).toContain("Until they are, nothing is bought, but sales go on. Sign the second step to finish: $15.00 a swap and $50.00 a day.");
    expect(await panel().locator(".dz-parts li").allTextContents()).toEqual(["1 of 2: remove the old buy permission Confirmed", "2 of 2: the new buy permission Not in place yet"]);
    expect(await panel().getByRole("button", { name: "Change limits" }).count()).toBe(0);
    await shot("5-half-done");
    // Closed and opened again (as after a reload): still shown from the account's state.
    await d().closeSheet();
    await d().manage("breakout");
    await panel().locator(".dz-between").waitFor();
    expect(await panel().textContent()).toContain("Being changed: nothing is bought until the new limits are in place. Sales go on.");
    await panel().getByRole("button", { name: "Sign 2 of 2: the new limits" }).click();
    await panel().locator(".dz-note").waitFor();
    expect(await panel().locator(".dz-parts li").allTextContents()).toEqual(["1 of 2: remove the old buy permission Confirmed", "2 of 2: the new buy permission Confirmed"]);
    expect(await panel().locator(".dz-text").textContent()).toBe("$15.00 a swap and $50.00 of buys a day, enforced on the blockchain. Sales back into USDC are never capped.");
    await shot("6-two-done");
  });

  it("a plan: its own bounds, its trading key named, two signatures with five tokens or more", async () => {
    await d().openPlan("running", "&limfail=two");
    await d().manage("plan");
    expect(await panel().locator(".dz-text").textContent()).toBe("$5.00 a swap and $10.00 of buys a day, enforced on the blockchain. Sales back into USDC are never capped.");
    await panel().getByRole("button", { name: "Change limits" }).click();
    await panel().getByLabel("Most bought a day ($)").fill("120");
    expect(await panel().locator(".err").textContent()).toBe("The daily cap must be between $1 and $100 while plans are in beta.");
    await panel().getByLabel("Most bought a day ($)").fill("40");
    await panel().getByLabel("Most per swap ($)").fill("20");
    await panel().getByRole("button", { name: "Review" }).click();
    expect(await sure().textContent()).toContain("From then on, if the plan's trading key were stolen, it could spend up to $40.00 a day ($20.00 at a time) buying at bad prices.");
    await sure().getByRole("button", { name: "Yes, change them and sign" }).click();
    await panel().locator(".dz-note").waitFor();
    expect(await panel().locator(".dz-parts li").allTextContents()).toEqual(["1 of 2: remove the old buy permission Confirmed", "2 of 2: the new buy permission Confirmed"]);
    expect(await panel().locator(".dz-note").textContent()).toContain('raise them under "How much your rules may buy"');
  });

  it("refused before anything is signed: said plainly, the limits as they were", async () => {
    await d().open("running", "&limfail=refused");
    await d().manage("breakout");
    await panel().getByRole("button", { name: "Change limits" }).click();
    await panel().getByLabel("Most per swap ($)").fill("15");
    await panel().getByLabel("Most bought a day ($)").fill("50");
    await panel().getByRole("button", { name: "Review" }).click();
    await sure().getByRole("button", { name: "Yes, change them and sign" }).click();
    await panel().locator(".notsent").waitFor();
    expect(await panel().locator(".notsent").textContent()).toContain("the server refused it before anything was signed (sample data)");
    expect(await panel().locator(".dz-text").textContent()).toBe("$5.00 a swap and $15.00 of buys a day, enforced on the blockchain. Sales back into USDC are never capped.");
  });

  it("a comma turns into a point as it is typed; more than cents is refused, never read as dollars", async () => {
    await d().open("running");
    await d().manage("breakout");
    await panel().getByRole("button", { name: "Change limits" }).click();
    const day = panel().getByLabel("Most bought a day ($)");
    await day.fill("");
    await day.pressSequentially("1,000");
    expect(await day.inputValue()).toBe("1.000");
    expect(await panel().locator(".err").textContent()).toBe("Use at most two digits after the point (no thousands separators).");
    expect(await panel().getByRole("button", { name: "Review" }).isEnabled()).toBe(false);
    await day.fill("");
    await day.pressSequentially("12,5");
    expect(await day.inputValue()).toBe("12.5");
    expect(await panel().locator(".err").count()).toBe(0);
    await day.fill("abc");
    expect(await panel().locator(".err").textContent()).toBe("Type an amount in dollars, like 50 or 12.50.");
  });

  it("part 1 came back unconfirmed and landed later: the half-done banner comes back with the next reload", async () => {
    await d().open("running", "&limfail=late");
    await d().manage("breakout");
    await panel().getByRole("button", { name: "Change limits" }).click();
    await panel().getByLabel("Most per swap ($)").fill("15");
    await panel().getByLabel("Most bought a day ($)").fill("50");
    await panel().getByRole("button", { name: "Review" }).click();
    await sure().getByRole("button", { name: "Yes, change them and sign" }).click();
    await panel().getByText("Sent: waiting for Solana to confirm").waitFor();
    expect(await panel().getByRole("button", { name: "Change limits" }).count()).toBe(0);
    await expect.poll(() => panel().textContent()).toContain("A change of this account's buy permission was sent and isn't confirmed yet.");
    // It lands a second later; the page's next reload (live: every 30 s; here, saving the settings in the same sheet)
    // shows the change half done, with the panel still showing part 1 as unconfirmed.
    await page.waitForTimeout(1_500);
    await page.locator(".dz-settings").getByRole("button", { name: "Save limits" }).click();
    await panel().getByRole("button", { name: "Sign 2 of 2: the new limits" }).waitFor({ timeout: 15_000 });
    expect(await panel().locator(".dz-between").textContent()).toContain("If it can't be finished, Remove Chief's key (under Emergency) removes every permission of this account; you can still withdraw your money after.");
    expect(await panel().locator(".dz-between").textContent()).not.toMatch(SAFE_CLAIM);
  });

  it("a revoke while half done: no Sign 2 of 2, no Change limits", async () => {
    await d().open("running", "&limfail=half");
    await d().manage("breakout");
    await panel().getByRole("button", { name: "Change limits" }).click();
    await panel().getByLabel("Most per swap ($)").fill("15");
    await panel().getByLabel("Most bought a day ($)").fill("50");
    await panel().getByRole("button", { name: "Review" }).click();
    await sure().getByRole("button", { name: "Yes, change them and sign" }).click();
    await panel().locator(".dz-between").waitFor();
    await d().emergency();
    await page.getByRole("button", { name: /Remove Chief's key/ }).first().click();
    await page.getByRole("button", { name: "Yes, remove it and sign" }).click();
    await expect.poll(() => panel().locator(".dz-between").count(), { timeout: 15_000 }).toBe(0);
    expect(await panel().getByRole("button", { name: /Sign 2 of 2|Change limits/ }).count()).toBe(0);
  });

  it("a change unconfirmed here and settled on the server: Change limits comes back with the next reload", async () => {
    await d().open("running", "&limfail=settle");
    await d().manage("breakout");
    await panel().getByRole("button", { name: "Change limits" }).click();
    await panel().getByLabel("Most per swap ($)").fill("15");
    await panel().getByLabel("Most bought a day ($)").fill("50");
    await panel().getByRole("button", { name: "Review" }).click();
    await sure().getByRole("button", { name: "Yes, change them and sign" }).click();
    await panel().getByText("Sent: waiting for Solana to confirm").waitFor();
    expect(await panel().getByRole("button", { name: "Change limits" }).count()).toBe(0);
    await page.waitForTimeout(1_500);
    await page.locator(".dz-settings").getByRole("button", { name: "Save limits" }).click(); // the next reload
    await panel().getByRole("button", { name: "Change limits" }).waitFor({ timeout: 15_000 });
    expect(await panel().locator(".dz-text").textContent()).toBe("$15.00 a swap and $50.00 of buys a day, enforced on the blockchain. Sales back into USDC are never capped.");
  });

  for (const left of ["1", "2"])
  it(`a permission still in place after a revoke (revokeleft=${left}): Remove the key stays offered, nothing to change or add`, async () => {
    await d().open("running", `&revokeleft=${left}`);
    await d().manage("breakout");
    await d().emergency();
    await page.getByRole("button", { name: /Remove Chief's key/ }).first().click();
    await page.getByRole("button", { name: "Yes, remove it and sign" }).click();
    await expect.poll(() => d().chapter("breakout").textContent(), { timeout: 15_000 }).toContain("A permission is still in place on this account after your revoke");
    // The server didn't confirm a revoke: the account isn't shown as revoked, and Remove the key is still there.
    expect(await d().chapter("breakout").getByRole("heading", { name: "Key removed" }).count()).toBe(0);
    await d().emergency();
    expect(await page.getByRole("button", { name: /Remove Chief's key/ }).count()).toBeGreaterThan(0);
    expect(await panel().getByRole("button", { name: /Change limits|Sign 2 of 2/ }).count()).toBe(0);
  });

  it("no Change limits after a revoke, or before a new wording is accepted (the limits still show)", async () => {
    for (const s of ["revoked", "reaccept"] as const) {
      await d().open(s);
      await d().manage("breakout");
      await panel().waitFor();
      expect(await panel().getByRole("button", { name: "Change limits" }).count(), s).toBe(0);
      await d().closeSheet();
    }
  });
});
