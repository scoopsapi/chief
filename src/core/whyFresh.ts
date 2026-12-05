// Whether a stored "why it moved" can be reused: small on purpose, so the page can import it without the investigator.
import type { HoldingWhy } from "./types";

/** The version of the rules in why.ts; a look made with older rules is not reused. */
export const WHY_VERSION = 4;
/** A look into the same holding is reused for this long before it is done again. */
export const WHY_FRESH_MS = 3 * 3600_000;

export const whyIsFresh = (w: HoldingWhy | undefined, now = Date.now()): w is HoldingWhy => !!w && w.v === WHY_VERSION && now - Date.parse(w.at) < WHY_FRESH_MS;

/**
 * Whether a stored look can be shown again for free: still fresh, or made today (UTC) with today's rules. A "Why?" asked
 * by a person is saved for the UTC day; the next day's ask looks again.
 */
export function whyIsSaved(w: HoldingWhy | undefined, now = Date.now()): w is HoldingWhy {
  if (!w || w.v !== WHY_VERSION) return false;
  return now - Date.parse(w.at) < WHY_FRESH_MS || w.at.slice(0, 10) === new Date(now).toISOString().slice(0, 10);
}
