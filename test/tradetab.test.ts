// What the Trade tab needs from a holding and from a trade's context, apart from the transaction rules: the scale a
// scaled Token-2022 holding is shown at (so typed and shown amounts match what is sold), and the wrapped SOL a SOL
// trade unwraps along the way (so the page can say so).
import { address } from "@solana/kit";
import { findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { describe, expect, it } from "vitest";
import { USDC_MINT } from "../src/core/jupiter";
import { holdingRows } from "../src/core/portfolio";
import { tradeContextFrom, WSOL, type TradeAction } from "../src/core/trade";
import { addr, JUP, market, OWNER, snapshot } from "./support/wallet";

const XSTK = addr("mint:XSTK"); // a scaled Token-2022 token, shown at twice its raw amount

describe("a holding's UI scale", () => {
  it("is carried on a scaled Token-2022 holding, from the account a sale comes from, and left off ordinary ones", () => {
    const s = snapshot(
      [
        { label: "xstk-small", mint: XSTK, program: "token-2022", amount: 10_000_000n, decimals: 6, uiAmount: 30 }, // 10 raw shown as 30
        { label: "xstk", mint: XSTK, program: "token-2022", amount: 50_000_000n, decimals: 6, uiAmount: 100 }, // 50 raw shown as 100
        { label: "jup", mint: JUP.mint, amount: 100_000_000n, decimals: 6 },
      ],
      { markets: [market(XSTK, "XSTK", 10, 1_000_000), JUP] },
    );
    const rows = holdingRows(s);
    const x = rows.find((r) => r.mint === XSTK)!;
    expect(x.amount).toBe(130);
    expect(x.maxSellRaw).toBe("50000000");
    expect(x.uiScale).toBe(2); // the largest account's scale, not the first one's (3)
    const j = rows.find((r) => r.mint === JUP.mint)!;
    expect(j.uiScale).toBeUndefined();
    expect("uiScale" in j).toBe(false);
  });
});

describe("the wrapped SOL a SOL trade also unwraps", () => {
  const ataOf = async (mint: string) => (await findAssociatedTokenPda({ owner: address(OWNER), mint: address(mint), tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0] as string;
  const sell = (quote: "SOL" | "USDC"): TradeAction => ({ type: "trade", side: "sell", mint: JUP.mint, quote, amountRaw: "10000000", maxSlippageBps: 300 });
  const buy: TradeAction = { type: "trade", side: "buy", mint: JUP.mint, quote: "SOL", amountRaw: "10000000", maxSlippageBps: 300 };

  it("is the balance of your own wrapped SOL account (the one the trade closes), not of other wrapped SOL accounts", async () => {
    const wsolAta = await ataOf(WSOL);
    const s = snapshot(
      [
        { label: "jup", mint: JUP.mint, amount: 100_000_000n, decimals: 6 },
        { label: "wsol-ata", address: wsolAta, mint: WSOL, native: true, amount: 500_000_000n, decimals: 9 }, // 0.5 SOL wrapped
        { label: "wsol-other", mint: WSOL, native: true, amount: 7_000_000n, decimals: 9 }, // not the account a trade closes
        { label: "usdc", mint: USDC_MINT, amount: 5_000_000n, decimals: 6 },
      ],
      { markets: [JUP, market(USDC_MINT, "USDC", 1, 1_000_000)] },
    );
    for (const a of [sell("SOL"), buy, sell("USDC")]) {
      const c = await tradeContextFrom({}, OWNER, a, s);
      expect(c.wsolAccount).toBe(wsolAta);
      expect(c.wsolHeldRaw).toBe("500000000");
    }
  });

  it("is zero when that account doesn't exist", async () => {
    const s = snapshot([{ label: "jup", mint: JUP.mint, amount: 100_000_000n, decimals: 6 }, { label: "wsol-other", mint: WSOL, native: true, amount: 7_000_000n, decimals: 9 }], { markets: [JUP] });
    expect((await tradeContextFrom({}, OWNER, sell("SOL"), s)).wsolHeldRaw).toBe("0");
  });
});
