// "Your trading" in the fake world: a wallet's trades as CoinGecko's wallet trades endpoint answers them, and its
// all-time profit and loss. Every address is made up.
import { addr } from "../../support/wallet";
import type { PnlStat, TradeItem, World } from "./world";

const SOL = "So11111111111111111111111111111111111111112";
export const SOL_USD = 140;
export const tradingMint = (label: string) => addr(`e2e trading token:${label}`);
let n = 0;
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

export function swap(at: number, from: string, to: string, fromAmount: number, toAmount: number, fromPrice: number, toPrice: number): TradeItem {
  return { tx_hash: addr(`e2e trading tx:${n++}`), block_timestamp: iso(at), from_token_address: from, to_token_address: to, from_token_amount: String(fromAmount), to_token_amount: String(toAmount), price_from_in_usd: String(fromPrice), price_to_in_usd: String(toPrice) };
}
/** Spends `usd` of SOL on a token at `price`. */
export const buyItem = (mint: string, at: number, usd: number, price: number) => swap(at, SOL, mint, usd / SOL_USD, usd / price, SOL_USD, price);

/**
 * An ordinary trader: ten buys over the last two weeks, $600 of them in BIG (60%: concentration), and an all-time
 * profit and loss with five tokens sold, losses larger than wins (the win-rate finding and its drawdown suggestion).
 */
export function ordinaryTrader(world: World, owner: string) {
  const day = 86400_000;
  const now = Date.now();
  const items: TradeItem[] = [
    buyItem(tradingMint("BIG"), now - 12 * day, 600, 0.5),
    ...[1, 2, 3, 4].map((i) => buyItem(tradingMint(`X${i}`), now - (11 - i) * day, 100, 1)),
    ...[1, 2, 3, 4, 5].map((i) => buyItem(tradingMint(`S${i}`), now - (6 - i) * day, 20, 0.1)),
  ].sort((a, b) => b.block_timestamp.localeCompare(a.block_timestamp));
  world.trades.set(owner, items);
  const stat = (label: string, realized: number, buy: number, sell: number, sells = 1): PnlStat => ({ address: tradingMint(label), symbol: label, realized_pnl_usd: String(realized), average_buy_price_usd: String(buy), average_sell_price_usd: String(sell), total_buy_count: 1, total_sell_count: sells });
  world.pnlStats.set(owner, [stat("W1", 50, 1, 1.3), stat("W2", 40, 1, 1.25), stat("L1", -120, 1, 0.4), stat("L2", -100, 1, 0.5), stat("L3", -90, 1, 0.5), stat("BIG", 0, 0.5, 0, 0), { ...stat("SOL", 5000, 100, 120), address: SOL }]);
}

/** A wallet that trades like a bot: 1,600 swaps in the last day. */
export function botTrader(world: World, owner: string) {
  const now = Date.now();
  world.trades.set(owner, Array.from({ length: 1600 }, (_, i) => buyItem(tradingMint(`B${i % 9}`), now - i * 50_000, 10, 1)));
}
