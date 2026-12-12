// What a card means in dollars, for its face: what you sell or what is at risk, what you get, and the sign button's
// words ("Sell for about $81"). Worked out from the card's own transaction and the holdings' CoinGecko prices; the
// server builds and checks the transaction itself, so these are display figures only.
import type { Card, HoldingRow } from "../../core/types";
import { LAMPORTS, money, solUsd, tokenAmount } from "./format";
import { isSpam } from "../../core/spam";

export const WSOL = "So11111111111111111111111111111111111111112";

/** Our cap on any transaction's priority fee (core/solana.ts MAX_PRIORITY_FEE_LAMPORTS; a unit test keeps them equal,
 * so the page needn't load the transaction builder). */
export const PRIORITY_FEE_CAP_LAMPORTS = 1_000_000;
/** The most a transaction of ours can cost in fees: the base signature fee plus our cap on the priority fee. */
export const MAX_FEE_LAMPORTS = 5000 + PRIORITY_FEE_CAP_LAMPORTS;

/** "Network fee at most 0.001 SOL ($0.14)": an honest ceiling (wallets usually charge far less). */
export const feeLine = (solPrice: number | null) => `Network fee at most ${solUsd(MAX_FEE_LAMPORTS, solPrice)}`;

export type CardMoney = { k: string; v: string; sign: string; note?: string };

const raw = (amountRaw: string, decimals: number) => {
  try {
    return Number(BigInt(amountRaw)) / 10 ** decimals;
  } catch {
    return 0;
  }
};

/** `viewer` "other": someone else's wallet, read-only: what a sale would do, about this wallet, never "you". */
export function cardMoney(card: Card, holdings: HoldingRow[], solPrice: number | null, viewer: "owner" | "other" = "owner"): CardMoney | null {
  const a = card.action;
  const other = viewer === "other";
  const by = (mint: string) => holdings.find((h) => h.mint === mint);
  // The card's own sale figures (worked out by the agent from the look the card came from) come first; the listed
  // holdings fill in for cards made before the agent attached them.
  const s = card.sale;
  if (a.type === "swap_to_usdc") {
    const h = by(a.mint);
    const listed = raw(a.amountRaw, a.decimals) * (h?.uiScale && h.uiScale > 1 ? h.uiScale : 1);
    const amount = listed > 0 ? listed : (s?.amount ?? 0);
    const sym0 = h?.symbol ?? s?.symbol ?? null;
    const sym = sym0 && !isSpam({ mint: a.mint, symbol: sym0 }) ? sym0 : "of a hidden token";
    const usd = s?.usd != null && s.amount > 0 ? (s.usd / s.amount) * amount : h?.priceUsd != null ? amount * h.priceUsd : null;
    if (usd === null) return { k: `${other ? "A sale of" : "Sell"} ${tokenAmount(amount)} ${sym}`, v: "Price unknown right now", sign: sym0 && sym !== "of a hidden token" ? `Sign to sell ${sym}` : "Sign to sell", note: feeLine(solPrice) };
    const least = usd * (1 - a.maxSlippageBps / 10_000);
    return {
      k: `${other ? "A sale of" : "Sell"} ${tokenAmount(amount)} ${sym} (${money(usd)})`,
      v: other ? `About ${money(usd)} in USDC to this wallet` : `You get about ${money(usd)} in USDC`,
      sign: `Sell for about ${money(usd)}`,
      note: `At least ${money(least)} · ${feeLine(solPrice).replace(/^N/, "n")}`,
    };
  }
  if (a.type === "revoke") {
    const first = a.accounts[0];
    if (!first) return null;
    const h = by(first.mint);
    // The permission can move what the account holds: the account's own amount, else the holding's.
    const listed = a.accounts.filter((x) => x.mint === first.mint).reduce((n, x) => n + raw(x.amountRaw, x.decimals), 0);
    const amount = listed > 0 ? listed : (s?.amount ?? h?.amount ?? 0);
    const sym0 = first.symbol ?? h?.symbol ?? s?.symbol ?? null;
    const sym = sym0 && !isSpam({ mint: first.mint, symbol: sym0 }) ? sym0 : "of a hidden token";
    const usd = s?.usd != null && s.amount > 0 ? (s.usd / s.amount) * amount : h?.priceUsd != null ? amount * h.priceUsd : null;
    return {
      k: `At risk: ${tokenAmount(amount)} ${sym}`,
      v: usd !== null ? money(usd) : "Price unknown",
      sign: "Remove the permission",
      note: `${other ? "Its" : "Your"} tokens don't move · ${feeLine(solPrice).replace(/^N/, "n")}`,
    };
  }
  if (a.type === "close_accounts") {
    const lamports = a.accounts.reduce((n, x) => n + x.lamports, 0);
    return { k: `${a.accounts.length} account${a.accounts.length === 1 ? "" : "s"} to clean up`, v: `Up to ${solUsd(lamports, solPrice)} back`, sign: "Review and pick" };
  }
  return null;
}

/** SOL's price from the holdings (SOL is always the native row when held). */
export const solPriceOf = (holdings: HoldingRow[] | undefined) => holdings?.find((h) => h.mint === WSOL)?.priceUsd ?? null;

/** Dollars for an amount of SOL in lamports. */
export const lamportsUsd = (lamports: number, solPrice: number | null) => (solPrice ? (lamports / LAMPORTS) * solPrice : null);

/**
 * The SOL sitting in empty or dust accounts, in lamports, from the open clean-up cards: each card's first SOL figure,
 * which is the total in every closable account (one transaction's batch is only part of it when they don't all fit),
 * or that batch on cards made before the total was added. One card per look holds them all, so the largest is taken,
 * never a sum of cards that count the same accounts. A card with no SOL figure counts its own accounts.
 */
export function cleanupLamportsOf(chores: Card[]): number {
  return chores.reduce((most, c) => {
    const f = c.facts.find((x) => x.unit === "sol" && typeof x.value === "number");
    const lamports = f ? Math.round((f.value as number) * LAMPORTS) : c.action.type === "close_accounts" ? c.action.accounts.reduce((m, a) => m + a.lamports, 0) : 0;
    return Math.max(most, lamports);
  }, 0);
}
