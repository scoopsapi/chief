// A wallet's first two minutes, with the agent's own findings and what it caught written into its state in the shape
// the findings engine saves (chief-eval/finding-shape.md): the strongest finding under the total in big type, two more
// under it; "Chief caught this" with the last moves, each with when, and one line of proof; on an example at 375x812,
// all of it inside the first screen, with one slim read-only line and no Check now. A wallet where nothing stands out
// says so once and shows no why line under any holding; with nothing caught the strip is hidden.
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { needsOwner } from "../../src/core/checkin";
import type { ChiefState } from "../../src/core/types";
import { DEMO_WALLET } from "../../src/web/config";
import { ORDER_EXAMPLES } from "../../src/web/ui/Orders";
import type { CaughtItem, Finding } from "../../src/web/findings";
import { startChief, type Chief } from "./support/harness";
import { openChrome } from "./support/chrome";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";

const chrome = await openChrome("first-screen.e2e.ts");
const YOU = /\b(you|your|yours)\b/i;

describe.skipIf(!chrome.available)("a wallet's first screen", { timeout: 180_000 }, () => {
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

  const iso = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString();
  const finding = (kind: Finding["kind"], rule: Finding["rule"], line: string, usd?: number): Finding => ({ kind, rule, line, figures: [], at: iso(20), ...(usd !== undefined ? { usd } : {}) });
  const FINDINGS: Finding[] = [
    finding("added_to_fallers", 2, "In the last 30 days this wallet put $4,599 into tokens after they had dropped well below its earlier buy. Those buys are worth $1,366 now.", 3233),
    finding("move_cause", 2, "BEAT is up 2,292% today (+$403). Its main pool is brand new: it opened about 5 hours ago.", 403),
    finding("hold_losers", 3, "It held losing tokens 12 hours on average, and winning ones 2.6 hours."),
  ];
  const move = (minAgo: number, symbol: string, changePct: number, why: string | null, cause: boolean): CaughtItem => ({ kind: "move", at: iso(minAgo), runId: `r-${minAgo}`, mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", symbol, changePct, windowMinutes: 15, usd: 80, why, cause });
  const CAUGHT: CaughtItem[] = [
    move(120, "BONK", 14.2, "big buys outweighed big sells: $40,000 bought against $9,000 sold in 15 minutes", true),
    { kind: "check", at: iso(60), runId: "c-60", headline: "Watched 8 holdings", cards: 0 },
    move(60 * 26, "WIF", -11, "no clear cause found", false),
    move(60 * 50, "POPCAT", 9.4, "one wallet (EkQu…ma5S) bought $1,648, 58% of the pool's trading in 15 minutes", true),
    move(60 * 70, "JUP", 6, null, false),
  ];

  /** Opens the demo once so its agent has a look saved, then writes `patch` into its state (the page away meanwhile). */
  async function demoWith(patch: (s: ChiefState) => ChiefState) {
    await page.goto("about:blank");
    await chief.waitForState(DEMO_WALLET, (s) => s.status === "idle" && !!s.lastRun, 60_000);
    for (let tries = 1; ; tries++) {
      try {
        await chief.patchState(DEMO_WALLET, patch);
        return;
      } catch (e) {
        if (tries >= 3 || !/active references/.test((e as Error).message)) throw e;
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }
  const headline = () => page.locator(".hero .headline");
  const strip = () => page.locator(".hero section.caught");

  it("on a 375x812 phone: the total, the headline finding and the caught strip, all on the first screen", async () => {
    await standardWallet(world, DEMO_WALLET);
    await fresh(375, 812);
    await page.goto(`${chief.url.origin}/?w=${DEMO_WALLET}`);
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 30_000 });
    await demoWith((s) => ({ ...s, findings: { at: iso(20), items: FINDINGS }, caught: CAUGHT }) as ChiefState);
    await page.goto(`${chief.url.origin}/?w=${DEMO_WALLET}`);
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 30_000 });

    // The headline: the strongest finding in big type, the other two under it (all three the agent saves), dollars in
    // bold. Nothing is left to grow into, so there is no "See all findings".
    await headline().locator(".hl-top").waitFor({ timeout: 20_000 });
    expect(await headline().locator(".hl-top").innerText()).toBe(FINDINGS[0]!.line);
    expect(await headline().locator(".hl-more li").allTextContents()).toEqual([FINDINGS[1]!.line, FINDINGS[2]!.line]);
    expect(await headline().locator(".hl-top .hl-usd").allTextContents()).toEqual(["$4,599", "$1,366"]);
    expect(await headline().getByRole("button", { name: "See all findings" }).count()).toBe(0);
    expect(await headline().getByRole("button", { name: "Show fewer" }).count()).toBe(0);
    const big = await headline().locator(".hl-top").evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
    const small = await headline().locator(".hl-more li").first().evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
    expect(big).toBeGreaterThan(small);
    // "Nothing needs its owner right now" is a small grey line under it.
    const status = page.locator(".hero-status");
    if (!(await status.getAttribute("class"))!.includes("has-needs")) {
      expect(await status.innerText()).toBe("Nothing needs its owner right now");
      expect(await status.getAttribute("class")).toContain("hero-status-quiet");
      expect(await status.evaluate((e) => parseFloat(getComputedStyle(e).fontSize))).toBeLessThan(small);
    }

    // Chief caught this: the last three moves, newest first, each with when; a cause only when one was found.
    await strip().waitFor();
    expect(await strip().locator("h2").innerText()).toMatch(/^chief caught this$/i);
    const lines = await strip().locator(".caught-line").allTextContents();
    expect(lines).toEqual([
      "BONK +14% in 15 min: Big buys outweighed big sells: $40,000 bought against $9,000 sold in 15 minutes",
      "WIF −11% in 15 min",
      "POPCAT +9.4% in 15 min: One wallet (EkQu…ma5S) bought $1,648, 58% of the pool's trading in 15 minutes",
    ]);
    expect(await strip().locator(".caught-t").allTextContents()).toEqual(["2 h ago", "26 h ago", "2 d ago"]);
    expect(await strip().locator(".caught-proof").innerText()).toMatch(/^(Checked \d+ times since|First checked) /);
    expect(await strip().innerText()).not.toMatch(YOU);
    expect(await headline().innerText()).not.toMatch(YOU);

    // The example's furniture: one slim read-only line, no Check now, no free-to-open note, no watch line repeat.
    expect(await page.locator(".look-slim").innerText()).toMatch(/^An example wallet, read-only\.\s*Connect yours$/);
    expect(await page.locator(".look-banner").count()).toBe(0);
    expect(await page.getByRole("button", { name: "Check now" }).count()).toBe(0);
    expect(await page.locator(".wallet-view").getByText("Example wallets are free to open.").count()).toBe(0);

    // All of it inside the first 812 pt, in order: total, headline, strip.
    const bottom = async (sel: string) => {
      const b = (await page.locator(sel).first().boundingBox())!;
      return b.y + b.height;
    };
    expect(await bottom(".holdings-total")).toBeLessThan(await bottom(".hero .headline"));
    expect(await bottom(".hero .headline")).toBeLessThan(await bottom(".hero section.caught"));
    expect(await bottom(".hero section.caught")).toBeLessThanOrEqual(812);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    // CAPTURE=<dir> saves the first screen, for a look by eye.
    if (process.env.CAPTURE) await page.screenshot({ path: `${process.env.CAPTURE}/first-screen-375.png` });
  });

  it("on a desktop: the headline and the strip on the first screen; the side column says what alerts are (never None yet) and has one line of activity", async () => {
    await fresh(1440, 900);
    await page.goto(`${chief.url.origin}/?w=${DEMO_WALLET}`);
    await strip().waitFor({ timeout: 30_000 });
    const b = (await strip().boundingBox())!;
    expect(b.y + b.height).toBeLessThanOrEqual(900);
    // An example has no alerts of its own: the fold says what alerts are, in the alert sheet's own examples, and how
    // to set one; it never reads "None yet" and offers no Add an alert here.
    const alerts = page.locator("details.works-alerts");
    expect(await alerts.count()).toBe(1);
    expect(await alerts.locator("summary").innerText()).toMatch(/Alerts\s+On your own wallet/);
    expect(await alerts.locator("summary").innerText()).not.toMatch(/None yet/);
    await alerts.locator("summary").click();
    expect(await alerts.locator(".works-p").innerText()).toBe("On your own wallet you tell Chief what to watch for, in your own words. It checks every 4 hours, and right away on a sharp move.");
    expect(await alerts.locator(".works-examples li").allInnerTexts()).toEqual([...ORDER_EXAMPLES]);
    expect(await alerts.getByRole("button", { name: "Add an alert" }).count()).toBe(0);
    await alerts.getByRole("button", { name: "Connect yours" }).waitFor();
    await alerts.locator("summary").click();
    await page.locator(".activity-proof .activity-line").waitFor();
    expect(await page.locator(".activity-proof .activity-line").innerText()).toMatch(/^Chief (first checked this wallet at .+|checked this wallet \d+ times since .+)\.$/);
    expect(await page.locator(".activity-proof .strip").count()).toBe(0);
    if (process.env.CAPTURE) await page.screenshot({ path: `${process.env.CAPTURE}/first-screen-1440.png` });
  });

  it("nothing stands out: never above cards that need the owner; with none, said once and no why line under any holding; nothing caught: no strip", async () => {
    const quiet = finding("quiet", 0, "Nothing stands out in this wallet today. It holds $5,844, all in SOL.");
    // With cards that need its owner open: the status line leads, no quiet headline above them.
    await demoWith((s) => ({ ...s, findings: { at: iso(20), items: [quiet] }, caught: CAUGHT.filter((c) => c.kind === "check") }) as ChiefState);
    const withNeeds = (await chief.state(DEMO_WALLET)).cards.filter((c) => c.status === "open" && needsOwner(c)).length;
    await fresh(375, 812);
    if (withNeeds > 0) {
      await page.goto(`${chief.url.origin}/?w=${DEMO_WALLET}`);
      await page.locator(".hero-status.has-needs").waitFor({ timeout: 30_000 });
      expect(await page.locator(".hero-status").innerText()).toBe(`${withNeeds} thing${withNeeds > 1 ? "s" : ""} need${withNeeds > 1 ? "" : "s"} its owner`);
      expect(await headline().count()).toBe(0);
      expect(await page.getByText("Nothing stands out", { exact: false }).count()).toBe(0);
      await page.goto("about:blank");
    }
    // With none: the quiet line, once.
    await demoWith((s) => ({ ...s, cards: s.cards.filter((c) => !needsOwner(c)) }) as ChiefState);
    await page.goto(`${chief.url.origin}/?w=${DEMO_WALLET}`);
    await headline().locator(".hl-top").waitFor({ timeout: 30_000 });
    expect(await headline().getAttribute("class")).toContain("headline-quiet");
    expect(await headline().innerText()).toBe(quiet.line);
    expect(await page.getByText("Nothing stands out", { exact: false }).count()).toBe(1);
    expect(await strip().count()).toBe(0);
    await page.locator(".holding").first().waitFor();
    expect(await page.locator(".h-why-peek").count()).toBe(0);
  });

  it("raised no page errors", () => {
    expect(errors).toEqual([]);
  });
});
