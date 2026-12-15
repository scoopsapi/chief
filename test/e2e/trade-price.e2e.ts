// The Trade tab's price lines on the real page, in Chrome: before anything is typed, the token's price and its age
// (what you hold is the sheet's subtitle, on both tabs); after a quote, the price this trade gives per token. On a phone
// (360 and 375 px) neither line is wider than the screen or breaks a number across two lines. A scaled Token-2022
// holding (shown at twice its raw amount) shows the price per shown token, which gives the row's value.
// Same setup as trade-page.e2e.ts (Chrome on this machine, skipped without it).
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { USDC_MINT } from "../../src/core/jupiter";
import { SAMPLE_WALLETS } from "../../src/web/config";
import { openChrome } from "./support/chrome";
import { installWallet } from "./support/fake-wallet";
import { startChief, type Chief } from "./support/harness";
import { newKey } from "./support/keys";
import { addScaledHolding, standardWallet } from "./support/wallets";
import { jupiterRoute, World } from "./support/world";

const chrome = await openChrome("trade-price.e2e.ts");
const plain = (s: string) => s.replace(/ /g, " ").trim();

describe.skipIf(!chrome.available)("the Trade tab's price lines", () => {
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

  async function fresh(width: number, height = 844) {
    await context?.close();
    ({ context, page } = await chrome.freshPage({ viewport: { width, height }, hasTouch: width < 600, isMobile: width < 600 }));
    page.on("pageerror", (e) => errors.push(e.message));
  }

  const panel = () => page.locator(".trade").first();
  /** The first holding row with a Trade link, and its symbol. */
  async function firstTradable() {
    const r = page.locator(".holdings .holding").filter({ has: page.locator(".h-trade-btn") }).first();
    return { r, sym: (await r.locator(".h-sym strong").innerText()).trim() };
  }

  /** Every number in an element sits on one line (a number is "$0.2744", "20,797", "0.5%"...). */
  const numbersWrapped = (selector: string) =>
    page.evaluate((sel) => {
      const el = document.querySelector(sel)!;
      const text = el.firstChild as Text;
      const out: string[] = [];
      for (const m of text.data.matchAll(/\$?[\d][\d,.]*%?/g)) {
        const r = document.createRange();
        r.setStart(text, m.index!);
        r.setEnd(text, m.index! + m[0].length);
        const tops = new Set([...r.getClientRects()].map((x) => Math.round(x.top)));
        if (tops.size > 1) out.push(m[0]);
      }
      return out;
    }, selector);
  const noOverflow = async (what: string) => {
    const w = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, view: innerWidth, sel: [...document.querySelectorAll(".trade-price, .trade-rate")].map((e) => e.scrollWidth - e.clientWidth) }));
    expect(w.doc, `${what}: page ${w.doc}px wide on a ${w.view}px screen`).toBeLessThanOrEqual(w.view);
    expect(w.sel.every((d) => d <= 0), `${what}: a line is wider than its box`).toBe(true);
  };

  for (const width of [1280, 375, 360])
    it(`an example wallet at ${width} px: the row's figures before typing, the trade's price after a quote, on Sell and Buy`, async () => {
      await fresh(width, width > 600 ? 900 : 844);
      await page.goto(`${chief.url.origin}/?mock=1&w=${SAMPLE_WALLETS[0].address}`);
      await page.locator(".holdings-total").waitFor({ timeout: 20_000 });
      const { r, sym } = await firstTradable();
      await r.locator(".h-trade-btn").click();
      const top = panel().locator(".trade-price");
      await top.waitFor();
      // The price per token and its age, nothing else; what you hold is the sheet's subtitle ("You have N SYM ($X)").
      const line = plain(await top.innerText());
      expect(line).toMatch(new RegExp(`^${sym} price \\$[\\d,.]+ \\((just now|\\d+ (s|min|h|d) ago)\\)$`));
      const subtitle = page.locator(".sheet-sub");
      expect(plain(await subtitle.innerText())).toMatch(new RegExp(`^You have [\\d,.]+ ${sym} \\(\\$[\\d,.]+\\)$`));
      const held = await subtitle.innerText();
      expect(await panel().locator(".trade-rate").count()).toBe(0); // no quote yet
      if (width < 600) {
        expect(await numbersWrapped(".trade-price")).toEqual([]);
        await noOverflow(`Sell before typing at ${width}`);
      }

      await panel().getByRole("button", { name: "50%" }).click();
      await panel().getByRole("button", { name: "Get quote" }).click();
      const rate = panel().locator(".trade-rate");
      await rate.waitFor({ timeout: 20_000 });
      expect(plain(await rate.innerText())).toMatch(new RegExp(`^This trade's price: \\$[\\d,.]+ per ${sym}, 0\\.6% away from CoinGecko's price\\.$`));
      expect(plain(await top.innerText())).toBe(line); // the top line stays as it was
      if (width < 600) {
        expect(await numbersWrapped(".trade-rate")).toEqual([]);
        await noOverflow(`Sell with a quote at ${width}`);
      }

      await panel().getByRole("tab", { name: `Buy more ${sym}` }).click();
      expect(plain(await top.innerText())).toBe(line); // the same line on Buy
      expect(await subtitle.innerText()).toBe(held); // and the subtitle still says what you hold
      await panel().getByRole("button", { name: "SOL", exact: true }).click(); // the example wallets hold SOL, not USDC
      await panel().getByPlaceholder("Amount of SOL to spend").fill("0.01");
      await panel().getByRole("button", { name: "Get quote" }).click();
      await rate.waitFor({ timeout: 20_000 });
      expect(plain(await rate.innerText())).toMatch(new RegExp(`^This trade's price: \\$[\\d,.]+ per ${sym}, 0\\.6% away from CoinGecko's price\\.$`));
      if (width < 600) {
        expect(await numbersWrapped(".trade-price")).toEqual([]);
        expect(await numbersWrapped(".trade-rate")).toEqual([]);
        await noOverflow(`Buy with a quote at ${width}`);
      }
    });

  it("a scaled holding: the shown amount at the row's price and value, and the trade's price per shown token", { timeout: 150_000 }, async () => {
    await fresh(1280, 900);
    const key = await newKey();
    await standardWallet(world, key.address);
    const { mint } = await addScaledHolding(world, key.address); // 50 raw shown as 100, at $10 a shown token
    const { answer, tables } = await jupiterRoute(key.address, mint, USDC_MINT, 25_000_000n, 500_000_000n);
    Object.assign(world.lookupTables, tables);
    const before = world.jupiter;
    world.jupiter = (q) => (q.get("inputMint") === mint && q.get("outputMint") === USDC_MINT && q.get("taker") === key.address && q.get("amount") === "25000000" ? answer : before(q));
    await installWallet(page, [key]);
    await page.goto(chief.url.href);
    await page.getByRole("button", { name: "Connect Test Wallet" }).click();
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 20_000 });

    const x = page.locator(".holdings .holding").filter({ has: page.locator(".h-trade-btn") }).filter({ hasText: /\bXSTK\b/ });
    expect(plain(await x.locator(".h-name small").innerText())).toBe("100 XSTK");
    expect((await x.locator(".h-usd").innerText()).trim()).toBe("$1,000.00");
    await x.locator(".h-trade-btn").click();
    // 100 shown × $10.00 = $1,000.00, the row's value: no gap between the shown amount and the price.
    expect(plain(await panel().locator(".trade-price").innerText())).toMatch(/^XSTK price \$10\.00 \((just now|\d+ s ago)\)$/);
    await panel().getByPlaceholder("Amount of XSTK").fill("50");
    await panel().getByRole("button", { name: "Get quote" }).click();
    // 500 USDC for 50 shown XSTK: $10.00 each. No gap words: the quote's gapPct leaves out the scale (it reads 100% here).
    await panel().locator(".trade-rate").waitFor({ timeout: 20_000 });
    expect(plain(await panel().locator(".trade-rate").innerText())).toBe("This trade's price: $10.00 per XSTK.");
  });

  it("raised no page errors", () => {
    expect(errors).toEqual([]);
  });
});
