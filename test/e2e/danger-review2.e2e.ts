// The second review's page fixes, in Chrome, on the mocks: returning a plan's gas to the owner's wallet (no wallet
// signature, after an "Are you sure?" with the amount; put forward after a revoke); a missing stop flag explained and
// recreated, for both features; setup step 1 blocked by an address already in use, said plainly with the wallet's
// words; the stolen-key sentence in both warnings; Token-2022 interest-bearing or scaled tokens refused for plans.
// Same Chrome setup as the other browser files (support/chrome.ts; skipped without Chrome).
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SETUP_STEPS } from "../../src/core/follow/contract";
import { PLAN_TOKENS } from "../../src/web/mock/plan";
import { openChrome } from "./support/chrome";
import { startChief, type Chief } from "./support/harness";
import { World } from "./support/world";
import { dangerPage } from "./support/danger-page";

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

  it("return gas to my wallet: the amount, no wallet signature, put forward after a revoke", async () => {
    await d().openPlan("running");
    const gas = page.locator(".dz-gaspanel");
    // Running: offered, not pushed.
    const back = gas.getByRole("button", { name: "Return gas to my wallet" });
    expect(await back.getAttribute("class")).not.toContain("btn-primary");
    expect(await gas.getByText("If you revoked the trading key", { exact: false }).count()).toBe(0);
    // After a revoke: put forward.
    await page.locator(".dz-controls").getByRole("button", { name: "Revoke the trading key" }).click();
    await sure().getByRole("button", { name: "Yes, revoke and sign" }).click();
    await page.getByRole("heading", { name: "Stopped" }).waitFor();
    await gas.getByText("If you revoked the trading key, its SOL is no more use to the plan: return it to your wallet.").waitFor();
    expect(await back.getAttribute("class")).toContain("btn-primary");
    await back.click();
    const said = (await sure().textContent()) ?? "";
    expect(said).toContain("About 0.0142 SOL, everything the trading key holds less the fee for this transfer, goes back to your wallet");
    expect(said).toContain("It can go nowhere else.");
    expect(said).toContain("your wallet doesn't sign anything");
    await sure().getByRole("button", { name: "Go back" }).click();
    expect(await sure().count()).toBe(0);
    await back.click();
    await sure().getByRole("button", { name: "Yes, return 0.0142 SOL" }).click();
    await gas.getByText("Done: 0.0142 SOL returned to your wallet").waitFor();
    await expect.poll(() => gas.locator("h2").textContent()).toBe("The trading key's SOL: 0.0000");
    expect(await back.count()).toBe(0); // nothing left to return
  });

  it("a missing stop flag, in both features: explained plainly, and recreated with the wallet's signature", async () => {
    await d().openPlan("flag-missing");
    let panel = page.locator(".dz-flagmissing");
    await panel.getByRole("heading", { name: "The stop flag is missing" }).waitFor();
    await panel.getByText("a wallet's clean-up tool (the kind that closes empty token accounts to give back their rent) may have closed it", { exact: false }).waitFor();
    await panel.getByRole("button", { name: "Recreate the stop flag" }).click();
    await sure().getByText("It comes back lowered, so trading carries on as before", { exact: false }).waitFor();
    await sure().getByRole("button", { name: "Yes, recreate it and sign" }).click();
    await panel.getByText("Done: the stop flag is back").waitFor();
    await page.getByRole("heading", { name: "Running" }).waitFor();

    await d().open("flag-missing");
    panel = page.locator(".dz-flagmissing");
    await panel.getByRole("heading", { name: "The stop flag is missing" }).waitFor();
    await panel.getByRole("button", { name: "Recreate the stop flag" }).click();
    await sure().getByRole("button", { name: "Yes, recreate it and sign" }).click();
    await panel.getByText("Done: the stop flag is back").waitFor();
    await page.getByRole("heading", { name: "Watching Breakout" }).waitFor();
    // Any other problem gets no such panel.
    await d().openPlan("problem");
    await page.getByRole("heading", { name: "Problem" }).waitFor();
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
    await page.locator(".dz-setup").getByLabel("Deposit in dollars of USDC").fill("20");
    await page.locator(".dz-setup").getByRole("button", { name: "Review what this sets up" }).click();
    await blocked();

    await d().openPlan("setup", "&planfail=inuse");
    const setup = page.locator(".dz-setup");
    await setup.getByLabel("Token addresses").fill(PLAN_TOKENS.ORBIT);
    await setup.getByRole("button", { name: "Check this token" }).click();
    await setup.getByRole("button", { name: "Review what this sets up" }).click();
    await blocked();
  });

  it("both warnings say what a stolen trading key could and couldn't do, in one plain sentence", async () => {
    await d().openPlan("gate");
    expect(await page.locator(".dz-gate").textContent()).toContain(
      "A stolen trading key couldn't take money out of the account, but it could sell your holdings at a bad price, because nothing on chain sets a price floor; sells are never capped, so you can always get out.",
    );
    await d().open("gate");
    expect(await page.locator(".dz-gate").textContent()).toContain(
      "A stolen Chief key couldn't take money out of the account, but it could sell your holdings at a bad price, because nothing on chain sets a price floor; sells are never capped, so you can always get out.",
    );
  });

  it("a Token-2022 interest-bearing or scaled token is refused for a plan, with the server's reason", async () => {
    await d().openPlan("setup");
    const setup = page.locator(".dz-setup");
    await setup.getByLabel("Token addresses").fill([PLAN_TOKENS.ORBIT, PLAN_TOKENS.SCALED].join("\n"));
    await setup.getByRole("button", { name: "Check these 2 tokens" }).click();
    const bad = setup.getByRole("listitem", { name: "Token YLDX" });
    await bad.getByText("Plans can't buy Token-2022 interest-bearing or scaled tokens", { exact: false }).waitFor();
    expect(await bad.getAttribute("class")).toContain("dz-token-bad");
    await setup.getByText("Remove the token that fails the checks to go on.").waitFor();
    expect(await setup.getByRole("button", { name: "Review what this sets up" }).isEnabled()).toBe(false);
  });

  it("raised no page errors", () => {
    expect(errors).toEqual([]);
  });
});
