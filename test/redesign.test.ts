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
  const jup: HoldingRow = { mint: "JUP", symbol: "JUP", name: null, amount: 100, priceUsd: 0.2232, valueUsd: 22.32, change24hPct: 0, avgBuyUsd: null, vsBuyPct: null };
  const card = (action: Card["action"]): Card => ({ id: "c", candidateId: "c", kind: "exit", title: "t", body: "b", facts: [], action, severity: "high", status: "open", wording: "claude", createdAt: "", updatedAt: "" });
  it("a sale: what you sell, what you get, at least, and the sign button", () => {
    const m = cardMoney(card({ type: "swap_to_usdc", mint: "JUP", amountRaw: "100000000", decimals: 6, maxSlippageBps: 100 }), [sol, jup], 140)!;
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
