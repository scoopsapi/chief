// Tokens that look like spam: the airdrops that put a web address or "claim your reward" in their symbol, and fakes
// that borrow a famous ticker on another mint. Their names are never shown; the page lists them only as short mints,
// as "N hidden tokens". Deliberately conservative: a real token is never caught by a strange name alone, only by an
// address, a bait word, or a famous ticker on the wrong mint.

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
