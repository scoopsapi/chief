// Tokens that look like spam: the airdrops that put a web address or "claim your reward" in their symbol, and fakes
// that borrow a famous ticker on another mint. Their names are never shown; the page lists them only as short mints,
// as "N hidden tokens". Deliberately conservative: a real token is never caught by a strange name alone, only by an
// address, a bait word, or a famous ticker on the wrong mint. At the end, the other kind of holding Chief does not
// count: one priced by a market with almost no money in it (its name is not the problem, so it is not spam).

/** The real mints behind the tickers fakes most often copy. */
export const KNOWN_TICKERS: Record<string, readonly string[]> = {
  SOL: ["So11111111111111111111111111111111111111112"],
  WSOL: ["So11111111111111111111111111111111111111112"],
  USDC: ["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"],
  USDT: ["Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"],
  JUP: ["JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"],
  BONK: ["DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"],
  WIF: ["EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm"],
  JTO: ["jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL"],
  PYTH: ["HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3"],
  RAY: ["4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R"],
};

const URLISH = /https?:|www\.|t\.me\/|\.(com|io|xyz|net|org|app|site|online|fun|top|live|gift|claims?|club|vip|pro|info|cc|me)\b/i;
const BAIT = /\b(claim|claims|visit|airdrop|reward|rewards|bonus|giveaway|voucher|redeem)\b/i;

/** Why a token looks like spam ("a web address in its name"), or null when it doesn't. */
export function spamReason(t: { mint: string; symbol?: string | null; name?: string | null }): string | null {
  const text = `${t.symbol ?? ""} ${t.name ?? ""}`;
  if (URLISH.test(text)) return "a web address in its name";
  if (BAIT.test(text)) return "a come-on in its name";
  const ticker = (t.symbol ?? "").replace(/^\$+/, "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  const real = KNOWN_TICKERS[ticker];
  if (real && !real.includes(t.mint)) return `it copies the ${ticker} ticker on another mint`;
  return null;
}

export const isSpam = (t: { mint: string; symbol?: string | null; name?: string | null }) => spamReason(t) !== null;

// ------------------------------------------------------------------------------------- priced by an empty market

/**
 * A holding whose price is set by a market with almost no money in it, for a token CoinGecko does not list as a coin.
 * Its "value" is the amount times a price nobody could sell it near, so it is not counted, like spam: out of the total,
 * the day change, the list and the summary, and shown apart with the hidden tokens (Dec 12: 7.7M DacityCoin shown at
 * $11,448, with $2.48 in all its pools together, no trades in 24 hours, no CoinGecko coin page). The rule, ours, and
 * every part must hold:
 * - CoinGecko's reserve for the token is known: total_reserve_in_usd on tokens/multi (TokenMarket.reserveUsd), the
 *   token's total across all its pools, never one pool's own claim (DacityCoin's top pool claimed $5.8M);
 * - the holding is worth at least THIN_MARKET_MIN_USD and more than THIN_MARKET_MULTIPLE times that reserve;
 * - CoinGecko does not list the token as a coin: tokens/multi says so (TokenMarket.coinListed false). Unknown never
 *   counts as not listed. A listed token keeps counting however thin its onchain pools: tokenized stocks are priced
 *   from their stock, and on Dec 12 the tokenized-stocks example held $646,258 of NFLXx with $8,906 in its pools, and
 *   $317,970 of CRWDx with $0.07, all real.
 * Deliberately conservative: SOL, USDC and USDT (by mint) are never caught, and a real thin market still counts
 * ($801,000 of a token with $292,000 in its pools is under 3 times).
 */
export const THIN_MARKET_MULTIPLE = 50;
/** Holdings worth less than this are never caught: a few cents against an empty pool tell nothing. */
export const THIN_MARKET_MIN_USD = 1;
const NEVER_THIN = new Set([...KNOWN_TICKERS.SOL, ...KNOWN_TICKERS.USDC, ...KNOWN_TICKERS.USDT]);
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

type Priced = { mint: string; valueUsd?: number | null; reserveUsd?: number | null; coinListed?: boolean | null };

/**
 * Why a holding is not counted ("its trading pools hold about $2 in all, ..."), or null when it counts. Every caught holding is
 * worth more than 50 times what its pools hold, so selling it could bring back less than a fiftieth of its shown value.
 */
export function thinMarketReason(t: Priced): string | null {
  if (NEVER_THIN.has(t.mint) || t.coinListed !== false || !finite(t.valueUsd) || !finite(t.reserveUsd) || t.reserveUsd < 0) return null;
  if (t.valueUsd < THIN_MARKET_MIN_USD || !(t.valueUsd > THIN_MARKET_MULTIPLE * t.reserveUsd)) return null;
  const holds = t.reserveUsd < 1 ? "less than $1" : `about $${Math.round(t.reserveUsd).toLocaleString("en-US")}`;
  return `its trading pools hold ${holds} in all, far less than it is shown at, and it has no CoinGecko coin page`;
}

type Named = Priced & { symbol?: string | null; name?: string | null };
/** Why Chief does not count a holding (a name that looks like spam, or a market with almost no money), or null. */
export const hiddenReason = (t: Named) => spamReason(t) ?? thinMarketReason(t);
export const isHidden = (t: Named) => hiddenReason(t) !== null;
