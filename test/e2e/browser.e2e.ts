// The real page in Chrome, against the real Worker (Miniflare, serving the built page and the API) with every outside
// service faked. A Wallet Standard wallet is injected that signs with test keys and can switch accounts or disconnect.
//
// Chrome comes from support/chrome.ts (the Chrome on this machine; skipped without it; E2E_HEADED=1 shows it).
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SAMPLE_WALLETS } from "../../src/web/config";
import { startChief, type Chief } from "./support/harness";
import { openChrome } from "./support/chrome";
import { installWallet } from "./support/fake-wallet";
import { newKey, type TestKey } from "./support/keys";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

const chrome = await openChrome("browser.e2e.ts");

describe.skipIf(!chrome.available)("the page, in Chrome, with a test wallet", () => {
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
  beforeEach(async () => {
    ({ context, page } = await chrome.freshPage({ viewport: { width: 1280, height: 900 } }));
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
  /** The bodies of the page's sign-out requests from now on (null: sent with no body). */
  const logoutsSent = () => {
    const bodies: (string | null)[] = [];
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/api/auth/logout") bodies.push(r.postData());
    });
    return bodies;
  };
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

  /** Clean-up cards live in the Clean up sheet (the quick action under the total); open it before touching one. */
  async function openCleanup() {
    await page.locator(".qa", { hasText: "Clean up" }).click();
    await page.locator('[data-sheet="clean-up"]').waitFor();
  }

  async function signInFromLanding(key: TestKey) {
    await page.goto(chief.url.href);
    await page.getByRole("button", { name: "Connect Test Wallet" }).click();
    await page.waitForURL((u) => u.searchParams.get("w") === key.address && u.searchParams.get("k") === "own");
    await expect.poll(me).toBe(key.address);
    // The first run starts about two seconds after sign-in and streams in: the holdings lead the page.
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 20_000 });
    await openCleanup();
    await page.getByRole("button", { name: "Review and pick" }).waitFor({ timeout: 20_000 });
  }

  it("leads with your wallet's total, then what needs you, what changed since you last looked and what you hold; cleanup waits behind Clean up", async () => {
    const [A] = await keys(1);
    await installWallet(page, [A]);
    await page.goto(chief.url.href);
    await page.getByRole("button", { name: "Connect Test Wallet" }).click();
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 20_000 });
    // Order on the page: the total, what needs you, the brief, then what you hold.
    await page.locator("#inbox-h").waitFor({ timeout: 20_000 });
    const tops = await page.evaluate(() => [".holdings-total", "#inbox-h", "section.brief-panel", "section.holdings"].map((q) => document.querySelector(q)!.getBoundingClientRect().top));
    expect(tops[0]).toBeLessThan(tops[1]);
    expect(tops[1]).toBeLessThan(tops[2]);
    expect(tops[2]).toBeLessThan(tops[3]);
    expect(await page.locator(".holdings .holding").count()).toBeGreaterThan(1);
    expect(await page.locator(".holdings .holding").first().innerText()).toMatch(/\$/);
    // The brief arrives from the first run. Since Dec 12 it never restates the total the page already leads with (this
    // world's Claude tries, "Your wallet is {b1}.", and code refuses it), and no mover here has a reason found: what is
    // left is the housekeeping line, and the page shows just that.
    await expect.poll(async () => (await chief.state(A.address)).brief?.lines.length ?? 0, { timeout: 15_000 }).toBe(1);
    const lines = (await chief.state(A.address)).brief!.lines;
    expect(lines[0]).toMatch(/^Housekeeping: /);
    await expect.poll(() => page.locator(".brief-lines li").allTextContents(), { timeout: 15_000 }).toEqual(lines);
    expect(await page.locator(".brief-panel").innerText()).not.toMatch(/Your wallet is/);
    // No "SOL recovered" hero and no clean-up card on the page: they wait in the Clean up sheet (and the folded
    // "Get SOL back" block), with the dollars to get back on the button.
    expect(await page.locator(".qa", { hasText: "Clean up" }).innerText()).toMatch(/\+\$\d/);
    const fold = page.locator("details.fold").filter({ has: page.locator("summary", { hasText: "Get SOL back" }) });
    expect(await fold.evaluate((e) => (e as HTMLDetailsElement).open)).toBe(false);
    expect(await page.locator(".counter-n").count()).toBe(0);
    expect(await page.getByRole("button", { name: "Review and pick" }).count()).toBe(0);
    // Check-ins lead with the holdings and never claim a clean-up.
    const s = await chief.state(A.address);
    expect(s.timeline[0].headline).toMatch(/^Watched \d+ holdings · \$/);
    expect(s.timeline.map((t) => t.headline).join(" ")).not.toMatch(/tidy|clean|returned|recovered/i);
    expect(world.briefRequests.length).toBeGreaterThan(0);
  });

  it("signs in from the start page; signed in, home is your wallet; signs out from Your account", async () => {
    const [A] = await keys(1);
    const wallet = await installWallet(page, [A]);
    await signInFromLanding(A);
    expect(wallet.signIns).toEqual(["siws"]);
    await expect.poll(() => page.locator(".brief-kicker").textContent()).toContain("Your wallet");
    // Home, signed in, is your own wallet (no "Open my wallet" stop on the way).
    await page.keyboard.press("Escape"); // the Clean up sheet
    await page.getByRole("link", { name: "Chief by Bumpwise, home" }).click();
    await page.waitForURL((u) => u.searchParams.get("w") === A.address && u.searchParams.get("k") === "own");
    await openCleanup();
    await page.getByRole("button", { name: "Review and pick" }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: `Your account, ${short(A.address)}` }).click();
    const sent = logoutsSent();
    expect(await page.locator('[data-sheet="account"] .acct-signout-note').textContent()).toBe("Signs this wallet out on every device.");
    await page.locator('[data-sheet="account"]').getByRole("button", { name: "Sign out" }).click();
    await page.getByRole("button", { name: "Connect Test Wallet" }).waitFor();
    await expect.poll(me).toBeNull();
    // Pressing Sign out ends every session of the wallet, on every device.
    await expect.poll(() => sent).toEqual(['{"everywhere":true}']);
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
    const sent = logoutsSent();
    await wallet.switchTo(1);
    await page.waitForURL((u) => u.searchParams.get("w") === B.address && u.searchParams.get("k") !== "own");
    await expect.poll(me).toBeNull();
    // The page's own sign-out, on a switch: this browser only (no "everywhere"), so A stays signed in elsewhere.
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0] ?? "").not.toContain("everywhere");
    await page.getByText(`Test Wallet is on ${short(B.address)}`).waitFor();
    // A's inbox is gone from the page, and B's cards can't be signed until B signs in.
    expect(await page.locator(".brief-kicker").textContent()).toContain(short(B.address));
    await page.getByRole("button", { name: `Sign in as ${short(B.address)}` }).click();
    await page.waitForURL((u) => u.searchParams.get("w") === B.address && u.searchParams.get("k") === "own");
    await expect.poll(me).toBe(B.address);
    await openCleanup();
    await page.getByRole("button", { name: "Review and pick" }).waitFor({ timeout: 20_000 });
    expect(await page.getByRole("button", { name: "Review and pick" }).isEnabled()).toBe(true);
    expect(await page.locator(".brief-kicker").textContent()).toContain("Your wallet");
  });

  it("disconnecting the wallet signs the page out", async () => {
    const [A] = await keys(1);
    const wallet = await installWallet(page, [A]);
    await signInFromLanding(A);
    const sent = logoutsSent();
    await wallet.disconnect();
    await page.getByText("switched to an account this page has not seen. You were signed out").waitFor();
    await expect.poll(me).toBeNull();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0] ?? "").not.toContain("everywhere"); // this browser only
    await expect.poll(() => page.locator(".brief-kicker").textContent()).toContain("read-only");
    expect(url().searchParams.get("k")).toBeNull();
    // The owner's inbox is no longer on the page, and nothing on it can be signed: owner-only buttons are hidden.
    await expect.poll(() => page.locator(".card-sign").count()).toBe(0);
    await expect.poll(() => page.locator(".qa").count()).toBe(0);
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
    await page.locator(".brief-h").filter({ hasText: /hasn't looked at this wallet yet|is looking at this wallet now|need(s)? its owner/ }).waitFor({ timeout: 15_000 });
    expect(await page.getByText("Mock mode is on").count()).toBe(0);
    expect(await page.getByText("Sample data.").count()).toBe(0);
    // The agent unreachable: the page says so and shows nothing in its place.
    await page.routeWebSocket(/\/agents\//, (ws) => ws.close());
    await page.goto(`${chief.url.origin}/?w=${SAMPLE_WALLETS[1].address}`);
    await page.getByText("Agent unreachable").waitFor({ timeout: 20_000 });
    expect(await page.getByText("Sample data.").count()).toBe(0);
    expect(await page.locator("article.card").count()).toBe(0);
  });

  it("sample data: the cleanup confirms only the accounts picked, says it was simulated, and links to no explorer", async () => {
    await page.goto(`${chief.url.origin}/?mock=1`);
    await page.getByRole("button", { name: /See an example wallet/ }).first().click();
    await page.getByText("Mock mode is on (?mock=1)").waitFor();
    await page.locator("details.fold summary", { hasText: "Get SOL back" }).click();
    await page.getByRole("button", { name: "Review and get it back" }).click();
    await page.getByRole("button", { name: "Review and pick" }).click();
    // The reviewer's case: the five dust burns stay unticked, so 15 of the 20 accounts close.
    await page.getByRole("button", { name: "Review 15 of 20" }).click();
    const sum = (await page.locator(".confirm-sum strong").first().innerText()).trim();
    expect(sum).toBe("0.0306 SOL");
    await page.getByRole("button", { name: "Yes, close them" }).click();
    const card = page.locator('article[aria-label^="Signed:"]').first();
    await card.waitFor({ timeout: 20_000 });
    const line = await card.locator(".done-line").innerText();
    expect(line).toMatch(/^Simulated: \+0\.0306 SOL( \(\$[\d.,]+\))? back in your wallet\. Sample data: signing is simulated and nothing is sent\.$/);
    expect(line).not.toContain("Confirmed on Solana");
    expect(await card.locator("a").count()).toBe(0); // no Solscan link, no receipt page for a made-up run
    expect(await page.locator('a[href*="solscan.io/tx/"]').count()).toBe(0);
  });

  it("raised no page errors", () => {
    expect(errors).toEqual([]);
  });
});
