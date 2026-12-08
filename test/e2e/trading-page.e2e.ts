// "Your trading" on the real page, in Chrome, with a test wallet: the panel appears on your own wallet after you open
// it, each finding is one line with its numbers (and its calls under "Show the sources"), "Turn on" asks before it
// saves and then shows the order as on; a read-only look at the same wallet has no panel; a bot gets a plain line.
// Same setup as browser.e2e.ts (Chrome on this machine, skipped without it).
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openChrome } from "./support/chrome";
import { installWallet } from "./support/fake-wallet";
import { startChief, type Chief } from "./support/harness";
import { newKey, type TestKey } from "./support/keys";
import { botTrader, ordinaryTrader } from "./support/trading";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";

const chrome = await openChrome("trading-page.e2e.ts");

describe.skipIf(!chrome.available)("Your trading on the page", () => {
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

  /** Signs in from the home page; `path` "/?inside=1" opens Chief with its internals (the sources switch) shown. */
  async function signIn(key: TestKey, path = "/") {
    await installWallet(page, [key]);
    await page.goto(new URL(path, chief.url).href);
    await page.getByRole("button", { name: "Connect Test Wallet" }).click();
    await page.waitForURL((u) => u.searchParams.get("w") === key.address && u.searchParams.get("k") === "own");
  }

  /** "Chief works for you" keeps each block folded: open one by its name. */
  async function openFold(name: string) {
    const fold = page.locator("details.fold").filter({ has: page.locator("summary", { hasText: name }) });
    await fold.waitFor({ timeout: 40_000 });
    if (!(await fold.evaluate((e) => (e as HTMLDetailsElement).open))) await fold.locator("summary").first().click();
  }

  it("shows each finding with its numbers, asks before turning a suggestion on, then shows it as on", async () => {
    const A = await newKey();
    await standardWallet(world, A.address);
    ordinaryTrader(world, A.address);
    await signIn(A, "/?inside=1"); // the sources switch is one of Chief's internals, shown with ?inside=1
    await openFold("Your trading habits");
    const panel = page.locator('section.trading[data-status="ok"]');
    await panel.waitFor({ timeout: 40_000 });
    const lines = panel.locator(".trading-finding .trading-line");
    expect(await lines.count()).toBe(2);
    expect(await lines.first().textContent()).toBe("Something stood out here: 2.");
    // One plain sentence first: "30 days" at any hour of the day (the read starts at midnight UTC 30 days back; the
    // whole window was read), the trades, and SOL's move said once for the panel.
    expect(await panel.locator(".panel-sub").textContent()).toMatch(/^Your last 30 days of trading: 10 trades(, while SOL (went from \$[\d,.]+ to \$[\d,.]+ \([+−]\d+%\)|was about flat))?\.$/);
    // Under the findings: where the figures come from, whose rule a habit is, never advice.
    expect(await panel.locator(".brief-by").textContent()).toBe("From CoinGecko's record of your trades and your all-time profit and loss. What counts as a habit is Chief's own rule. Never advice to buy or sell.");
    // The sources: each number with its call.
    expect(await panel.locator(".trading-sources").count()).toBe(0);
    await page.locator("label.switch").click();
    await expect.poll(() => panel.locator(".trading-sources").first().textContent()).toContain("/onchain/wallets/{address}/pnl");
    expect(await panel.locator(".trading-sources").nth(1).textContent()).toContain("/onchain/networks/solana/wallets/{address}/trades");
    // Turn on: a confirm step first, nothing saved until Confirm.
    const first = panel.locator(".trading-finding").first();
    await first.getByRole("button", { name: /^Turn on: Tell me if anything falls 30% below what I paid$/ }).click();
    await first.getByText("I'll keep this alert").waitFor();
    expect(await first.locator(".order-preview").textContent()).toContain("If any token falls 30% below your average buy price, I'll bring you a card to sell it.");
    expect((await chief.state(A.address)).orders ?? []).toHaveLength(0);
    await first.getByRole("button", { name: "Cancel" }).click();
    expect(await first.getByText("I'll keep this alert").count()).toBe(0);
    await first.getByRole("button", { name: /^Turn on/ }).click();
    await first.getByRole("button", { name: "Confirm" }).click();
    await first.locator(".trading-on").filter({ hasText: "On" }).waitFor();
    const orders = (await chief.state(A.address)).orders ?? [];
    expect(orders.map((o) => o.rule)).toEqual([{ type: "drawdown_from_cost", scope: { kind: "any_token" }, pct: 30 }]);
    // It is an alert like any other (listed under Alerts), and stays "on" after a reload.
    await openFold("Alerts");
    await page.locator(".order-list").getByText("Tell me if anything falls 30% below what I paid").waitFor();
    await page.reload();
    await openFold("Your trading habits");
    await page.locator('section.trading[data-status="ok"] .trading-on').first().waitFor({ timeout: 20_000 });
    expect(await page.locator(".trading-finding").nth(1).getByRole("button", { name: /^Turn on/ }).count()).toBe(1);
  });

  it("a read-only look at the same wallet has no Your trading panel", async () => {
    const A = await newKey();
    await standardWallet(world, A.address);
    ordinaryTrader(world, A.address);
    await page.goto(`${chief.url.origin}/?w=${A.address}`);
    await page.locator(".brief-kicker").filter({ hasText: "read-only" }).waitFor();
    await chief.waitForState(`peek-${A.address}`, (s) => s.lastRun?.stage === "done", 30_000);
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 20_000 });
    expect(await page.locator("section.trading").count()).toBe(0);
    expect(await page.getByText("Your trading").count()).toBe(0);
  });

  it("a wallet that trades like a bot gets a plain line instead of findings", async () => {
    const B = await newKey();
    await standardWallet(world, B.address);
    botTrader(world, B.address);
    await signIn(B);
    await openFold("Your trading habits");
    const panel = page.locator('section.trading[data-status="bot"]');
    await panel.waitFor({ timeout: 40_000 });
    expect(await panel.locator(".trading-empty").textContent()).toMatch(/^Your wallet trades like a bot, about [\d,]+ trades a day/);
    expect(await panel.locator(".trading-finding").count()).toBe(0);
  });

  it("a reading saved under the old wording: no count on the fold's header, and the panel says a new reading is on its way", async () => {
    const C = await newKey();
    await standardWallet(world, C.address);
    ordinaryTrader(world, C.address);
    await signIn(C);
    await openFold("Your trading habits");
    await page.locator('section.trading[data-status="ok"]').waitFor({ timeout: 40_000 });
    const summary = page.locator("details.fold summary", { hasText: "Your trading habits" });
    await expect.poll(() => summary.textContent()).toMatch(/\d+ found/);
    // As right after a deploy: the saved reading is version 1. A failed try an hour's wait (set here) keeps the agent
    // from reading again at once, so the page shows what a visitor sees until the next reading.
    const here = page.url();
    await page.goto("about:blank");
    await chief.waitForState(C.address, (s) => s.status === "idle");
    await chief.agentKv(C.address, "tradingFailed", "1");
    await chief.agentKv(C.address, "tradingAt", new Date().toISOString());
    for (let tries = 1; ; tries++) {
      try {
        await chief.patchState(C.address, (s) => ({ ...s, trading: { ...s.trading!, v: 1 } }));
        break;
      } catch (e) {
        if (tries >= 4 || !/active references/.test((e as Error).message)) throw e;
        await new Promise((r) => setTimeout(r, 3_000));
      }
    }
    await page.goto(here);
    await openFold("Your trading habits");
    await page.locator("section.trading").getByText("Chief is reading your trades again; the new reading is on its way.").waitFor({ timeout: 40_000 });
    expect(await summary.textContent()).not.toMatch(/found/);
    expect(await page.locator(".trading-finding").count()).toBe(0);
  });

  it("raised no page errors", () => {
    expect(errors).toEqual([]);
  });
});
