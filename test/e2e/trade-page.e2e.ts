// The Trade tab on the real page, in Chrome, with a test wallet: what you type and what you are shown match what is
// sold for a scaled Token-2022 holding (shown at twice its raw amount), the 100% preset sells exactly the raw balance,
// "You can spend up to" counts real USDC (by mint, not by a token calling itself USDC), a SOL trade says when it also
// unwraps wrapped SOL you already hold, and a send that may or may not have gone out is never reported as "not sent".
// Same setup as browser.e2e.ts (Chrome on this machine, skipped without it).
import { findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import type { Address } from "@solana/kit";
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { decodeRouteArgs, USDC_MINT } from "../../src/core/jupiter";
import { WSOL } from "../../src/core/trade";
import { openChrome } from "./support/chrome";
import { installWallet } from "./support/fake-wallet";
import { startChief, type Chief } from "./support/harness";
import { newKey, type TestKey } from "./support/keys";
import { describeTx } from "./support/tx";
import { addScaledHolding, addUsdcAndImpostor, JUP_PRICE, standardWallet } from "./support/wallets";
import { JUP_MINT, jupiterRoute, World } from "./support/world";

const chrome = await openChrome("trade-page.e2e.ts");
const SOL_USD = 140; // the fake world's SOL price

describe.skipIf(!chrome.available)("the Trade tab on the page", () => {
  let chief: Chief;
  const world = new World();
  let context: BrowserContext;
  let page: Page;
  const errors: string[] = [];
  const asked: string[] = []; // the amounts the server asked Jupiter to quote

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

  /** Jupiter answers this one swap for this owner (the recorded route, moved), noting every amount it is asked for. */
  async function jupiterAnswers(who: string, inMint: string, outMint: string, inRaw: bigint, outRaw: bigint) {
    const { answer, tables } = await jupiterRoute(who, inMint, outMint, inRaw, outRaw);
    Object.assign(world.lookupTables, tables);
    const before = world.jupiter;
    world.jupiter = (q) => {
      if (q.get("taker") === who && !asked.includes(`${q.get("inputMint")}:${q.get("amount")}`)) asked.push(`${q.get("inputMint")}:${q.get("amount")}`);
      return q.get("inputMint") === inMint && q.get("outputMint") === outMint && q.get("taker") === who && q.get("amount") === inRaw.toString() ? answer : before(q);
    };
  }

  async function signIn(key: TestKey) {
    await page.goto(chief.url.href);
    await page.getByRole("button", { name: "Connect Test Wallet" }).click();
    await page.waitForURL((u) => u.searchParams.get("w") === key.address && u.searchParams.get("k") === "own");
    await page.locator(".holdings-total").filter({ hasText: "$" }).waitFor({ timeout: 20_000 });
  }

  const row = (symbol: string) => page.locator(".holdings .holding").filter({ has: page.locator(".h-trade-btn") }).filter({ hasText: new RegExp(`\\b${symbol}\\b`) });
  const panel = () => page.locator(".trade").first();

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

  it("a scaled holding: typed and shown amounts are what is sold (50 shown is 25 raw), and 100% sells exactly the raw balance", { timeout: 150_000 }, async () => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const { mint } = await addScaledHolding(world, key.address); // 50 raw shown as 100, at $10 a shown token
    await addUsdcAndImpostor(world, key.address);
    await jupiterAnswers(key.address, mint, USDC_MINT, 25_000_000n, 500_000_000n);
    await jupiterAnswers(key.address, mint, USDC_MINT, 50_000_000n, 1_000_000_000n);
    const wallet = await installWallet(page, [key]);
    await signIn(key);

    const x = row("XSTK");
    expect(await x.locator("small").innerText()).toBe("100 XSTK");
    await x.locator(".h-trade-btn").click();
    await panel().getByText("You can sell up to 100 XSTK in one go.").waitFor();
    const input = panel().getByPlaceholder("Amount of XSTK");
    await input.fill("101");
    await panel().getByText("That's more than you have.").waitFor();
    expect(await panel().getByRole("button", { name: "Get quote" }).isEnabled()).toBe(false);
    await input.fill("50");
    expect(await panel().getByText("That's more than you have.").count()).toBe(0);
    await panel().getByRole("button", { name: "Get quote" }).click();
    // The quote in tokens and dollars: you sell 50 ($10 each), you get about 500 USDC, at least 495.
    await panel().locator(".trade-quote .trade-line").getByText("You sell 50 XSTK ($500.00) · you get about $500.00", { exact: false }).waitFor({ timeout: 20_000 });
    expect(await panel().locator(".trade-facts").innerText()).toMatch(/You get about\s+500 USDC\s+\$500\.00\s+At the very least\s+495 USDC\s+\$495\.00/);
    expect(asked.filter((a) => a.startsWith(mint))).toEqual([`${mint}:25000000`]); // half the raw balance, not all of it
    await panel().getByRole("button", { name: /^Review/ }).click();
    await panel().getByText("You sell 50 XSTK ($500.00) and get at least 495 USDC ($495.00).", { exact: false }).waitFor();
    expect(await panel().locator(".trade-unwrap").count()).toBe(0); // no SOL side, nothing unwrapped
    await panel().getByRole("button", { name: "Go back" }).click();

    // The 100% preset: shows the whole holding as the chain shows it, and asks for exactly the raw balance.
    await panel().getByRole("button", { name: "100%" }).click();
    expect(await input.inputValue()).toBe("100");
    await panel().getByRole("button", { name: "Get quote" }).click();
    await panel().locator(".trade-quote .trade-line").getByText("You sell 100 XSTK ($1,000.00) · you get about $1,000.00", { exact: false }).waitFor({ timeout: 20_000 });
    expect(await panel().locator(".trade-facts").innerText()).toMatch(/You get about\s+1,000 USDC/);
    expect(asked.filter((a) => a.startsWith(mint))).toEqual([`${mint}:25000000`, `${mint}:50000000`]);

    // Buying: "You can spend up to" counts the 20 real USDC, not the 1,000,000 of a token that calls itself USDC.
    await panel().getByRole("tab", { name: "Buy more XSTK" }).click();
    await panel().getByText("You can spend up to 20 USDC.").waitFor();
    await panel().getByPlaceholder("Amount of USDC to spend").fill("21");
    await panel().getByText("That's more than you have.").waitFor();

    // Signing the 50: what the wallet signs, and what is sent, sells exactly 25 raw; the page reports it in shown amounts.
    await panel().getByRole("tab", { name: "Sell XSTK" }).click();
    await input.fill("50");
    await panel().getByRole("button", { name: "Get quote" }).click();
    await panel().getByRole("button", { name: /^Review/ }).click({ timeout: 20_000 });
    const before = world.sent.length;
    await panel().getByRole("button", { name: "Yes, sell XSTK" }).click();
    // Up to the page's own limits: a lost send answer (15 s), then a status read (5 s) and its 2 s waits.
    await page.getByText("Done: confirmed on Solana").waitFor({ timeout: 60_000 });
    expect(await page.locator(".trade.done").count()).toBe(1);
    expect(await page.locator(".trade.done.unknown").count()).toBe(0);
    const done = await colours(".trade.done .trade-h");
    expect(done.color).toBe(done.ok); // confirmed: the success colour
    await page.getByText("You sold 50 XSTK ($500.00) for about 500 USDC ($500.00).").waitFor();
    expect(world.sent.slice(before).map((t) => t.wire)).toEqual(wallet.signedTransactions);
    const swap = describeTx(wallet.signedTransactions[0], world.lookupTables).ixs.find((i) => i.name === "Jupiter")!;
    expect(decodeRouteArgs(swap.data)!.inAmount).toBe(25_000_000n);
    expect((await chief.state(key.address)).trades?.[0]).toMatchObject({ side: "sell", mint, inUi: 50, status: "confirmed" });
  });

  it("a SOL trade says, before you sign, that it also unwraps the wrapped SOL you already hold", async () => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const ata = (await findAssociatedTokenPda({ owner: key.address as Address, mint: WSOL as Address, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0] as string;
    world.wallets.get(key.address)!.accounts.push({ label: "wsol-ata", address: ata, owner: key.address, mint: WSOL, native: true, amount: 500_000_000n, decimals: 9 });
    const raw = 25_000_000n;
    await jupiterAnswers(key.address, JUP_MINT, WSOL, raw, BigInt(Math.floor((Number(raw) / 1e6) * (JUP_PRICE / SOL_USD) * 1e9)));
    await jupiterAnswers(key.address, JUP_MINT, USDC_MINT, raw, BigInt(Math.floor((Number(raw) / 1e6) * JUP_PRICE * 1e6)));
    await installWallet(page, [key]);
    await signIn(key);

    await row("JUP").locator(".h-trade-btn").click();
    await panel().getByRole("button", { name: "SOL", exact: true }).click();
    await panel().getByPlaceholder("Amount of JUP").fill("25");
    await panel().getByRole("button", { name: "Get quote" }).click();
    await panel().getByRole("button", { name: /^Review/ }).click({ timeout: 20_000 });
    expect(await panel().locator(".trade-unwrap").innerText()).toBe("This also unwraps the 0.5 wrapped SOL you hold into SOL.");

    // Against USDC nothing is unwrapped, and nothing is said.
    await panel().getByRole("button", { name: "Go back" }).click();
    await panel().getByRole("button", { name: "USDC", exact: true }).click();
    await panel().getByRole("button", { name: "Get quote" }).click();
    await panel().getByRole("button", { name: /^Review/ }).click({ timeout: 20_000 });
    await panel().getByText("Are you sure?").waitFor();
    expect(await panel().locator(".trade-unwrap").count()).toBe(0);
  });

  it("a send that fails without saying whether it went out: the page says it couldn't confirm it, never 'nothing left'", { timeout: 90_000 }, async () => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const raw = 25_000_000n;
    await jupiterAnswers(key.address, JUP_MINT, USDC_MINT, raw, BigInt(Math.floor((Number(raw) / 1e6) * JUP_PRICE * 1e6)));
    const wallet = await installWallet(page, [key]);
    await signIn(key);

    await row("JUP").locator(".h-trade-btn").click();
    await panel().getByPlaceholder("Amount of JUP").fill("25");
    await panel().getByRole("button", { name: "Get quote" }).click();
    await panel().getByRole("button", { name: /^Review/ }).click({ timeout: 20_000 });
    world.sendFaults = ["http-error"]; // the send answers with an HTTP error: it can't be told whether it went out
    try {
      await panel().getByRole("button", { name: "Yes, sell JUP" }).click();
      await page.getByText("We couldn't confirm it went out").waitFor({ timeout: 60_000 }); // about 30 s of watching first
    } finally {
      world.sendFaults = [];
    }
    expect(wallet.signedTransactions).toHaveLength(1);
    await page.getByText("It may have gone through. Check it on Solscan or in your wallet's activity before trading again.", { exact: false }).waitFor();
    // A caution, never the success look: the amber caution class and colour, not the green "done" one.
    expect(await page.locator(".trade.done.unknown").count()).toBe(1);
    const c = await colours(".trade.done.unknown .trade-h");
    expect(c.color).toBe(c.med);
    expect(c.color).not.toBe(c.ok);
    expect(await page.getByText("Done: confirmed on Solana").count()).toBe(0);
    expect(await page.getByText(/nothing left your wallet/i).count()).toBe(0);
    expect((await chief.state(key.address)).trades?.[0]).toMatchObject({ side: "sell", mint: JUP_MINT, status: "sent" });
  });

  it("raised no page errors", () => {
    expect(errors).toEqual([]);
  });
});
