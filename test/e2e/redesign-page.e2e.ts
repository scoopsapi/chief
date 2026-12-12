// The redesigned wallet side in Chrome: nothing wider than a phone at 390 px, sheets that the Back button closes and
// that hand focus back, someone else's wallet with its owner's controls hidden, the receipt that leads with what you
// did, and alerts in your own words with an undo. The real Worker (Miniflare) and the fake world, as in browser.e2e.ts.
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DEMO_WALLET, SAMPLE_WALLETS } from "../../src/web/config";
import { WHY_VERSION, whyFits } from "../../src/core/whyFresh";
import type { HoldingWhy } from "../../src/core/types";
import { startChief, type Chief } from "./support/harness";
import { openChrome } from "./support/chrome";
import { installWallet } from "./support/fake-wallet";
import { newKey, type TestKey } from "./support/keys";
import { addUsdcAndImpostor, standardWallet } from "./support/wallets";
import { ordinaryTrader } from "./support/trading";
import { World } from "./support/world";

const chrome = await openChrome("redesign-page.e2e.ts");

describe.skipIf(!chrome.available)("the redesigned wallet side, in Chrome", { timeout: 180_000 }, () => {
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
    await chrome.close();
  });

  async function fresh(width = 390, height = 844) {
    ({ context, page } = await chrome.freshPage({ viewport: { width, height }, hasTouch: width < 600, isMobile: width < 600 }));
    page.on("pageerror", (e) => errors.push(e.message));
  }
  beforeEach(() => async () => {
    await context?.close();
  });

  async function key(): Promise<TestKey> {
    const k = await newKey();
    await standardWallet(world, k.address);
    return k;
  }
  async function signIn(k: TestKey) {
    await installWallet(page, [k]);
    await page.goto(chief.url.href);
    await page.getByRole("button", { name: "Connect Test Wallet" }).click();
    await page.waitForURL((u) => u.searchParams.get("w") === k.address && u.searchParams.get("k") === "own");
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 30_000 });
  }
  /** The page is never wider than the screen (the 441-px bug class, and tables that cut off). */
  const noOverflow = async (what: string) => {
    const w = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, view: innerWidth }));
    expect(w.doc, `${what}: page ${w.doc}px wide on a ${w.view}px screen`).toBeLessThanOrEqual(w.view);
    expect(w.body, `${what}: body`).toBeLessThanOrEqual(w.view);
  };

  it("at 390 px nothing is wider than the screen: home, your wallet, its sheets, a looked-up wallet, How Chief works", async () => {
    await fresh(390);
    const k = await key();
    await installWallet(page, [k]);
    await page.goto(chief.url.href);
    await page.locator(".landing").waitFor();
    await page.getByRole("button", { name: "Connect Test Wallet" }).waitFor();
    await noOverflow("home");
    await page.getByRole("button", { name: "Connect Test Wallet" }).click();
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 30_000 });
    await page.locator("#inbox-h").waitFor({ timeout: 30_000 });
    await noOverflow("your wallet");
    // Every fold of "Chief works for you" open, and every card's Why? open.
    for (const s of await page.locator("details.fold > summary").all()) await s.click();
    for (const b of await page.locator(".card-why").all()) await b.click();
    await noOverflow("your wallet, everything open");
    for (const [qa, sheet] of [
      ["Trade", "trade"],
      ["Add alert", "alerts"],
      ["Clean up", "clean-up"],
    ] as const) {
      await page.locator(".qa", { hasText: qa }).click();
      await page.locator(`[data-sheet="${sheet}"]`).waitFor();
      await noOverflow(`${qa} sheet`);
      await page.keyboard.press("Escape");
      await page.locator(`[data-sheet="${sheet}"]`).waitFor({ state: "detached" });
    }
    await page.getByRole("button", { name: /^Your account/ }).click();
    await page.locator('[data-sheet="account"]').waitFor();
    await noOverflow("Your account");
    await page.keyboard.press("Escape");
    await page.goto(`${chief.url.origin}/?mock=1&w=${SAMPLE_WALLETS[0].address}`);
    await page.locator(".holdings-total").waitFor({ timeout: 20_000 });
    await noOverflow("an example wallet (sample data)");
    await page.goto(`${chief.url.origin}/how`);
    await page.locator(".how-h").waitFor();
    await noOverflow("How Chief works");
  });

  for (const width of [360, 390])
    it(`at ${width} px, numbers in facts lists never wrap, and a unique symbol drops its short mint`, async () => {
      await fresh(width, 800);
      const k = await key();
      await signIn(k);
      await page.locator("#inbox-h").waitFor({ timeout: 30_000 });
      for (const b of await page.locator(".card-why").all()) await b.click();
      await page.locator(".why-facts").first().waitFor();
      /** Every value marked as a number sits on one line. */
      const wrapped = () =>
        page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>(".facts dd.num")]
            .filter((el) => el.getClientRects().length > 1 || el.offsetHeight > parseFloat(getComputedStyle(el).lineHeight || "20") * 1.5)
            .map((el) => el.textContent),
        );
      expect(await page.locator(".facts dd.num").count()).toBeGreaterThan(0);
      expect(await wrapped()).toEqual([]);
      // JUP is the only JUP in this wallet: "what your JUP is worth", not "JUP (JUPy…DvCN)".
      expect(await page.locator(".why-facts").first().innerText()).not.toMatch(/JUP \(JUPy/);
      await noOverflow(`cards' Why? at ${width}`);
      // The receipt's facts too.
      await page.locator(".qa", { hasText: "Clean up" }).click();
      await page.getByRole("button", { name: "Review and pick" }).click();
      await page.getByRole("button", { name: /^Review \d+ of \d+$/ }).click();
      await page.getByRole("button", { name: /^Yes, / }).click();
      await page.locator('article[aria-label^="Signed:"]').getByRole("link", { name: "Receipt" }).click({ timeout: 30_000 });
      await page.locator(".rcpt-badges").getByText("Verified ✓").waitFor({ timeout: 20_000 });
      await page.locator("details.fold > summary", { hasText: "How this is verified" }).click();
      expect(await wrapped()).toEqual([]);
      await noOverflow(`receipt at ${width}`);
    });

  it("a sheet: opens over the page with its own #address, Back closes it, focus goes back to what opened it", async () => {
    await fresh(1280, 900);
    const k = await key();
    await signIn(k);
    const trade = page.locator(".qa", { hasText: "Trade" });
    await trade.click();
    const sheet = page.locator('[data-sheet="trade"]');
    await sheet.waitFor();
    expect(new URL(page.url()).hash).toBe("#trade");
    expect(await sheet.getAttribute("aria-modal")).toBe("true");
    // Pick a holding: the sheet becomes that token's trade.
    await sheet.locator(".pick-holding-btn", { hasText: "JUP" }).click();
    await page.locator('[data-sheet="trade-JUP"]').getByPlaceholder("Amount of JUP").waitFor();
    // Focus stays inside: tabbing never leaves the sheet.
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => !!document.activeElement?.closest(".sheet"))).toBe(true);
    }
    await page.goBack();
    await page.locator(".sheet").waitFor({ state: "detached" });
    expect(new URL(page.url()).searchParams.get("w")).toBe(k.address);
    expect(new URL(page.url()).hash).toBe("");
    expect(await page.evaluate(() => document.activeElement?.textContent ?? "")).toContain("Trade");
  });

  it("someone else's wallet: a read-only banner inviting you to connect, and none of its owner's controls", async () => {
    await fresh(1280, 900);
    const owner = await key();
    await page.goto(`${chief.url.origin}/?w=${owner.address}`);
    await page.locator(".look-banner").getByText("You're looking at someone else's wallet, read-only.").waitFor();
    await page.locator(".look-banner").getByRole("button", { name: "Connect yours" }).waitFor();
    await chief.waitForState(`peek-${owner.address}`, (s) => s.lastRun?.stage === "done", 30_000);
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 20_000 });
    await page.locator("article.card").first().waitFor({ timeout: 20_000 });
    expect(await page.locator(".card-sign").count()).toBe(0); // no Sign, Got it
    expect(await page.getByRole("button", { name: "Not this one" }).count()).toBe(0);
    expect(await page.locator(".qa").count()).toBe(0); // no Trade, Add alert, Clean up
    expect(await page.locator(".h-trade-btn").count()).toBe(0);
    expect(await page.locator(".ro-note").first().textContent()).toBe("Only this wallet's owner can act on this.");
    // It is someone else's wallet in the words too: "What it holds", and the brief never says "your wallet". Since Dec 12
    // the brief has no line restating the total, and nothing else here is real: a brief with no lines gets no box at
    // all (only the market line, when there is one), never a box that only says nothing else stands out.
    expect(await page.locator("#holdings-h").textContent()).toBe("What it holds");
    const brief = (await chief.waitForState(`peek-${owner.address}`, (s) => !!s.brief, 30_000)).brief!;
    expect(brief.lines).toEqual([]);
    expect(brief.lines.join(" ")).not.toMatch(/\b[Yy]our wallet\b/);
    await expect.poll(() => page.locator(".brief-panel").count(), { timeout: 15_000 }).toBe(0);
    expect(await page.getByText("Nothing else stands out.").count()).toBe(0);
    // Why? and Check now still work for anyone.
    await page.locator(".card-why").first().click();
    await page.locator(".why").first().waitFor();
    expect(await page.getByRole("button", { name: "Check now" }).count()).toBe(1);
    // "Get SOL back": no "You've got back with Chief" counter and nothing returned "to you"; the owner's part says so.
    const cleanup = page.locator("details.fold").filter({ has: page.locator("summary", { hasText: "Get SOL back" }) });
    await cleanup.locator("summary").click();
    await expect.poll(() => cleanup.innerText(), { timeout: 10_000 }).toMatch(/Only this wallet's owner can do this\./);
    expect(await cleanup.locator(".counter").count()).toBe(0);
    const cleanupText = await cleanup.innerText();
    expect(cleanupText).toMatch(/is sitting in empty or dust accounts\. Closing them would return it to this wallet\./);
    expect(cleanupText).toContain("Only this wallet's owner can do this.");
    expect(cleanupText).not.toMatch(/\b(you|your|You've)\b/);
    // Activity: the check-in line never says "you", and no card count sits beside it.
    const activity = page.locator("details.fold").filter({ has: page.locator("summary", { hasText: "Activity" }) });
    await activity.locator("summary").click();
    const run = activity.locator("li.run").first();
    await run.waitFor({ timeout: 10_000 });
    expect(await run.locator(".run-head").innerText()).toMatch(/ · (nothing needs|\d+ things? needs?) this wallet's owner$/);
    expect(await run.locator(".run-meta").innerText()).not.toMatch(/card/);
    expect(await activity.innerText()).not.toMatch(/\b(you|your)\b/i);
  });

  it("the receipt leads with what you did and Verified; signed out, a private receipt says so in a sentence", async () => {
    await fresh(1280, 900);
    const k = await key();
    await signIn(k);
    await page.locator(".qa", { hasText: "Clean up" }).click();
    await page.getByRole("button", { name: "Review and pick" }).click();
    await page.getByRole("button", { name: /^Review \d+ of \d+$/ }).click();
    await page.getByRole("button", { name: /^Yes, / }).click();
    const receipt = page.locator('article[aria-label^="Signed:"]').getByRole("link", { name: "Receipt" });
    await receipt.waitFor({ timeout: 30_000 });
    const href = (await receipt.getAttribute("href"))!;
    await receipt.click();
    await page.locator(".rcpt-h").waitFor({ timeout: 20_000 });
    expect(await page.locator(".rcpt-h").textContent()).toMatch(/^You got back \d+\.\d{4} SOL \(\$\d+\.\d\d\)$/);
    await page.locator(".rcpt-badges").getByText("Verified ✓").waitFor({ timeout: 20_000 });
    await page.locator(".rcpt-badges").getByText("Confirmed on Solana").waitFor();
    // The hashes wait in "How this is verified".
    expect(await page.locator(".hashes").count()).toBe(0);
    await page.locator("details.fold > summary", { hasText: "How this is verified" }).click();
    expect(await page.locator(".hashes dd").first().textContent()).toMatch(/^[0-9a-f]{64}$/);
    // Someone signed out opening the same link: a plain sentence, no HTTP code.
    const other = await chrome.freshPage({ viewport: { width: 390, height: 844 } });
    try {
      await other.page.goto(new URL(href, chief.url).href);
      await other.page.getByRole("heading", { name: "This receipt is private" }).waitFor({ timeout: 20_000 });
      expect(await other.page.locator("main").innerText()).not.toMatch(/HTTP|403/);
    } finally {
      await other.context.close();
    }
  });

  it("receipts say exactly what was checked: record only, a transaction that failed on Solana, one that can't be read", async () => {
    await fresh(1280, 900);
    const k = await key();
    await signIn(k);
    await page.locator(".qa", { hasText: "Clean up" }).click();
    await page.getByRole("button", { name: "Review and pick" }).click();
    await page.getByRole("button", { name: /^Review \d+ of \d+$/ }).click();
    await page.getByRole("button", { name: /^Yes, / }).click();
    const link = page.locator('article[aria-label^="Signed:"]').getByRole("link", { name: "Receipt" });
    await link.waitFor({ timeout: 30_000 });
    const href = new URL((await link.getAttribute("href"))!, chief.url);
    const sig = href.searchParams.get("tx")!;
    const badges = page.locator(".rcpt-badges");
    // No transaction named: only the record can be checked.
    await page.goto(`${href.origin}${href.pathname}`);
    await badges.getByText("Record matches ✓").waitFor({ timeout: 20_000 });
    expect(await badges.getByText("Verified ✓").count()).toBe(0);
    expect(await badges.getByText("Confirmed on Solana").count()).toBe(0);
    // The transaction landed but failed (a token program refusal): said so, never "Confirmed".
    world.txErrors.set(sig, { InstructionError: [2, { Custom: 1 }] });
    try {
      await page.goto(href.href);
      await page.getByRole("heading", { name: "It reached Solana but failed" }).waitFor({ timeout: 20_000 });
      await badges.getByText("Reached Solana but failed").waitFor();
      expect(await badges.getByText("Confirmed on Solana").count()).toBe(0);
      expect(await badges.getByText("Verified ✓").count()).toBe(0); // the fingerprint matches, but it didn't go through
    } finally {
      world.txErrors.delete(sig);
    }
    // A transaction Chief can't read: a final state that says what wasn't checked, not "Checking…" for good.
    const unknown = "5".repeat(88);
    await page.goto(`${href.origin}${href.pathname}?tx=${unknown}`);
    await badges.getByText("Couldn't check everything").waitFor({ timeout: 30_000 });
    await page.locator(".rcpt-unchecked").getByText("couldn't read the transaction from Solana", { exact: false }).waitFor();
    expect(await badges.getByText("Checking…").count()).toBe(0);
  });

  it("signed out on a desktop: a phone button in the header opens the code for Phantom's or Solflare's browser", async () => {
    await fresh(1280, 900);
    await installWallet(page, [await key()]); // with a wallet extension too
    await page.goto(chief.url.href);
    await page.getByRole("button", { name: "Open Chief on your phone" }).click();
    const sheet = page.locator('[data-sheet="phone"]');
    await sheet.getByRole("img", { name: /^QR code for https:\/\/phantom\.app\/ul\/browse\// }).waitFor();
  });

  it("the home page's badges at 375 px: \"Chief charges no fees\" fits, each badge on one line, nothing wider than the screen", async () => {
    await fresh(375, 812);
    await page.goto(chief.url.href);
    const trust = page.locator("p.trust");
    expect(await trust.locator("span").allTextContents()).toEqual(["Only your wallet can take money out", "Chief charges no fees", "Prices from CoinGecko"]);
    const fit = await trust.evaluate((el) => ({
      over: el.scrollWidth - el.clientWidth,
      page: document.documentElement.scrollWidth,
      lines: [...el.querySelectorAll("span")].map((s) => s.getClientRects().length),
      right: Math.max(...[...el.querySelectorAll("span")].map((s) => s.getBoundingClientRect().right)),
    }));
    expect(fit.over).toBe(0);
    expect(fit.page).toBeLessThanOrEqual(375);
    expect(fit.lines).toEqual([1, 1, 1]);
    expect(fit.right).toBeLessThanOrEqual(375);
  });

  it("a card woken by a sharp move says its window; a holding's change says it is the day's", async () => {
    await fresh(390, 844);
    await page.goto(`${chief.url.origin}/?mock=1&w=${DEMO_WALLET}`);
    await page.locator(".holdings-total").waitFor({ timeout: 20_000 });
    // The mock's MOSSY case file: woken by +23.4% in 15 minutes (moves of 10% or more read whole).
    const card = page.locator("article.card-open").filter({ has: page.locator(".card-window") }).first();
    expect(await card.locator(".card-window").textContent()).toBe("Moved +23% in 15 min");
    // Every holding's change is marked as the last 24 hours.
    const rows = page.locator(".holding .h-chg");
    expect(await rows.count()).toBeGreaterThan(0);
    for (const t of await rows.allTextContents()) expect(t).toMatch(/(^—|%) 24h$/);
  });

  it("alerts: add one in your own words, Chief reads it back, turn it on; delete it and undo", async () => {
    await fresh(1280, 900);
    await page.goto(`${chief.url.origin}/?mock=1&w=${DEMO_WALLET}`);
    await page.locator(".holdings-total").waitFor({ timeout: 20_000 });
    const alerts = page.locator("details.fold").filter({ has: page.locator("summary", { hasText: "Alerts" }) });
    await alerts.locator("summary").click();
    await alerts.getByRole("button", { name: "Add an alert" }).click();
    const sheet = page.locator('[data-sheet="alerts"]');
    await sheet.getByLabel("Your alert").fill("Keep at least 1 SOL for fees");
    await sheet.getByRole("button", { name: "Preview" }).click();
    await sheet.getByText("Chief reads it as").waitFor();
    await sheet.getByRole("button", { name: "Turn it on" }).click();
    await sheet.waitFor({ state: "detached" });
    const row = alerts.locator(".order", { hasText: "Keep at least 1 SOL for fees" }).first();
    await row.waitFor();
    const before = await alerts.locator(".order").count();
    await row.getByRole("button", { name: /^Delete the alert/ }).click();
    await expect.poll(() => alerts.locator(".order").count()).toBe(before - 1);
    await page.locator(".toast").getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => alerts.locator(".order").count()).toBe(before);
  });

  it("a token that copies a famous ticker on another mint is hidden: no name, only its short mint, never a link", async () => {
    await fresh(1280, 900);
    const k = await key();
    const { fake } = await addUsdcAndImpostor(world, k.address);
    await signIn(k);
    const list = page.locator(".holdings-list");
    // The real USDC is listed by name; the copy is not, anywhere on the page.
    await expect.poll(() => list.locator(".holding", { hasText: /\bUSDC\b/ }).count(), { timeout: 20_000 }).toBe(1);
    const fold = list.locator(".holdings-spam details.fold");
    expect(await fold.locator("summary").innerText()).toMatch(/^1 hidden token/);
    await fold.locator("summary").click();
    const item = fold.locator(".spam-list li");
    await item.first().waitFor();
    expect(await item.count()).toBe(1);
    expect(await item.innerText()).toContain(`${fake.slice(0, 4)}…${fake.slice(-4)}`);
    expect(await item.innerText()).not.toMatch(/USDC/);
    expect(await item.innerText()).toContain("its name looks like spam"); // why it is not counted, without the name
    expect(await fold.locator("a").count()).toBe(0);
    // One "Show anyway" tap: Solscan and Trade for it, still under its short mint.
    await fold.getByRole("button", { name: "Show anyway" }).click();
    expect(await item.locator("a").getAttribute("href")).toBe(`https://solscan.io/token/${fake}`);
    await item.getByRole("button", { name: "Trade" }).click();
    const tradeHidden = page.locator(".sheet");
    await tradeHidden.getByRole("heading", { name: `Trade ${fake.slice(0, 4)}…${fake.slice(-4)}` }).waitFor();
    expect(await tradeHidden.innerText()).not.toMatch(/USDC\b.*USDC\b.*Sell USDC/s);
    expect(await tradeHidden.getByRole("tab", { name: /^Sell / }).innerText()).toBe(`Sell ${fake.slice(0, 4)}…${fake.slice(-4)}`);
    await page.keyboard.press("Escape");
    await tradeHidden.waitFor({ state: "detached" });
    // It doesn't count toward the total (the 20 real USDC do; its $1,000,000 doesn't), and text about the real USDC
    // keeps its name.
    expect(await page.locator(".holdings-total").innerText()).not.toMatch(/1,0\d\d,\d\d\d/);
    await page.locator(".hero-note", { hasText: "Not counting 1 hidden token" }).waitFor();
    expect(await page.locator("main").innerText()).not.toMatch(/to a hidden token/);
    expect(await list.locator(".holding", { hasText: /\bUSDC\b/ }).locator(".h-mint").count()).toBe(0);
    // Nor can it be picked to trade.
    await page.locator(".qa", { hasText: "Trade" }).click();
    expect(await page.locator('[data-sheet="trade"] .pick-holding-btn', { hasText: "USDC" }).count()).toBe(0);
  });

  it("a holding's one-line why shows only while it fits today's move, and says when it was written; one that no longer fits opens dated", async () => {
    await fresh(390, 844);
    const k = await key();
    await signIn(k);
    // Two priced holdings with a day's move (the fake world has none, so the stored state is given one): JUP up 4.2%
    // with a look that matches; SOL at −0.8% with the live site's case, a look written when it was +8.3%.
    const held = (await chief.state(k.address)).portfolio!.holdings;
    const fits = { ...held.find((h) => h.symbol === "JUP")!, change24hPct: 4.2 };
    const gone = { ...held.find((h) => h.symbol === "SOL")!, change24hPct: -0.8 };
    const at = new Date(Date.now() - 2 * 3600_000).toISOString();
    const look = (h: typeof fits, changePct: number, verdict: string): HoldingWhy => ({ v: WHY_VERSION, mint: h.mint, symbol: h.symbol ?? undefined, at, windowMinutes: 1440, changePct, verdict, also: [], checked: [], callIds: [] });
    // A row shows its line only when the look found a cause (findings.ts whyHasCause): one wallet's buying is one.
    const good = look(fits, 4.2, "TESTFITS rose because one wallet (EkQu…ma5S) bought $1,648, 58% of the pool's trading.");
    // A third holding whose look fits its move but was made with the previous rules: never shown, its button asks again.
    const older = { ...held.find((h) => h.symbol && h.symbol !== "JUP" && h.symbol !== "SOL")!, change24hPct: 5 };
    const oldRules = { ...look(older, 5, "TESTOLDRULES rose with the wider market (+5.0% over the day)."), v: WHY_VERSION - 1 };
    expect(whyFits(oldRules, older.change24hPct)).toBe(true); // the version alone keeps it off the page
    // A fourth: a coin answer with a warning under it. Closed, its row shows the warning's short form first.
    const warned = { ...held.find((h) => h.symbol && ![fits.mint, gone.mint, older.mint].includes(h.mint))!, change24hPct: -6 };
    const withWarning = { ...look(warned, -6, "TESTWARN here is Zcash on Solana, so it follows Zcash's price: Zcash itself fell 6.0% over the day."), also: ["Liquidity was pulled: about 60% of its main pool removed in 24 hours", "Zcash is down 38% over the past 30 days."] };
    const stale = look(gone, 8.3, "TESTSTALE rose with the wider market (+8.3% over the day).");
    expect(whyFits(good, fits.change24hPct)).toBe(true);
    expect(whyFits(stale, gone.change24hPct)).toBe(false);
    // One write: the two moves and the two looks. The page leaves first, since its live socket keeps the agent from
    // restarting, and comes back to the same address after.
    const here = page.url();
    await page.goto("about:blank");
    await chief.waitForState(k.address, (s) => s.status === "idle");
    // A restart can still time out while the agent finishes what the visit started (its brief): wait and try again.
    for (let tries = 1; ; tries++) {
      try {
        await chief.patchState(k.address, (s) => ({
          ...s,
          portfolio: s.portfolio && { ...s.portfolio, holdings: s.portfolio.holdings.map((h) => (h.mint === fits.mint ? fits : h.mint === gone.mint ? gone : h.mint === older.mint ? older : h.mint === warned.mint ? warned : h)) },
          whys: { ...(s.whys ?? {}), [fits.mint]: good, [gone.mint]: stale, [older.mint]: oldRules, [warned.mint]: withWarning },
          // What the agent would say of this wallet with JUP's move and its cause: not "nothing stands out" (a quiet
          // headline hides every row's why line; first-screen.e2e.ts has that case).
          findings: { at, items: [{ kind: "move_cause", rule: 2, line: "JUP is up 4.2% today. One wallet bought $1,648, 58% of its pool's trading.", figures: [], mint: fits.mint, at }] },
        }));
        break;
      } catch (e) {
        if (tries >= 3 || !/active references/.test((e as Error).message)) throw e;
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
    await page.goto(here);
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 30_000 });
    const row = (h: typeof fits) => page.locator(".holding").filter({ has: page.locator(".h-sym strong", { hasText: new RegExp(`^${h.symbol}$`) }) });
    // The fitting look: its sentence, then when it was written.
    const peek = row(fits).locator(".h-why-peek");
    await peek.waitFor({ timeout: 20_000 });
    expect(await peek.innerText()).toMatch(/^TESTFITS .*· 2 h ago$/s); // no warning: as before, the answer first
    expect(await peek.locator(".h-why-warn").count()).toBe(0);
    const warnPeek = row(warned).locator(".h-why-peek");
    await warnPeek.waitFor({ timeout: 20_000 });
    expect(await warnPeek.innerText()).toMatch(/^Liquidity was pulled\. TESTWARN here is Zcash .*· 2 h ago$/s);
    // WHY_SHOTS=<dir> saves the list at phone width, for a look by eye.
    const shots = process.env.WHY_SHOTS;
    if (shots) await page.locator(".holdings-list").screenshot({ path: `${shots}/why-peek-390.png` });
    // The stale one is not beside today's move; its button still says there is a look to open.
    expect(await row(gone).locator(".h-why-peek").count()).toBe(0);
    expect(await page.locator("main").innerText()).not.toContain("TESTSTALE");
    expect(await row(older).locator(".h-why-peek").count()).toBe(0);
    expect(await page.locator("main").innerText()).not.toContain("TESTOLDRULES");
    // One label on every row, with a look or without.
    expect(await row(older).getByRole("button", { name: "Why it moved" }).count()).toBe(1);
    expect(await page.locator(".holdings-list").getByRole("button", { name: "Why?", exact: true }).count()).toBe(0);
    await row(gone).getByRole("button", { name: "Why it moved" }).click();
    // Opened, it is the earlier look, said as such before its sentence, with the move it explained and the move now.
    const note = row(gone).locator(".h-why-stale");
    await note.waitFor();
    expect(await note.innerText()).toMatch(/^From Chief's look 2 h ago, when it was [+−-][\d.]+% over the day; it is [+−-][\d.]+% now\. Prices have moved since\.$/);
    await row(gone).locator(".h-why-main", { hasText: "TESTSTALE" }).waitFor();
    await row(gone).locator(".h-why-made").waitFor();
    if (shots) await row(gone).screenshot({ path: `${shots}/why-dated-390.png` });
    await noOverflow("a holding's dated why at 390 px");
  });

  it("an example wallet shows its trading habits read-only, worded for this wallet with nothing to turn on; a looked-up wallet shows none", async () => {
    await fresh(390, 844);
    await standardWallet(world, DEMO_WALLET);
    ordinaryTrader(world, DEMO_WALLET);
    await page.goto(`${chief.url.origin}/?w=${DEMO_WALLET}`);
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 30_000 });
    const fold = page.locator("details.fold").filter({ has: page.locator("summary", { hasText: "This wallet's trading habits" }) });
    await fold.locator("summary").click();
    const panel = fold.locator("section.trading");
    await expect.poll(() => panel.getAttribute("data-status"), { timeout: 40_000 }).toBe("ok");
    expect(await panel.locator(".trading-finding").count()).toBe(2);
    const text = await panel.innerText();
    expect(text).toMatch(/This wallet's last 30 days of trading: 10 trades(, while SOL (went from \$[\d,.]+ to \$[\d,.]+ \([+−]\d+%\)|was about flat))?\./);
    expect(text).toContain("From CoinGecko's record of this wallet's trades and its all-time profit and loss. What counts as a habit is Chief's own rule. Read-only; never advice to buy or sell.");
    expect(text).not.toMatch(/\b(you|your)\b/i);
    expect(await panel.getByRole("button").count()).toBe(0); // no "Turn on"
    expect(await page.locator("summary", { hasText: "Your trading habits" }).count()).toBe(0);
    await noOverflow("an example's trading habits at 390 px");
    // A wallet someone looks up (not an example) has no trading panel at all.
    const pasted = await key();
    ordinaryTrader(world, pasted.address);
    await page.goto(`${chief.url.origin}/?w=${pasted.address}`);
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 40_000 });
    expect(await page.locator("summary", { hasText: /trading habits/ }).count()).toBe(0);
  });

  it("raised no page errors", () => {
    expect(errors).toEqual([]);
  });
});
