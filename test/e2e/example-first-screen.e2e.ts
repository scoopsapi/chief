// An example's first screen shows a finding, not a shrug: the agent's own strongest finding is the headline under the
// total (a quiet one gives way to the status line while cards need the owner). Its habits stay closed, with their count
// and first line (never the headline's own), so nothing the headline says is said again; "See trading habits" opens them
// (under the headline on a phone, in the side column on a desktop).
// The owner's own wallet the same, in the owner's words, with the fold closed and no repeat of the headline in it. A bot:
// no habits, so none leads. And what needs a decision is said once, by the page's own status line: the brief never
// counts cards (it is kept for hours while cards come and go).
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_WALLET, SAMPLE_WALLETS } from "../../src/web/config";
import type { ChiefState, Finding } from "../../src/core/types";
import { needsOwner } from "../../src/core/checkin";
import { startChief, type Chief } from "./support/harness";
import { openChrome } from "./support/chrome";
import { installWallet } from "./support/fake-wallet";
import { newKey } from "./support/keys";
import { botTrader, ordinaryTrader } from "./support/trading";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";

const chrome = await openChrome("example-first-screen.e2e.ts");
const YOU = /\b(you|your|yours)\b/i;

describe.skipIf(!chrome.available)("an example's first screen", { timeout: 180_000 }, () => {
  let chief: Chief;
  const world = new World();
  let context: BrowserContext | undefined;
  let page: Page;
  const errors: string[] = [];

  beforeAll(async () => {
    chief = await startChief(world);
  });
  afterAll(async () => {
    await context?.close();
    await chief?.close();
    await chrome.close();
  });

  async function fresh(width: number, height: number) {
    await context?.close();
    const phone = width < 600;
    ({ context, page } = await chrome.freshPage({ viewport: { width, height }, hasTouch: phone, isMobile: phone }));
    page.on("pageerror", (e) => errors.push(e.message));
  }
  const fold = () => page.locator("details.works-trading");
  const peek = () => fold().locator("summary .fold-peek");
  /** Whether `a` comes before `b` in the page. */
  const before = (a: string, b: string) => page.evaluate(([x, y]) => !!(document.querySelector(x)!.compareDocumentPosition(document.querySelector(y)!) & Node.DOCUMENT_POSITION_FOLLOWING), [a, b] as const);

  const headline = () => page.locator(".hero .headline");
  const needsOf = (s: ChiefState) => s.cards.filter((c) => c.status === "open" && needsOwner(c)).length;
  /**
   * The headline is the agent's own saved finding, as it saved it. A quiet one ("Nothing stands out ...") gives way to
   * the status line while cards need the owner.
   */
  async function agentHeadline(s: ChiefState) {
    const items = s.findings!.items;
    const quiet = items.length === 1 && items[0]!.kind === "quiet";
    if (quiet && needsOf(s) > 0) {
      await page.locator(".hero-status.has-needs").waitFor({ timeout: 20_000 });
      expect(await headline().count()).toBe(0);
      expect(await page.getByText("Nothing stands out", { exact: false }).count()).toBe(0);
    } else {
      await headline().locator(".hl-top").waitFor({ timeout: 20_000 });
      expect(await headline().locator(".hl-top").innerText()).toBe(items[0]!.line);
    }
  }
  /** Writes `patch` into an agent's state with the page away (its live socket keeps the agent from restarting). */
  async function patch(name: string, f: (s: ChiefState) => ChiefState) {
    await page.goto("about:blank");
    await chief.waitForState(name, (s) => s.status === "idle");
    for (let tries = 1; ; tries++) {
      try {
        return await chief.patchState(name, f);
      } catch (e) {
        if (tries >= 3 || !/active references/.test((e as Error).message)) throw e;
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }

  it("on a phone: the agent's own finding is the headline under the demo's total, worded for this wallet; its habits stay closed, and See trading habits opens them", async () => {
    await standardWallet(world, DEMO_WALLET);
    ordinaryTrader(world, DEMO_WALLET);
    await fresh(375, 812);
    await page.goto(`${chief.url.origin}/?w=${DEMO_WALLET}`);
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 30_000 });
    const s = await chief.waitForState(DEMO_WALLET, (x) => x.trading?.status === "ok" && !!x.findings && x.status === "idle", 40_000);
    const habits = s.trading!.findings;
    expect(habits.length).toBe(2);
    // What the agent saved, as it saved it (in this fake world its two habits are not headline rules: quiet).
    await agentHeadline(s);
    // No habit is in the headline, so the habits stay closed: never an open "2 found" beside "Nothing stands out". The
    // fold says how many, and its first line.
    await fold().waitFor({ timeout: 20_000 });
    expect(await fold().evaluate((e) => (e as HTMLDetailsElement).open)).toBe(false);
    expect(await fold().locator("summary .fold-sum").innerText()).toBe("2 found");
    expect(await peek().innerText()).toBe(`${habits[0]!.line} See all 2`);

    // A habit that is a headline finding: what a real look saves for a trader who added to fallers, written into the
    // demo's state (the reading with that habit, and the finding the agent makes of it). The headline under the total,
    // in big type, in this wallet's words, inside the first screen; the habits closed, so the headline's habit is not
    // said twice (Dec 12: open, they listed it again under the headline).
    const at = new Date(Date.now() - 20 * 60_000).toISOString();
    const lead: Finding = { kind: "added_to_fallers", rule: 2, line: "In the last 30 days this wallet put $4,599 into tokens after they had dropped well below its earlier buy. Those buys are worth $1,366 now.", figures: [], at, usd: 3233 };
    const fallers = { id: "added_to_fallers" as const, line: "This wallet put money into tokens after they had dropped; those buys are worth less now.", facts: [] };
    await patch(DEMO_WALLET, (x) => ({ ...x, trading: { ...x.trading!, findings: [fallers, ...x.trading!.findings] }, findings: { at, items: [lead] } }));
    const all = [fallers, ...habits];
    await page.goto(`${chief.url.origin}/?w=${DEMO_WALLET}`);
    await headline().locator(".hl-top").waitFor({ timeout: 30_000 });
    expect(await headline().locator(".hl-top").innerText()).toBe(lead.line);
    expect(await headline().innerText()).not.toMatch(YOU);
    expect(await before(".holdings-total", ".hero .headline")).toBe(true);
    const box = (await headline().boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(812);
    // The habits: closed, in the page's one column above the holdings, with their count and no peek (their first is
    // the headline's own habit).
    expect(await page.locator(".wallet-main details.works-trading").count()).toBe(1);
    expect(await page.locator(".wallet-side details.works-trading").count()).toBe(0);
    expect(await before(".hero .headline", "details.works-trading")).toBe(true);
    expect(await before("details.works-trading", ".holdings-sec")).toBe(true);
    await fold().waitFor();
    await page.waitForTimeout(1000);
    expect(await fold().evaluate((e) => (e as HTMLDetailsElement).open)).toBe(false);
    expect(await fold().locator("summary .fold-sum").innerText()).toBe(`${all.length} found`);
    expect(await peek().count()).toBe(0);
    expect(await page.locator("main").innerText()).not.toContain(fallers.line);
    // Two of them are findings the headline doesn't show: "See trading habits" opens the habits, every one in them.
    await headline().getByRole("button", { name: "See trading habits" }).click();
    await expect.poll(() => fold().evaluate((e) => e.getBoundingClientRect().top), { timeout: 5_000 }).toBeLessThan(812);
    expect(await fold().evaluate((e) => (e as HTMLDetailsElement).open)).toBe(true);
    await fold().locator('section.trading[data-status="ok"]').waitFor();
    expect(await fold().locator(".trading-line").allTextContents()).toEqual(all.map((f) => f.line));
    const w = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(w).toBeLessThanOrEqual(375);
  });

  it("on a desktop: the headline finding on the first screen, the habits closed in the side column", async () => {
    await fresh(1440, 900);
    await page.goto(`${chief.url.origin}/?w=${DEMO_WALLET}`);
    await headline().locator(".hl-top").waitFor({ timeout: 30_000 });
    const box = (await headline().boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(900);
    expect(await page.locator(".wallet-side details.works-trading").count()).toBe(1);
    expect(await page.locator(".wallet-main details.works-trading").count()).toBe(0);
    await page.locator(".wallet-side details.works-trading").waitFor({ timeout: 20_000 });
    await page.waitForTimeout(1000);
    expect(await page.locator(".wallet-side details.works-trading").evaluate((e) => (e as HTMLDetailsElement).open)).toBe(false);
  });

  it("a bot: its plain line inside the fold and no peek; the headline is only what the agent saved", async () => {
    const sample = SAMPLE_WALLETS[2].address;
    await standardWallet(world, sample);
    botTrader(world, sample);
    await fresh(375, 812);
    await page.goto(`${chief.url.origin}/?w=${sample}`);
    const s = await chief.waitForState(sample, (x) => x.trading?.status === "bot" && !!x.findings && x.status === "idle", 40_000);
    await fold().waitFor({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    expect(await peek().count()).toBe(0);
    expect(await fold().locator("summary > span").first().innerText()).toBe("This wallet's trading habits");
    // A bot's habits are never read, so none can lead: whatever leads is the agent's own finding on the holdings.
    expect(s.findings!.items.every((f) => !["added_to_fallers", "rebuy_after_loss", "hold_losers"].includes(f.kind))).toBe(true);
    await agentHeadline(s);
  });

  it("the owner's own wallet: the agent's finding in the owner's words; what needs a decision is said by the status line only", async () => {
    const k = await newKey();
    await standardWallet(world, k.address);
    ordinaryTrader(world, k.address);
    await fresh(375, 812);
    await installWallet(page, [k]);
    await page.goto(chief.url.href);
    await page.getByRole("button", { name: "Connect Test Wallet" }).click();
    await page.waitForURL((u) => u.searchParams.get("w") === k.address && u.searchParams.get("k") === "own");
    const s = await chief.waitForState(k.address, (x) => x.trading?.status === "ok" && !!x.brief && !!x.findings && x.status === "idle", 40_000);
    // The owner's words: "you" and "your wallet", never "this wallet".
    for (const f of s.findings!.items) expect(f.line).not.toMatch(/\bthis wallet\b/i);
    expect(s.findings!.items.map((f) => f.line).join(" ")).toMatch(/\byour?\b/i);
    await agentHeadline(s);
    expect(await fold().locator("summary > span").first().innerText()).toBe("Your trading habits");
    // The fold no longer repeats a headline line while closed.
    expect(await peek().count()).toBe(s.findings!.items.some((f) => f.line === s.trading!.findings[0]!.line) ? 0 : 1);
    // The status line counts the open cards that need a decision; the brief never mentions cards at all.
    const needs = needsOf(s);
    const status = await page.locator(".hero-status").innerText();
    expect(status).toBe(needs ? `${needs} thing${needs > 1 ? "s" : ""} need${needs > 1 ? "" : "s"} you` : "Nothing needs you right now");
    if (await page.locator(".brief-panel").count()) expect(await page.locator(".brief-panel").innerText()).not.toMatch(/\bcards?\b|decision/i);
    for (const b of [s.brief!.lines.join(" "), ...s.brief!.facts.map((f) => f.label)]) expect(b).not.toMatch(/\bcards?\b|decision/i);

    // A reading with nothing in it: the owner's fold stays, with a plain line and no "0 found" (Dec 12, polish).
    const mine = page.url();
    await patch(k.address, (x) => ({ ...x, trading: { ...x.trading!, findings: [] } }));
    await page.goto(mine);
    await fold().waitFor({ timeout: 30_000 });
    await expect.poll(() => peek().innerText().catch(() => ""), { timeout: 20_000 }).toBe("Nothing stands out in your trades right now.");
    expect(await fold().locator("summary .fold-sum").count()).toBe(0);
  });

  it("someone else's wallet whose reading has nothing in it: no habits fold at all, never \"0 found\"", async () => {
    await patch(DEMO_WALLET, (x) => ({ ...x, trading: { ...x.trading!, findings: [] } }));
    await fresh(1440, 900);
    await page.goto(`${chief.url.origin}/?w=${DEMO_WALLET}`);
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    expect(await fold().count()).toBe(0);
    expect(await page.getByText("0 found", { exact: false }).count()).toBe(0);
  });

  it("raised no page errors", () => {
    expect(errors).toEqual([]);
  });
});
