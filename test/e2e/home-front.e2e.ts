// The home page's front door, in Chrome: "See an example wallet" is a button the same size as the connect button, right
// under it, at a desktop with no wallet (Connect on your phone), a phone (Open in Phantom / Solflare) and a desktop with a
// wallet found; the three named examples are visible choices, each saying what it shows; "Set your plan" sits below the
// first screen (Dec 13: plans had no place a judge would find them), never on it; and the hero's picture is never made
// up: with no example finding saved yet, it is a neutral line.
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_WALLET, SAMPLE_WALLETS } from "../../src/web/config";
import { PLAN_MAX_DEPOSIT_USD } from "../../src/core/follow/contract";
import { PLAN_EXAMPLES } from "../../src/web/ui/danger/PlanChapter";
import { startChief, type Chief } from "./support/harness";
import { openChrome } from "./support/chrome";
import { installWallet } from "./support/fake-wallet";
import { newKey } from "./support/keys";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";

const chrome = await openChrome("home-front.e2e.ts");

describe.skipIf(!chrome.available)("the home page's front door", { timeout: 120_000 }, () => {
  let chief: Chief;
  const world = new World();
  let context: BrowserContext | undefined;
  let page: Page;

  beforeAll(async () => {
    chief = await startChief(world);
  });
  afterAll(async () => {
    await context?.close();
    await chief?.close();
    await chrome.close();
  });

  async function open(width: number, height: number, o: { wallet?: boolean } = {}) {
    await context?.close();
    const phone = width < 600;
    ({ context, page } = await chrome.freshPage({ viewport: { width, height }, hasTouch: phone, isMobile: phone }));
    if (o.wallet) {
      const k = await newKey();
      await standardWallet(world, k.address);
      await installWallet(page, [k]);
    }
    await page.goto(chief.url.href);
    await page.locator(".landing").waitFor();
  }

  const example = () => page.getByRole("button", { name: "See an example wallet", exact: true });

  /** The example button: as tall and as wide as the first connect button, and the next button under the connect ones. */
  async function exampleBesideConnect(connect: string) {
    const c = (await page.getByRole(/^Open in/.test(connect) ? "link" : "button", { name: connect, exact: true }).boundingBox())!;
    const e = (await example().boundingBox())!;
    expect(Math.round(e.height)).toBe(Math.round(c.height));
    expect(Math.round(e.width)).toBe(Math.round(c.width));
    expect(e.y).toBeGreaterThan(c.y);
    // Nothing but the connect buttons and their one note between them.
    const between = await page.locator(".home-connect").evaluate((el) => [...el.children].map((n) => n.className));
    const at = between.findIndex((c) => c.includes("home-example-btn"));
    expect(between.slice(0, at).every((c) => /wallet-btns|home-note|err/.test(c))).toBe(true);
  }

  /** Every element of the page whose own text names the Danger Zone, with its top edge. */
  const dangerTops = () =>
    page.evaluate(() =>
      [...document.querySelectorAll("body *")]
        .filter((el) => [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && /Danger Zone/.test(n.textContent ?? "")))
        .map((el) => ({ text: (el.textContent ?? "").trim().slice(0, 60), top: el.getBoundingClientRect().top + scrollY })),
    );

  /** The four named examples: visible without opening anything, in order, each labelled by what it shows. */
  async function samplesShown() {
    const rows = page.locator(".home-connect .samples .sample");
    expect(await rows.count()).toBe(4);
    for (let i = 0; i < 4; i++) await expect.poll(() => rows.nth(i).isVisible()).toBe(true);
    expect(await rows.locator(".sample-t").allTextContents()).toEqual(["A tokenized stock", "One big bet", "An active trader", "Dusty and thin"]);
    expect(await rows.locator(".sample-b").allTextContents()).toEqual(["A company's shares, held as a token: what it paid against what it's worth now", "Most of the wallet in one token, and what that cost", "Trading habits, in dollars", "SOL stuck in empty accounts, and a token that's hard to sell"]);
    // Each names a kind of finding, never a figure that goes stale.
    for (const t of await rows.allTextContents()) expect(t).not.toMatch(/\d/);
    expect(await page.locator("details.home-more").count()).toBe(0);
  }

  it("a desktop with no wallet: Connect on your phone, then See an example wallet, the same size; the examples under it", async () => {
    await open(1440, 900);
    await exampleBesideConnect("Connect on your phone");
    expect(await page.locator(".home-example").innerText()).toBe("Read-only, about 25 seconds. Examples are free and don't count toward your daily limit.");
    await samplesShown();
    // The example button is on the first screen.
    const e = (await example().boundingBox())!;
    expect(e.y + e.height).toBeLessThanOrEqual(900);
    // The hero sentence says nothing about the Danger Zone, and nothing above the fold does.
    expect(await page.locator(".home-sub").innerText()).toBe("Chief watches your Solana wallet, tells you plainly what changed and why, and helps you act. Nothing leaves your wallet without your signature.");
    for (const d of await dangerTops()) expect(d.top, `"${d.text}" is above the fold`).toBeGreaterThan(900);
    // No made-up picture. Before any example has a finding saved, the hero's card says what Chief does in a neutral
    // line and opens the example; nothing in it is invented (home-hero.e2e.ts has the real finding).
    expect(await page.locator("figure.preview").count()).toBe(0);
    const card = page.locator("figure.real-finding");
    await card.locator(".rf-k").waitFor();
    expect(await card.locator(".rf-k").innerText()).toMatch(/^what chief does$/i);
    expect(await card.locator(".rf-line").innerText()).toBe("Chief reads every holding, every 4 hours, and says plainly what changed and why.");
    expect(await card.locator(".rf-at").count()).toBe(0);
    expect(await card.innerText()).not.toMatch(/\$\d/);
    await card.getByRole("button", { name: "Open the example wallet" }).waitFor();
    // With no finding yet (a fresh deploy) the answer is kept a minute at most, so the real one shows soon after.
    const r = await chief.fetch("/api/public/example-finding");
    expect(((await r.json()) as { finding: unknown }).finding).toBeNull();
    expect(Number(r.headers.get("cache-control")?.match(/^public, max-age=(\d+)$/)?.[1])).toBeLessThanOrEqual(60);
  });

  it("a phone: Open in Phantom, Open in Solflare, then See an example wallet, the same size; no Danger Zone on the first screen", async () => {
    await open(375, 812);
    await exampleBesideConnect("Open in Phantom");
    await samplesShown();
    for (const d of await dangerTops()) expect(d.top, `"${d.text}" is above the fold`).toBeGreaterThan(812);
    const w = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(w).toBeLessThanOrEqual(375);
  });

  it("a desktop with a wallet found: Connect Test Wallet, then See an example wallet, the same size", async () => {
    await open(1440, 900, { wallet: true });
    await page.getByRole("button", { name: "Connect Test Wallet" }).waitFor();
    await exampleBesideConnect("Connect Test Wallet");
  });

  it("Set your plan, below the first screen: what it is, the sample rules, its limits and risk, and a button to /danger", async () => {
    for (const [w, h] of [
      [1440, 900],
      [375, 812],
    ] as const) {
      await open(w, h);
      expect(await page.locator("a.dz-invite").count()).toBe(0);
      const sec = page.locator("section.home-plan");
      expect(await sec.count()).toBe(1);
      // Never on the first screen: it starts below the fold.
      const top = await sec.evaluate((e) => e.getBoundingClientRect().top + scrollY);
      expect(top).toBeGreaterThan(h);
    }
    const sec = page.locator("section.home-plan");
    expect(await sec.locator(".home-plan-k").innerText()).toMatch(/^optional · real money · a beta$/i);
    expect(await sec.locator("h2").innerText()).toBe("Set your plan: your own rules, carried out for you");
    expect(await sec.locator(".home-plan-rules li").allInnerTexts()).toEqual([...PLAN_EXAMPLES]);
    expect(await sec.locator(".home-plan-g").innerText()).toBe(
      `It trades from a separate account your wallet owns, holding at most $${PLAN_MAX_DEPOSIT_USD} during the beta. Its trading key trades inside that account and can't take money out; only your wallet can. Chief charges no fee. Not audited: you can lose what you put in.`,
    );
    const go = sec.locator("a.home-plan-go");
    expect(await go.getAttribute("href")).toBe("/danger");
    expect(await go.innerText()).toBe("Set your plan in the Danger Zone");
    expect(await page.locator('footer a[href="/danger"]').innerText()).toBe("Danger Zone");
    await go.click();
    await page.waitForURL((u) => u.pathname === "/danger");
  });

  it("Solana, said plainly: the hero names it, the benefits say how, and one line on the guard opens /how at its Solana section", async () => {
    await open(1440, 900);
    expect(await page.locator(".home-sub").innerText()).toMatch(/^Chief watches your Solana wallet,/);
    const sign = page.locator(".benefit", { hasText: "On Solana, and you sign" });
    expect(await sign.locator(".benefit-s").innerText()).toBe("Chief reads your wallet straight from Solana. Every action it suggests is a Solana transaction, built and simulated first, that you sign in your own wallet.");
    const line = page.locator("p.home-solana");
    expect(await line.innerText()).toBe("Every swap passes a guard program on Solana mainnet whose code can no longer be changed. How Chief uses Solana");
    // Inside the first three screens of a desktop, in the Set your plan section.
    const box = (await line.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(2700);
    await line.getByRole("link", { name: "How Chief uses Solana" }).click();
    await page.waitForURL((u) => u.pathname === "/how" && u.hash === "#how-solana");
    const sec = page.locator("section#how-solana");
    await sec.waitFor();
    await expect.poll(() => sec.evaluate((e) => Math.round(e.getBoundingClientRect().top)), { timeout: 5_000 }).toBeLessThan(200);
    expect(await sec.locator("h2").innerText()).toBe("How Chief uses Solana");
    expect(await sec.locator("li").count()).toBe(4);
    expect(await sec.getByRole("link", { name: "The guard program on Solscan" }).getAttribute("href")).toBe("https://solscan.io/account/35To1ASpyPs2baVuXvjAcrGCXvkjjAqY6fp9KzhKzSXZ");
    // A fresh load at the section opens there too.
    await page.goto(`${chief.url.origin}/how#how-solana`);
    await sec.waitFor();
    await expect.poll(() => sec.evaluate((e) => Math.round(e.getBoundingClientRect().top)), { timeout: 5_000 }).toBeLessThan(200);
  });

  it("the example button opens the example wallet; each named example opens its own", async () => {
    await open(1440, 900);
    await example().click();
    await page.waitForURL((u) => u.searchParams.get("w") === DEMO_WALLET);
    await page.locator(".look-slim").waitFor();
    for (const s of SAMPLE_WALLETS) {
      await page.goto(chief.url.href);
      await page.locator(".sample", { hasText: s.title }).click();
      await page.waitForURL((u) => u.searchParams.get("w") === s.address);
      await expect.poll(() => page.locator(".brief-kicker").innerText()).toContain(`Example: ${s.title.toLowerCase()}`);
    }
  });
});
