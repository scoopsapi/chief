// Setup on the real page (/danger), in Chrome, against the built Worker with its FollowDesk and the stand-in chain, with
// a wallet that behaves like Phantom: before signing, it simulates the transaction against the (fake) chain as it is
// now and refuses one that fails, its error an Error whose message is "[object Object]" (the wallet's own words are
// underneath). The old way (all four signed first) is refused by that wallet at step 2, as on the owner's iPhone; the
// page's new way, one step signed, sent and confirmed at a time, goes through; a new visit after step 2 carries on at
// step 3; a moved Squads index makes the wallet refuse step 1, the page says so in the wallet's words, and "Try step 1
// again" builds it at the new index. With FOLLOW_SHOTS_DIR set, each step's page is saved as a screenshot there.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ACCEPT_PHRASE, SETUP_STEPS } from "../../src/core/follow/contract";
import { FakeFollowChain } from "../../src/core/follow/fakeChain";
import { openChrome } from "./support/chrome";
import { installWallet } from "./support/fake-wallet";
import { installFollowWorld, newChiefKey, type FollowWorld } from "./support/follow";
import { startChief, type Chief } from "./support/harness";
import { newKey, type TestKey } from "./support/keys";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";

const chrome = await openChrome("follow-setup-page.e2e.ts");
const SHOTS = process.env.FOLLOW_SHOTS_DIR ?? "";

describe.skipIf(!chrome.available)("setup on the page, one step at a time, with a wallet that simulates as it signs", () => {
  let chief: Chief;
  const world = new World();
  let fw: FollowWorld;
  let chiefAddress = "";
  const owners: TestKey[] = [];
  let context: BrowserContext;
  let page: Page;
  const errors: string[] = [];

  beforeAll(async () => {
    for (let i = 0; i < 4; i++) owners.push(await newKey());
    const ck = await newChiefKey();
    chiefAddress = ck.address;
    fw = installFollowWorld(world, ck.address);
    chief = await startChief(world, { secrets: { FOLLOW_WALLETS: owners.map((o) => o.address).join(","), FOLLOW_CHIEF_KEY: ck.secret, FOLLOW_FAKE_CHAIN: "1" } });
    if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  });
  afterAll(async () => {
    await chief?.close();
    await chrome.close();
  });
  beforeEach(async () => {
    ({ context, page } = await chrome.freshPage({ viewport: { width: 430, height: 1300 } }));
    page.on("pageerror", (e) => errors.push(e.message));
    return async () => {
      await context.close();
    };
  });

  const shot = async (name: string) => {
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `setup-${name}.png`), fullPage: true });
  };

  /** Signs in with the Phantom-like wallet, opens /danger, accepts the warning: the setup form is showing. */
  async function toSetup(key: TestKey) {
    await standardWallet(world, key.address);
    const wallet = await installWallet(page, [key], { simulate: (tx) => fw.simulateNow(tx) });
    await openDanger(key);
    await page.locator("#dz-breakout").getByRole("button", { name: "Follow Breakout", exact: true }).click();
    const gate = page.locator(".dz-gate");
    await gate.waitFor();
    await gate.getByRole("checkbox").check();
    await gate.getByLabel("Type the sentence exactly").fill(ACCEPT_PHRASE);
    await gate.getByRole("button", { name: "Accept" }).click();
    await page.getByRole("heading", { name: "Set up your follow account" }).waitFor();
    return wallet;
  }
  /** Signs in (the wallet connects on a fresh page, as Phantom's browser does) and opens Breakout from the header link. */
  async function openDanger(key: TestKey) {
    // The landing shows "Sign in" until /api/me answers; with a session it then swaps the button for "Signed in as…".
    // Clicking before that answer raced it (the button was detached for good), so wait for the answer first.
    const me = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/me");
    await page.goto(chief.url.href);
    await me;
    await page.getByRole("button", { name: "Sign in with Test Wallet" }).click();
    await page.waitForURL((u) => u.searchParams.get("w") === key.address);
    const link = page.locator("header.top a.dz-link");
    await link.waitFor({ timeout: 15_000 });
    await link.click();
    await page.waitForURL((u) => u.pathname === "/danger");
    // The Danger Zone is one page: Breakout's tile scrolls to its chapter.
    await page.locator("a.dz-card", { hasText: "Follow Breakout" }).click();
    await page.waitForURL((u) => u.pathname === "/danger/breakout");
  }
  const setup = () => page.locator(".dz-setup");
  const stepStatus = (n: number) => setup().locator(`.dz-step[data-step="${n}"] .dz-step-status`);
  async function review(deposit = "20") {
    await setup().getByLabel("Deposit in dollars of USDC").fill(deposit);
    await setup().getByRole("button", { name: "Review what this sets up" }).click();
    await setup().getByLabel("Setup steps").waitFor();
  }
  async function signStep(n: number) {
    if (n === 1) {
      await setup().getByRole("button", { name: "Set it up" }).click();
      await page.getByRole("button", { name: `Yes, sign step 1 of ${SETUP_STEPS}` }).click();
    } else await setup().getByRole("button", { name: new RegExp(`^Sign step ${n} of ${SETUP_STEPS}`) }).click();
    await expect.poll(() => stepStatus(n).textContent(), { timeout: 30_000 }).toBe("Confirmed");
  }

  it("the old way: a wallet that simulates as it signs refuses step 2 of four built at once (step 1's account isn't on chain)", async () => {
    const key = owners[0];
    const wallet = await toSetup(key);
    // All four, built at once from the same chain the Worker sees.
    const chain = new FakeFollowChain({
      blockhash: async () => ({ blockhash: world.blockhash, lastValidBlockHeight: 359000150n }),
      balances: async () => ({}),
      flagged: async (a) => (world.wallets.get(a)?.accounts ?? []).some((x) => (x.amount ?? 0n) > 0n),
      squadsIndex: async () => fw.squads,
    });
    const { transactions } = await chain.setup({ owner: key.address, chiefKey: chiefAddress, depositUsdcRaw: 20_000_000n, usdcDailyCapUsd: 15, perSwapMaxUsd: 5 });
    // The page's wallet, asked to sign them in order before any is sent (what the old page did).
    const results = await page.evaluate(async (txs) => {
      // The injected wallet, asked for the way the page's wallet library finds it.
      type W = { features: Record<string, { connect?: () => Promise<{ accounts: unknown[] }>; signTransaction?: (i: unknown) => Promise<unknown> }> };
      const w = await new Promise<W>((r) => window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: { register: (x: W) => r(x) } })));
      const { accounts } = await w.features["standard:connect"].connect!();
      const out: string[] = [];
      for (const t of txs) {
        try {
          await w.features["solana:signTransaction"].signTransaction!({ account: accounts[0], transaction: Uint8Array.from(atob(t), (c) => c.charCodeAt(0)) });
          out.push("signed");
        } catch (e) {
          const err = e as Error & { error?: { message?: string } };
          out.push(`refused: ${err.message} / ${err.error?.message ?? ""}`);
        }
      }
      return out;
    }, transactions);
    expect(results[0]).toBe("signed");
    expect(results[1]).toMatch(/^refused: \[object Object\] \/ .*AccountNotInitialized/);
    expect(results[2]).toMatch(/AccountNotInitialized/);
    expect(wallet.simulationRefusals.length).toBeGreaterThanOrEqual(2);
    // This test is quick, and its owner's sign-in run (the hourly check, heavy with the standard wallet) is still going
    // when it ends. In Miniflare, closing this page while that run is going has stalled the next test's first setup
    // request (never answered, no outside call made; not seen with Node-only requests, nor once the run is over).
    // Not understood yet: the run is let finish here so the next test starts clean.
    await chief.waitForState(key.address, (s) => s.status === "idle" && !!s.lastRun && (s.lastRun.stage === "done" || s.lastRun.stage === "failed"), 60_000);
  });

  it("the new way: each step signed, sent and confirmed before the next; the page shows each step's progress", async () => {
    const key = owners[1];
    const wallet = await toSetup(key);
    await review();
    expect(await stepStatus(1).textContent()).toBe("Next");
    expect(await stepStatus(2).textContent()).toBe("Waiting");
    await shot("1-review");
    await setup().getByRole("button", { name: "Set it up" }).click();
    await page.getByRole("alertdialog", { name: /Are you sure\? Set up/ }).getByText("one at a time: each is sent and confirmed on Solana before the next is built").waitFor();
    await shot("2-are-you-sure");
    await page.getByRole("button", { name: `Yes, sign step 1 of ${SETUP_STEPS}` }).click();
    await expect.poll(() => stepStatus(1).textContent(), { timeout: 30_000 }).toBe("Confirmed");
    expect(await stepStatus(2).textContent()).toBe("Next");
    await shot("3-step-1-confirmed");
    for (const n of [2, 3]) {
      await signStep(n);
      await shot(`${n + 2}-step-${n}-confirmed`);
    }
    await setup().getByRole("button", { name: /^Sign step 4 of 4/ }).click();
    await setup().getByText("Done: your follow account is set up on Solana").waitFor({ timeout: 30_000 });
    expect(await setup().locator('a[href^="https://solscan.io/tx/"]').count()).toBe(4);
    await shot("6-done");
    expect(wallet.simulationRefusals).toEqual([]);
    expect(wallet.signedTransactions).toHaveLength(4);
    await setup().getByRole("button", { name: "Go to the account" }).click();
    await expect.poll(() => page.locator("#dz-breakout").locator(".dz-ch-pill").textContent(), { timeout: 30_000 }).toBe("Following");
    expect(errors).toEqual([]);
  });

  it("a new visit after step 2 carries on at step 3, read from the chain", async () => {
    const key = owners[2];
    await toSetup(key);
    await review("30");
    await signStep(1);
    await signStep(2);
    // Leave, and come back later: a new visit (no session left: its cookie is cleared) signs in again.
    await page.goto("about:blank");
    await context.clearCookies();
    await openDanger(key);
    // The chapter says the setup is under way; carrying on opens it at the next step, read from the chain.
    await page.locator("#dz-breakout").getByText("Your setup is under way: 2 of 4 steps are on Solana.", { exact: false }).waitFor();
    await page.locator("#dz-breakout").getByRole("button", { name: "Carry on setting up" }).click();
    await setup().getByLabel("Setup steps").waitFor();
    expect(await stepStatus(1).textContent()).toBe("Confirmed");
    expect(await stepStatus(2).textContent()).toBe("Confirmed");
    expect(await stepStatus(3).textContent()).toBe("Next");
    expect(await setup().getByLabel("Deposit in dollars of USDC").count()).toBe(0); // the amounts are fixed now
    expect(await setup().textContent()).toContain("$30.00 of USDC");
    await shot("7-resumed-after-step-2");
    await signStep(3);
    await setup().getByRole("button", { name: /^Sign step 4 of 4/ }).click();
    await setup().getByText("Done: your follow account is set up on Solana").waitFor({ timeout: 30_000 });
  });

  it("Squads' index moved before step 1 was signed: the wallet refuses, the page says which step in the wallet's own words, and trying again builds step 1 anew", async () => {
    const key = owners[3];
    const wallet = await toSetup(key);
    await review();
    fw.squads += 1n; // another smart account took the index step 1 was built for
    await setup().getByRole("button", { name: "Set it up" }).click();
    await page.getByRole("button", { name: `Yes, sign step 1 of ${SETUP_STEPS}` }).click();
    const failure = setup().locator(".notsent");
    await failure.waitFor({ timeout: 30_000 });
    expect(await failure.locator(".notsent-h").textContent()).toBe("Step 1 of 4: Not signed: nothing was sent");
    const why = (await failure.locator(".notsent-why").textContent()) ?? "";
    expect(why).toMatch(/index moved/);
    expect(why).not.toContain("[object Object]");
    expect(await stepStatus(1).textContent()).toBe("Failed");
    await shot("8-step-1-failed-wallet-words");
    expect(wallet.simulationRefusals).toHaveLength(1);
    await setup().getByRole("button", { name: "Try step 1 again" }).click();
    await expect.poll(() => stepStatus(1).textContent(), { timeout: 30_000 }).toBe("Confirmed");
    await signStep(2);
    await signStep(3);
    await setup().getByRole("button", { name: /^Sign step 4 of 4/ }).click();
    await setup().getByText("Done: your follow account is set up on Solana").waitFor({ timeout: 30_000 });
  });
});
