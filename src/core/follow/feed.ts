// Breakout's trades from Bumpwise Traders' public site.json, turned into FollowEvents. The site shows each trade as a
// card that changes over time (the open, part sales, check-ins, plan changes, the close); this compares each card with
// what was seen before and makes one event per change. Pure: the caller fetches the file and keeps the memory.
//
// Event ids are stable (`site:<tradeSeq>:<kind>:<n>`, n counting part sales, plan changes and added entries), so a
// change seen twice is one event. The first read only records what is there: trades that were already open or closed
// before the desk started are never acted on.
import { FOLLOW_TRADER, FOLLOW_TRADER_PROFILE, type FollowEvent, type FollowEventKind, type FollowPlan } from "./contract";

export const SITE_URL = "https://bumpwise.dev/data/site.json";
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** One Breakout trade card, reduced to what the desk reads. */
export type SiteTrade = {
  seq: number;
  mint: string;
  symbol: string | null;
  open: boolean;
  openedAt: string;
  closedAt: string | null;
  entryPrice: number | null;
  exitPrice: number | null;
  inUsd: number | null;
  pnlUsd: number | null;
  pnlPct: number | null;
  exitReason: string | null;
  plan: FollowPlan;
  /** Part sales so far: when, at what price, and the share of what was held. */
  partials: { at: string; price: number | null; sharePct: number | null }[];
  /** Check-ins that sold early (the first sign of an exit while the card still shows open). */
  soldEarlyAt: string | null;
};

/** What the desk remembers of each trade between reads. */
export type SeenTrade = { opened: boolean; inUsd: number | null; entries: number; partials: number; planSig: string; planChanges: number; exitStarted: boolean; closed: boolean };
export type SiteMemory = { started: boolean; trades: Record<string, SeenTrade>; updatedAt: string | null };
export const emptySiteMemory = (): SiteMemory => ({ started: false, trades: {}, updatedAt: null });

const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const iso = (v: unknown): string | null => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : null);
const lastPrice = (list: unknown): number | null => {
  if (!Array.isArray(list) || !list.length) return null;
  return num((list[list.length - 1] as { price?: unknown })?.price);
};
const cleanSymbol = (v: unknown) => (typeof v === "string" ? v.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 16) || null : null);

/** Breakout's trades in a site.json body (profile "momentum"), newest first; anything malformed is left out. */
export function parseSiteTrades(body: unknown): { trades: SiteTrade[]; updatedAt: string | null } {
  const d = (body ?? {}) as { trades?: unknown; updated_at?: unknown };
  const out: SiteTrade[] = [];
  for (const raw of Array.isArray(d.trades) ? d.trades : []) {
    const t = raw as Record<string, unknown>;
    if (t?.profile !== FOLLOW_TRADER_PROFILE) continue;
    const seq = num(t.seq);
    const mint = typeof t.mint === "string" && BASE58.test(t.mint) ? t.mint : null;
    const openedAt = iso(t.opened_at);
    if (seq === null || !Number.isInteger(seq) || seq <= 0 || !mint || !openedAt) continue;
    const trailChanges = Array.isArray(t.trail_changes) ? t.trail_changes : [];
    const trail = trailChanges.length ? num((trailChanges[trailChanges.length - 1] as { bps?: unknown })?.bps) : num(t.trail_bps);
    const checkins = Array.isArray(t.checkins) ? (t.checkins as Record<string, unknown>[]) : [];
    const early = checkins.find((c) => c?.action === "Sold early");
    out.push({
      seq,
      mint,
      symbol: cleanSymbol(t.symbol),
      open: t.open === true && !iso(t.closed_at),
      openedAt,
      closedAt: iso(t.closed_at),
      entryPrice: num(t.entry_price),
      exitPrice: num(t.exit_price),
      inUsd: num(t.in_usd),
      pnlUsd: num(t.pnl_usd),
      pnlPct: num(t.pnl_pct),
      exitReason: typeof t.exit_reason === "string" ? t.exit_reason.slice(0, 40) : null,
      plan: { stopUsd: lastPrice(t.stops), targetUsd: lastPrice(t.targets) ?? num(t.target), exitBy: iso(t.exit_by), trailBps: trail },
      partials: (Array.isArray(t.partials) ? t.partials : []).map((p) => {
        const x = p as Record<string, unknown>;
        return { at: iso(x.at) ?? openedAt, price: num(x.price), sharePct: num(x.share_pct) };
      }),
      soldEarlyAt: early ? (iso(early.at) ?? null) : null,
    });
  }
  out.sort((a, b) => b.seq - a.seq);
  return { trades: out, updatedAt: iso(d.updated_at) };
}

const planSig = (p: FollowPlan) => JSON.stringify([p.stopUsd, p.targetUsd, p.exitBy, p.trailBps]);
/** An added entry shows as Breakout's paid amount growing by more than this share. */
const ENTRY_GROWTH = 0.005;

function event(t: SiteTrade, kind: FollowEventKind, n: number, at: string, extra: Partial<FollowEvent> = {}): FollowEvent {
  return {
    v: 1,
    id: `site:${t.seq}:${kind}:${n}`,
    source: "site",
    ledgerSeq: null,
    trader: FOLLOW_TRADER,
    tradeSeq: t.seq,
    kind,
    at,
    mint: t.mint,
    symbol: t.symbol,
    priceUsd: null,
    traderPaidUsd: null,
    sharePct: null,
    plan: t.plan,
    exitReason: null,
    ...extra,
  };
}

/**
 * Compares the cards with what was seen, and returns the events for every change plus the new memory. Trades that left
 * the file are forgotten after a day. The first call (an empty memory) records the cards and returns no events.
 */
export function diffSite(memory: SiteMemory, trades: SiteTrade[], nowIso: string, updatedAt: string | null = null): { events: FollowEvent[]; memory: SiteMemory } {
  const next: SiteMemory = { started: true, trades: { ...memory.trades }, updatedAt: updatedAt ?? memory.updatedAt };
  const events: FollowEvent[] = [];
  for (const t of [...trades].sort((a, b) => a.seq - b.seq)) {
    const key = String(t.seq);
    const before = memory.trades[key];
    const closed = !t.open;
    const exitSign = closed || t.exitReason !== null || t.soldEarlyAt !== null;
    const baseline: SeenTrade = { opened: true, inUsd: t.inUsd, entries: 0, partials: t.partials.length, planSig: planSig(t.plan), planChanges: 0, exitStarted: exitSign, closed };
    if (!memory.started) {
      next.trades[key] = baseline;
      continue;
    }
    const seen: SeenTrade = before ? { ...before } : { opened: false, inUsd: null, entries: 0, partials: 0, planSig: planSig(t.plan), planChanges: 0, exitStarted: false, closed: false };
    if (!seen.opened) {
      seen.opened = true;
      seen.inUsd = t.inUsd;
      events.push(event(t, "opened", 1, t.openedAt, { priceUsd: t.entryPrice, traderPaidUsd: t.inUsd }));
    } else if (t.inUsd !== null && seen.inUsd !== null && t.inUsd > seen.inUsd * (1 + ENTRY_GROWTH) && !exitSign) {
      seen.entries += 1;
      seen.inUsd = t.inUsd;
      events.push(event(t, "entry_added", seen.entries, nowIso, { priceUsd: t.entryPrice, traderPaidUsd: t.inUsd }));
    }
    const sig = planSig(t.plan);
    if (sig !== seen.planSig) {
      seen.planSig = sig;
      seen.planChanges += 1;
      events.push(event(t, "plan_changed", seen.planChanges, nowIso));
    }
    for (let i = seen.partials; i < t.partials.length; i++) {
      const p = t.partials[i];
      events.push(event(t, "exit_partial", i + 1, p.at, { priceUsd: p.price, sharePct: p.sharePct }));
    }
    seen.partials = Math.max(seen.partials, t.partials.length);
    if (!seen.exitStarted && !closed && (t.exitReason !== null || t.soldEarlyAt !== null)) {
      seen.exitStarted = true;
      events.push(event(t, "exit_started", 1, t.soldEarlyAt ?? nowIso, { exitReason: t.exitReason ?? "close_early" }));
    }
    if (!seen.closed && closed) {
      seen.closed = true;
      seen.exitStarted = true;
      events.push(event(t, "closed", 1, t.closedAt ?? nowIso, { priceUsd: t.exitPrice, exitReason: t.exitReason }));
    }
    next.trades[key] = seen;
  }
  // Forget trades that left the file, so the memory stays small.
  const present = new Set(trades.map((t) => String(t.seq)));
  const keep = Object.keys(next.trades).sort((a, b) => Number(b) - Number(a)).filter((k) => present.has(k)).slice(0, 200);
  next.trades = Object.fromEntries(keep.map((k) => [k, next.trades[k]]));
  return { events, memory: next };
}

/** The file's address for one read: a query that changes every minute, so no cache in between serves an old copy. */
export const siteUrlAt = (nowMs: number) => `${SITE_URL}?t=${Math.floor(nowMs / 60_000)}`;
