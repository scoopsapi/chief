// Live check of the Trade tab's four shapes. Runs only with LIVE=1. For a public wallet (read-only): reads it fresh
// through Helius and CoinGecko, asks Jupiter for each shape, builds the transaction, simulates it on mainnet and runs
// every trade rule. Nothing is signed or sent. Keys come from ~/.config/longtail and are never printed.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { describe, expect, it } from "vitest";
import { createSolanaRpc } from "@solana/kit";
import { CallLog, noCache } from "../src/core/calls";
import { CoinGecko } from "../src/core/cg";
import { Helius } from "../src/core/helius";
import { Jupiter, USDC_MINT } from "../src/core/jupiter";
import { buildTradeForUser } from "../src/core/tx/trade";
import { SwapRefused } from "../src/core/tx/swap";
import type { TradeAction } from "../src/core/trade";
import type { WalletSnapshot } from "../src/core/types";

const key = (k: string) => readFileSync(`${homedir()}/.config/longtail/${k}.key`, "utf8").trim();
const WALLET = process.env.TRADE_WALLET ?? "7ANWqbfHRqRr4Y7KgZguXJXoPk3HFoWLqq6ET8e9HRmb";

describe.runIf(process.env.LIVE === "1")("Trade tab, live (build, simulate and check; never signed or sent)", () => {
  it("builds the four shapes for a real wallet and token", { timeout: 180_000 }, async () => {
    const log = new CallLog(4);
    const helius = new Helius(key("helius"), log, noCache);
    const cg = new CoinGecko(key("coingecko"), log, noCache);
    const rpcUrl = `https://mainnet.helius-rpc.com/?api-key=${key("helius")}`;
    const rpc = createSolanaRpc(rpcUrl);
    const [accounts, sol, solUsd] = await Promise.all([helius.tokenAccounts(WALLET), helius.solBalance(WALLET), cg.solPriceUsd()]);
    const held = accounts.accounts.filter((a) => a.amountRaw > 0n && a.mint !== USDC_MINT && a.decimals > 0);
    const mints = [...new Set([...(process.env.TRADE_MINT ? [process.env.TRADE_MINT] : []), ...held.map((a) => a.mint)])].slice(0, 30);
    const m = await cg.tokensMulti(mints, 1);
    const priced = m.tokens.filter((t) => t.priceUsd && (t.reserveUsd ?? 0) > 200_000);
    const pick = process.env.TRADE_MINT ? m.tokens.find((t) => t.mint === process.env.TRADE_MINT)! : priced[0];
    expect(pick, "a priced, liquid holding").toBeTruthy();
    const pools = pick.topPool ? await cg.poolsMulti([pick.topPool]) : null;
    const snap: WalletSnapshot = {
      wallet: WALLET, asOf: new Date().toISOString(), solLamports: sol.lamports, solUsd: solUsd.priceUsd, accounts: accounts.accounts,
      markets: Object.fromEntries(m.tokens.map((t) => [t.mint, t])), pnl: {}, info: {}, pools: Object.fromEntries((pools?.pools ?? []).map((p) => [p.pool, p])),
      callIds: { accounts: [], sol: null, solUsd: null, markets: {}, pnl: null, info: {}, pools: {} }, unpriced: [],
    };
    const acct = held.find((a) => a.mint === pick.mint)!;
    const tenth = (acct.amountRaw / 1000n > 0n ? acct.amountRaw / 1000n : 1n).toString(); // 0.1% of the holding
    const usdc = accounts.accounts.find((a) => a.mint === USDC_MINT && a.amountRaw > 1_000_000n);
    const shapes: TradeAction[] = [
      { type: "trade", side: "sell", mint: pick.mint, quote: "USDC", amountRaw: tenth, maxSlippageBps: 300 },
      { type: "trade", side: "sell", mint: pick.mint, quote: "SOL", amountRaw: tenth, maxSlippageBps: 300 },
      { type: "trade", side: "buy", mint: pick.mint, quote: "SOL", amountRaw: "20000000", maxSlippageBps: 300 }, // 0.02 SOL
      ...(usdc ? [{ type: "trade" as const, side: "buy" as const, mint: pick.mint, quote: "USDC" as const, amountRaw: "1000000", maxSlippageBps: 300 }] : []),
    ];
    const jupiter = new Jupiter(new CallLog(2));
    const results: string[] = [];
    for (const a of shapes) {
      try {
        const b = await buildTradeForUser({ jupiter, rpc, rpcUrl }, a, WALLET, snap);
        results.push(`${a.side} ${pick.symbol} ${a.quote}: OK, ${b.quote.inAmount} in, ${b.quote.outAmount} out, impact ${(b.quote.priceImpactPct * 100).toFixed(2)}%, gap ${b.quote.gapPct?.toFixed(2)}%, route ${b.quote.route.join(">")}`);
      } catch (e) {
        results.push(`${a.side} ${pick.symbol} ${a.quote}: REFUSED ${e instanceof SwapRefused ? e.reasons.join(" ") : (e as Error).message}`);
      }
    }
    require("node:fs").writeFileSync(process.env.TRADE_OUT ?? "/dev/null", results.join("\n") + `\nusdc held: ${!!usdc}\n`);
    expect(results.filter((r) => r.includes(": OK")).length).toBe(shapes.length);
  });
});
