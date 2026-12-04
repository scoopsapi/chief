// The Trade tab's amounts, end to end through the server: a scaled Token-2022 holding (shown at twice its raw amount)
// is quoted and recorded in the amounts the wallet shows, never the raw ones; a SOL trade says when it also unwraps
// wrapped SOL you already hold; and a token that isn't an address is refused before it reaches any outside call.
import { findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import type { Address } from "@solana/kit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { USDC_MINT } from "../../src/core/jupiter";
import { WSOL } from "../../src/core/trade";
import { startChief, type Chief } from "./support/harness";
import { newKey, signWire, type TestKey } from "./support/keys";
import { addScaledHolding, addUsdcAndImpostor, JUP_PRICE, standardWallet, XSTK_PRICE } from "./support/wallets";
import { addr } from "../support/wallet";
import { JUP_MINT, jupiterRoute, World } from "./support/world";

const SOL_USD = 140; // the fake world's SOL price
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" as Address;

let chief: Chief;
const world = new World();
beforeAll(async () => {
  chief = await startChief(world);
});
afterAll(() => chief?.close());

type Quoted = { tradeId: string; transaction: string; quote: { inUi: number; outUi: number; minOutUi: number; alsoUnwrapsUi?: number }; error?: string };
type Sent = { signature: string; confirmed: boolean; ok: boolean; error?: string };

/** Jupiter answers this one swap for this owner, its accounts moved by `edit` when a test needs it. */
async function jupiterAnswers(who: string, inMint: string, outMint: string, inRaw: bigint, outRaw: bigint, edit: (text: string) => string = (t) => t) {
  const { answer, tables } = await jupiterRoute(who, inMint, outMint, inRaw, outRaw);
  Object.assign(world.lookupTables, tables);
  const edited = JSON.parse(edit(JSON.stringify(answer)));
  const before = world.jupiter;
  world.jupiter = (q) => (q.get("inputMint") === inMint && q.get("outputMint") === outMint && q.get("taker") === who && q.get("amount") === inRaw.toString() ? edited : before(q));
}

const quote = (cookie: string, body: Record<string, unknown>) => chief.post<Quoted>("/api/trade/quote", body, cookie);

describe("a scaled Token-2022 holding (50 raw shown as 100)", () => {
  async function owner(o: { usdc?: boolean } = {}): Promise<{ key: TestKey; cookie: string; mint: string }> {
    const key = await newKey();
    await standardWallet(world, key.address);
    const { mint } = await addScaledHolding(world, key.address);
    if (o.usdc) await addUsdcAndImpostor(world, key.address);
    const { cookie } = await chief.signInAndFirstRun(key);
    return { key, cookie, mint };
  }

  it("is listed at its shown amount, with the scale the Trade tab needs", async () => {
    const { key, mint } = await owner();
    const row = (await chief.state(key.address)).portfolio?.holdings.find((h) => h.mint === mint);
    expect(row).toMatchObject({ symbol: "XSTK", amount: 100, maxSellRaw: "50000000", uiScale: 2, decimals: 6 });
  });

  it("a sale is quoted and recorded in shown amounts: 25 raw is 50 XSTK, worth 500 USDC", async () => {
    const { key, cookie, mint } = await owner();
    const raw = 25_000_000n; // half the account, shown as 50 of 100
    await jupiterAnswers(key.address, mint, USDC_MINT, raw, 500_000_000n);
    const q = await quote(cookie, { mint, side: "sell", quote: "USDC", amountRaw: raw.toString() });
    expect(q.status, JSON.stringify(q.body)).toBe(200);
    expect(q.body.quote.inUi).toBe(50);
    expect(q.body.quote.outUi).toBe(500);
    expect(q.body.quote.minOutUi).toBe(495);
    const r = await chief.post<Sent>("/api/trade/submit", { tradeId: q.body.tradeId, signedTransaction: await signWire(q.body.transaction, key) }, cookie);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const s = await chief.state(key.address);
    expect(s.trades?.[0]).toMatchObject({ side: "sell", mint, inUi: 50, outUi: 500, status: "confirmed" });
    expect(s.timeline[0].headline).toMatch(/^Sold 50 XSTK for about 500 USDC/);
  });

  it("a buy is quoted in shown amounts too: 10 USDC buys 0.5 raw, shown as 1 XSTK", async () => {
    const { key, cookie, mint } = await owner({ usdc: true });
    // The holding is a Token-2022 account, so the token arrives in the owner's Token-2022 associated account.
    const classic = (await findAssociatedTokenPda({ owner: key.address as Address, mint: mint as Address, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0] as string;
    const t22 = (await findAssociatedTokenPda({ owner: key.address as Address, mint: mint as Address, tokenProgram: TOKEN_2022 }))[0] as string;
    const outRaw = BigInt(Math.floor(((10 / XSTK_PRICE) / 2) * 1e6)); // $10 buys 1 shown XSTK, 0.5 raw
    const toT22 = (text: string) => {
      const a = JSON.parse(text.split(classic).join(t22));
      for (const ix of a.setupInstructions ?? []) if (ix.accounts?.[1]?.pubkey === t22) ix.accounts[5].pubkey = TOKEN_2022; // created under Token-2022
      return JSON.stringify(a);
    };
    await jupiterAnswers(key.address, USDC_MINT, mint, 10_000_000n, outRaw, toT22);
    const q = await quote(cookie, { mint, side: "buy", quote: "USDC", amountRaw: "10000000" });
    expect(q.status, JSON.stringify(q.body)).toBe(200);
    expect(q.body.quote.inUi).toBe(10);
    expect(q.body.quote.outUi).toBe(1);
    expect(q.body.quote.minOutUi).toBeCloseTo(0.99, 6);
  });
});

describe("a SOL trade says when it also unwraps wrapped SOL you already hold", () => {
  /** The standard wallet, plus 0.5 SOL sitting wrapped in the owner's own wrapped SOL account (the one a trade closes). */
  async function owner(wrapped: bigint | null): Promise<{ key: TestKey; cookie: string }> {
    const key = await newKey();
    await standardWallet(world, key.address);
    if (wrapped !== null) {
      const ata = (await findAssociatedTokenPda({ owner: key.address as Address, mint: WSOL as Address, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0] as string;
      world.wallets.get(key.address)!.accounts.push({ label: "wsol-ata", address: ata, owner: key.address, mint: WSOL, native: true, amount: wrapped, decimals: 9 });
    }
    const { cookie } = await chief.signInAndFirstRun(key);
    return { key, cookie };
  }
  const solForJup = (jupRaw: bigint) => BigInt(Math.floor((Number(jupRaw) / 1e6) * (JUP_PRICE / SOL_USD) * 1e9));
  const jupForSol = (lamports: bigint) => BigInt(Math.floor((Number(lamports) / 1e9) * (SOL_USD / JUP_PRICE) * 1e6));

  it("selling for SOL and buying with SOL both say 0.5 SOL; trading against USDC says nothing", async () => {
    const { key, cookie } = await owner(500_000_000n);
    await jupiterAnswers(key.address, JUP_MINT, WSOL, 25_000_000n, solForJup(25_000_000n));
    const s = await quote(cookie, { mint: JUP_MINT, side: "sell", quote: "SOL", amountRaw: "25000000" });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect(s.body.quote.alsoUnwrapsUi).toBe(0.5);

    await jupiterAnswers(key.address, WSOL, JUP_MINT, 50_000_000n, jupForSol(50_000_000n));
    const b = await quote(cookie, { mint: JUP_MINT, side: "buy", quote: "SOL", amountRaw: "50000000" });
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    expect(b.body.quote.alsoUnwrapsUi).toBe(0.5);

    await jupiterAnswers(key.address, JUP_MINT, USDC_MINT, 10_000_000n, BigInt(Math.floor(10 * JUP_PRICE * 1e6)));
    const u = await quote(cookie, { mint: JUP_MINT, side: "sell", quote: "USDC", amountRaw: "10000000" });
    expect(u.status, JSON.stringify(u.body)).toBe(200);
    expect(u.body.quote).not.toHaveProperty("alsoUnwrapsUi");
  });

  it("says nothing when that account is empty or absent (wrapped SOL elsewhere isn't touched)", async () => {
    for (const wrapped of [0n, null]) {
      const { key, cookie } = await owner(wrapped); // the standard wallet's own leftover wrapped SOL is in another account
      await jupiterAnswers(key.address, JUP_MINT, WSOL, 25_000_000n, solForJup(25_000_000n));
      const s = await quote(cookie, { mint: JUP_MINT, side: "sell", quote: "SOL", amountRaw: "25000000" });
      expect(s.status, JSON.stringify(s.body)).toBe(200);
      expect(s.body.quote).not.toHaveProperty("alsoUnwrapsUi");
    }
  });
});

describe("the token must be an address", () => {
  it("refuses anything else with 400 (it would otherwise go into CoinGecko URL paths)", async () => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const { cookie } = await chief.signInAndFirstRun(key);
    const good = addr("mint:anything");
    const bad = ["../../simple/price?ids=solana", "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN/pools", "", "abc", good + "x", good.slice(0, 31), `${good.slice(0, 40)}0OIl`, " " + good];
    for (const mint of bad) {
      const r = await chief.post<{ error: string }>("/api/trade/quote", { mint, side: "sell", quote: "USDC", amountRaw: "1000000" }, cookie);
      expect(r.status, mint).toBe(400);
      expect(r.body.error).toMatch(/a trade needs a token/);
    }
    // A well-formed address still goes on to the usual checks (here: a token you don't hold).
    const ok = await quote(cookie, { mint: good, side: "sell", quote: "USDC", amountRaw: "1000000" });
    expect(ok.status).toBe(422);
  });
});
