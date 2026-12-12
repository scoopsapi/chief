// What this person may still use (GET /api/limits), kept in one small store the limited buttons read. The server is the
// one that counts: the page only shows its numbers, refreshed after each limited action and when a window resets.
import { useEffect, useSyncExternalStore } from "react";

export type LimitKey = "looks" | "looked" | "network_looks" | "sign_ins" | "wallet_sign_ins" | "run_now" | "why" | "order_preview" | "receipt" | "trade_quote" | "card_build" | "new_wallets";
export type LimitStatus = { key: LimitKey; label: string; used: number; limit: number; window: "hour" | "day"; resetsAt: string };
export type BudgetView = {
  usedUp: string[];
  resetsAt: string;
  /** Looks at wallets other than your own share one part of each daily cap. */
  lookOthers: { usedShare: number; share: number; open: boolean };
};
export type LimitsView = {
  who: "wallet" | "visitor";
  limits: LimitStatus[];
  budget: BudgetView;
  /** The server has neither a CoinGecko nor a Helius key set (a fresh local copy): no real wallet can be read. */
  noDataKeys?: boolean;
};

let current: LimitsView | null = null;
let fetchedAt = 0;
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Reads the counts again (several calls at once share one request). */
export function refreshLimits(): Promise<void> {
  inFlight ??= (async () => {
    try {
      const res = await fetch("/api/limits", { cache: "no-store" });
      if (res.ok) {
        current = (await res.json()) as LimitsView;
        fetchedAt = Date.now();
        emit();
      }
    } catch {
      /* the counts stay as they were; the server still enforces them */
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** The current counts; reads them on first use, again when they are a minute old, and right after a window resets. */
export function useLimits(): LimitsView | null {
  const v = useSyncExternalStore(subscribe, () => current);
  useEffect(() => {
    if (!current || Date.now() - fetchedAt > 60_000) void refreshLimits();
    const next = current ? Math.min(...current.limits.map((l) => Date.parse(l.resetsAt)), Date.parse(current.budget.resetsAt)) : NaN;
    if (!Number.isFinite(next)) return;
    const t = setTimeout(() => void refreshLimits(), Math.max(1000, next - Date.now() + 1500));
    return () => clearTimeout(t);
  }, [v]);
  return v;
}

/** "3:00 PM", or "tomorrow at 12:00 AM" when that is not today, in the reader's own time. */
export function localTime(iso: string, now = Date.now()): string {
  const d = new Date(iso);
  const t = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const sameDay = new Date(now).toDateString() === d.toDateString();
  return sameDay ? t : `tomorrow at ${t}`;
}

/** "resets at 3:00 PM", or "resets tomorrow at 12:00 AM". */
export function resetsPhrase(iso: string, now = Date.now()): string {
  const t = localTime(iso, now);
  return t.startsWith("tomorrow") ? `resets ${t}` : `resets at ${t}`;
}

const WINDOW: Record<LimitStatus["window"], string> = { hour: "this hour", day: "today" };

/**
 * "4 of 10 left this hour, resets at 3:00 PM"; a once-a-day limit reads "1 left today", then "Used today, resets at
 * 7:00 PM".
 */
export function limitLine(l: LimitStatus, now = Date.now()): string {
  const reset = Date.parse(l.resetsAt) <= now;
  const left = reset ? l.limit : Math.max(0, l.limit - l.used);
  if (l.limit === 1) return left ? `1 left ${WINDOW[l.window]}` : `Used ${WINDOW[l.window]}, ${resetsPhrase(l.resetsAt, now)}`;
  if (reset) return `${l.limit} of ${l.limit} left ${WINDOW[l.window]}`;
  return `${left === 0 ? "None" : left} of ${l.limit} left ${WINDOW[l.window]}, ${resetsPhrase(l.resetsAt, now)}`;
}

/**
 * Whether the count beside a button is worth showing: always for a once-a-day action ("1 left today"), and otherwise
 * only when it is running low (5 or fewer left, or 20% or less, whichever is larger) or used up. A full allowance is
 * noise on the page; "Your limits" still lists every one.
 */
export function limitWorthShowing(l: LimitStatus, now = Date.now()): boolean {
  if (l.limit <= 1) return true;
  const left = Date.parse(l.resetsAt) <= now ? l.limit : Math.max(0, l.limit - l.used);
  return left <= Math.max(5, Math.floor(l.limit * 0.2));
}

/** When a saved result was made, in the reader's own time: "2:14 PM" today, "Dec 3, 2:14 PM" another day. */
export function madeAt(iso: string, now = Date.now()): string {
  const d = new Date(iso);
  const t = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return new Date(now).toDateString() === d.toDateString() ? t : `${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${t}`;
}

/** The shared caps that, when used up, stop looks and trades (Claude only words things; its cap falls back to plain text). */
export const DATA_KINDS = ["coingecko_credits", "helius_credits"];
