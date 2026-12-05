// The figures a card's face shows in dollars ("Sell 1,200 PIXL · you get about $17.30"), worked out from the same look
// the card came from: the token's symbol and CoinGecko price in the snapshot, and the amount in the card's own
// transaction. Display only: the transaction is built and checked from the action, never from these figures.
import { cleanSymbol } from "./sanitize";
import type { Card, CardSale, HoldingRow, WalletSnapshot } from "./types";

const ui = (raw: string, decimals: number) => {
  try {
    return Number(BigInt(raw)) / 10 ** decimals;
  } catch {
    return 0;
  }
};

export function cardSale(card: Card, snapshot: Pick<WalletSnapshot, "markets">, rows: HoldingRow[]): CardSale | undefined {
  const a = card.action;
  const of = (mint: string, amount: number): CardSale | undefined => {
    if (!(amount > 0)) return undefined;
    const m = snapshot.markets[mint];
    const row = rows.find((r) => r.mint === mint);
    const price = row?.priceUsd ?? m?.priceUsd ?? null;
    const symbol = row?.symbol ?? (cleanSymbol(m?.symbol) || null);
    return { mint, symbol, amount, usd: price !== null && Number.isFinite(price) ? amount * price : null };
  };
  if (a.type === "swap_to_usdc") {
    const scale = rows.find((r) => r.mint === a.mint)?.uiScale ?? 1;
    return of(a.mint, ui(a.amountRaw, a.decimals) * (scale > 1 ? scale : 1));
  }
  if (a.type === "revoke" && a.accounts[0]) {
    const mint = a.accounts[0].mint;
    const listed = a.accounts.filter((x) => x.mint === mint).reduce((n, x) => n + ui(x.amountRaw, x.decimals), 0);
    return of(mint, listed > 0 ? listed : (rows.find((r) => r.mint === mint)?.amount ?? 0));
  }
  return undefined;
}

/** Each card with its sale figures at this look's prices (cards without a sale are returned as they are). */
export const withSales = (cards: Card[], snapshot: Pick<WalletSnapshot, "markets">, rows: HoldingRow[]): Card[] =>
  cards.map((c) => {
    if (c.status !== "open") return c;
    const sale = cardSale(c, snapshot, rows);
    return sale ? { ...c, sale } : c;
  });
