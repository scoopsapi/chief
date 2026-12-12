// Tokenized stocks, ETFs and commodities. One information card per held real-world asset worth at least $5: who issues
// the token, what it stands for, its price against CoinGecko's price for the asset (above or below: the card's one gap
// figure), a lower-priced token for the same asset from another company when one trades, whether the US stock market
// is open now (our own rule), and how much money sits in its biggest pool. Nothing is signed: the action is "none".
//
// Labels read whole: the page shows each one as it is. Our own rules (the $5 minimum, the market hours) are facts
// with ours: true and a label that starts with "our ", the page's sign for a rule it lists apart from the reader's
// table.
//
// Severity is medium when the token is more than 2% above or below CoinGecko's price for the asset, or when the US
// market is closed and the gap is over 1% (the token keeps trading on chain while the shares can't); low otherwise.
// Missing data never raises a card: an unknown price, reference or market state only leaves its fact out.
import { symbolOf, tokenLabel, heldUi } from "../policy";
import { premiumPct, type RwaDetail, type RwaVersion } from "../rwa";
import type { Candidate, CardViewer, Detector, WalletSnapshot } from "../types";
import { FactList, formatUsd, formatUsdRule, ids, whose } from "./format";
import { thinMarketMints } from "../portfolio";

/** Our bar for these cards: holdings worth at least this many dollars. */
export const RWA_MIN_POSITION_USD = 5;
/** Our rules for severity. */
export const RWA_GAP_PCT = 2;
export const RWA_CLOSED_GAP_PCT = 1;
/** Another issuer's version only counts as "cheapest" when it traded at least this much in 24 hours. Our own rule. */
export const RWA_MIN_VERSION_VOLUME_USD = 10_000;

// ----------------------------------------------------------------------------------------------- US market hours

/** NYSE and Nasdaq full-day closures in 2026 (from the NYSE holiday calendar), by New York date. */
export const US_MARKET_HOLIDAYS_2026: Record<string, string> = {
  "2026-01-01": "New Year's Day",
  "2026-01-19": "Martin Luther King Jr. Day",
  "2026-02-16": "Washington's Birthday",
  "2026-04-03": "Good Friday",
  "2026-05-25": "Memorial Day",
  "2026-06-19": "Juneteenth",
  "2026-07-03": "Independence Day (observed)",
  "2026-09-07": "Labor Day",
  "2026-11-26": "Thanksgiving Day",
  "2026-12-25": "Christmas Day",
};
/** Regular hours, as the card states our rule (early-close days end at 1 pm). */
export const US_MARKET_HOURS = "9:30 am to 4 pm New York time";
export const US_MARKET_HOURS_EARLY = "9:30 am to 1 pm New York time";
/** Days the market closes early, at 1 pm New York time, in 2026. */
export const US_MARKET_EARLY_CLOSE_2026: Record<string, string> = {
  "2026-11-27": "the day after Thanksgiving",
  "2026-12-24": "Christmas Eve",
};

export type MarketState =
  | { open: true; reason: "regular_hours"; nyDate: string; nyTime: string }
  | { open: false; reason: "weekend" | "holiday" | "before_open" | "after_close"; detail: string; nyDate: string; nyTime: string };

const NY = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" });

/**
 * Whether the US stock market is open at `at`, by our own rule: regular hours 9:30 am to 4 pm New York time (1 pm on
 * 2026's early-close days), closed on weekends and 2026 market holidays. Outside 2026 we know no holidays, so a weekday
 * inside regular hours returns null (unknown) rather than "open"; closed answers there stay certain.
 */
export function usMarketState(at: Date): MarketState | null {
  if (Number.isNaN(at.getTime())) return null;
  const p = Object.fromEntries(NY.formatToParts(at).map((x) => [x.type, x.value]));
  const nyDate = `${p.year}-${p.month}-${p.day}`;
  const nyTime = `${p.hour}:${p.minute}`;
  const minutes = Number(p.hour) * 60 + Number(p.minute);
  if (p.weekday === "Sat" || p.weekday === "Sun") return { open: false, reason: "weekend", detail: "weekend", nyDate, nyTime };
  const holiday = US_MARKET_HOLIDAYS_2026[nyDate];
  if (holiday) return { open: false, reason: "holiday", detail: holiday, nyDate, nyTime };
  const close = US_MARKET_EARLY_CLOSE_2026[nyDate] ? 13 * 60 : 16 * 60;
  if (minutes < 9 * 60 + 30) return { open: false, reason: "before_open", detail: "before the 9:30 am open", nyDate, nyTime };
  if (minutes >= close) return { open: false, reason: "after_close", detail: close === 16 * 60 ? "after the 4 pm close" : `after the 1 pm early close (${US_MARKET_EARLY_CLOSE_2026[nyDate]})`, nyDate, nyTime };
  if (p.year !== "2026") return null;
  return { open: true, reason: "regular_hours", nyDate, nyTime };
}

// ----------------------------------------------------------------------------------------------- the detector

const pct = (n: number) => `${Math.abs(n).toFixed(1)}%`;
const network = (n?: string) =>
  !n ? "another chain" : n.split("-").filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ").slice(0, 30); // "arbitrum-one" -> "Arbitrum One"
// Names here are third-party text from CoinGecko: plain characters only, short.
const clean = (s: string | undefined, max = 60) => (s ?? "").normalize("NFKC").replace(/[^\p{L}\p{N} .,&()'+\-/]/gu, "").replace(/\s+/g, " ").trim().slice(0, max);

export const rwa: Detector = (snapshot, _t, viewer) => {
  const candidates: Candidate[] = [];
  const all = snapshot.rwa ?? {};
  // A holding priced by a market with almost no money in it is not counted (core/spam.ts): no card on its "worth".
  const thin = thinMarketMints(snapshot);
  for (const mint of Object.keys(all).sort()) {
    if (thin.has(mint)) continue;
    const info = all[mint] as RwaDetail; // a plain RwaInfo works too: the extras are all optional
    if (!info || info.mint !== mint) continue;
    const c = cardFor(mint, info, snapshot, viewer);
    if (c) candidates.push(c);
  }
  return { candidates, blocks: [] };
};

function cardFor(mint: string, info: RwaDetail, snapshot: WalletSnapshot, viewer?: CardViewer): Candidate | null {
  const w = whose(viewer);
  const mine = snapshot.accounts.filter((a) => a.mint === mint && a.owner === snapshot.wallet);
  const amount = mine.reduce((s, a) => s + heldUi(a), 0);
  const price = snapshot.markets[mint]?.priceUsd ?? info.priceUsd;
  if (!(amount > 0) || price == null || !Number.isFinite(price)) return null; // no price, no value: no card
  const value = amount * price;
  if (value < RWA_MIN_POSITION_USD) return null;

  const all = info.callIds;
  const c = {
    issuer: info.calls?.issuer ?? all,
    asset: info.calls ? ids(info.calls.asset) : all,
    others: info.calls ? ids(info.calls.others) : all,
    market: info.calls ? ids(info.calls.market ?? snapshot.callIds.markets[mint]) : ids(snapshot.callIds.markets[mint]),
  };
  const label = tokenLabel(snapshot, mint);
  const name = clean(info.name) || "an asset";
  const reasons: string[] = ["rwa_held"];
  const f = new FactList(snapshot.asOf);

  f.add({ label: `what ${w.your} ${label} is worth now, at CoinGecko's price`, value, unit: "usd", display: formatUsd(value), callIds: ids(snapshot.callIds.accounts, c.market) });
  f.add({ label: "who issues this token", value: clean(info.issuer) || "unknown", unit: "text", display: clean(info.issuer) || "unknown", callIds: c.issuer });
  const kind = info.kind === "etf" ? "an ETF" : info.kind === "commodity" ? "a commodity" : info.kind === "stock" ? "a stock" : null;
  const represents = kind ? `${name}, ${kind}` : name;
  f.add({ label: "what this token stands for", value: represents, unit: "text", display: represents, callIds: ids(c.issuer, c.asset) });
  f.add({ label: `this token's price`, value: price, unit: "usd", display: formatUsd(price), callIds: c.market });

  const ref = info.referenceUsd;
  const gap = premiumPct(price, ref);
  if (ref !== null && Number.isFinite(ref)) {
    f.add({ label: `${name}'s price on CoinGecko, from its tokens on chain (not the stock exchange price)`, value: ref, unit: "usd", display: formatUsd(ref), callIds: c.asset, asOf: info.referenceAt ?? undefined });
  }
  if (gap !== null) {
    const word = gap >= 0 ? "above" : "below";
    f.add({ label: `this token's price against ${name}'s price on CoinGecko`, value: Number(gap.toFixed(4)), unit: "pct", display: Math.abs(gap) < 0.05 ? "the same, within 0.1%" : `${pct(gap)} ${word}`, callIds: ids(c.market, c.asset), ours: true });
    if (Math.abs(gap) > RWA_GAP_PCT) reasons.push(gap > 0 ? "rwa_premium_over_2pct" : "rwa_discount_over_2pct");
  } else if (ref !== null && Number.isFinite(ref) && ref > 0) {
    // More than our comparable ratio apart: almost always a different unit or share ratio, never a premium.
    f.add({ label: `this token's price against ${name}'s price on CoinGecko`, value: "not comparable", unit: "text", display: "not comparable: too far apart to be the same unit (likely a different share ratio)", callIds: ids(c.market, c.asset), ours: true });
    reasons.push("rwa_unit_differs");
  }

  // The cheapest other issuer's token that is priced, comparable (same unit) with this one, and actually trades: at
  // least our volume bar in 24 hours when its volume is known (a plain RwaInfo without volumes is taken as given). Shown
  // only when it is lower-priced than this token, and as its price: the card keeps one gap figure, the one above.
  const trades = (o: RwaVersion) => o.volume24hUsd === undefined || (o.volume24hUsd !== null && o.volume24hUsd >= RWA_MIN_VERSION_VOLUME_USD);
  // Compared with this token's own price: a version in another unit (a different share ratio) is not "cheaper".
  const comparable = (info.otherIssuers as RwaVersion[]).filter((o) => premiumPct(o.priceUsd, price) !== null && trades(o)) as (RwaVersion & { priceUsd: number })[];
  if (info.otherIssuers.length) {
    f.add({ label: `tokens for ${name} from other companies that CoinGecko lists`, value: info.otherIssuers.length, unit: "count", display: String(info.otherIssuers.length), callIds: c.asset });
  }
  const cheapest = comparable.sort((a, b) => a.priceUsd - b.priceUsd)[0];
  if (cheapest && (cheapest.priceUsd / price - 1) * 100 <= -0.05) {
    const who = `${clean(cheapest.issuer, 40) || "another company"} on ${network(cheapest.network)}`;
    f.add({ label: `a lower-priced token for ${name} from another company, among those that traded at least ${formatUsdRule(RWA_MIN_VERSION_VOLUME_USD)} in 24 hours`, value: who, unit: "text", display: `${who} at ${formatUsd(cheapest.priceUsd)}`, callIds: ids(c.asset, c.others) });
  }

  // The market the asset itself trades on. Only US-listed stocks and ETFs are judged; others leave the fact out.
  let closedWithGap = false;
  if (info.listing === "us") {
    const state = usMarketState(new Date(snapshot.asOf));
    if (state) {
      const display = state.open ? `open (${state.nyTime} New York time)` : `closed (${state.detail}, ${state.nyTime} New York time)`;
      f.add({ label: "the US stock market right now", value: state.open ? "open" : "closed", unit: "text", display, callIds: [], ours: true });
      const hours = US_MARKET_EARLY_CLOSE_2026[state.nyDate] ? `${US_MARKET_HOURS_EARLY} today (${US_MARKET_EARLY_CLOSE_2026[state.nyDate]})` : US_MARKET_HOURS;
      f.add({ label: "our US market hours: weekdays except 2026 market holidays", value: hours, unit: "text", display: hours, callIds: [], ours: true });
      if (!state.open) {
        reasons.push("market_closed");
        if (gap !== null && Math.abs(gap) > RWA_CLOSED_GAP_PCT) {
          closedWithGap = true;
          reasons.push("market_closed_gap_over_1pct");
        }
      }
    }
  }

  // Liquidity: the top pool's stats when the look stage fetched them, otherwise the token's reserve across its pools.
  const m = snapshot.markets[mint];
  const pool = m?.topPool && Object.hasOwn(snapshot.pools, m.topPool) ? snapshot.pools[m.topPool] : undefined;
  if (pool && pool.reserveUsd !== null && Number.isFinite(pool.reserveUsd)) {
    f.add({ label: "money in this token's biggest trading pool", value: pool.reserveUsd, unit: "usd", display: formatUsd(pool.reserveUsd), callIds: ids(snapshot.callIds.pools[pool.pool], c.market) });
  } else if (m && m.reserveUsd !== null && Number.isFinite(m.reserveUsd)) {
    f.add({ label: "money across this token's trading pools", value: m.reserveUsd, unit: "usd", display: formatUsd(m.reserveUsd), callIds: c.market });
  }
  f.add({ label: "our minimum for this card: a holding worth at least this", value: RWA_MIN_POSITION_USD, unit: "usd", display: formatUsdRule(RWA_MIN_POSITION_USD), callIds: [], ours: true });

  const bigGap = gap !== null && Math.abs(gap) > RWA_GAP_PCT;
  return {
    id: `rwa:${mint}`,
    kind: "rwa",
    subject: { mint, symbol: symbolOf(snapshot, mint), name: clean(m?.name) || undefined },
    severity: bigGap || closedWithGap ? "medium" : "low",
    facts: f.facts,
    action: { type: "none" },
    reasonCodes: reasons,
  };
}
