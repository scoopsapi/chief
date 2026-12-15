// GET /api/trade/price?mint=: the Trade tab's fresh price for one of the signed-in owner's own tokens. Read only and
// display only: nothing here reaches the quote, its checks, the caps or signing. The watcher's price first (free: it
// reads every watched token once a minute, and streams them while the owner's page is open); else one CoinGecko price
// call, cached 60 s for everyone (1 credit, and none on a cache hit). Behind sign-in, the holding check (a token the
// last look shows this wallet holding), a per-wallet hourly limit and the day's data budget. Kept free of Worker
// imports so it can be tested on its own; index.ts gives it the real pieces.
import type { CallLog } from "../core/calls";
import type { CoinGecko } from "../core/cg";

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** A watcher price older than this is not used: CoinGecko is asked instead. */
export const WATCH_PRICE_MAX_AGE_MS = 2 * 60_000;

export type TradePriceBody = { priceUsd: number | null; at: string | null; source: "watch" | "coingecko" | null };
export type TradePriceAnswer = { status: number; body: TradePriceBody | { error: string } } | { refused: Response };

export type TradePriceDeps = {
  /** One use of the hourly limit, or the 429 to send. */
  take: () => Promise<Response | null>;
  /** Whether the owner's last look shows them holding this token. */
  held: (mint: string) => Promise<boolean>;
  /** The watcher's latest price for this token of this owner's, if it is younger than the age given (ms since epoch). */
  watched: (mint: string, maxAgeMs: number) => Promise<{ priceUsd: number; at: number } | null>;
  /** True when the day's data budget is used up: no CoinGecko call then. */
  budgetFull: () => Promise<boolean>;
  cg: CoinGecko;
  log: CallLog;
  /** Records what the CoinGecko call spent against the day's budget. */
  record: (credits: number) => Promise<void>;
};

const none: TradePriceBody = { priceUsd: null, at: null, source: null };
const positive = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

export async function tradePriceAnswer(owner: string | null, mint: string | null, d: TradePriceDeps): Promise<TradePriceAnswer> {
  if (!owner) return { status: 401, body: { error: "sign in first" } };
  if (!mint || !ADDRESS.test(mint)) return { status: 400, body: { error: "a token address is needed" } };
  const refused = await d.take();
  if (refused) return { refused };
  if (!(await d.held(mint))) return { status: 403, body: { error: "only the price of a token you hold" } };

  const w = await d.watched(mint, WATCH_PRICE_MAX_AGE_MS).catch(() => null);
  if (w && positive(w.priceUsd) && Number.isFinite(w.at)) return { status: 200, body: { priceUsd: w.priceUsd, at: new Date(w.at).toISOString(), source: "watch" } };

  if (await d.budgetFull()) return { status: 200, body: none };
  try {
    const r = await d.cg.tokenPrices([mint], 1);
    const p = r.prices[mint]?.priceUsd;
    const call = r.calls.find((c) => c.status === 200);
    if (!positive(p) || !call) return { status: 200, body: none };
    return { status: 200, body: { priceUsd: p, at: call.at, source: "coingecko" } };
  } catch {
    return { status: 200, body: none };
  } finally {
    await d.record(d.log.credits("coingecko")).catch(() => {});
  }
}
