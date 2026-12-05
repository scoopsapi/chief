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
    expect(plainError("Transaction simulation failed: Error processing Instruction 2: custom program error: 0x1771")).toMatch(/^The price moved too much/);
    expect(plainError("Transaction simulation failed: Error processing Instruction 0: custom program error: 0x1")).toMatch(/^There isn't enough SOL/);
    expect(plainError("Transaction simulation failed: Error processing Instruction 3: custom program error: 0x26")).toMatch(/^Solana's test run of the transaction failed/);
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
