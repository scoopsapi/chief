// The limits on the page, in Chrome: the count next to each limited button in the reader's own time, the "Your limits"
// list at the foot of every page, and the plain notice when the day's shared budget is used up. Screenshots of each go
// to test-results/limits/ (not committed) for review.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { counterKey, LIMITS, NEW_AGENTS_PER_DAY, shardName, windowOf } from "../../src/worker/limits";
import { clearOfTheHour, ROOT, startChief, type Chief } from "./support/harness";
import { openChrome } from "./support/chrome";
import { installWallet } from "./support/fake-wallet";
import { newKey } from "./support/keys";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";

const SHOTS = join(ROOT, "test-results/limits");
const chrome = await openChrome("limits-page.e2e.ts");

describe.skipIf(!chrome.available)("the limits on the page", { timeout: 240_000 }, () => {
  let chief: Chief;
  const world = new World();
  let context: BrowserContext;
  let page: Page;
  const errors: string[] = [];

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    chief = await startChief(world);
  });
  afterAll(async () => {
    await chief?.close();
    await chrome.close();
  });
  beforeEach(async () => {
    ({ context, page } = await chrome.freshPage({ viewport: { width: 1280, height: 900 }, timezoneId: "America/New_York", locale: "en-US" }));
    page.on("pageerror", (e) => errors.push(e.message));
    return async () => {
      await context.close();
    };
  });

  /** The reset time as the page should show it: New York time, as the browser runs in. */
  const nyTime = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });
  /** "resets at 3:00 PM", or "resets tomorrow at 12:00 AM" when the reset falls on New York's next day. */
  const nyDay = (ms: number) => new Date(ms).toLocaleDateString("en-US", { timeZone: "America/New_York" });
  const resetsNy = (iso: string) => (nyDay(Date.parse(iso)) === nyDay(Date.now()) ? `resets at ${nyTime(iso)}` : `resets tomorrow at ${nyTime(iso)}`);
  /** Run now and its count live in the run console, folded under "How I work"; wait for the run under way to end. */
  async function openConsole() {
    const fold = page.locator("details.fold", { hasText: "How I work" });
    await fold.waitFor();
    if (!(await fold.evaluate((e) => (e as HTMLDetailsElement).open))) await fold.locator("summary").click();
    await page.getByRole("button", { name: "Run now" }).waitFor({ timeout: 30_000 });
  }
  const myNetwork = () => page.evaluate(async () => ((await (await fetch("/api/limits")).json()) as { limits: { key: string; used: number }[] }).limits);

  it("a visitor sees the looks count under the paste box and on the wallet's Run now, and the list under Your limits", async () => {
    await clearOfTheHour();
    const w = (await newKey()).address;
    await standardWallet(world, w);
    await page.goto(chief.url.href);
    const note = page.locator('.limit-note[data-limit="looks"]');
    const end = new Date(windowOf("hour").end).toISOString();
    await expect.poll(() => note.textContent()).toBe(`10 of 10 left this hour, ${resetsNy(end)}`);

    // Paste a wallet: the page starts one look, and the count under Run now says so.
    await page.locator("#paste").fill(w);
    await page.getByRole("button", { name: "Look", exact: true }).click();
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 30_000 });
    await openConsole();
    const runNote = page.locator('.console-run .limit-note[data-limit="looks"]');
    await expect.poll(() => runNote.textContent(), { timeout: 15_000 }).toBe(`9 of 10 left this hour, ${resetsNy(end)}`);
    expect((await myNetwork()).find((l) => l.key === "looks")?.used).toBe(1);
    await page.locator(".console-head").screenshot({ path: join(SHOTS, "1-visitor-run-now-count.png") });

    // Your limits, at the foot of the page: every limit for a visitor, their network's looks, the looks-at-others share.
    const list = page.locator("details.your-limits");
    await list.locator("summary").click();
    await expect.poll(() => list.locator("li").count()).toBe(Object.keys(LIMITS.visitor).length + 3);
    expect(await list.locator('li[data-limit="looks"]').innerText()).toBe(`Looks at other wallets 9 of 10 left this hour, ${resetsNy(end)}`);
    expect(await list.locator('li[data-limit="why"]').innerText()).toMatch(/^Why\? looks 10 of 10 left this hour, resets (at|tomorrow at) /);
    expect(await list.locator('li[data-limit="new_wallets"]').innerText()).toMatch(/^New wallets signed in from your network 25 of 25 left today, resets (at|tomorrow at) /);
    expect(await list.locator('li[data-limit="network_looks"]').innerText()).toBe(`Looks from your network, everyone on it 39 of 40 left this hour, ${resetsNy(end)}`);
    expect(await list.locator('li[data-limit="look_others"]').innerText()).toMatch(/^Shared budget for looks at other wallets, everyone together \d+% of 40% used today, resets/);
    expect(await list.locator('li[data-limit="new_agents"]').count()).toBe(0);
    expect(await list.innerText()).toMatch(/Counted for your network \(you're not signed in\)/);
    await list.screenshot({ path: join(SHOTS, "2-your-limits-visitor.png") });
    expect(errors).toEqual([]);
  });

  it("signed in: the counts follow your wallet, Run now has its own, and they go down as you use them", async () => {
    await clearOfTheHour();
    const A = await newKey();
    await standardWallet(world, A.address);
    await installWallet(page, [A]);
    await page.goto(chief.url.href);
    await page.getByRole("button", { name: "Sign in with Test Wallet" }).click();
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 20_000 });
    const run = page.locator('.console-run .limit-note[data-limit="run_now"]');
    await expect.poll(() => run.textContent()).toMatch(/^10 of 10 left this hour, resets (at|tomorrow at) /);
    await expect.poll(() => page.locator('.limit-note[data-limit="why"]').textContent()).toMatch(/^30 of 30 left this hour/);
    await expect.poll(() => page.locator('.limit-note[data-limit="order_preview"]').textContent()).toMatch(/^20 of 20 left today, resets/);
    // Run now right after sign-in's own first run: not started (the agent's 30-second gap), so it isn't counted.
    await openConsole();
    const runNow = page.getByRole("button", { name: "Run now" });
    await runNow.click();
    await expect.poll(() => page.locator(".console-note").textContent(), { timeout: 15_000 }).toMatch(/^Not started: ran \d+ s ago/);
    expect(await run.textContent()).toMatch(/^10 of 10 left this hour/);
    // Nine used elsewhere (another tab): the count on the page follows after the next action.
    const { start, end } = windowOf("hour");
    await chief.useUp(shardName(`w:${A.address}`), counterKey("run_now", `w:${A.address}`, start), 10, end, 9);
    await runNow.click();
    await expect.poll(() => run.textContent(), { timeout: 15_000 }).toBe(`1 of 10 left this hour, ${resetsNy(new Date(end).toISOString())}`);
    // The last one used up: Run now is refused with the plain reason, and every count on the page says none are left.
    await chief.useUp(shardName(`w:${A.address}`), counterKey("run_now", `w:${A.address}`, start), 10, end, 1);
    await page.getByRole("button", { name: "Run now" }).click();
    await expect.poll(() => page.locator(".console-note").textContent(), { timeout: 15_000 }).toBe("Run now failed: Run now on your wallet: all 10 used this hour.");
    await expect.poll(() => run.textContent()).toBe(`None of 10 left this hour, ${resetsNy(new Date(end).toISOString())}`);
    expect(await run.evaluate((e) => e.classList.contains("limit-out"))).toBe(true);
    await page.evaluate(() => (document.querySelector<HTMLDetailsElement>("details.your-limits")!.open = true));
    await expect.poll(() => page.locator('details.your-limits li[data-limit="run_now"]').innerText()).toMatch(/^Run now on your wallet None of 10 left this hour/);
    await page.locator("details.your-limits").screenshot({ path: join(SHOTS, "3-your-limits-signed-in.png") });
    expect(errors).toEqual([]);
  });

  it("past the day's new agents, a new wallet signs in and the page says when its hourly checks start", async () => {
    const { start, end } = windowOf("day");
    await chief.useUp("global", counterKey("new_wallets", "everyone", start), NEW_AGENTS_PER_DAY, end, NEW_AGENTS_PER_DAY);
    const A = await newKey();
    await standardWallet(world, A.address);
    await installWallet(page, [A]);
    await page.goto(chief.url.href);
    await page.getByRole("button", { name: "Sign in with Test Wallet" }).click();
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 20_000 });
    const later = page.locator(".hourly-later");
    const at = nyTime(new Date(end).toISOString());
    await expect.poll(() => later.textContent()).toMatch(new RegExp(`^ Chief has started all the new agents it can today, so your hourly checks start (tomorrow )?at ${at.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\. Until then I look when you open this page or tap Run now\\.$`));
    await page.locator(".brief-sub").screenshot({ path: join(SHOTS, "5-hourly-checks-start-later.png") });
    expect(errors).toEqual([]);
  });

  it("says when Chief resumes, in local time, once the day's CoinGecko budget is used up", async () => {
    const b = await chief.budget();
    const u = await b.usage();
    await b.record("coingecko_credits", u.coingecko_credits.cap - u.coingecko_credits.spent);
    await page.goto(chief.url.href);
    const notice = page.locator(".budget-notice");
    const at = nyTime(new Date(windowOf("day").end).toISOString());
    await expect.poll(() => notice.textContent()).toMatch(new RegExp(`^Chief has used today's shared CoinGecko budget\\. Looks at wallets, hourly checks, Why\\? and trade quotes pause until (tomorrow at )?${at.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}, when the day's budget starts again\\.$`));
    await notice.screenshot({ path: join(SHOTS, "4-budget-used-up.png") });
  });
});
