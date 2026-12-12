// Why a holding moved, for the brief and the holdings list: the "why did it move" case file, run on the holding's own
// move over the last day, reduced to what the page and the brief need. Every finding is code's, from CoinGecko's data.
import { investigateWithEvidence } from "./investigate";
import { bareEvidence, judge } from "./verdict";
import type { CoinGecko } from "./cg";
import type { RwaDetail } from "./rwa";
import type { HoldingWhy, WalletSnapshot, WhyBasis } from "./types";

import { answerAt, ASSET_MIN_PCT, WHY_NEWS_MIN_PCT, WHY_QUIET, WHY_QUIET_UNREAD, WHY_QUIET_WITH_NEWS, WHY_VERSION, WHY_WARNING, whyLead } from "./whyFresh";
export { WHY_FRESH_MS, WHY_VERSION, whyHasCause, whyIsFresh } from "./whyFresh";
/** The most holdings one run looks into on its own: the day's biggest movers, as many as the brief lists. */
export const WHYS_PER_RUN = 3;
/** The state keeps at most this many looks, the newest. */
export const WHYS_KEEP = 16;

/** Our rule for a tokenized stock and a wrapped coin (judgeAgainst in whyFresh.ts, one definition). */
export { ASSET_MIN_PCT };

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
/** "Nothing in its trades ... but it is in the news: "…" (Source)" becomes "In the news: "…" (Source)", the context
 * line a headline is shown as; null when the text has no headline. */
export function newsOnly(text: string): string | null {
  const m = /^nothing in its trades, holders or sector explains it, but it is in the news: (.+)$/i.exec(text);
  return m ? `In the news: ${m[1]}` : null;
}
/** The case file's news lines: a headline is never a why's reason, and a bare count of news items says nothing. */
const NEWS_CODES = new Set(["in_the_news", "news_recent"]);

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
  const { candidate: c, evidence } = await investigateWithEvidence(
    { mint, snapshot, trigger: { kind: "move", changePct: move.changePct ?? 0, windowMinutes: 1440, fromUsd: null, toUsd: move.priceUsd, at: now.toISOString() } },
    { cg: deps.cg, now: deps.now },
  );
  // The case file's verdicts, in judge's order (the case file and its cards keep it). The why leads with the first
  // cause when there is one (whyLead, the rule answerAt uses too); the other causes and the context go under it, in
  // judge's order. News is never a reason: a headline is shown only as context, "In the news: …", and only under a
  // day's move of WHY_NEWS_MIN_PCT or more (Dec 12).
  const sentence = (t: string) => (t ? t[0].toUpperCase() + t.slice(1) : t);
  const { lead, rest } = whyLead(judge(evidence).verdicts);
  const own = move.changePct;
  const leadCause = lead.cause ? sentence(lead.text) : null;
  const causes = rest.filter((x) => x.cause).map((x) => sentence(x.text));
  const context = rest.filter((x) => !x.cause && !NEWS_CODES.has(x.code)).map((x) => sentence(x.text));
  // News counted as not read (a wrapped token whose coin was never identified: the headline may be another coin's) shows
  // no headline either.
  const unreadParts = new Set(evidence.unread ?? []);
  const headline = own !== null && Math.abs(own) >= WHY_NEWS_MIN_PCT && evidence.newsTop && !unreadParts.has("news") ? `In the news: "${evidence.newsTop.title}" (${evidence.newsTop.source})` : null;
  // Nothing found: one line, and only the headline under it. "Nothing stood out" only when its trades, holders, news
  // and sector were all read; otherwise a line that claims nothing about them. The checks stay in `checked`.
  const quietLine = () => (["trades", "holders", "news", "sector"].some((p) => unreadParts.has(p as never)) ? WHY_QUIET_UNREAD : headline ? WHY_QUIET_WITH_NEWS : WHY_QUIET);
  let verdict = leadCause ?? quietLine();
  let also = leadCause ? [...causes, ...(headline ? [headline] : []), ...context] : headline ? [headline] : [];
  const callIds = [...new Set(c.facts.flatMap((f) => f.callIds))];
  // The asset or coin itself is the answer: nothing else may explain the same move another way ("it barely traded",
  // one wallet, big sells or buys, its sector, "it moved alone"). Warnings a holder should still see are not other
  // explanations of the price, so they stay under the answer, first: liquidity pulled, holders leaving (as the main
  // finding or a further one). Then the longer view (the past month, or week), then the headline and plain context.
  const priceOfSomethingElse = (v: string, view: string | null = null) => {
    const warnings = [...(leadCause && WHY_WARNING.test(leadCause) ? [leadCause] : []), ...causes.filter((t) => WHY_WARNING.test(t))];
    also = [...warnings, ...(view ? [view] : []), ...(headline ? [headline] : []), ...context.filter((t) => !/^it moved alone/i.test(t))];
    verdict = v;
  };
  // Not the asset's or coin's price: the chain's own findings explain this token's own market, so they follow.
  const ownMarket = (v: string) => {
    also = [...(leadCause ? [leadCause] : []), ...causes, ...(headline ? [headline] : []), ...context];
    verdict = v;
  };
  // The bigger price to compare with, when there is one: a tokenized stock's other versions, or the coin a wrapped
  // token stands for (each one CoinGecko call). Then one rule (answerAt, whyFresh.ts) gives the answer; the same rule
  // decides later whether the saved sentence still holds beside the move then (whyHoldsNow).
  let other: WhyBasis["other"];
  const stock = rwa && own !== null ? await assetMove(rwa, deps.cg).catch(() => null) : null;
  if (stock) {
    callIds.push(stock.callId);
    other = { kind: "stock", pct: stock.medianPct };
  }
  const tracks = c.caseFile?.subject.tracks;
  const coinM = !rwa && tracks && mint !== SOL_MINT && own !== null ? await coinMove(tracks.coinId, tracks.name, deps.cg).catch(() => null) : null;
  if (coinM) {
    callIds.push(coinM.callId);
    other = { kind: "coin", pct: coinM.pct };
  }
  const sol = market?.solChangePct ?? null;
  let basis: WhyBasis | undefined;
  if (own !== null) {
    // What was not read, saved with the numbers: the case file's own unanswered calls, and a comparison that was due (a
    // tokenized stock, or a wrapped coin) but could not be read. answerAt gives no "nothing stood out" sentence on it.
    const due = !!rwa || (!!tracks && mint !== SOL_MINT);
    const unread = [...(evidence.unread ?? []), ...(due && !other ? (["comparison"] as const) : [])];
    const b = { evidence: bareEvidence({ ...evidence, ...(unread.length ? { unread } : {}) }), ...(other ? { other } : {}), sol, isSol: mint === SOL_MINT };
    const answer = answerAt(own, b);
    basis = { ...b, answer };
    const fellOrRose = (x: number) => (x < 0 ? "fell" : "rose");
    if (stock && (answer === "same" || answer === "apart" || answer === "beyond" || answer === "unmoved")) {
      const name = rwa!.name || "the asset";
      if (answer === "same") {
        priceOfSomethingElse(
          `${name} itself moved: its other tokenized versions moved ${pctWords(stock.medianPct)} over the day too (the middle of ${stock.versions}), so this is the price of ${name}, not this token's own market.`,
          longerView("Its tokenized versions", "are", stock.medianPct, stock.weekPct, stock.monthPct),
        );
      } else if (answer === "apart") {
        // No figure of the token's own here: the row and the summary print its 24-hour change now.
        ownMarket(`Not ${name}'s price: ${otherMoveWords("its other tokenized versions", stock.medianPct, own, stock.versions)}, so this move is this token's own market.`);
      } else if (answer === "beyond") {
        ownMarket(`Not simply ${name}'s price: its other tokenized versions moved ${pctWords(stock.medianPct)} over the day (the middle of ${stock.versions}), further than this token.`);
      } else {
        // "unmoved": the versions moved at least 3% one way; this token stayed flat or moved the other way.
        ownMarket(`Not ${name}'s price today: its other tokenized versions ${fellOrRose(stock.medianPct)} ${sizeWords(stock.medianPct)} over the day (the middle of ${stock.versions}) while this token did not.`);
      }
    } else if (coinM && tracks && (answer === "same" || answer === "apart" || answer === "beyond" || answer === "unmoved")) {
      const name = tracks.name;
      // "ZEC here is Zcash on Solana". What the coin is (a privacy coin...) would need its own CoinGecko call per coin
      // (/coins/{id}): left out, by the standard the owner agreed on Dec 8.
      const here = `${c.subject.symbol ? `${c.subject.symbol} here` : "This token"} is ${name}${tracks.coinId === "solana" ? "" : " on Solana"}`;
      const coin = `${name} itself`;
      if (answer === "same") {
        priceOfSomethingElse(`${here}, so it follows ${name}'s price: ${coin} ${fellOrRose(coinM.pct)} ${sizeWords(coinM.pct)} over the day.`, longerView(name, "is", coinM.pct, coinM.weekPct, coinM.monthPct));
      } else if (answer === "apart") {
        ownMarket(`Not ${name}'s price: ${here.replace(/^This/, "this")}, but ${otherMoveWords(coin, coinM.pct, own)}, so this move is this token's own market.`);
      } else if (answer === "beyond") {
        ownMarket(`${here}, but ${coin} ${fellOrRose(coinM.pct)} ${sizeWords(coinM.pct)} over the day, further than this token, so this token did not simply follow ${name}'s price.`);
      } else {
        // "unmoved": the coin moved at least 3% one way; this token stayed flat or moved the other way.
        ownMarket(`${here}, but ${coin} ${fellOrRose(coinM.pct)} ${sizeWords(coinM.pct)} over the day while this token did not, so this token did not follow ${name}'s price.`);
      }
    } else if (answer === "sol_market" || answer === "market") {
      // Nothing token-specific behind it: SOL moves with the whole market; another token moved with SOL. Its own part
      // only: the desk's read of the market shows once on the page, always current, never saved here.
      verdict =
        answer === "sol_market"
          ? "It moved with the wider market; nothing in its own trades stands out."
          : `It moved with the market: SOL itself moved ${pctWords(sol!)} over the day, and nothing token-specific stands out.`;
      // Only a headline under the market reading (a move this size is WHY_NEWS_MIN_PCT or more for SOL; maybe not for
      // a token that moved with it).
      also = headline ? [headline] : [];
    }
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
    ...(basis ? { basis } : {}),
  };
}

/** Keeps the newest looks, at most WHYS_KEEP. */
export function keepWhys(all: Record<string, HoldingWhy>, add: HoldingWhy[]): Record<string, HoldingWhy> {
  const merged = { ...all };
  for (const w of add) merged[w.mint] = w;
  return Object.fromEntries(Object.values(merged).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, WHYS_KEEP).map((w) => [w.mint, w]));
}
