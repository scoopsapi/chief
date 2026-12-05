// The public Breakout record: Breakout's published trades and their totals, from Bumpwise Traders' public site.json
// only (the same file the desk reads). Nothing about any owner, follow account or copy is in it. Pure, for tests.
import type { BreakoutPublic, BreakoutPublicTrade } from "./contract";
import { parseSiteTrades } from "./feed";

/** Asks one network may make an hour (about two a minute): plenty for people, nothing for a script. */
export const PUBLIC_RECORD_PER_NETWORK_HOUR = 120;
/** How long a failed read of the site (with no last good copy) is remembered. */
export const DOWN_TTL_S = 30;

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
