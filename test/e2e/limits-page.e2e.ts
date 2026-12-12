// The limits on the page, in Chrome: the count next to each limited button in the reader's own time, the "Your limits"
// list at the foot of every page, and the plain notice when the day's shared budget is used up. Screenshots of each go
// to test-results/limits/ (not committed) for review.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { counterKey, LIMITS, NEW_AGENTS_PER_DAY, shardName, windowOf } from "../../src/worker/limits";
import { clearOfTheHour, freshIp, ROOT, startChief, type Chief } from "./support/harness";
import { openChrome } from "./support/chrome";
import { installWallet } from "./support/fake-wallet";
import { newKey } from "./support/keys";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";
import { DEMO_WALLET } from "../../src/web/config";

const SHOTS = join(ROOT, "test-results/limits");
const chrome = await openChrome("limits-page.e2e.ts");

describe.skipIf(!chrome.available)("the limits on the page", { timeout: 240_000 }, () => {
  let chief: Chief;
  const world = new World();
  let context: BrowserContext;
  let page: Page;
  const errors: string[] = [];
  /** The network this test's browser comes from (each test has its own), as its counters are keyed. */
  let net = "";

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    chief = await startChief(world);
  });
  afterAll(async () => {
    await chief?.close();
    await chrome.close();
  });
  beforeEach(async () => {
    const ip = freshIp();
    net = `v4:${ip}`;
    ({ context, page } = await chrome.freshPage({ viewport: { width: 1280, height: 900 }, timezoneId: "America/New_York", locale: "en-US", extraHTTPHeaders: { "cf-connecting-ip": ip } }));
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
  /** Check now (Run now) and its count sit under the wallet's total; wait for the look under way to end. */
  async function openConsole() {
    await page.getByRole("button", { name: "Check now" }).waitFor({ timeout: 30_000 });
  }
  const myNetwork = () => page.evaluate(async () => ((await (await fetch("/api/limits")).json()) as { limits: { key: string; used: number }[] }).limits);

  it("a visitor: three looks a day, counted down with when they reset, then shown as none left; the saved look says when it was made; reopening is free", async () => {
    await clearOfTheHour();
    const w = (await newKey()).address;
    await standardWallet(world, w);
    await page.goto(chief.url.href);
    const note = page.locator('.limit-note[data-limit="looks"]');
    const dayEnd = new Date(windowOf("day").end).toISOString();
    // Before any is used, the paste box says the limit in plain words, not as a counter.
    await expect.poll(() => note.textContent()).toBe("You can look at up to 3 wallets a day.");

    // Paste a wallet: the page starts one of the day's three looks, and the count under Run now says two are left.
    await page.locator("#paste").fill(w);
    await page.getByRole("button", { name: "Look", exact: true }).click();
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 30_000 });
    await openConsole();
    const runNote = page.locator('.check-now .limit-note[data-limit="looks"]');
    await expect.poll(() => runNote.textContent(), { timeout: 15_000 }).toBe(`2 of 3 left today, ${resetsNy(dayEnd)}`);
    expect((await myNetwork()).find((l) => l.key === "looks")?.used).toBe(1);
    const look = (await chief.state(`peek-${w}`)).lastRun!;
    await expect.poll(() => page.locator(".saved-look").textContent()).toBe(`Chief's look from ${nyTime(look.startedAt)}`);
    await page.locator(".check-now").screenshot({ path: join(SHOTS, "1-visitor-run-now-count.png") });
    await page.locator(".brief-sub").screenshot({ path: join(SHOTS, "6-saved-look.png") });

    // Your limits, at the foot of the page: every limit for a visitor, their network's looks, the looks-at-others share.
    const list = page.locator("details.your-limits");
    await list.locator("summary").click();
    await expect.poll(() => list.locator("li").count()).toBe(Object.keys(LIMITS.visitor).length + 4);
    expect(await list.locator('li[data-limit="looks"]').innerText()).toBe(`Wallets looked at (not your own) 2 of 3 left today, ${resetsNy(dayEnd)}`);
    expect(await list.locator('li[data-limit="why"]').innerText()).toMatch(/^Why\? on different holdings 10 of 10 left today, resets (at|tomorrow at) /);
    expect(await list.locator('li[data-limit="new_wallets"]').innerText()).toMatch(/^New wallets signed in from your network 25 of 25 left today, resets (at|tomorrow at) /);
    expect(await list.locator('li[data-limit="network_looks"]').innerText()).toBe(`Looks from your network, everyone on it 74 of 75 left today, ${resetsNy(dayEnd)}`);
    expect(await list.locator('li[data-limit="look_others"]').innerText()).toMatch(/^Shared budget for looks at other wallets, everyone together \d+% of 40% used today, resets/);
    expect(await list.locator('li[data-limit="new_agents"]').count()).toBe(0);
    expect(await list.locator('li[data-limit="sign_ins"]').innerText()).toMatch(/^Sign-ins from your network, everyone on it 20 of 20 left this hour, resets /);
    expect(await list.innerText()).toMatch(/Counted for your network \(you're not signed in\)/);
    await list.screenshot({ path: join(SHOTS, "2-your-limits-visitor.png") });

    // Reopening the wallet: the saved look, no new run, nothing more counted.
    const m = world.mark();
    await page.reload();
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 30_000 });
    await expect.poll(() => page.locator(".saved-look").textContent()).toBe(`Chief's look from ${nyTime(look.startedAt)}`);
    await page.waitForTimeout(1500);
    expect((await chief.state(`peek-${w}`)).lastRun!.id).toBe(look.id);
    expect(world.since(m).filter((r) => r.service !== "bumpwise")).toEqual([]);
    expect((await myNetwork()).find((l) => l.key === "looks")?.used).toBe(1);

    // The other two used (in other tabs): the count says none are left, with when they come back.
    const { start, end } = windowOf("day");
    await chief.useUp(shardName(net), counterKey("looks", net, start), LIMITS.visitor.looks!.limit, end, 2);
    await page.reload();
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 30_000 });
    await openConsole();
    await expect.poll(() => runNote.textContent(), { timeout: 15_000 }).toBe(`None of 3 left today, ${resetsNy(dayEnd)}`);
    expect(await runNote.getAttribute("class")).toMatch(/\blimit-out\b/);
    expect(errors).toEqual([]);
  });

  it("a visitor opening the example wallet: free, the count stays where it was, and no Check now or free note on it", async () => {
    await clearOfTheHour();
    await standardWallet(world, DEMO_WALLET);
    await page.goto(chief.url.href);
    const dayEnd = new Date(windowOf("day").end).toISOString();
    const note = page.locator('.limit-note[data-limit="looks"]');
    await expect.poll(() => note.textContent()).toBe("You can look at up to 3 wallets a day.");
    expect(await page.locator(".home-example").innerText()).toMatch(/Examples are free and don't count toward your daily limit\.$/);
    await page.getByRole("button", { name: "See an example wallet", exact: true }).click();
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 30_000 });
    // An example's agent checks on its own: its first screen has no Check now and no note about it (the home page
    // already said examples are free), so the total and its findings fit a phone's first screen.
    await page.locator(".look-slim").waitFor();
    expect(await page.locator(".check-now").count()).toBe(0);
    expect(await page.locator(".wallet-view").getByText("Example wallets are free to open.").count()).toBe(0);
    expect((await myNetwork()).filter((l) => l.key === "looks" || l.key === "network_looks").map((l) => l.used)).toEqual([0, 0]);
    await page.locator(".hero").screenshot({ path: join(SHOTS, "7-example-free.png") });
    // Back home: still all three, said plainly.
    await page.goto(chief.url.href);
    await expect.poll(() => note.textContent()).toBe("You can look at up to 3 wallets a day.");
    await page.locator("details.your-limits > summary").click();
    expect(await page.locator("details.your-limits").innerText()).toMatch(/Example wallets are free to open\. Signing in gives you more\./);

    // Why? running low (6 of 10 used): no counter on an example's page, though the limit is the same; a pasted wallet's
    // page shows it.
    const { start, end } = windowOf("day");
    await chief.useUp(shardName(net), counterKey("why", net, start), LIMITS.visitor.why!.limit, end, 6);
    await page.goto(`${chief.url.origin}/?w=${DEMO_WALLET}`);
    await page.locator(".holdings-sec").waitFor({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    expect(await page.locator('.limit-note[data-limit="why"]').count()).toBe(0);
    expect((await myNetwork()).find((l) => l.key === "why")?.used).toBe(6);
    const w = (await newKey()).address;
    await standardWallet(world, w);
    await page.goto(`${chief.url.origin}/?w=${w}`);
    await expect.poll(() => page.locator('.limit-note[data-limit="why"]').textContent(), { timeout: 30_000 }).toBe(`4 of 10 left today, ${resetsNy(dayEnd)}`);
    expect(errors).toEqual([]);
  });

  it("signed in: Run now is once a day, shown as 1 left, then used with when it resets", async () => {
    await clearOfTheHour();
    const A = await newKey();
    await standardWallet(world, A.address);
    await installWallet(page, [A]);
    await page.goto(chief.url.href);
    await page.getByRole("button", { name: "Connect Test Wallet" }).click();
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 20_000 });
    const dayEnd = new Date(windowOf("day").end).toISOString();
    const run = page.locator('.check-now .limit-note[data-limit="run_now"]');
    await expect.poll(() => run.textContent()).toBe("1 left today");
    // A full allowance isn't shown beside its button (only once it runs low); "Your limits" still lists it, with
    // the reset in local time.
    await page.locator(".qa", { hasText: "Add alert" }).click();
    await page.locator('[data-sheet="alerts"]').getByRole("button", { name: "Preview" }).waitFor();
    expect(await page.locator('.limit-note[data-limit="order_preview"]').count()).toBe(0);
    await page.keyboard.press("Escape");
    expect(await page.locator('.limit-note[data-limit="why"]').count()).toBe(0);
    await page.locator("details.your-limits > summary").click();
    await expect.poll(() => page.locator('details.your-limits li[data-limit="why"]').innerText()).toMatch(/^Why\? on different holdings 30 of 30 left today, resets (at|tomorrow at) /);
    await expect.poll(() => page.locator('details.your-limits li[data-limit="order_preview"]').innerText()).toMatch(/20 of 20 left today, resets/);
    await page.locator("details.your-limits > summary").click();
    // Run now right after sign-in's own first run: not started (the agent's 30-second gap), so it isn't counted.
    await openConsole();
    const runNow = page.getByRole("button", { name: "Check now" });
    await runNow.click();
    await expect.poll(() => page.locator(".check-note").textContent(), { timeout: 15_000 }).toMatch(/^Not started: ran \d+ s ago/);
    expect(await run.textContent()).toBe("1 left today");
    // Used (in another tab): Run now is refused with the plain reason, and the count says when it comes back.
    const { start, end } = windowOf("day");
    await chief.useUp(shardName(`w:${A.address}`), counterKey("run_now", `w:${A.address}`, start), 1, end, 1);
    await runNow.click();
    await expect.poll(() => page.locator(".check-note").textContent(), { timeout: 15_000 }).toBe("Check now failed: Run now on your wallet: used today.");
    await expect.poll(() => run.textContent()).toBe(`Used today, ${resetsNy(dayEnd)}`);
    expect(await run.evaluate((e) => e.classList.contains("limit-out"))).toBe(true);
    await page.evaluate(() => (document.querySelector<HTMLDetailsElement>("details.your-limits")!.open = true));
    await expect.poll(() => page.locator('details.your-limits li[data-limit="run_now"]').innerText()).toBe(`Run now on your wallet Used today, ${resetsNy(dayEnd)}`);
    await page.locator("details.your-limits").screenshot({ path: join(SHOTS, "3-your-limits-signed-in.png") });
    expect(errors).toEqual([]);
  });

  it("past the day's new agents, a new wallet signs in and the page says when its regular checks start", async () => {
    const { start, end } = windowOf("day");
    await chief.useUp("global", counterKey("new_wallets", "everyone", start), NEW_AGENTS_PER_DAY, end, NEW_AGENTS_PER_DAY);
    const A = await newKey();
    await standardWallet(world, A.address);
    await installWallet(page, [A]);
    await page.goto(chief.url.href);
    await page.getByRole("button", { name: "Connect Test Wallet" }).click();
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 20_000 });
    const later = page.locator(".hourly-later");
    const at = nyTime(new Date(end).toISOString());
    await expect.poll(() => later.textContent()).toMatch(new RegExp(`^ Chief has started all the new agents it can today, so your regular checks \\(every 4 hours\\) start (tomorrow )?at ${at.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\. Until then Chief looks when you open this page or tap Check now\\.$`));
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
    await expect.poll(() => notice.textContent()).toMatch(new RegExp(`^Chief has used today's shared CoinGecko budget\\. Looks at wallets, the regular checks, Why\\? and trade quotes pause until (tomorrow at )?${at.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}, when the day's budget starts again\\.$`));
    await notice.screenshot({ path: join(SHOTS, "4-budget-used-up.png") });
  });
});
