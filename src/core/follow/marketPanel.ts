// The rule form's market panel, made from CoinGecko's answers: one token's name, logo, price, 24-hour and 7-day change
// and a 7-day hourly chart. Pure, for tests; the Worker route (src/worker/market.ts) reads, counts and saves.
import type { MarketPanel } from "./contract";

/** What a new panel reserves before reading (tokens multi, the 24-hour price, the info, the candles). */
export const MARKET_PANEL_CREDITS = 4;
/** New panels from one network an hour, every wallet on it together. */
export const MARKET_PANELS_PER_NETWORK_HOUR = 60;
/** The CoinGecko credits all new panels may use in a UTC day (about 200 panels): their own allowance. */
export const MARKET_PANEL_DAILY_CREDITS = 800;

const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
/** Only a plain https image address is passed to the page (anything else: no logo). */
export function safeLogo(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 400) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.username && !u.password && !/missing/i.test(u.pathname) ? u.toString() : null;
  } catch {
    return null;
  }
}
const cleanText = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, max) || null : null);

export function buildMarketPanel(o: {
  mint: string;
  at: string;
  market: { symbol: string; name: string; priceUsd: number | null } | null;
  change24hPct: number | null;
  /** /onchain/networks/solana/tokens/{address}/info's data.attributes (for image_url), or null. */
  infoAttributes: Record<string, unknown> | null;
  /** ohlcv_list: [unix seconds, open, high, low, close, volume], any order. */
  candles: number[][];
}): MarketPanel {
  const chart = o.candles
    .map((c) => ({ t: num(c[0]), close: num(c[4]) }))
    .filter((c): c is { t: number; close: number } => c.t !== null && c.close !== null && c.close > 0)
    .sort((a, b) => a.t - b.t)
    .slice(-168)
    .map((c) => ({ at: new Date(c.t * 1000).toISOString(), usd: c.close }));
  const price = o.market?.priceUsd ?? (chart.length ? chart[chart.length - 1].usd : null);
  const first = chart[0]?.usd ?? null;
  const span = chart.length >= 2 ? Date.parse(chart[chart.length - 1].at) - Date.parse(chart[0].at) : 0;
  // A 7-day change only from a chart that really spans about a week (6 days or more).
  const change7dPct = price !== null && first !== null && span >= 6 * 86400_000 ? Math.round(((price - first) / first) * 1000) / 10 : null;
  return {
    mint: o.mint,
    symbol: cleanText(o.market?.symbol, 16),
    name: cleanText(o.market?.name, 48),
    logoUrl: safeLogo(o.infoAttributes?.image_url),
    priceUsd: price,
    change24hPct: o.change24hPct === null ? null : Math.round(o.change24hPct * 10) / 10,
    change7dPct,
    chart,
    at: o.at,
    saved: false,
  };
}
