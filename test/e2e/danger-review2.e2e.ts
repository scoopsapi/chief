// The second review's page fixes, in Chrome, on the mocks: returning a plan's gas to the owner's wallet (no wallet
// signature, after an "Are you sure?" with the amount and a warning while anything is held; put forward after a revoke;
// a refusal is "not sent"); a missing stop flag explained (every swap halted) and recreated, for both features; setup
// step 1 blocked by an address already in use, said plainly with the wallet's words; what a stolen trading key could do,
// in both warnings; Token-2022 interest-bearing or scaled tokens refused for plans, in the server's words. The gas_back
// answer classification itself (api.ts) is unit-tested in test/danger-gasback.test.ts.
// Same Chrome setup as the other browser files (support/chrome.ts; skipped without Chrome).
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SETUP_STEPS } from "../../src/core/follow/contract";
import { PLAN_TOKENS } from "../../src/web/mock/plan";
import { openChrome } from "./support/chrome";
import { startChief, type Chief } from "./support/harness";
import { World } from "./support/world";
import { dangerPage, SAFE_CLAIM } from "./support/danger-page";

const chrome = await openChrome("danger-review2.e2e.ts");

describe.skipIf(!chrome.available)("the second review's page fixes", () => {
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
  const sure = () => page.getByRole("alertdialog", { name: /^Are you sure\?/ });

  it("return gas to my wallet: the amount, no wallet signature, a strong warning while anything is held", async () => {
    await d().openPlan("running");
    await d().manage("plan");
    const gas = page.locator(".dz-gaspanel");
    // Running: offered, not pushed.
    const back = gas.getByRole("button", { name: "Return the fee SOL to my wallet" });
    expect(await back.getAttribute("class")).not.toContain("btn-primary");
    expect(await gas.getByText("You revoked the trading key", { exact: false }).count()).toBe(0);
    await back.click();
    const said = (await sure().textContent()) ?? "";
    expect(said).toContain("About 0.0142 SOL, everything the trading key holds less the fee for this transfer, goes back to your wallet");
    expect(said).toContain("It can go nowhere else.");
    expect(said).toContain("your wallet doesn't sign anything");
    // The plan holds tokens: without this gas its sells, stop-losses included, can't pay their fees.
    expect(said).toContain("The plan still holds ORBIT, LUMEN, FERN. Every sale pays its fee from this gas: without it, your stop-losses and other sell rules can't sell.");
    expect(said).toContain("We strongly suggest returning gas only when the plan holds nothing but USDC.");
    await sure().getByRole("button", { name: "Go back" }).click();
    expect(await sure().count()).toBe(0);
    await back.click();
    await sure().getByRole("button", { name: "Yes, return 0.0142 SOL" }).click();
    await gas.getByText("Done: 0.0142 SOL returned to your wallet").waitFor();
    await expect.poll(() => gas.locator("h3").textContent()).toMatch(/^Fees: 0\.0000 SOL/);
    expect(await back.count()).toBe(0); // nothing left to return
  });

  it("after a revoke (a problem on the server, not 'stopped'), the return is put forward: from revokedAt, or from the chain whatever revokedAt says", async () => {
    // No revokedAt yet; revokedAt set; revokedAt null while the chain shows both permissions gone (a revoke made
    // outside Chief, or one whose answer was lost).
    for (const extra of ["", "&revokedat=1", "&revokedat=null"]) {
      await d().openPlan("running", extra);
      await d().manage("plan");
      const gas = page.locator(".dz-gaspanel");
      await d().emergency();
      await page.locator(".dz-controls").getByRole("button", { name: "Remove the trading key" }).click();
      await sure().getByRole("button", { name: "Yes, remove it and sign" }).click();
      await d().chapter("plan").getByRole("heading", { name: "Key removed" }).waitFor(); // as the server shows a revoked account
      await gas.getByText("You revoked the trading key, so it can't trade any more and its SOL is no use to the plan: return it to your wallet.").waitFor();
      const back = gas.getByRole("button", { name: "Return the fee SOL to my wallet" });
      expect(await back.getAttribute("class")).toContain("btn-primary");
      await back.click();
      expect(await sure().textContent()).not.toContain("The plan still holds"); // a revoked key can't sell anyway
      await sure().getByRole("button", { name: "Go back" }).click();
    }
    // Stopped by the stop flag is not a revoke: no hint, the return not pushed.
    await d().openPlan("stopped");
    await d().manage("plan");
    expect(await page.locator(".dz-gaspanel").getByText("You revoked the trading key", { exact: false }).count()).toBe(0);
    expect(await page.locator(".dz-gaspanel").getByRole("button", { name: "Return the fee SOL to my wallet" }).getAttribute("class")).not.toContain("btn-primary");
  });

  it("gas_back refused before sending says 'Not sent: nothing changed'; only a lost answer says it may have gone out", async () => {
    await d().openPlan("running", "&gasfail=refused");
    await d().manage("plan");
    const gas = page.locator(".dz-gaspanel");
    await gas.getByRole("button", { name: "Return the fee SOL to my wallet" }).click();
    await sure().getByRole("button", { name: /^Yes, return/ }).click();
    await gas.locator(".notsent").getByText("Not sent: nothing changed").waitFor();
    await gas.locator(".notsent").getByText("refused to sign", { exact: false }).waitFor();
    expect(await gas.getByText(/may have|couldn't confirm/i).count()).toBe(0);
    expect(await gas.locator("h3").textContent()).toMatch(/^Fees: 0\.0142 SOL/);

    await d().openPlan("running", "&gasfail=lost");
    await d().manage("plan");
    await gas.getByRole("button", { name: "Return the fee SOL to my wallet" }).click();
    await sure().getByRole("button", { name: /^Yes, return/ }).click();
    await gas.getByText("We couldn't confirm it went out").waitFor();
    await gas.getByText("It may have gone through.", { exact: false }).waitFor();
    expect(await gas.getByText("Not sent: nothing changed").count()).toBe(0);
  });

  it("a missing stop flag, in both features: explained plainly, and recreated with the wallet's signature", async () => {
    await d().openPlan("flag-missing");
    let panel = page.locator(".dz-flagmissing");
    await panel.getByRole("heading", { name: "The stop flag is missing" }).waitFor();
    await panel.getByText("Until it's put back, every swap is refused on chain: no sales, no stop-losses, no buys.").waitFor();
    await panel.getByText("A wallet's clean-up tool (the kind that closes empty token accounts to give back their rent) may have closed it.", { exact: false }).waitFor();
    // Recreate is the obvious next step: the panel's one main button, large.
    expect(await panel.locator("button.btn-primary").allTextContents()).toEqual(["Recreate the stop flag"]);
    expect(await panel.getByRole("button", { name: "Recreate the stop flag" }).getAttribute("class")).toContain("dz-btn-big");
    await panel.getByRole("button", { name: "Recreate the stop flag" }).click();
    await sure().getByText("It comes back lowered, so sales, stop-losses and buys work again as soon as it lands", { exact: false }).waitFor();
    await sure().getByRole("button", { name: "Yes, recreate it and sign" }).click();
    await panel.getByText("Done: the stop flag is back").waitFor();
    await expect.poll(() => d().chapter("plan").locator(".dz-ch-pill").textContent()).toBe("Running");

    await d().open("flag-missing");
    panel = page.locator(".dz-flagmissing");
    await panel.getByRole("heading", { name: "The stop flag is missing" }).waitFor();
    await panel.getByText("no sales, no stop-losses, no buys", { exact: false }).waitFor();
    await panel.getByRole("button", { name: "Recreate the stop flag" }).click();
    await sure().getByRole("button", { name: "Yes, recreate it and sign" }).click();
    await panel.getByText("Done: the stop flag is back").waitFor();
    await expect.poll(() => d().chapter("breakout").locator(".dz-ch-pill").textContent()).toBe("Following");
    // Any other problem gets no such panel.
    await d().openPlan("problem");
    await d().chapter("plan").getByRole("heading", { name: "Needs a look" }).waitFor();
    expect(await page.locator(".dz-flagmissing").count()).toBe(0);
  });

  it("setup step 1 blocked by an address already in use: said plainly, nothing lost, contact us, the wallet's own words", async () => {
    const blocked = async () => {
      const setup = page.locator(".dz-setup");
      await setup.getByRole("button", { name: "Set it up" }).click();
      await sure().getByRole("button", { name: `Yes, sign step 1 of ${SETUP_STEPS}` }).click();
      const alert = setup.locator(".notsent");
      await alert.getByText(`Step 1 of ${SETUP_STEPS}: setup is blocked: someone sent something to an address it needs`).waitFor();
      const why = (await alert.locator(".notsent-why").textContent()) ?? "";
      expect(why).toMatch(/^Nothing was sent, so nothing was lost\./);
      expect(why).toContain("Trying again won't help: contact us through bumpwise.dev");
      expect(why).toMatch(/Your wallet said: ".*already in use.*"$/);
    };
    await d().open("setup", "&dzfail=inuse");
    await d().startSetup("breakout");
    await page.locator(".dz-setup").getByLabel("Deposit in dollars of USDC").fill("20");
    await page.locator(".dz-setup").getByRole("button", { name: "Review what this sets up" }).click();
    await blocked();

    await d().openPlan("setup", "&planfail=inuse");
    await d().startSetup("plan");
    const setup = page.locator(".dz-setup");
    await setup.getByLabel("Token addresses").fill(PLAN_TOKENS.ORBIT);
    await setup.getByRole("button", { name: "Check this token" }).click();
    await setup.getByRole("button", { name: "Review what this sets up" }).click();
    await blocked();
  });

  it("both warnings say plainly what a stolen trading key could do, as the chain's limits allow", async () => {
    await d().open("gate");
    await d().startSetup("breakout");
    // As shown, before anyone opens the full text: the five lines say it.
    const breakoutFive = (await page.locator(".dz-gate .dz-five").textContent()) ?? "";
    expect(breakoutFive).toContain("If the key were stolen: a thief could still drain this account. The key may buy any token");
    expect(breakoutFive).not.toMatch(SAFE_CLAIM);
    await page.locator(".dz-gate").getByText("Read the full warning").click();
    await page.locator(".dz-gate .dz-warn").waitFor();
    const breakout = (await page.locator(".dz-gate").textContent()) ?? "";
    // Breakout's buy permission names no token: a thief could buy a thin token they control, up to the daily cap.
    expect(breakout).toContain(
      "But if it were stolen, it could still drain money in practice: it may buy any token, so a thief could spend up to the daily cap every day (at most the per-swap maximum each time) buying a thin token they control at a bad price, and sell your holdings at a bad price, because nothing on chain sets a price floor. Raising the stop flag or revoking the key ends it at once.",
    );
    expect(breakout).not.toContain("couldn't take money out");
    await d().openPlan("gate");
    await d().startSetup("plan");
    const planFive = (await page.locator(".dz-gate .dz-five").textContent()) ?? "";
    expect(planFive).toContain("a thief could buy your listed tokens at any price, up to your daily cap every day");
    expect(planFive).toContain("They could also take the fee SOL you send the key outright (about 0.02 SOL at setup, up to 1 SOL per top-up)");
    expect(planFive).not.toMatch(SAFE_CLAIM);
    await page.locator(".dz-gate").getByText("Read the full warning").click();
    await page.locator(".dz-gate .dz-warn").waitFor();
    const plan = (await page.locator(".dz-gate").textContent()) ?? "";
    // The key can't withdraw from the account, but its own gas is its own: a thief could take it.
    expect(plan).toContain(
      "It can never withdraw from the plan's account. The gas is different: the SOL you send the key for its fees belongs to the key, so anyone who stole the key could take that SOL outright (about 0.02 SOL at setup, up to 1 SOL per top-up); keep that gas small.",
    );
    expect(plan).toContain(
      "And a thief could still lose you money in the account: it can buy only the tokens you listed, yet a thief could buy them at a bad price, up to the daily cap every day and the per-swap maximum each time, and sell your holdings at a bad price, because nothing on chain sets a price floor. Raising the stop flag or revoking the key ends the trading at once; only returning the gas to your wallet takes the gas back.",
    );
    expect(plan).not.toContain("It can never withdraw.");
    // The top-up says the same.
    await d().openPlan("running");
    await d().manage("plan");
    await page.locator(".dz-gaspanel").getByRole("button", { name: "Top up fees" }).click();
    expect(await sure().textContent()).toContain("It belongs to that key: Chief spends it only on this plan's swaps and their accounts, but anyone who stole the key could take it, so keep the gas small (at most 1 SOL per top-up).");
  });

  it("a Token-2022 interest-bearing or scaled token is refused for a plan, with the server's reason", async () => {
    await d().openPlan("setup");
    await d().startSetup("plan");
    const setup = page.locator(".dz-setup");
    await setup.getByLabel("Token addresses").fill([PLAN_TOKENS.ORBIT, PLAN_TOKENS.SCALED].join("\n"));
    await setup.getByRole("button", { name: "Check these 2 tokens" }).click();
    const bad = setup.getByRole("listitem", { name: "Token YLDX" });
    await bad.getByText("not for plans: Token-2022 scaled display amount (the amount shown is scaled by the issuer, so sizes and values would be wrong)").waitFor();
    expect(await bad.getAttribute("class")).toContain("dz-token-bad");
    await setup.getByText("Remove the token that fails the checks to go on.").waitFor();
    expect(await setup.getByRole("button", { name: "Review what this sets up" }).isEnabled()).toBe(false);
  });

  it("raised no page errors", () => {
    expect(errors).toEqual([]);
  });
});
