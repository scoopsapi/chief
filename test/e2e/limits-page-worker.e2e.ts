// "Change limits" on the real page (/danger), in Chrome, against the built Worker with its FollowDesk and the stand-in
// chain, through src/web/api.ts, with a wallet that simulates as it signs (as Phantom does): the owner opens the Manage
// sheet, changes the limits, signs once, and the page and the server both show the new limits. Same setup as
// follow-setup-page.e2e.ts (skipped without Chrome).
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ACCEPT_PHRASE, ACCEPT_VERSION, type FollowState } from "../../src/core/follow/contract";
import { fakeEffect } from "../../src/core/follow/fakeChain";
import { openChrome } from "./support/chrome";
import { installWallet } from "./support/fake-wallet";
import { installFollowWorld, newChiefKey, type FollowWorld } from "./support/follow";
import { startChief, type Chief } from "./support/harness";
import { newKey, signWire, type TestKey } from "./support/keys";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";

const chrome = await openChrome("limits-page-worker.e2e.ts");

describe.skipIf(!chrome.available)("Change limits on the page, through the Worker", () => {
  let chief: Chief;
  const world = new World();
  let fw: FollowWorld;
  let owner: TestKey;
  let context: BrowserContext;
  let page: Page;
  const errors: string[] = [];

  beforeAll(async () => {
    owner = await newKey();
    const ck = await newChiefKey();
    fw = installFollowWorld(world, ck.address);
    chief = await startChief(world, { secrets: { FOLLOW_WALLETS: owner.address, FOLLOW_CHIEF_KEY: ck.secret, FOLLOW_FAKE_CHAIN: "1" } });
  });
  afterAll(async () => {
    await chief?.close();
    await chrome.close();
  });
  beforeEach(async () => {
    ({ context, page } = await chrome.freshPage({ viewport: { width: 1280, height: 1000 } }));
    page.on("pageerror", (e) => errors.push(e.message));
    return async () => {
      await context.close();
    };
  });

  type Progress = { setupId: string; next: { index: number; transaction: string } | null };
  /** The account set up through the routes ($25 a swap, $50 a day), as the page would have. */
  async function setUp(cookie: string) {
    expect((await chief.post("/api/follow/accept", { version: ACCEPT_VERSION, typed: ACCEPT_PHRASE }, cookie)).status).toBe(200);
    let p = (await chief.post<Progress>("/api/follow/setup", { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25 }, cookie)).body;
    while (p.next) p = (await chief.post<Progress>("/api/follow/setup/step", { setupId: p.setupId, index: p.next.index, signedTransaction: await signWire(p.next.transaction, owner) }, cookie)).body;
  }

  it("changes the limits with one signature in the wallet; the server's account carries them", async () => {
    const { cookie } = await chief.signIn(owner);
    await setUp(cookie);
    await standardWallet(world, owner.address);
    const wallet = await installWallet(page, [owner], { simulate: (tx) => fw.simulateNow(tx) });
    const me = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/me");
    await page.goto(chief.url.href);
    await me;
    await page.getByRole("button", { name: "Connect Test Wallet" }).click();
    await page.waitForURL((u) => u.searchParams.get("w") === owner.address);
    await page.goto(new URL("/danger/breakout", chief.url).href);
    const chapter = page.locator("#dz-breakout");
    await chapter.getByRole("button", { name: "Manage", exact: true }).click();
    const panel = page.locator('[data-sheet="manage-breakout"] .dz-limits');
    await panel.waitFor();
    expect(await panel.locator(".dz-text").textContent()).toBe("$25.00 a swap and $50.00 of buys a day, enforced on the blockchain. Sales back into USDC are never capped.");
    await panel.getByRole("button", { name: "Change limits" }).click();
    await panel.getByLabel("Most per swap ($)").fill("40");
    await panel.getByLabel("Most bought a day ($)").fill("100");
    await panel.getByRole("button", { name: "Review" }).click();
    await page.getByRole("button", { name: "Yes, change them and sign" }).click();
    await panel.locator(".dz-note").waitFor({ timeout: 30_000 });
    expect(await panel.locator(".dz-note").textContent()).toBe('Done: the limits on chain are now $40.00 a swap and $100.00 a day.Your own settings were not raised. To buy more, raise them under "How much Chief copies".');
    await expect.poll(() => panel.locator(".dz-text").textContent()).toBe("$40.00 a swap and $100.00 of buys a day, enforced on the blockchain. Sales back into USDC are never capped.");
    // One owner signature, simulated by the wallet first; the server's account carries the new limits.
    expect(wallet.simulationRefusals).toEqual([]);
    const sent = world.sent.map((x) => fakeEffect(x.wire)).filter((e) => e?.kind === "owner" && e.action === "limits");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ part: "both", cap: "100", swap: "40" });
    const s = (await chief.call<FollowState>("/api/follow/state", { cookie })).body;
    expect(s.account).toMatchObject({ usdcDailyCapUsd: 100, perSwapMaxUsd: 40 });
    expect(errors).toEqual([]);
  });
});
