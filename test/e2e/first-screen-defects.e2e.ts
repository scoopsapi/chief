// The default example's first screen after the agent caught a sharp move (Dec 12, live): nothing on someone else's
// wallet says "you", an information-only card is never something its owner "needs" to do, and the figures, counts and
// prices read plainly. Each check here is one of the fixes of the "defects" branch.
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_WALLET } from "../../src/web/config";
import type { Card, ChiefState } from "../../src/core/types";
import type { CaughtItem, Finding } from "../../src/web/findings";
import { needsOwner } from "../../src/core/checkin";
import { startChief, type Chief } from "./support/harness";
import { openChrome } from "./support/chrome";
import { ordinaryTrader } from "./support/trading";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";

const chrome = await openChrome("first-screen-defects.e2e.ts");

describe.skipIf(!chrome.available)("the example's first screen", { timeout: 180_000 }, () => {
  let chief: Chief;
  const world = new World();
  let context: BrowserContext | undefined;
  let page: Page;
  const errors: string[] = [];

  beforeAll(async () => {
    await standardWallet(world, DEMO_WALLET);
    ordinaryTrader(world, DEMO_WALLET);
    chief = await startChief(world);
  });
  afterAll(async () => {
    await context?.close();
    await chief?.close();
    await chrome.close();
  });

  /** Writes `f` into the demo's state with the page away (its live socket keeps the agent from restarting). */
  async function patch(f: (s: ChiefState) => ChiefState) {
    await page?.goto("about:blank");
    await chief.waitForState(DEMO_WALLET, (s) => s.status === "idle");
    for (let tries = 1; ; tries++) {
      try {
        return await chief.patchState(DEMO_WALLET, f);
      } catch (e) {
        if (tries >= 3 || !/active references/.test((e as Error).message)) throw e;
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }

  async function open(width = 1440, height = 900) {
    await context?.close();
    const phone = width < 600;
    ({ context, page } = await chrome.freshPage({ viewport: { width, height }, hasTouch: phone, isMobile: phone }));
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${chief.url.origin}/?w=${DEMO_WALLET}`);
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 30_000 });
  }

  it("a holding with a card on it says \"Needs its owner\", never \"Needs you\"", async () => {
    await open();
    const s = await chief.waitForState(DEMO_WALLET, (x) => !!x.findings && x.status === "idle", 40_000);
    // In this world the agent proposes a sale (JUP) and a permission to take back (DLG): both holdings carry the chip.
    expect(s.cards.some((c) => c.status === "open" && (c.kind === "exit" || c.kind === "revoke"))).toBe(true);
    await page.locator(".holding .tag-amber").first().waitFor({ timeout: 20_000 });
    const chips = await page.locator(".holding .tag-amber").allInnerTexts();
    expect(chips.length).toBeGreaterThan(0);
    for (const c of chips) expect(c).toBe("Needs its owner");
    expect(await page.getByText("Needs you", { exact: false }).count()).toBe(0);
  });

  it("a why-it-moved card is information: filed under \"For information\", never counted as something its owner needs", async () => {
    const s0 = await chief.state(DEMO_WALLET);
    const jup = s0.portfolio!.holdings.find((h) => h.symbol === "JUP")!;
    const at = new Date(Date.now() - 10 * 60_000).toISOString();
    // The live demo's card of Dec 12, cut down: Claude's body with code's figures in it, nothing to sign.
    const insight: Card = {
      id: "card-insight-jup",
      candidateId: `insight:${jup.mint}`,
      kind: "insight",
      title: "JUP fell sharply in a brand new market",
      body: "JUP moved −15% in the short window. Its main pool is young and trades $9,713,580.47 a day against $98,542.98 of liquidity, so prices swing hard.",
      facts: [
        { id: "f1", label: "traded on its main pool in 24 hours", value: 9713580.47, unit: "usd", display: "$9,713,580.47", callIds: [], asOf: at },
        { id: "f2", label: "liquidity in its main pool now", value: 98542.98, unit: "usd", display: "$98,542.98", callIds: [], asOf: at },
      ],
      action: { type: "none" },
      severity: "low",
      status: "open",
      wording: "claude",
      caseFile: { subject: { mint: jup.mint, symbol: "JUP" }, trigger: { kind: "move", changePct: -15, windowMinutes: 15, fromUsd: 1, toUsd: 0.85, at }, sections: [] },
      createdAt: at,
      updatedAt: at,
    };
    await patch((s) => ({ ...s, cards: [insight, ...s.cards.filter((c) => c.id !== insight.id)] }));
    await open();
    const s = await chief.state(DEMO_WALLET);
    const needs = s.cards.filter((c) => c.status === "open" && needsOwner(c)).length;
    expect(needs).toBeGreaterThan(0);
    // The status line and the heading count the cards with something to sign, the heading's count apart from its words.
    expect(await page.locator(".hero-status").innerText()).toBe(`${needs} thing${needs > 1 ? "s" : ""} need${needs > 1 ? "" : "s"} its owner`);
    expect((await page.locator("#inbox-h").innerText()).replace(/\s+/g, " ")).toBe(`Needs its owner ${needs}`);
    expect(await page.locator("#needs article.card").count()).toBe(needs);
    // The why-it-moved card sits under "For information", and its holding carries a note's dot, not "Needs its owner".
    await page.locator("#notes-h").waitFor();
    expect(await page.locator("#notes-h").innerText()).toBe("For information");
    const notes = page.locator("section.notes article.card");
    expect(await notes.filter({ hasText: "JUP fell sharply" }).count()).toBe(1);
    expect(await page.locator("#needs").getByText("JUP fell sharply").count()).toBe(0);
    // Its big figures read as whole dollars (display only: the saved card keeps its cents).
    const body = await notes.filter({ hasText: "JUP fell sharply" }).locator(".card-body").innerText();
    expect(body).toContain("trades $9,713,580 a day against $98,543 of liquidity");
    expect(body).not.toMatch(/\$[\d,]{5,}\.\d\d/);
    expect((await chief.state(DEMO_WALLET)).cards.find((c) => c.id === insight.id)!.body).toContain("$9,713,580.47");

    // With only the information card open: nothing needs its owner, and no "Needs its owner" section at all.
    await patch((x) => ({ ...x, cards: x.cards.map((c) => (c.id === insight.id || !needsOwner(c) ? c : { ...c, status: "rejected" as const, updatedAt: new Date(Date.now() - 72 * 3600_000).toISOString() })) }));
    await open(375, 812);
    await page.locator(".hero-status").filter({ hasText: "Nothing" }).waitFor({ timeout: 20_000 });
    expect(await page.locator(".hero-status").innerText()).toBe("Nothing needs its owner right now");
    expect(await page.locator("#inbox-h").count()).toBe(0);
    expect(await page.locator("section.notes").getByText("JUP fell sharply").count()).toBe(1);
    expect(await page.locator(".holding .tag-amber").count()).toBe(0);
  });

  it("under the total: the headline and the two more findings; the habits closed, never repeating the headline; Chief caught this stays", async () => {
    const at = new Date(Date.now() - 10 * 60_000).toISOString();
    // The live demo's three findings and its two catches (Dec 12).
    const items: Finding[] = [
      { kind: "added_to_fallers", rule: 2, line: "In the last 30 days this wallet put $4,626 into tokens after they had dropped well below its earlier buy. Those buys are worth $1,308 now.", figures: [], at, usd: 3318 },
      { kind: "move_cause", rule: 2, line: "BEAT rose 5,159% over the last day, adding $182 to this wallet. Its market is brand new: its main trading pool opened about 15 hours ago, and prices in a market that new swing hard.", figures: [], at, usd: 182 },
      { kind: "hold_losers", rule: 3, line: "In the last 30 days this wallet typically held a losing token 12 hours before selling it, and a winner 2.6 hours. Those 80 losing sales lost $4,178.", figures: [], at, usd: 4178 },
    ];
    const fallers = { id: "added_to_fallers" as const, line: "This wallet added to falling tokens: across 19 tokens, it put in $4,626.36 after sharp drops from an earlier buy.", facts: [] };
    const caught: CaughtItem[] = [
      { kind: "move", at, runId: "r1", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", symbol: "BEAT", changePct: -14.6, windowMinutes: 15, usd: -31.68, why: "its market is brand new", cause: true },
    ];
    let habits: { id: string; line: string }[] = [];
    await patch((x) => {
      habits = [...x.trading!.findings.filter((f) => f.id !== fallers.id), fallers];
      return { ...x, findings: { at, items }, caught, trading: { ...x.trading!, findings: habits } } as ChiefState;
    });
    // Habits the headline doesn't show: then "See trading habits" opens them (WalletView's habitsBeyond).
    const beyond = habits.some((f) => !items.some((i) => i.kind === f.id || i.line === f.line));
    for (const [w, h] of [
      [375, 812],
      [1440, 900],
    ] as const) {
      await open(w, h);
      const headline = page.locator(".hero .headline");
      await headline.locator(".hl-top").waitFor({ timeout: 20_000 });
      expect(await headline.locator(".hl-top").innerText()).toBe(items[0]!.line);
      expect(await headline.locator(".hl-more li").allInnerTexts()).toEqual([items[1]!.line, items[2]!.line]);
      expect(await page.locator(".hero section.caught .caught-line").count()).toBe(1);
      // All three are shown: nothing grows in place.
      expect(await headline.getByRole("button", { name: "See all findings" }).count()).toBe(0);
      expect(await headline.getByRole("button", { name: "Show fewer" }).count()).toBe(0);
      // The habits fold is closed and its first screen says nothing the headline says.
      const fold = page.locator("details.works-trading");
      await fold.waitFor({ timeout: 20_000 });
      await page.waitForTimeout(1000);
      expect(await fold.evaluate((e) => (e as HTMLDetailsElement).open)).toBe(false);
      expect(await page.locator("body").innerText()).not.toContain(fallers.line);
      // The rest of the habits are one tap away.
      expect(await headline.getByRole("button", { name: "See trading habits" }).count()).toBe(beyond ? 1 : 0);
      if (beyond) {
        await headline.getByRole("button", { name: "See trading habits" }).click();
        await expect.poll(() => fold.evaluate((e) => (e as HTMLDetailsElement).open), { timeout: 5_000 }).toBe(true);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(w);
    }
  });

  it("a headline with more than three findings (the habits standing in, or the sample demo's four): See all findings grows it in place, Show fewer folds it", async () => {
    const at = new Date(Date.now() - 10 * 60_000).toISOString();
    const line = (n: number) => `Finding number ${n} about this wallet, in one plain sentence.`;
    const items: Finding[] = [1, 2, 3, 4].map((n) => ({ kind: (["added_to_fallers", "move_cause", "hold_losers", "rebuy_after_loss"] as const)[n - 1], rule: 2, line: line(n), figures: [], at }));
    await patch((x) => ({ ...x, findings: { at, items } }) as ChiefState);
    await open(375, 812);
    const headline = page.locator(".hero .headline");
    await headline.locator(".hl-top").waitFor({ timeout: 20_000 });
    expect(await headline.locator(".hl-top").innerText()).toBe(line(1));
    expect(await headline.locator(".hl-more li").allInnerTexts()).toEqual([line(2), line(3)]);
    await headline.getByRole("button", { name: "See all findings" }).click();
    expect(await headline.locator(".hl-more li").allInnerTexts()).toEqual([line(2), line(3), line(4)]);
    await headline.getByRole("button", { name: "Show fewer" }).click();
    expect(await headline.locator(".hl-more li").allInnerTexts()).toEqual([line(2), line(3)]);
    expect(await headline.getByRole("button", { name: "See all findings" }).count()).toBe(1);
  });

  it("the side line and the check-in list count the same check-ins the same way", async () => {
    const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
    // The live demo's four check-ins of Dec 12: two wake-ups, a regular check and a look when the page was opened.
    const timeline = [
      { runId: "t1", at: ago(10), headline: "BEAT −14.6% in 15 min, so I looked into why · Watched 11 holdings", cards: 1, trigger: "event" as const },
      { runId: "t2", at: ago(32), headline: "RAGEPROMPT +12.7% in 15 min, so I looked into why · Watched 11 holdings", cards: 1, trigger: "event" as const },
      { runId: "t3", at: ago(34), headline: "Watched 11 holdings · nothing needs this wallet's owner", cards: 0, trigger: "schedule" as const },
      { runId: "t4", at: ago(4 * 60 + 34), headline: "Watched 10 holdings · nothing needs this wallet's owner", cards: 0, trigger: "peek" as const },
    ];
    await patch((x) => ({ ...x, timeline }));
    await open(1440, 900);
    const proof = page.locator(".activity-proof");
    await proof.waitFor({ timeout: 20_000 });
    const line = await proof.locator(".activity-line").innerText();
    const m = /^Chief checked this wallet (\d+) times since (.+), and woke (\d+) times on a sharp move\.$/.exec(line.trim());
    expect(m, line).not.toBeNull();
    expect([m![1], m![3]]).toEqual(["4", "2"]);
    await proof.locator("summary").click();
    const sub = (await proof.locator(".panel-sub").innerText()).trim();
    expect(sub).toBe(`4 check-ins since ${m![2]}: 1 regular check, 2 wake-ups on a sharp move and 1 other look. Each one looks at every holding.`);
    expect(await proof.locator(".runs li").count()).toBe(4);
  });


  it("a card whose figures are from an earlier look says so on its face, in its Why? footer's own sentence; one from this look does not", async () => {
    // An open card kept from a look 30 hours ago (the agent keeps open cards while nothing material changes, and only
    // their sale line follows today's prices), next to the cards from the current look.
    const old = new Date(Date.now() - 30 * 3600_000).toISOString();
    let aged = "";
    await patch((x) => {
      const c = x.cards.find((k) => k.status === "open")!;
      aged = c.id;
      const back = <T extends { asOf: string }>(f: T) => ({ ...f, asOf: old });
      const caseFile = c.caseFile ? { ...c.caseFile, sections: c.caseFile.sections.map((sec) => ({ ...sec, facts: sec.facts.map(back) })) } : undefined;
      return { ...x, cards: x.cards.map((k) => (k.id === aged ? { ...k, facts: k.facts.map(back), ...(caseFile ? { caseFile } : {}) } : k)) };
    });
    await open(375, 812);
    const title = (await chief.state(DEMO_WALLET)).cards.find((c) => c.id === aged)!.title;
    const cards = page.locator("article.card");
    await cards.first().waitFor({ timeout: 30_000 });
    let seen = 0;
    for (const card of await cards.all()) {
      if (!(await card.locator(".card-title").count())) continue;
      const t = (await card.locator(".card-title").innerText()).trim();
      if (t !== title) {
        expect(await card.locator(".card-age").count(), t).toBe(0);
        continue;
      }
      seen++;
      // Right under the card's own sentence, before its dollar line when it has one.
      expect(await card.locator(".card-age").innerText()).toBe("Data from 30 h ago, from CoinGecko.");
      expect(await card.locator(".card-body + .card-age").count()).toBe(1);
      if (await card.locator(".gets").count()) expect(await card.locator(".card-age + .gets").count()).toBe(1);
      // The same sentence opens its Why? footer.
      await card.locator(".card-why").click();
      expect((await card.locator(".why-foot").innerText()).startsWith("Data from 30 h ago, from CoinGecko.")).toBe(true);
    }
    expect(seen).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  });

  it("raised no page errors", () => {
    expect(errors).toEqual([]);
  });
});
