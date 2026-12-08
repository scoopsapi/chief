// The redesign's display helpers: wallet and Solana errors in plain words, the brief's lines, what a card means in
// dollars, and the fee ceiling the page shows (kept equal to the one the server enforces).
import { describe, expect, it } from "vitest";
import { plainError } from "../src/web/wallet";
import { briefLines } from "../src/web/ui/format";
import { cardMoney, MAX_FEE_LAMPORTS, PRIORITY_FEE_CAP_LAMPORTS } from "../src/web/ui/cardMoney";
import { MAX_PRIORITY_FEE_LAMPORTS } from "../src/core/solana";
import type { Card, HoldingRow } from "../src/core/types";

describe("plain errors", () => {
  it("never shows a code", () => {
    expect(plainError("User rejected the request.")).toBe("You cancelled it in your wallet.");
    // A bare code names no program: no guessed reason (see "refusals by the program that raised them").
    expect(plainError("Transaction simulation failed: Error processing Instruction 2: custom program error: 0x1771")).toBe("The transaction was refused on Solana, so nothing changed.");
    expect(plainError("Transfer: insufficient lamports 5000, need 10000")).toMatch(/^There isn't enough SOL/);
    expect(plainError("Transaction simulation failed: Blockhash not found")).toMatch(/^That took too long/);
    expect(plainError("Transaction simulation failed: Attempt to load a program that does not exist")).toMatch(/^Solana's test run of the transaction failed/);
    expect(plainError("Blockhash not found")).toMatch(/^That took too long/);
    expect(plainError("HTTP 403")).not.toMatch(/HTTP|403/);
    expect(plainError("HTTP 502")).toBe("Chief's server didn't answer. Try again in a minute.");
    expect(plainError("Failed to fetch")).toMatch(/^Your connection dropped/);
    expect(plainError("the wallet gave no reason")).toBe("Your wallet stopped it without saying why.");
  });
  it("keeps a sentence it doesn't know as it is", () => {
    expect(plainError("Run now on your wallet: used today.")).toBe("Run now on your wallet: used today.");
  });
});

describe("the brief's lines", () => {
  it("at most three, no repeats, and not a bare restatement of the total", () => {
    expect(briefLines(["Your wallet is $283.52.", "Nothing else stands out.", "Nothing else stands out."])).toEqual(["Nothing else stands out."]);
    expect(briefLines(["Your wallet is $2,961.40, −$118.20 (−3.8%) since you last looked.", "a", "b", "c"])).toEqual(["Your wallet is $2,961.40, −$118.20 (−3.8%) since you last looked.", "a", "b"]);
  });
});

describe("a card in dollars", () => {
  const sol: HoldingRow = { mint: "So11111111111111111111111111111111111111112", symbol: "SOL", name: "Solana", amount: 2, priceUsd: 140, valueUsd: 280, change24hPct: 0, avgBuyUsd: null, vsBuyPct: null, native: true };
  const jup: HoldingRow = { mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP", name: null, amount: 100, priceUsd: 0.2232, valueUsd: 22.32, change24hPct: 0, avgBuyUsd: null, vsBuyPct: null };
  const card = (action: Card["action"]): Card => ({ id: "c", candidateId: "c", kind: "exit", title: "t", body: "b", facts: [], action, severity: "high", status: "open", wording: "claude", createdAt: "", updatedAt: "" });
  it("a sale: what you sell, what you get, at least, and the sign button", () => {
    const m = cardMoney(card({ type: "swap_to_usdc", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", amountRaw: "100000000", decimals: 6, maxSlippageBps: 100 }), [sol, jup], 140)!;
    expect(m.k).toBe("Sell 100 JUP ($22.32)");
    expect(m.v).toBe("You get about $22.32 in USDC");
    expect(m.sign).toBe("Sell for about $22.32");
    expect(m.note).toBe("At least $22.10 · network fee at most 0.00101 SOL ($0.14)");
  });
  it("a clean-up: the SOL back, in dollars, and Review and pick", () => {
    const m = cardMoney(card({ type: "close_accounts", accounts: [{ account: "a", mint: "m", program: "token", amountRaw: "0", decimals: 6, lamports: 2_039_280 }] }), [sol], 140)!;
    expect(m.v).toBe("Up to 0.00204 SOL ($0.29) back");
    expect(m.sign).toBe("Review and pick");
  });
  it("the fee ceiling it shows is the server's", () => {
    expect(PRIORITY_FEE_CAP_LAMPORTS).toBe(Number(MAX_PRIORITY_FEE_LAMPORTS));
    expect(MAX_FEE_LAMPORTS).toBe(1_005_000);
  });
});

// ----------------------------------------------------------------------------------------- sale figures on cards
import { cardSale } from "../src/core/cardSale";
import { initialState } from "../src/web/mock/data";
import { kelpyInsightCard, orderCard } from "../src/web/mock/features";
import { DEMO_WALLET, SAMPLE_WALLETS } from "../src/web/config";
import { solPriceOf } from "../src/web/ui/cardMoney";

describe("a card's sale figures", () => {
  const baseCard = (action: Card["action"]): Card => ({ id: "c", candidateId: "c", kind: "order", title: "t", body: "b", facts: [], action, severity: "high", status: "open", wording: "claude", createdAt: "", updatedAt: "" });
  it("the agent works them out from the look's own market data, even for a token outside the listed holdings", () => {
    const card = baseCard({ type: "swap_to_usdc", mint: "PIX", amountRaw: "1200000000", decimals: 6, maxSlippageBps: 100 });
    const markets = { PIX: { mint: "PIX", symbol: "PIXL", name: "Pixel", priceUsd: 0.01446, reserveUsd: null, volume24hUsd: null, marketCapUsd: null, fdvUsd: null, coinId: null, topPool: null } };
    expect(cardSale(card, { markets }, [])).toEqual({ mint: "PIX", symbol: "PIXL", amount: 1200, usd: 1200 * 0.01446 });
    // A sale of nothing has no figures (the page then never says "Sell 0").
    expect(cardSale(baseCard({ type: "swap_to_usdc", mint: "PIX", amountRaw: "0", decimals: 6, maxSlippageBps: 100 }), { markets }, [])).toBeUndefined();
  });
  it("the page uses them when the token isn't a listed holding", () => {
    const card = { ...baseCard({ type: "swap_to_usdc", mint: "PIX", amountRaw: "1200000000", decimals: 6, maxSlippageBps: 100 }), sale: { mint: "PIX", symbol: "PIXL", amount: 1200, usd: 17.35 } };
    const m = cardMoney(card, [], 140)!;
    expect(m.k).toBe("Sell 1,200 PIXL ($17.35)");
    expect(m.v).toBe("You get about $17.35 in USDC");
    expect(m.sign).toBe("Sell for about $17.35");
  });
  it("no sample card with an amount says Sell 0, 'tokens' or an unknown price", () => {
    const wallets = [DEMO_WALLET, ...SAMPLE_WALLETS.map((s) => s.address)];
    for (const w of wallets) {
      const st = initialState(w, Date.parse("2026-12-05T12:00:00Z"));
      const cards = [...st.cards, orderCard(w, Date.now()), kelpyInsightCard(w, Date.now(), Date.now() - 60_000)];
      for (const c of cards) {
        if (c.action.type !== "swap_to_usdc" && c.action.type !== "revoke") continue;
        const m = cardMoney(c, st.portfolio?.holdings ?? [], solPriceOf(st.portfolio?.holdings));
        expect(m, `${w} ${c.title}`).not.toBeNull();
        const face = `${m!.k} · ${m!.v} · ${m!.sign}`;
        expect(face, `${w} ${c.title}`).not.toMatch(/\b(Sell|At risk:) 0 |\btokens\b|unknown/i);
      }
    }
  });
});

// ----------------------------------------------------------------------------------------- spam tokens
import { spamReason } from "../src/core/spam";
import { maskSpam } from "../src/web/ui/spam";

describe("spam tokens", () => {
  it("catches web addresses, come-ons and famous tickers on the wrong mint", () => {
    expect(spamReason({ mint: "x1", symbol: "VISIT-SOLGIFT.COM" })).toBe("a web address in its name");
    expect(spamReason({ mint: "x2", symbol: "t.me/airdrop" })).toBe("a web address in its name");
    expect(spamReason({ mint: "x3", symbol: "CLAIM 500 JUP" })).toBe("a come-on in its name");
    expect(spamReason({ mint: "x4", symbol: "USDC" })).toBe("it copies the USDC ticker on another mint");
    expect(spamReason({ mint: "x5", symbol: "$JUP" })).toBe("it copies the JUP ticker on another mint");
  });
  it("never hides a real token", () => {
    for (const t of [
      { mint: "So11111111111111111111111111111111111111112", symbol: "SOL" },
      { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC" },
      { mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", symbol: "$WIF" },
      { mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP" },
      { mint: "m1", symbol: "POPCAT" },
      { mint: "m2", symbol: "TSLAx" },
      { mint: "m3", symbol: "MOSSY" },
      { mint: "m4", symbol: "Claimable" },
      { mint: "m5", symbol: "DOGE-1" },
      { mint: "m6", symbol: null },
    ])
      expect(spamReason(t), t.symbol ?? "no symbol").toBeNull();
  });
  it("text that names one says 'a hidden token'", () => {
    expect(maskSpam("Burn 9 VISIT-SOLGIFT.COM tokens", new Set(["VISIT-SOLGIFT.COM"]))).toBe("Burn 9 a hidden token tokens");
  });
});

describe("names masked in text", () => {
  it("masks a spam name, but never a famous ticker a fake copies (the text means the real token)", async () => {
    const { spamSymbols } = await import("../src/web/ui/spam");
    const row = (mint: string, symbol: string) => ({ mint, symbol, name: null, amount: 1, priceUsd: 1, valueUsd: 1, change24hPct: null, avgBuyUsd: null, vsBuyPct: null });
    const state = {
      portfolio: { holdings: [row("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "USDC"), row("fakeUsdcMint", "USDC"), row("spam1", "VISIT-SOLGIFT.COM")] },
      cards: [],
    } as unknown as Parameters<typeof spamSymbols>[0];
    expect([...spamSymbols(state)]).toEqual(["VISIT-SOLGIFT.COM"]);
  });
});

// ----------------------------------------------------------------------------------------- round 3
import { buildPortfolio } from "../src/core/portfolio";
import { snapshot as testSnapshot } from "./support/wallet";
import { failedTxText, plainErrorParts, PROGRAMS } from "../src/web/errors";

describe("the total and today's change leave hidden tokens out", () => {
  it("$1,000 of flat real holdings plus a fake that pumped 200%: $1,000 and 0.0% today, the fake apart", () => {
    const REAL = "Real111111111111111111111111111111111111111";
    const FAKE = "Fake111111111111111111111111111111111111111";
    const s = testSnapshot(
      [
        { label: "real", mint: REAL, amount: 1_000_000_000n, decimals: 6 }, // 1,000 at $1
        { label: "fake", mint: FAKE, amount: 500_000_000n, decimals: 6 }, // 500 at $1, up 200% today
      ],
      { markets: [{ mint: REAL, symbol: "REAL", name: "Real", priceUsd: 1 } as never, { mint: FAKE, symbol: "USDC", name: "USD Coin", priceUsd: 1 } as never] },
    );
    s.prices = { [REAL]: { priceUsd: 1, change24hPct: 0, marketCapUsd: null, volume24hUsd: null }, [FAKE]: { priceUsd: 1, change24hPct: 200, marketCapUsd: null, volume24hUsd: null } };
    // The test wallet also holds some SOL, flat today (with SOL's change unknown there would be no day change at all).
    s.solChange24hPct = 0;
    const p = buildPortfolio(s);
    const real = p.holdings.reduce((n, h) => n + (h.valueUsd ?? 0), 0);
    expect(p.valueUsd).toBe(Math.round(real * 100) / 100);
    expect(p.holdings.find((h) => h.mint === REAL)?.valueUsd).toBe(1000);
    expect(p.change24hPct).toBe(0);
    expect(p.holdings.map((h) => h.mint)).not.toContain(FAKE);
    expect(p.hidden!.map((h) => h.mint)).toEqual([FAKE]);
  });
});

describe("refusals by the program that raised them", () => {
  const [TOKEN] = PROGRAMS.token;
  const [JUP] = PROGRAMS.jupiter;
  it("0x1 from the token program is too few tokens, not SOL; 0x1771 is slippage only from Jupiter", () => {
    expect(plainErrorParts(`Program ${TOKEN} failed: custom program error: 0x1`).text).toBe("Your account didn't hold enough of that token for this.");
    expect(plainErrorParts(`Program ${JUP} failed: custom program error: 0x1771`).text).toMatch(/^The price moved too much/);
    const other = plainErrorParts("Program 9W959DqEETiGZocYWCQPaJ6sBmUzgfxXfqGeTEdp3aQP failed: custom program error: 0x1771");
    expect(other.text).toBe("The transaction was refused on Solana, so nothing changed.");
    expect(other.code).toBe("9W95…3aQP 0x1771");
  });
  it("a code with no program named gets no guessed reason, only the code", () => {
    const e = plainErrorParts("Transaction simulation failed: Error processing Instruction 2: custom program error: 0x1");
    expect(e.text).toBe("The transaction was refused on Solana, so nothing changed.");
    expect(e.code).toBe("0x1");
  });
  it("a transaction that landed but failed, read for the program of the failing instruction", () => {
    expect(failedTxText({ InstructionError: [2, { Custom: 6001 }] }, JUP).text).toMatch(/^The price moved too much/);
    const u = failedTxText({ InstructionError: [1, { Custom: 6001 }] }, "SomeOtherProgram1111111111111111111111111111");
    expect(u.text).toBe("A program on Solana refused it, so nothing changed hands.");
    expect(u.code).toMatch(/0x1771$/);
  });
});

describe("a limit beside a button shows only when it matters", async () => {
  const { limitWorthShowing } = await import("../src/web/limits");
  const at = (used: number, limit: number) => ({ key: "why" as const, label: "", used, limit, window: "day" as const, resetsAt: new Date(Date.now() + 3600_000).toISOString() });
  it("a once-a-day action always; otherwise 5 or fewer left, or 20% or less, or used up", () => {
    expect(limitWorthShowing(at(0, 1))).toBe(true); // "1 left today"
    expect(limitWorthShowing(at(0, 30))).toBe(false); // 30 of 30: noise
    expect(limitWorthShowing(at(23, 30))).toBe(false); // 7 left
    expect(limitWorthShowing(at(24, 30))).toBe(true); // 6 left = 20% of 30
    expect(limitWorthShowing(at(15, 20))).toBe(true); // 5 left
    expect(limitWorthShowing(at(14, 20))).toBe(false);
    expect(limitWorthShowing(at(60, 60))).toBe(true); // used up
    expect(limitWorthShowing(at(48, 60))).toBe(true); // 12 left = 20% of 60
  });
});

describe("token names on the page", async () => {
  const { tidyMints } = await import("../src/web/ui/labels");
  const row = (mint: string, symbol: string) => ({ mint, symbol, name: null, amount: 1, priceUsd: 1, valueUsd: 1, change24hPct: null, avgBuyUsd: null, vsBuyPct: null });
  it("drop the short mint when the symbol is unique in the wallet, keep it when two share it", () => {
    const jup = row("JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", "JUP");
    expect(tidyMints("what your JUP (JUPy...DvCN) is worth now", [jup])).toBe("what your JUP is worth now");
    expect(tidyMints("100 JUP (JUPy…DvCN)", [jup])).toBe("100 JUP");
    const twin = row("JUPfake1111111111111111111111111111111DvCN", "JUP");
    expect(tidyMints("what your JUP (JUPy...DvCN) is worth now", [jup, twin])).toBe("what your JUP (JUPy...DvCN) is worth now");
    // A mint that isn't the holding's own stays.
    expect(tidyMints("JUP (AAAA...BBBB)", [jup])).toBe("JUP (AAAA...BBBB)");
  });
});
