// An example's first screen shows a finding, not a shrug: its strongest finding is the headline under the total (here
// from the trading reading, the adapter's stand-in until the agent saves its own findings), and its habits are open
// from the start, under the brief on a phone and in the side column on a desktop. The owner's own wallet the same, in
// the owner's words, with the fold closed and no repeat of the headline in it. No findings: no headline. And what needs a decision is said once, by the page's own status line: the brief never counts
// cards (it is kept for hours while cards come and go).
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_WALLET, SAMPLE_WALLETS } from "../../src/web/config";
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

  it("on a phone: the demo's first finding is the headline under its total, worded for this wallet, with its habits open above the holdings", async () => {
    await standardWallet(world, DEMO_WALLET);
    ordinaryTrader(world, DEMO_WALLET);
    await fresh(375, 812);
    await page.goto(`${chief.url.origin}/?w=${DEMO_WALLET}`);
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 30_000 });
    const s = await chief.waitForState(DEMO_WALLET, (x) => x.trading?.status === "ok", 40_000);
    const findings = s.trading!.findings;
    expect(findings.length).toBe(2);
    // The headline: the first finding in big type right under the total, the second under it; inside the first screen.
    await headline().locator(".hl-top").waitFor({ timeout: 20_000 });
    expect(await headline().locator(".hl-top").innerText()).toBe(findings[0].line);
    expect(await headline().locator(".hl-more li").allTextContents()).toEqual([findings[1].line]);
    expect(await headline().innerText()).not.toMatch(YOU);
    expect(await before(".holdings-total", ".hero .headline")).toBe(true);
    const box = (await headline().boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(812);
    // "Nothing needs its owner right now" is a small grey line under it, not a second headline.
    const status = page.locator(".hero-status");
    if (!(await status.getAttribute("class"))!.includes("has-needs")) expect(await status.getAttribute("class")).toContain("hero-status-quiet");
    // The habits: open from the start on an example, in the page's one column above the holdings, every finding in it.
    expect(await page.locator(".wallet-main details.works-trading").count()).toBe(1);
    expect(await page.locator(".wallet-side details.works-trading").count()).toBe(0);
    expect(await before(".hero .headline", "details.works-trading")).toBe(true);
    expect(await before("details.works-trading", ".holdings-sec")).toBe(true);
    await fold().locator('section.trading[data-status="ok"]').waitFor();
    expect(await fold().evaluate((e) => (e as HTMLDetailsElement).open)).toBe(true);
    expect(await fold().locator(".trading-line").allTextContents()).toEqual(findings.map((f) => f.line));
    expect(await peek().count()).toBe(0);
    const w = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(w).toBeLessThanOrEqual(375);
  });

  it("on a desktop: the headline finding on the first screen, the habits open in the side column", async () => {
    await fresh(1440, 900);
    await page.goto(`${chief.url.origin}/?w=${DEMO_WALLET}`);
    await headline().locator(".hl-top").waitFor({ timeout: 30_000 });
    const box = (await headline().boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(900);
    expect(await page.locator(".wallet-side details.works-trading").count()).toBe(1);
    expect(await page.locator(".wallet-main details.works-trading").count()).toBe(0);
    await page.locator(".wallet-side details.works-trading section.trading").waitFor({ timeout: 20_000 });
  });

  it("no findings, nothing new: a bot gets its plain line inside the fold, no headline and no peek", async () => {
    const sample = SAMPLE_WALLETS[2].address;
    await standardWallet(world, sample);
    botTrader(world, sample);
    await fresh(375, 812);
    await page.goto(`${chief.url.origin}/?w=${sample}`);
    await chief.waitForState(sample, (x) => x.trading?.status === "bot", 40_000);
    await fold().waitFor({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    expect(await peek().count()).toBe(0);
    // Habits alone never claim "nothing stands out": with no findings saved, there is simply no headline.
    expect(await headline().count()).toBe(0);
    expect(await fold().locator("summary > span").first().innerText()).toBe("This wallet's trading habits");
  });

  it("the owner's own wallet: the first finding in the owner's words; what needs a decision is said by the status line only", async () => {
    const k = await newKey();
    await standardWallet(world, k.address);
    ordinaryTrader(world, k.address);
    await fresh(375, 812);
    await installWallet(page, [k]);
    await page.goto(chief.url.href);
    await page.getByRole("button", { name: "Connect Test Wallet" }).click();
    await page.waitForURL((u) => u.searchParams.get("w") === k.address && u.searchParams.get("k") === "own");
    const s = await chief.waitForState(k.address, (x) => x.trading?.status === "ok" && !!x.brief, 40_000);
    await headline().locator(".hl-top").waitFor({ timeout: 20_000 });
    expect(await headline().locator(".hl-top").innerText()).toBe(s.trading!.findings[0].line);
    expect(await fold().locator("summary > span").first().innerText()).toBe("Your trading habits");
    // The fold no longer repeats the headline's line while closed.
    expect(await peek().count()).toBe(0);
    // The status line counts the open cards that need a decision; the brief never mentions cards at all.
    const needs = s.cards.filter((c) => c.status === "open" && ["revoke", "exit", "trim", "insight", "order"].includes(c.kind)).length;
    await page.locator(".brief-lines, .brief-wait, .mood-bare").first().waitFor({ timeout: 20_000 }).catch(() => {});
    const status = await page.locator(".hero-status").innerText();
    expect(status).toBe(needs ? `${needs} thing${needs > 1 ? "s" : ""} need${needs > 1 ? "" : "s"} you` : "Nothing needs you right now");
    if (await page.locator(".brief-panel").count()) expect(await page.locator(".brief-panel").innerText()).not.toMatch(/\bcards?\b|decision/i);
    for (const b of [s.brief!.lines.join(" "), ...s.brief!.facts.map((f) => f.label)]) expect(b).not.toMatch(/\bcards?\b|decision/i);
  });

  it("raised no page errors", () => {
    expect(errors).toEqual([]);
  });
});
