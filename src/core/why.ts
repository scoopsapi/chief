// Why a holding moved, for the brief and the holdings list: the "why did it move" case file, run on the holding's own
// move over the last day, reduced to what the page and the brief need. Every finding is code's, from CoinGecko's data.
import { investigate } from "./investigate";
import type { CoinGecko } from "./cg";
import type { RwaDetail } from "./rwa";
import type { HoldingWhy, WalletSnapshot } from "./types";

import { WHY_VERSION, WHY_WARNING } from "./whyFresh";
export { WHY_FRESH_MS, WHY_VERSION, whyIsFresh } from "./whyFresh";
/** The most holdings one run looks into on its own: the day's biggest movers, as many as the brief lists. */
export const WHYS_PER_RUN = 3;
/** The state keeps at most this many looks, the newest. */
export const WHYS_KEEP = 16;

/** Our rules for a tokenized stock: its other versions moving at least this much, the same way and at least half as far,
 * means the asset itself moved. This token moving at least ASSET_MIN_PCT and at least that far (and half its own move)
 * away from them means it moved on its own market. */
export const ASSET_MIN_PCT = 3;

/** A percent as printed: one decimal under 10, none from 10. */
const shown = (n: number) => {
  const a = Math.abs(n);
  const r = Number(a.toFixed(a >= 10 ? 0 : 1));
  return { size: r, text: r.toFixed(r >= 10 ? 0 : 1), sign: r === 0 ? 0 : Math.sign(n) };
};
/** "+8.4%", "−12%"; a figure that prints as zero has no sign: "0.0%". */
const pctWords = (n: number) => {
  const s = shown(n);
  return `${s.sign > 0 ? "+" : s.sign < 0 ? "−" : ""}${s.text}%`;
};
const sizeWords = (n: number) => `${shown(n).text}%`;
const SOL_MINT = "So11111111111111111111111111111111111111112";
const SLUG = /^[a-z0-9][a-z0-9._-]{0,80}$/;
/** The case file's "nothing explains it" verdicts, with or without a headline. */
const QUIET = /^(no clear cause|nothing in its trades, holders or sector explains it)/i;
/** "Nothing in its trades ... but it is in the news: "…" (Source)" becomes "It is in the news: "…" (Source)", for a list
 * under another answer; null when the text has no headline. */
export function newsOnly(text: string): string | null {
  const m = /^nothing in its trades, holders or sector explains it, but it is in the news: (.+)$/i.exec(text);
  return m ? `It is in the news: ${m[1]}` : null;
}

/** One price call's limits, the investigation's own: a 15-second timeout and one retry on a 429, a 5xx or a network
 * error. A call that fails twice costs 2 credits (every attempt that reaches CoinGecko counts) and at most about 31
 * seconds; a cached answer costs nothing. */
const PRICE_CALL = { cacheTtl: 300, timeoutMs: 15_000, retries: 1 } as const;
/** A move this close to zero has no direction (whyFresh's flat band). */
const FLAT_PCT = 1;
/** "moved only +0.4%" for a smaller move the same way or a flat one; "went the other way (+20%)" for an opposite one;
 * "barely moved" for one that prints as zero. Called only for an "own market" answer, where a move the same way is
 * under half the token's, so "only" is true. Flat or not is decided on the figure as printed. */
const otherMoveWords = (who: string, pct: number, own: number, versions?: number) => {
  const s = shown(pct);
  const mid = (open: string, close: string) => (versions ? `${open}the middle of ${versions}${close}` : "");
  if (s.size === 0) return `${who} barely moved over the day${mid(" (", ")")}`;
  return s.size >= FLAT_PCT && s.sign !== Math.sign(own)
    ? `${who} went the other way (${pctWords(pct)} over the day${mid(", ", "")})`
    : `${who} moved only ${pctWords(pct)} over the day${mid(" (", ")")}`;
};

/** CoinGecko's /coins/markets rows, the fields we read. One call carries the day's, week's and month's changes. */
type MarketRow = { id?: string; price_change_percentage_24h_in_currency?: number | null; price_change_percentage_24h?: number | null; price_change_percentage_7d_in_currency?: number | null; price_change_percentage_30d_in_currency?: number | null };
const finite = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const marketsCall = (label: string, ids: string[], cg: CoinGecko) =>
  cg.request<MarketRow[]>(label, "/coins/markets", "/coins/markets", { vs_currency: "usd", ids: ids.join(","), price_change_percentage: "24h,7d,30d", per_page: 50 }, PRICE_CALL);

/** How the coin a wrapped or bridged token stands for moved over 24 hours, 7 days and 30 days: one CoinGecko call (1
 * credit, /coins/markets, which replaced /simple/price at the same cost), cached for 5 minutes and shared by every
 * wallet that holds a copy of it. The week and month are null when CoinGecko has none (a young listing). */
export async function coinMove(coinId: string, name: string, cg: CoinGecko): Promise<{ pct: number; weekPct: number | null; monthPct: number | null; callId: string } | null> {
  if (!SLUG.test(coinId)) return null;
  const r = await marketsCall(`how ${name} itself moved over a day, a week and a month`, [coinId], cg);
  const row = (Array.isArray(r.data) ? r.data : []).find((x) => x?.id === coinId);
  const pct = finite(row?.price_change_percentage_24h_in_currency) ?? finite(row?.price_change_percentage_24h);
  if (pct === null) return null;
  return { pct, weekPct: finite(row?.price_change_percentage_7d_in_currency), monthPct: finite(row?.price_change_percentage_30d_in_currency), callId: r.call.id };
}

/**
 * The longer view under an answer that is the coin's (or the asset's) own price, in one short line: the past 30 days,
 * and the past week only when it went another way than the month (outside FLAT_PCT: it says when today's move began)
 * or there is no month (a young listing). "Still" only when the longer move goes against today's: "still up" after a
 * fall today, never when it is not up. A month or week inside FLAT_PCT is "about where it was". Nothing when neither
 * figure exists. For a tokenized stock the figures are the middle of its versions, as the answer above it says.
 */
export function longerView(who: string, verb: "is" | "are", today: number, week: number | null, month: number | null): string | null {
  // Flat or moved is decided on the figure as printed, so one printed figure is never both.
  const dir = (x: number) => (shown(x).size >= FLAT_PCT ? shown(x).sign : 0);
  const span = (x: number, words: string, ago: string) =>
    dir(x) === 0
      ? `about where ${verb === "is" ? "it was" : "they were"} ${ago}${shown(x).size === 0 ? "" : ` (${pctWords(x)})`}`
      : `${dir(x) !== dir(today) ? "still " : ""}${dir(x) > 0 ? "up" : "down"} ${sizeWords(x)} over the past ${words}`;
  if (month !== null) {
    const weekToo = week !== null && dir(week) !== 0 && dir(week) !== dir(month) ? `, though ${dir(week) > 0 ? "up" : "down"} ${sizeWords(week)} over the past week` : "";
    return `${who} ${verb} ${span(month, "30 days", "30 days ago")}${weekToo}.`;
  }
  if (week !== null) return `${who} ${verb} ${span(week, "week", "a week ago")}.`;
  return null;
}

/** How the other tokenized versions of the same asset moved over 24 hours, 7 days and 30 days (each the median of the
 * versions with a figure, at least two, else null), from one /coins/markets call. */
export async function assetMove(
  rwa: RwaDetail,
  cg: CoinGecko,
): Promise<{ medianPct: number; versions: number; weekPct: number | null; monthPct: number | null; callId: string } | null> {
  const ids = [...new Set(rwa.otherIssuers.map((o) => o.coinId).filter((x): x is string => typeof x === "string" && /^[a-z0-9][a-z0-9._-]{0,80}$/.test(x)))].slice(0, 20);
  if (ids.length < 2) return null;
  const r = await marketsCall(`how other tokenized versions of ${rwa.name || "this asset"} moved over a day, a week and a month`, ids, cg);
  const rows = (Array.isArray(r.data) ? r.data : []).filter((x) => typeof x?.id === "string" && ids.includes(x.id));
  const pick = (f: (x: MarketRow) => number | null) => rows.map(f).filter((x): x is number => x !== null);
  const day = pick((x) => finite(x.price_change_percentage_24h_in_currency) ?? finite(x.price_change_percentage_24h));
  if (day.length < 2) return null;
  const week = pick((x) => finite(x.price_change_percentage_7d_in_currency));
  const month = pick((x) => finite(x.price_change_percentage_30d_in_currency));
  return {
    medianPct: median(day),
    versions: day.length,
    weekPct: week.length >= 2 ? median(week) : null,
    monthPct: month.length >= 2 ? median(month) : null,
    callId: r.call.id,
  };
}

export async function explainHolding(
  mint: string,
  snapshot: WalletSnapshot,
  move: { changePct: number | null; priceUsd: number | null },
  deps: { cg: CoinGecko; now?: () => Date },
  rwa?: RwaDetail,
  market?: { solChangePct: number | null },
): Promise<HoldingWhy> {
  const now = deps.now?.() ?? new Date();
  const c = await investigate(
    { mint, snapshot, trigger: { kind: "move", changePct: move.changePct ?? 0, windowMinutes: 1440, fromUsd: null, toUsd: move.priceUsd, at: now.toISOString() } },
    { cg: deps.cg, now: deps.now },
  );
  const main = c.facts.find((f) => f.label === "what we found (our rules)");
  const sentence = (t: string) => (t ? t[0].toUpperCase() + t.slice(1) : t);
  const causes = c.facts.filter((f) => f.label === "also behind the move (our rules)").map((f) => sentence(String(f.display)));
  const context = c.facts.filter((f) => f.label === "context (our rules)").map((f) => sentence(String(f.display)));
  let also = [...causes, ...context];
  let verdict = main ? sentence(String(main.display)) : "No clear cause found in what CoinGecko shows.";
  const callIds = [...new Set(c.facts.flatMap((f) => f.callIds))];
  const mainQuiet = QUIET.test(verdict);
  const news = newsOnly(verdict);
  // The asset or coin itself is the answer: nothing else may explain the same move another way ("it barely traded",
  // one wallet, big sells or buys, its sector, "it moved alone"). Warnings a holder should still see are not other
  // explanations of the price, so they stay under the answer, first: liquidity pulled, holders leaving (as the main
  // finding or a further one). Then the headline and plain context.
  // Under the answer: warnings first, then the longer view (the past month, or week), then the headline and context.
  const priceOfSomethingElse = (v: string, view: string | null = null) => {
    const warnings = [...(!mainQuiet && WHY_WARNING.test(verdict) ? [verdict] : []), ...causes.filter((t) => WHY_WARNING.test(t))];
    also = [...warnings, ...(view ? [view] : []), ...(news ? [news] : []), ...context.filter((t) => !/^it moved alone/i.test(t))];
    verdict = v;
  };
  // Not the asset's or coin's price: the chain's own findings explain this token's own market, so they follow.
  const ownMarket = (v: string) => {
    also = [...(mainQuiet ? [] : [verdict]), ...(news ? [news] : []), ...also];
    verdict = v;
  };
  // A tokenized stock: did the asset itself move, or only this version of it?
  if (rwa && move.changePct !== null) {
    const a = await assetMove(rwa, deps.cg).catch(() => null);
    if (a) {
      const name = rwa.name || "the asset";
      const own = move.changePct;
      const same = Math.sign(a.medianPct) === Math.sign(own) && Math.abs(a.medianPct) >= ASSET_MIN_PCT && Math.abs(a.medianPct) >= Math.abs(own) / 2;
      callIds.push(a.callId);
      if (same) {
        priceOfSomethingElse(
          `${name} itself moved: its other tokenized versions moved ${pctWords(a.medianPct)} over the day too (the middle of ${a.versions}), so this is the price of ${name}, not this token's own market.`,
          longerView("Its tokenized versions", "are", a.medianPct, a.weekPct, a.monthPct),
        );
      } else if (Math.abs(own) >= ASSET_MIN_PCT && Math.abs(own - a.medianPct) >= Math.max(ASSET_MIN_PCT, Math.abs(own) / 2)) {
        // No figure of the token's own here: the row and the summary print its 24-hour change now.
        ownMarket(`Not ${name}'s price: ${otherMoveWords("its other tokenized versions", a.medianPct, own, a.versions)}, so this move is this token's own market.`);
      }
    }
  }
  // A wrapped or bridged copy of a coin (Zcash on Solana): the same question, against the coin itself. Our rule, the
  // tokenized stock's: the coin moving the same way, at least ASSET_MIN_PCT and at least half as far, is the answer.
  const tracks = c.caseFile?.subject.tracks;
  if (!rwa && tracks && mint !== SOL_MINT && move.changePct !== null) {
    const k = await coinMove(tracks.coinId, tracks.name, deps.cg).catch(() => null);
    if (k) {
      const own = move.changePct;
      const name = tracks.name;
      callIds.push(k.callId);
      const same = Math.sign(k.pct) === Math.sign(own) && Math.abs(k.pct) >= ASSET_MIN_PCT && Math.abs(k.pct) >= Math.abs(own) / 2;
      const apart = !same && Math.abs(own) >= ASSET_MIN_PCT && Math.abs(own - k.pct) >= Math.max(ASSET_MIN_PCT, Math.abs(own) / 2);
      // "ZEC here is Zcash on Solana". What the coin is (a privacy coin...) would need its own CoinGecko call per coin
      // (/coins/{id}): left out, by the standard the owner agreed on Dec 8.
      const here = `${c.subject.symbol ? `${c.subject.symbol} here` : "This token"} is ${name}${tracks.coinId === "solana" ? "" : " on Solana"}`;
      const coin = `${name} itself`;
      if (same) {
        priceOfSomethingElse(`${here}, so it follows ${name}'s price: ${coin} ${k.pct < 0 ? "fell" : "rose"} ${sizeWords(k.pct)} over the day.`, longerView(name, "is", k.pct, k.weekPct, k.monthPct));
      } else if (apart) {
        ownMarket(`Not ${name}'s price: ${here.replace(/^This/, "this")}, but ${otherMoveWords(coin, k.pct, own)}, so this move is this token's own market.`);
      }
    }
  }
  // Nothing token-specific behind it: did it simply move with the market? SOL itself moves with the whole market; another
  // token counts as "with the market" when it moved the same way as SOL, between half and twice as far. Our rule.
  const sol = market?.solChangePct ?? null;
  // A token that barely traded but simply moved with SOL gets the market answer too: its few trades only followed it.
  // Only when nothing token-specific was found beside it (its sector moving the same way is not token-specific).
  const thin = /^it barely traded/i.test(verdict) && causes.every((t) => /^it moved with its sector/i.test(t));
  const quiet = QUIET.test(verdict) || thin;
  if (quiet && move.changePct !== null && sol !== null && Math.abs(sol) >= ASSET_MIN_PCT) {
    const own = move.changePct;
    const before = verdict;
    if (mint === SOL_MINT) {
      // Its own part only: the desk's read of the market shows once on the page, always current, never saved here.
      verdict = "It moved with the wider market; nothing in its own trades stands out.";
    } else if (Math.sign(own) === Math.sign(sol) && Math.abs(own) >= Math.abs(sol) / 2 && Math.abs(own) <= Math.abs(sol) * 2) {
      verdict = `It moved with the market: SOL itself moved ${pctWords(sol)} over the day, and nothing token-specific stands out.`;
    }
    // Keep any headline next to the market reading.
    const headline = verdict !== before ? newsOnly(before) : null;
    if (headline) also.unshift(headline);
  }
  // A small day's move with nothing behind it is just that: say so rather than "no clear cause".
  if (move.changePct !== null && Math.abs(move.changePct) < ASSET_MIN_PCT && /^no clear cause/i.test(verdict)) {
    verdict = "A small move for one day: nothing in its trades, holders, news or sector stands out.";
  }
  return {
    v: WHY_VERSION,
    mint,
    ...(c.subject.symbol ? { symbol: c.subject.symbol } : {}),
    at: now.toISOString(),
    windowMinutes: 1440,
    changePct: move.changePct,
    verdict,
    also: also.slice(0, 3),
    checked: (c.caseFile?.sections ?? []).filter((s) => s.id !== "price").map((s) => ({ title: s.title, finding: s.finding, status: s.status })),
    callIds: [...new Set(callIds)],
  };
}

/** Keeps the newest looks, at most WHYS_KEEP. */
export function keepWhys(all: Record<string, HoldingWhy>, add: HoldingWhy[]): Record<string, HoldingWhy> {
  const merged = { ...all };
  for (const w of add) merged[w.mint] = w;
  return Object.fromEntries(Object.values(merged).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, WHYS_KEEP).map((w) => [w.mint, w]));
}
