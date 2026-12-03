// Why a holding moved, for the brief and the holdings list: the "why did it move" case file, run on the holding's own
// move over the last day, reduced to what the page and the brief need. Every finding is code's, from CoinGecko's data.
import { investigate } from "./investigate";
import type { CoinGecko } from "./cg";
import type { RwaDetail } from "./rwa";
import type { HoldingWhy, WalletSnapshot } from "./types";

import { WHY_VERSION } from "./whyFresh";
export { WHY_FRESH_MS, WHY_VERSION, whyIsFresh } from "./whyFresh";
/** The most holdings one run looks into on its own: the day's biggest movers, as many as the brief lists. */
export const WHYS_PER_RUN = 3;
/** The state keeps at most this many looks, the newest. */
export const WHYS_KEEP = 16;

/** Our rules for a tokenized stock: its other versions moving at least this much, the same way and at least half as far,
 * means the asset itself moved. This token moving at least ASSET_MIN_PCT and at least that far (and half its own move)
 * away from them means it moved on its own market. */
export const ASSET_MIN_PCT = 3;

const pctWords = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(Math.abs(n) >= 10 ? 0 : 1)}%`;

/** How the other tokenized versions of the same asset moved over 24 hours (their median), from CoinGecko's coin prices. */
export async function assetMove(rwa: RwaDetail, cg: CoinGecko): Promise<{ medianPct: number; versions: number; callId: string } | null> {
  const ids = [...new Set(rwa.otherIssuers.map((o) => o.coinId).filter((x): x is string => typeof x === "string" && /^[a-z0-9][a-z0-9._-]{0,80}$/.test(x)))].slice(0, 20);
  if (ids.length < 2) return null;
  const r = await cg.request<Record<string, { usd_24h_change?: number | null }>>(
    `how other tokenized versions of ${rwa.name || "this asset"} moved in 24 hours`,
    "/simple/price",
    "/simple/price",
    { ids: ids.join(","), vs_currencies: "usd", include_24hr_change: "true" },
    { cacheTtl: 300 },
  );
  const changes = ids.map((id) => r.data?.[id]?.usd_24h_change).filter((x): x is number => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (changes.length < 2) return null;
  const mid = Math.floor(changes.length / 2);
  const medianPct = changes.length % 2 ? changes[mid] : (changes[mid - 1] + changes[mid]) / 2;
  return { medianPct, versions: changes.length, callId: r.call.id };
}

export async function explainHolding(
  mint: string,
  snapshot: WalletSnapshot,
  move: { changePct: number | null; priceUsd: number | null },
  deps: { cg: CoinGecko; now?: () => Date },
  rwa?: RwaDetail,
  market?: { solChangePct: number | null; mood?: string | null },
): Promise<HoldingWhy> {
  const now = deps.now?.() ?? new Date();
  const c = await investigate(
    { mint, snapshot, trigger: { kind: "move", changePct: move.changePct ?? 0, windowMinutes: 1440, fromUsd: null, toUsd: move.priceUsd, at: now.toISOString() } },
    { cg: deps.cg, now: deps.now },
  );
  const main = c.facts.find((f) => f.label === "what we found (our rules)");
  const sentence = (t: string) => (t ? t[0].toUpperCase() + t.slice(1) : t);
  const also = c.facts.filter((f) => /^(also behind the move|context) \(our rules\)$/.test(f.label)).map((f) => sentence(String(f.display)));
  let verdict = main ? sentence(String(main.display)) : "No clear cause found in what CoinGecko shows.";
  const callIds = [...new Set(c.facts.flatMap((f) => f.callIds))];
  // A tokenized stock: did the asset itself move, or only this version of it?
  if (rwa && move.changePct !== null) {
    const a = await assetMove(rwa, deps.cg).catch(() => null);
    if (a) {
      const name = rwa.name || "the asset";
      const own = move.changePct;
      const same = Math.sign(a.medianPct) === Math.sign(own) && Math.abs(a.medianPct) >= ASSET_MIN_PCT && Math.abs(a.medianPct) >= Math.abs(own) / 2;
      callIds.push(a.callId);
      if (same) {
        // The asset's own price is the cause: drop "no clear cause" and "it moved alone" (its sector there is all
        // tokenized stocks, not the asset), keep any other cause found on chain.
        const keep = also.filter((t) => !/^it moved alone/i.test(t));
        also.length = 0;
        if (main && !/^no clear cause/i.test(String(main.display))) also.push(verdict);
        also.push(...keep);
        verdict = `${name} itself moved: its other tokenized versions moved ${pctWords(a.medianPct)} over the day too (the middle of ${a.versions}), so this is the price of ${name}, not this token's own market.`;
      } else if (Math.abs(own) >= ASSET_MIN_PCT && Math.abs(own - a.medianPct) >= Math.max(ASSET_MIN_PCT, Math.abs(own) / 2)) {
        const own_ = main && !/^no clear cause/i.test(String(main.display)) ? [verdict] : [];
        also.unshift(...own_);
        verdict = `Not ${name}'s price: its other tokenized versions moved only ${pctWords(a.medianPct)} over the day (the middle of ${a.versions}), so this ${pctWords(own)} is this token's own market.`;
      }
    }
  }
  // Nothing token-specific behind it: did it simply move with the market? SOL itself moves with the whole market; another
  // token counts as "with the market" when it moved the same way as SOL, between half and twice as far. Our rule.
  const sol = market?.solChangePct ?? null;
  const quiet = /^(no clear cause|nothing in its trades, holders or sector explains it)/i.test(verdict);
  if (quiet && move.changePct !== null && sol !== null && Math.abs(sol) >= ASSET_MIN_PCT) {
    // Keep any headline next to the market reading.
    if (/in the news:/i.test(verdict)) also.unshift(sentence(verdict.replace(/^nothing in its trades, holders or sector explains it, but /i, "")));
    const own = move.changePct;
    const mood = market?.mood ? ` Bumpwise Traders' desk reads the market as ${market.mood}.` : "";
    if (mint === "So11111111111111111111111111111111111111112") {
      verdict = `SOL ${own < 0 ? "fell" : "rose"} with the wider market (${pctWords(own)} over the day); nothing in its own trades stands out.${mood}`;
    } else if (Math.sign(own) === Math.sign(sol) && Math.abs(own) >= Math.abs(sol) / 2 && Math.abs(own) <= Math.abs(sol) * 2) {
      verdict = `It moved with the market: SOL itself moved ${pctWords(sol)} over the day, and nothing token-specific stands out.${mood}`;
    }
  }
  // A small day's move with nothing behind it is just that: say so rather than "no clear cause".
  if (move.changePct !== null && Math.abs(move.changePct) < ASSET_MIN_PCT && /^no clear cause/i.test(verdict)) {
    verdict = `A small move for one day (${pctWords(move.changePct)}): nothing in its trades, holders, news or sector stands out.`;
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
