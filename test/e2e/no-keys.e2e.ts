// A judge's local run: a fresh copy with no CoinGecko and no Helius key (`cp .env.example .dev.vars`) reads no real
// wallet, and an example opened without ?mock=1 says why, in one line with a link to the same page on sample data. The
// page knows from GET /api/limits's noDataKeys, a boolean that says only whether the keys are set. Never shown when
// the keys are set, even when they are refused (the e2e world refuses any other key with a 401) or when only one is
// missing, and never under ?mock=1.
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_WALLET } from "../../src/web/config";
import { startChief, type Chief } from "./support/harness";
import { openChrome } from "./support/chrome";
import { KEYS, World } from "./support/world";

const chrome = await openChrome("no-keys.e2e.ts");
const LINE = "No CoinGecko or Helius key is set here, so Chief can't read real wallets. Add ?mock=1 to the address to see sample data.";

const started: Chief[] = [];
let context: BrowserContext | undefined;
afterAll(async () => {
  await context?.close();
  for (const c of started) await c.close();
  await chrome.close();
});
async function chiefWith(secrets: Partial<Record<string, string>>) {
  const c = await startChief(new World(), { secrets });
  started.push(c);
  return c;
}
const limits = async (c: Chief) => (await c.call<{ noDataKeys?: unknown }>("/api/limits")).body;
let none: Chief, normal: Chief, refused: Chief;
beforeAll(async () => {
  none = await chiefWith({ COINGECKO_API_KEY: "", HELIUS_API_KEY: "" });
  normal = await chiefWith({});
  refused = await chiefWith({ COINGECKO_API_KEY: "refused-cg-key", HELIUS_API_KEY: "refused-helius-key" });
});

describe("no data keys on this server", () => {
  it("GET /api/limits says so only when neither key is set, and carries nothing about the keys", async () => {
    expect((await limits(none)).noDataKeys).toBe(true);
    const body = await limits(normal);
    expect(body.noDataKeys).toBe(false);
    for (const k of Object.values(KEYS)) expect(JSON.stringify(body)).not.toContain(k);
    // Set but refused (the world answers 401 to any other key), or only one of them missing: not this case.
    expect((await limits(refused)).noDataKeys).toBe(false);
    expect((await limits(await chiefWith({ COINGECKO_API_KEY: "" }))).noDataKeys).toBe(false);
    expect((await limits(await chiefWith({ HELIUS_API_KEY: "" }))).noDataKeys).toBe(false);
  });

  describe.skipIf(!chrome.available)("on the page", () => {
    async function open(c: Chief, path: string): Promise<Page> {
      await context?.close();
      let page: Page;
      ({ context, page } = await chrome.freshPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }));
      await page.goto(`${c.url.origin}${path}`);
      await page.locator(".wallet-view").waitFor({ timeout: 20_000 });
      return page;
    }

    it("an example on a copy with no keys: the line, and its link opens the same wallet on sample data", async () => {
      const page = await open(none, `/?w=${DEMO_WALLET}`);
      const line = page.locator(".nokeys-banner");
      await line.waitFor({ timeout: 15_000 });
      expect((await line.innerText()).replace(/\s+/g, " ").trim()).toBe(LINE);
      expect(await page.locator(".nokeys-banner").count()).toBe(1);
      await line.getByRole("link", { name: "see sample data" }).click();
      await page.waitForURL((u) => u.searchParams.get("mock") === "1" && u.searchParams.get("w") === DEMO_WALLET);
      await page.locator(".holdings-total").waitFor({ timeout: 20_000 });
      expect(await page.locator(".nokeys-banner").count()).toBe(0); // sample data: nothing to explain
    });

    it("never with the keys set, refused or not", async () => {
      for (const c of [normal, refused]) {
        const page = await open(c, `/?w=${DEMO_WALLET}`);
        await page.locator(".look-banner").waitFor();
        await page.waitForTimeout(2500); // the limits have arrived (the line would show by now)
        expect(await page.locator(".nokeys-banner").count()).toBe(0);
      }
    });
  });
});
