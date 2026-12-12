// Cards on someone else's wallet, through the real Worker and in Chrome: an example wallet's cards are decided with the
// prompt for someone else's wallet and say "this wallet", never "you", on the page too (the card, its dollar line and
// its Why? drawer); cards saved under an earlier fingerprint are written again once at the next check, then left alone;
// and the owner's own cards are decided with the owner's prompt, as before.
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_PROMPT, SYSTEM_PROMPT_OTHER, YOU } from "../../src/core/decide";
import type { ChiefState } from "../../src/core/types";
import { SAMPLE_WALLETS } from "../../src/web/config";
import { startChief, type Chief } from "./support/harness";
import { openChrome } from "./support/chrome";
import { newKey } from "./support/keys";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";

const chrome = await openChrome("card-viewer.e2e.ts");
const world = new World();
let chief: Chief;
let context: BrowserContext | undefined;
beforeAll(async () => {
  chief = await startChief(world);
});
afterAll(async () => {
  await context?.close();
  await chief?.close();
  await chrome.close();
});

const EXAMPLE = SAMPLE_WALLETS[0].address;
const open = (s: ChiefState) => s.cards.filter((c) => c.status === "open");

describe("cards on someone else's wallet", () => {
  it("an example's cards: asked with the other prompt, and no card, fact label or dollar line says you", async () => {
    await standardWallet(world, EXAMPLE);
    const before = world.claudeRequests.length;
    expect((await chief.post<{ started: boolean }>("/api/peek", { address: EXAMPLE })).status).toBe(200);
    const s = await chief.waitForState(EXAMPLE, (x) => x.lastRun?.stage === "done" && open(x).length > 0, 40_000);
    const asked = world.claudeRequests.slice(before);
    expect(asked.length).toBeGreaterThan(0);
    for (const r of asked) expect(r.system).toBe(SYSTEM_PROMPT_OTHER);
    for (const c of open(s)) {
      expect(c.wording).toBe("claude");
      for (const t of [c.title, c.body, ...c.facts.map((f) => f.label)]) expect(t, t).not.toMatch(YOU);
    }
  });

  it("cards saved under an earlier fingerprint are written again once at the next check, then left alone", async () => {
    await chief.agentKv(EXAMPLE, "decideFingerprint", "a fingerprint saved before the deploy");
    await chief.purgeCache();
    const n0 = world.claudeRequests.length;
    const again = await chief.tick(EXAMPLE);
    expect(world.claudeRequests.length - n0).toBe(1); // one decide call, accepted the first time
    expect(world.claudeRequests.at(-1)!.system).toBe(SYSTEM_PROMPT_OTHER);
    expect(again.lastRun!.skipped.map((x) => x.reason)).not.toContain("nothing changed since the last decision, so Claude was not asked");
    await chief.purgeCache();
    const n1 = world.claudeRequests.length;
    const third = await chief.tick(EXAMPLE);
    expect(world.claudeRequests.length).toBe(n1);
    expect(third.lastRun!.skipped.map((x) => x.reason)).toContain("nothing changed since the last decision, so Claude was not asked");
  });

  it.skipIf(!chrome.available)("on the page: the example's cards, their dollar lines and their Why? drawers never say you", async () => {
    let page: Page;
    ({ context, page } = await chrome.freshPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }));
    await page.goto(`${chief.url.origin}/?w=${EXAMPLE}`);
    const cards = page.locator("#needs article.card");
    await cards.first().waitFor({ timeout: 30_000 });
    for (const b of await page.locator("#needs .card-why").all()) await b.click();
    await page.locator("#needs .why").first().waitFor();
    for (const t of await cards.allInnerTexts()) expect(t, t).not.toMatch(YOU);
    const sev = await page.locator("#needs .card-sev").allInnerTexts();
    for (const x of sev) expect(["Worth its owner's time today", "Worth its owner's time", "When its owner has a minute"]).toContain(x.trim());
    expect(await page.locator("#needs .ro-note").first().innerText()).toBe("Only this wallet's owner can act on this.");
  });

  it("the owner's own cards: the owner's prompt, as before", async () => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const before = world.claudeRequests.length;
    const { state } = await chief.signInAndFirstRun(key);
    const asked = world.claudeRequests.slice(before);
    expect(asked.length).toBeGreaterThan(0);
    for (const r of asked) expect(r.system).toBe(SYSTEM_PROMPT);
    expect(open(state).some((c) => /\byour\b/i.test(c.title + c.facts.map((f) => f.label).join(" ")))).toBe(true);
  });
});
