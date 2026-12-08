// Context from Bumpwise Traders' public desk (bumpwise.dev): its read of the market today, and what its traders noted
// about a token when they traded it. Public data only, read from the site's published file and cached; every piece is
// treated as third-party text (cleaned, capped) and credited to Bumpwise Traders wherever it appears.
import { fetchJson, type CallLog, type CallRecord, type JsonCache } from "./calls";
import { cleanQuote, cleanText } from "./sanitize";

export const DESK_URL = "https://bumpwise.dev/data/site.json";
export const DESK_PAGE = "https://bumpwise.dev";
/** The market read is used only while it is this fresh. */
export const MARKET_FRESH_MS = 3 * 3600_000;
/** A trader's note on a token is used only this long after the trade. */
export const NOTE_FRESH_DAYS = 14;

export type DeskMarket = { at: string; label: string; fearGreed: number | null; fearGreedLabel: string; why: string };
export type DeskNote = { mint: string; symbol: string; trader: string; at: string; outcome: string; pnlPct: number | null; note: string };
export type Desk = { market: DeskMarket | null; notes: Record<string, DeskNote>; call: CallRecord };

// Names and labels lose every "$" (a ticker like "$SOL" reads "SOL"); the desk's own prose, quoted as written, keeps a
// dollar sign before a figure ("$285k"), like a news headline does (cleanQuote).
const str = (v: unknown, max: number) => cleanText(typeof v === "string" ? v : "", max);
const prose = (v: unknown, max: number) => cleanQuote(typeof v === "string" ? v : "", max);
const num = (v: unknown) => {
  const n = typeof v === "number" ? v : Number(v);
  return v === null || v === undefined || v === "" || !Number.isFinite(n) ? null : n;
};
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** The site's published file, reduced to the market read and the latest note per token. Pure, for tests. */
export function parseDesk(body: unknown, now = Date.now()): Omit<Desk, "call"> {
  const d = (body ?? {}) as { market?: Record<string, unknown>; trades?: Record<string, unknown>[] };
  let market: DeskMarket | null = null;
  const m = d.market;
  if (m && typeof m === "object") {
    const at = String(m.at ?? "");
    if (Number.isFinite(Date.parse(at)) && now - Date.parse(at) <= MARKET_FRESH_MS) {
      market = { at, label: str(m.label, 20), fearGreed: num(m.fear_greed), fearGreedLabel: str(m.fear_greed_label, 30), why: prose(m.why, 200) };
    }
  }
  const notes: Record<string, DeskNote> = {};
  for (const t of Array.isArray(d.trades) ? d.trades : []) {
    const mint = typeof t.mint === "string" && BASE58.test(t.mint) ? t.mint : null;
    const at = String(t.closed_at ?? t.opened_at ?? "");
    if (!mint || !Number.isFinite(Date.parse(at)) || now - Date.parse(at) > NOTE_FRESH_DAYS * 86400_000) continue;
    if (notes[mint] && Date.parse(notes[mint].at) >= Date.parse(at)) continue; // the latest trade on each token
    const lesson = (t.lesson ?? {}) as { failed?: unknown; held?: unknown };
    const pnl = num(t.pnl_pct);
    // What went wrong when it lost, what held when it won; the thesis while the trade is still open.
    const text = t.open ? t.thesis : pnl !== null && pnl < 0 ? (lesson.failed ?? lesson.held) : (lesson.held ?? lesson.failed);
    const note = prose(text, 220);
    if (!note) continue;
    notes[mint] = { mint, symbol: str(t.symbol, 16), trader: str(t.name ?? t.aka, 20) || "a trader", at, outcome: str(t.open ? "still open" : t.status, 40), pnlPct: pnl, note };
  }
  return { market, notes };
}

/** Reads the desk's public file (cached for 10 minutes, shared by every wallet). Throws CallError like any reader. */
export async function readDesk(log: CallLog, cache: JsonCache, fetchImpl: typeof fetch = fetch): Promise<Desk> {
  const r = await fetchJson<unknown>(
    log,
    cache,
    { source: "bumpwise", label: "Bumpwise Traders' public desk: market read and trade notes", path: "bumpwise.dev/data/site.json", url: DESK_URL, init: { headers: { accept: "application/json" } }, timeoutMs: 8_000, retries: 1, credits: 0, cacheKey: "bumpwise:site", cacheTtl: 600 },
    fetchImpl,
  );
  return { ...parseDesk(r.data), call: r.call };
}
