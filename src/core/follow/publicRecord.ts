// The public Breakout record: Breakout's published trades and their totals, from Bumpwise Traders' public site.json
// only (the same file the desk reads), and, when the Worker names one, the builder's own follow account through
// builderPublic: only the fields BreakoutBuilder lists, picked one by one. Pure, for tests.
import { BUILDER_SERIES_DAYS, BUILDER_SERIES_MAX, type BreakoutBuilder, type BreakoutPublic, type BreakoutPublicTrade, type FollowState } from "./contract";
import { parseSiteTrades } from "./feed";

/** Asks one network may make an hour (about two a minute): plenty for people, nothing for a script. */
export const PUBLIC_RECORD_PER_NETWORK_HOUR = 120;
/** How long a failed read of the site (with no last good copy) is remembered. */
export const DOWN_TTL_S = 30;

/** When a trade was last heard of, as the recent trades list shows it: bought (still open), or sold. */
export const tradeShownAt = (t: Pick<BreakoutPublicTrade, "open" | "openedAt" | "closedAt">) => Date.parse(t.open ? t.openedAt : (t.closedAt ?? t.openedAt));

/** Breakout's trades newest first by the time each row shows (its latest event), so the list reads in order. Pure. */
export function tradesByLatest<T extends Pick<BreakoutPublicTrade, "open" | "openedAt" | "closedAt">>(trades: T[]): T[] {
  return [...trades].sort((a, b) => tradeShownAt(b) - tradeShownAt(a));
}

/**
 * The builder's follow account for anyone, from its owner's FollowState: each field picked by name (never a spread), so
 * nothing else of the desk's can reach the public answer. Null when there is no account.
 */
export function builderPublic(s: Pick<FollowState, "status" | "account" | "money" | "vaultValue" | "positions">, now: number): BreakoutBuilder | null {
  if (!s.account || s.status === "not_set_up") return null;
  const from = now - BUILDER_SERIES_DAYS * 86_400_000;
  const recent = s.vaultValue.filter((p) => Number.isFinite(p.usd) && Date.parse(p.at) >= from).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const series = thin(recent, BUILDER_SERIES_MAX).map((p) => ({ at: p.at, usd: p.usd }));
  const last = recent[recent.length - 1];
  return {
    vault: s.account.vault,
    smartAccount: s.account.settings,
    status: s.status,
    since: s.account.createdAt,
    putInUsd: s.money?.putInUsd ?? 0,
    takenOutUsd: s.money?.takenOutUsd ?? 0,
    nowUsd: s.money?.nowUsd ?? last?.usd ?? null,
    series,
    openCopies: s.positions.filter((p) => p.status !== "closed").length,
  };
}

/** At most `max` points, evenly picked, the first and the last always kept. */
function thin<T>(xs: T[], max: number): T[] {
  if (xs.length <= max) return xs;
  return Array.from({ length: max }, (_, i) => xs[Math.round((i * (xs.length - 1)) / (max - 1))]!);
}

/** The newest trades shown. */
export const PUBLIC_TRADES_MAX = 50;

export function breakoutPublic(body: unknown, readAt: string): BreakoutPublic {
  const { trades, updatedAt } = parseSiteTrades(body);
  const shown: BreakoutPublicTrade[] = trades.slice(0, PUBLIC_TRADES_MAX).map((t) => ({
    seq: t.seq,
    mint: t.mint,
    symbol: t.symbol,
    open: t.open,
    openedAt: t.openedAt,
    closedAt: t.closedAt,
    inUsd: t.inUsd,
    pnlUsd: t.pnlUsd,
    pnlPct: t.pnlPct,
    exitReason: t.exitReason,
    plan: t.plan,
  }));
  const closed = trades.filter((t) => !t.open);
  const wins = closed.filter((t) => (t.pnlUsd ?? t.pnlPct ?? 0) > 0).length;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    updatedAt,
    readAt,
    trades: shown,
    totals: {
      closed: closed.length,
      open: trades.length - closed.length,
      wins,
      winRatePct: closed.length ? Math.round((wins / closed.length) * 1000) / 10 : null,
      pnlUsd: r2(closed.reduce((n, t) => n + (t.pnlUsd ?? 0), 0)),
      inUsd: r2(closed.reduce((n, t) => n + (t.inUsd ?? 0), 0)),
    },
  };
}
