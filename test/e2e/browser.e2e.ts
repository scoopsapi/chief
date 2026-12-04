// The real page in Chrome, against the real Worker (Miniflare, serving the built page and the API) with every outside
// service faked. A Wallet Standard wallet is injected that signs with test keys and can switch accounts or disconnect.
//
// Uses the Chrome already installed on this machine (playwright-core, channel "chrome"); Playwright's own Chromium is
// not downloaded. Without Chrome the suite is skipped. To use Playwright's Chromium instead:
//   npx playwright-core install chromium && E2E_BROWSER=chromium npm run test:e2e -- browser
// E2E_HEADED=1 shows the browser.
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SAMPLE_WALLETS } from "../../src/web/config";
import { startChief, type Chief } from "./support/harness";
import { installWallet } from "./support/fake-wallet";
import { newKey, type TestKey } from "./support/keys";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

async function launch(): Promise<Browser | null> {
  const opts = { headless: process.env.E2E_HEADED !== "1" };
  try {
    return process.env.E2E_BROWSER === "chromium" ? await chromium.launch(opts) : await chromium.launch({ ...opts, channel: process.env.E2E_BROWSER || "chrome" });
  } catch (e) {
    console.warn(`browser suite skipped: no browser could be launched (${(e as Error).message.split("\n")[0]})`);
    return null;
  }
}

const browser = await launch();

describe.skipIf(!browser)("the page, in Chrome, with a test wallet", () => {
  let chief: Chief;
  const world = new World();
  let context: BrowserContext;
  let page: Page;
  const errors: string[] = [];

  beforeAll(async () => {
    chief = await startChief(world);
  });
  afterAll(async () => {
    await chief?.close();
    await browser?.close();
  });
  beforeEach(async () => {
    context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
    page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    return async () => {
      await context.close();
    };
  });

  /** An element's text colour next to the theme's success (--ok) and caution (--med) colours, all as the page computes them. */
  const colours = (selector: string) =>
    page.evaluate((sel) => {
      const probe = (v: string) => {
        const d = document.createElement("span");
        d.style.color = `var(${v})`;
        document.body.appendChild(d);
        const c = getComputedStyle(d).color;
        d.remove();
        return c;
      };
      return { color: getComputedStyle(document.querySelector(sel)!).color, ok: probe("--ok"), med: probe("--med") };
    }, selector);

  const me = () => page.evaluate(async () => ((await (await fetch("/api/me")).json()) as { address: string | null }).address);
  const url = () => new URL(page.url());

  async function keys(n: number): Promise<TestKey[]> {
    const out: TestKey[] = [];
    for (let i = 0; i < n; i++) {
      const k = await newKey();
      await standardWallet(world, k.address);
      out.push(k);
    }
    return out;
  }

  /** Cleanup lives under Housekeeping, folded away; open it before touching a cleanup card. */
  async function openHousekeeping() {
    const fold = page.locator("details.fold", { hasText: "Housekeeping" });
    await fold.waitFor();
    if (!(await fold.evaluate((e) => (e as HTMLDetailsElement).open))) await fold.locator("summary").click();
  }

  async function signInFromLanding(key: TestKey) {
    await page.goto(chief.url.href);
    await page.getByRole("button", { name: "Sign in with Test Wallet" }).click();
    await page.waitForURL((u) => u.searchParams.get("w") === key.address && u.searchParams.get("k") === "own");
    await expect.poll(me).toBe(key.address);
    // The first run starts about two seconds after sign-in and streams in: the holdings lead the page.
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 20_000 });
    await openHousekeeping();
    await page.getByRole("button", { name: "Review and pick" }).waitFor({ timeout: 20_000 });
  }

  it("leads with your holdings and what changed since you last looked; cleanup is folded away under Housekeeping", async () => {
    const [A] = await keys(1);
    await installWallet(page, [A]);
    await page.goto(chief.url.href);
    await page.getByRole("button", { name: "Sign in with Test Wallet" }).click();
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 20_000 });
    // Order on the page: your wallet, then the brief, then what needs you.
    const tops = await page.evaluate(() => ["section.holdings", "section.brief-panel", "#inbox-h"].map((q) => document.querySelector(q)!.getBoundingClientRect().top));
    expect(tops[0]).toBeLessThan(tops[1]);
    expect(tops[1]).toBeLessThan(tops[2]);
    expect(await page.locator(".holdings .holding").count()).toBeGreaterThan(1);
    expect(await page.locator(".holdings .holding").first().innerText()).toMatch(/\$/);
    // The brief arrives from the first run, written by "Claude" with code's figures in it.
    await expect.poll(() => page.locator(".brief-lines li").first().textContent(), { timeout: 15_000 }).toMatch(/^Your wallet is \$[\d,]+\.\d\d\.$/);
    // No "SOL recovered" hero: it sits inside the folded Housekeeping section.
    const fold = page.locator("details.fold", { hasText: "Housekeeping" });
    expect(await fold.evaluate((e) => (e as HTMLDetailsElement).open)).toBe(false);
    expect(await page.locator(".counter-n").isVisible()).toBe(false);
    expect(await page.getByRole("button", { name: "Review and pick" }).isVisible()).toBe(false);
    // Check-ins lead with the holdings and never claim a clean-up.
    const s = await chief.state(A.address);
    expect(s.timeline[0].headline).toMatch(/^Watched \d+ holdings · \$/);
    expect(s.timeline.map((t) => t.headline).join(" ")).not.toMatch(/tidy|clean|returned|recovered/i);
    expect(world.briefRequests.length).toBeGreaterThan(0);
  });

  it("signs in, opens my inbox from the start page, and signs out", async () => {
    const [A] = await keys(1);
    const wallet = await installWallet(page, [A]);
    await signInFromLanding(A);
    expect(wallet.signIns).toEqual(["siws"]);
    await expect.poll(() => page.locator(".brief-kicker").textContent()).toContain("Your wallet");
    await page.getByRole("button", { name: "Chief of Staff, home" }).click();
    await page.getByText(`Signed in as ${short(A.address)}`).waitFor();
    await page.getByRole("button", { name: "Open my wallet" }).click();
    await page.waitForURL((u) => u.searchParams.get("w") === A.address && u.searchParams.get("k") === "own");
    await openHousekeeping();
    await page.getByRole("button", { name: "Review and pick" }).waitFor();
    await page.getByRole("button", { name: "Chief of Staff, home" }).click();
    await page.getByRole("button", { name: "Not you? Sign out" }).click();
    await page.getByRole("button", { name: "Sign in with Test Wallet" }).waitFor();
    await expect.poll(me).toBeNull();
  });

  it("signs in through the signMessage fallback when the wallet has no Sign In With Solana", async () => {
    const [A] = await keys(1);
    const wallet = await installWallet(page, [A], { signIn: false });
    await signInFromLanding(A);
    expect(wallet.signIns).toEqual(["message"]);
  });

  it("the sign flow: build, the wallet signs, the card turns signed and the counter grows", async () => {
    const [A] = await keys(1);
    const wallet = await installWallet(page, [A]);
    await signInFromLanding(A);
    await expect.poll(() => page.locator(".counter-n").innerText()).toBe("0.0000");
    const before = world.sent.length;
    await page.getByRole("button", { name: "Review and pick" }).click();
    // The pick: empty accounts and wrapped SOL start ticked, the dust burn unticked; tick it, review, confirm.
    const burnRow = page.locator(".pick-burn .pick-row").first();
    expect(await burnRow.locator("input").isChecked()).toBe(false);
    await burnRow.locator("input").check();
    await page.getByRole("button", { name: /^Review \d+ of \d+$/ }).click();
    await page.getByText("Are you sure?").waitFor();
    expect(await page.locator(".confirm-burn").count()).toBe(1);
    await page.getByRole("button", { name: "Go back" }).click(); // back to the pick, choices kept
    expect(await burnRow.locator("input").isChecked()).toBe(true);
    await page.getByRole("button", { name: /^Review \d+ of \d+$/ }).click();
    await page.getByRole("button", { name: /^Yes, burn 1 and close$/ }).click();
    await page.locator('article[aria-label^="Signed:"]').first().waitFor({ timeout: 20_000 });
    const card = page.locator('article[aria-label^="Signed:"]').first();
    expect(await card.locator(".stamp").innerText()).toMatch(/^signed$/i);
    expect(await card.locator(".kicker").first().innerText()).toMatch(/· done$/i);
    expect(await page.locator(".card-unknown, .stamp-check").count()).toBe(0);
    const state = await chief.state(A.address);
    const signed = state.cards.find((c) => c.kind === "reclaim" && c.status === "signed")!;
    expect(signed.signature).toBeTruthy();
    expect(world.sent.slice(before).map((t) => t.wire)).toEqual(wallet.signedTransactions);
    await expect.poll(() => page.locator(".counter-n").innerText(), { timeout: 10_000 }).toBe((state.reclaimedLamports / 1e9).toFixed(4));
    expect(state.reclaimedLamports).toBeGreaterThan(0);
    await page.getByRole("link", { name: /Last clean-up on Solscan/ }).waitFor();
  });

  it("a card whose send can't be confirmed either way: a caution ('Check', 'not confirmed yet'), never a tick or 'Sent'", async () => {
    const [A] = await keys(1);
    const wallet = await installWallet(page, [A]);
    await signInFromLanding(A);
    await page.getByRole("button", { name: "Review and pick" }).click();
    await page.getByRole("button", { name: /^Review \d+ of \d+$/ }).click();
    world.sendFaults = ["http-error"]; // the send answers with an HTTP error: it can't be told whether it went out
    try {
      await page.getByRole("button", { name: /^Yes, / }).click();
      await page.locator("article.card-unknown").waitFor({ timeout: 60_000 }); // about 30 s of watching first
    } finally {
      world.sendFaults = [];
    }
    expect(wallet.signedTransactions).toHaveLength(1);
    const card = page.locator("article.card-unknown");
    expect(await card.locator(".stamp").innerText()).toMatch(/^check$/i);
    expect(await card.locator(".stamp.stamp-check").count()).toBe(1);
    expect(await card.locator(".kicker").first().innerText()).toMatch(/· not confirmed yet$/i);
    await card.getByText("We couldn't confirm whether it went out.", { exact: false }).waitFor();
    await card.getByRole("link", { name: /View on Solscan/ }).waitFor();
    expect(await card.getByText(/sent, confirming|Confirmed on Solana/i).count()).toBe(0);
    // No tick, and the caution colour rather than the success one.
    expect(await card.locator(".stamp").evaluate((e) => getComputedStyle(e, "::before").content)).toBe("none");
    const c = await colours("article.card-unknown .stamp");
    expect(c.color).toBe(c.med);
    expect(c.color).not.toBe(c.ok);
    const k = await colours("article.card-unknown .kicker");
    expect(k.color).toBe(k.med);
  });

  it("follows the wallet to another account: signs out at once, shows the new account read-only, then signs in as it", async () => {
    const [A, B] = await keys(2);
    const wallet = await installWallet(page, [A, B]);
    await signInFromLanding(A);
    await wallet.switchTo(1);
    await page.waitForURL((u) => u.searchParams.get("w") === B.address && u.searchParams.get("k") !== "own");
    await expect.poll(me).toBeNull();
    await page.getByText(`Test Wallet is on ${short(B.address)}`).waitFor();
    // A's inbox is gone from the page, and B's cards can't be signed until B signs in.
    expect(await page.locator(".brief-kicker").textContent()).toContain(short(B.address));
    await page.getByRole("button", { name: `Sign in as ${short(B.address)}` }).click();
    await page.waitForURL((u) => u.searchParams.get("w") === B.address && u.searchParams.get("k") === "own");
    await expect.poll(me).toBe(B.address);
    await openHousekeeping();
    await page.getByRole("button", { name: "Review and pick" }).waitFor({ timeout: 20_000 });
    expect(await page.getByRole("button", { name: "Review and pick" }).isEnabled()).toBe(true);
    expect(await page.locator(".brief-kicker").textContent()).toContain("Your wallet");
  });

  it("disconnecting the wallet signs the page out", async () => {
    const [A] = await keys(1);
    const wallet = await installWallet(page, [A]);
    await signInFromLanding(A);
    await wallet.disconnect();
    await page.getByText("switched to an account this page has not seen. You were signed out").waitFor();
    await expect.poll(me).toBeNull();
    await expect.poll(() => page.locator(".brief-kicker").textContent()).toContain("read-only");
    expect(url().searchParams.get("k")).toBeNull();
    // The owner's inbox is no longer on the page, and nothing on it can be signed.
    await expect.poll(() => page.locator("button", { hasText: /^Sign to / }).and(page.locator(":enabled")).count()).toBe(0);
  });

  // BUG (page): after a disconnect the page shows the same wallet as a read-only look (its "peek-" agent) but never
  // starts that look, so it reads "No run yet for this wallet" for a wallet looked at seconds ago, until Run now is
  // pressed. Cause: src/web/live/ChiefProvider.tsx. The route's kind changes from "own" to "pasted" on the same wallet,
  // so the provider is not remounted (App.tsx keys it by wallet only). In that commit the effect that resets `live` and
  // the peek effect run together, and the peek effect still sees the owner agent's `live` state (a fresh lastRun): it
  // sets `peeked.current = wallet` and skips; when the peek agent's empty state arrives, `peeked.current === wallet`
  // blocks the peek for good. Smallest fix: in App.tsx key the provider by wallet and kind,
  // `key={`${route.wallet}#${me && route.wallet === me ? "own" : route.kind}`}` (or key `peeked` by agent name).
  it("after a disconnect, the read-only look at the same wallet starts its own run", async () => {
    const [A] = await keys(1);
    const wallet = await installWallet(page, [A]);
    await signInFromLanding(A);
    await wallet.disconnect();
    await expect.poll(() => page.locator(".brief-kicker").textContent()).toContain("read-only");
    await chief.waitForState(`peek-${A.address}`, (s) => s.lastRun?.trigger === "peek", 30_000) // a first request in this local runtime sometimes stalls until its 15 s timeout, then the retry goes through;
  });

  it("shows sample data only with ?mock=1; without it a wallet's page is the live agent or says it can't be reached", async () => {
    const sample = SAMPLE_WALLETS[0].address;
    await page.goto(`${chief.url.origin}/?mock=1&w=${sample}`);
    await page.getByText("Mock mode is on (?mock=1)").waitFor();
    await page.goto(`${chief.url.origin}/?w=${sample}`);
    // The live agent, not sample data: a sample wallet starts its own look at once, so the page shows either that look
    // under way or (in a fake world with no holdings for it) that there is no run yet.
    await page.locator(".brief-h").filter({ hasText: /No run yet for this wallet|Looking over this wallet now|Here's this wallet/ }).waitFor({ timeout: 15_000 });
    expect(await page.getByText("Mock mode is on").count()).toBe(0);
    expect(await page.getByText("Sample data.").count()).toBe(0);
    // The agent unreachable: the page says so and shows nothing in its place.
    await page.routeWebSocket(/\/agents\//, (ws) => ws.close());
    await page.goto(`${chief.url.origin}/?w=${SAMPLE_WALLETS[1].address}`);
    await page.getByText("Agent unreachable").waitFor({ timeout: 20_000 });
    expect(await page.getByText("Sample data.").count()).toBe(0);
    expect(await page.locator("article.card").count()).toBe(0);
  });

  it("raised no page errors", () => {
    expect(errors).toEqual([]);
  });
});
