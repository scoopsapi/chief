// The home page's hero is a real finding, never made-up numbers: the default example wallet's headline finding, said
// to be from a real wallet Chief watches, with when Chief made it and "See this wallet". The Worker serves it from the
// example agents' saved state only (GET /api/public/example-finding): it starts no look, calls no outside service, and
// is cached for minutes. The card sits in a phone picture of that wallet as its own page shows it: the same total, the
// same change today and its largest holdings, from the same saved state, never made up. (home-front.e2e.ts has the
// neutral line shown before any example has a finding.)
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_WALLET } from "../../src/web/config";
import { headlineOf, type Finding } from "../../src/web/findings";
import { money, pct, shortAddr, signedMoney } from "../../src/web/ui/format";
import { splitHoldings } from "../../src/web/ui/spam";
import { startChief, type Chief } from "./support/harness";
import { openChrome } from "./support/chrome";
import { ordinaryTrader } from "./support/trading";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";

const chrome = await openChrome("home-hero.e2e.ts");

describe.skipIf(!chrome.available)("the home page's real finding", { timeout: 150_000 }, () => {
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

  it("shows the default example's headline finding with its time, read from saved state only, and opens that wallet", async () => {
    // The demo is opened once (its look and its trading reading), so its agent has a finding saved. The home page is
    // not visited before this: the Worker caches the answer for minutes.
    await standardWallet(world, DEMO_WALLET);
    ordinaryTrader(world, DEMO_WALLET);
    await fresh(1440, 900);
    await page.goto(`${chief.url.origin}/?w=${DEMO_WALLET}`);
    await chief.waitForState(DEMO_WALLET, (x) => x.status === "idle" && x.trading?.status === "ok" && !!x.findings && !!x.lastRun, 60_000);
    await page.goto("about:blank");
    // In the fake world nothing stands out in the demo (its saved finding is quiet, which the hero skips). Its finding
    // as a real look would save it, written into its state: the line the hero must show.
    const at = new Date(Date.now() - 20 * 60_000).toISOString();
    const finding: Finding = { kind: "added_to_fallers", rule: 2, line: "In the last 30 days this wallet put $4,599 into tokens after they had dropped well below its earlier buy. Those buys are worth $1,366 now.", figures: [], at, usd: 3233 };
    for (let tries = 1; ; tries++) {
      try {
        await chief.patchState(DEMO_WALLET, (x) => ({ ...x, findings: { at, items: [finding] } }));
        break;
      } catch (e) {
        if (tries >= 3 || !/active references/.test((e as Error).message)) throw e;
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
    const s = await chief.state(DEMO_WALLET);
    const top = headlineOf(s)!.items[0]!.line;
    expect(top).toBe(finding.line);

    // The read itself: no look started, no outside call, cached.
    const mark = world.mark();
    const r = await chief.fetch("/api/public/example-finding");
    expect(r.status).toBe(200);
    // A found finding: kept 5 minutes here, and the header says no more than that.
    const maxAge = Number(r.headers.get("cache-control")?.match(/^public, max-age=(\d+)$/)?.[1]);
    expect(maxAge).toBeGreaterThan(290);
    expect(maxAge).toBeLessThanOrEqual(300);
    const body = (await r.json()) as { finding: { wallet: string; line: string; at: string | null; portfolio: { valueUsd: number | null; change24hPct: number | null; change24hUsd?: number | null; noChange24h?: number; holdings: { mint: string; valueUsd: number | null }[] } | null } | null };
    expect(body.finding).toEqual({ wallet: DEMO_WALLET, line: top, at: expect.any(String), portfolio: expect.any(Object) });
    // The portfolio is the saved one: the same total, change and holdings, and nothing the picture has no use for.
    const saved = s.portfolio!;
    const sent = body.finding!.portfolio!;
    expect(sent.valueUsd).toBe(saved.valueUsd);
    expect(sent.change24hPct).toBe(saved.change24hPct);
    // Today's change in dollars (each holding's own, summed) and how many holdings have none: the phone's line is the page's.
    expect(sent.change24hUsd).toBe(saved.change24hUsd);
    expect(sent.noChange24h).toBe(saved.noChange24h);
    expect("change24hUsd" in saved && "noChange24h" in saved).toBe(true);
    expect(sent.holdings.map((h) => [h.mint, h.valueUsd])).toEqual(saved.holdings.map((h) => [h.mint, h.valueUsd]));
    expect(JSON.stringify(sent)).not.toMatch(/callIds|maxSellRaw|avgBuyUsd":\d/);
    // Hidden rows are never sent: an empty list when the agent split them off, nothing otherwise.
    expect((sent as { hidden?: unknown[] }).hidden ?? []).toEqual([]);
    // A look reads the wallet's accounts from Helius and writes a run; the read did neither. (The price watch may poll
    // CoinGecko on its own meanwhile, so that service is not counted here.)
    expect(world.since(mark, "helius")).toEqual([]);
    const after = await chief.state(DEMO_WALLET);
    expect(after.lastRun?.id).toBe(s.lastRun?.id);
    expect(after.timeline.length).toBe(s.timeline.length);

    // The page: the finding in the hero, said to be real, with when, and the way in.
    await page.goto(chief.url.href);
    const card = page.locator("figure.real-finding");
    await card.locator(".rf-line").waitFor({ timeout: 20_000 });
    expect(await card.locator(".rf-k").innerText()).toMatch(/^from a real wallet chief watches$/i);
    expect(await card.locator(".rf-line").innerText()).toBe(top);
    expect(await card.locator(".rf-at").innerText()).toMatch(/^Chief's look from (\w{3} \d{1,2}, )?\d{1,2}:\d{2}\s?[AP]M$/);
    expect(await page.locator("figure.preview").count()).toBe(0);
    expect(await page.getByText("The numbers are made up").count()).toBe(0);
    // On the first screen of a desktop.
    const box = (await card.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(900);
    // The phone it sits in is beside the headline, its top level with the hero's first line, never low beside the
    // space under it (Dec 12).
    const phone = (await page.locator(".rf-phone .phone").boundingBox())!;
    const hero = (await page.locator(".home-hero").boundingBox())!;
    expect(Math.abs(phone.y - hero.y)).toBeLessThanOrEqual(4);
    expect(phone.y).toBeLessThan((await page.locator(".home-h").boundingBox())!.y + 40);
    // The phone shows this wallet as its own page does: the same total and change (hidden tokens left out), its short
    // address, and its largest holdings with their values.
    const split = splitHoldings(saved);
    const screen = page.locator(".rf-phone .screen");
    expect(await screen.locator(".rf-acct").innerText()).toBe(shortAddr(DEMO_WALLET));
    expect(await screen.locator(".rf-kick").innerText()).toBe("Example: a mixed portfolio");
    const phoneTotal = await screen.locator(".rf-total").innerText();
    expect(phoneTotal).toBe(money(split.totalUsd));
    // Today's change, in dollars and percent, when the saved look has one.
    const chgLine = (await screen.locator(".rf-chg").innerText()).trim();
    if (split.changePct !== null) {
      expect(chgLine).toMatch(/^[−+-]?\$[\d,.]+ \([−+-]?[\d.]+%\) today$/);
      expect(chgLine).toBe(`${signedMoney(split.todayUsd)} (${pct(split.changePct)}) today`);
    } else expect(chgLine).toBe("");
    const shown = split.shown.filter((h) => h.valueUsd !== null).slice(0, 4);
    expect(shown.length).toBeGreaterThan(0);
    const listed = screen.locator(".rf-hold");
    expect(await listed.count()).toBe(shown.length);
    expect(await listed.locator(".rf-hold-n").allInnerTexts()).toEqual(shown.map((h) => h.symbol ?? shortAddr(h.mint)));
    for (let i = 0; i < shown.length; i++) expect(await listed.nth(i).locator(".rf-hold-v").innerText()).toContain(money(shown[i]!.valueUsd));
    await card.getByRole("button", { name: "See this wallet" }).click();
    await page.waitForURL((u) => u.searchParams.get("w") === DEMO_WALLET);
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 30_000 });
    // The wallet's own page says the same total the phone showed.
    expect(await page.locator(".holdings-total").innerText()).toBe(phoneTotal);
    // And the same change today.
    if (chgLine) expect((await page.locator(".hero-chg").innerText()).trim()).toBe(chgLine);
  });

  it("on a phone: the same card, inside the page's width", async () => {
    await fresh(375, 812);
    await page.goto(chief.url.href);
    const card = page.locator("figure.real-finding");
    await card.locator(".rf-line").waitFor({ timeout: 20_000 });
    await card.getByRole("button", { name: "See this wallet" }).waitFor();
    const w = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(w).toBeLessThanOrEqual(375);
    // The button is whole and above the screen's bottom fade (64px), here and on the narrowest phone.
    for (const width of [375, 320]) {
      if (width !== 375) {
        await fresh(width, 640);
        await page.goto(chief.url.href);
        await page.locator("figure.real-finding .rf-line").waitFor({ timeout: 20_000 });
      }
      const btn = (await page.locator("figure.real-finding").getByRole("button", { name: "See this wallet" }).boundingBox())!;
      const scr = (await page.locator(".rf-phone .screen").boundingBox())!;
      expect(btn.y + btn.height).toBeLessThanOrEqual(scr.y + scr.height - 64);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  });

  it("raised no page errors", () => {
    expect(errors).toEqual([]);
  });
});
