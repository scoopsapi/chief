// How often each wallet's own agent checks it on its own. One constant: the schedule itself, "next check in", and
// whether signing in or opening the page starts a fresh look (only when the last one is older than this) all read it.
// Every 4 hours (the owner's decision). Between checks the watcher wakes the agent at once on a sharp move (MOVE_PCT).
export const CHECK_INTERVAL_S = 4 * 3600;
export const CHECK_INTERVAL_MS = CHECK_INTERVAL_S * 1000;

/**
 * The example wallets (the demo and the samples) are free to open. A visit starts a fresh look only when the example's
 * last one began at least this long ago and none is under way, so however many people (or scripts) open an example, its
 * visits start at most one look per half hour. Its own check every CHECK_INTERVAL and the watcher's wake-ups come on top.
 */
export const PUBLIC_LOOK_GAP_MS = 30 * 60_000;

/** Whether a visit to an example wallet starts a fresh look now (see PUBLIC_LOOK_GAP_MS). */
export function publicLookDue(lastStartedAt: string | null | undefined, running: boolean, now = Date.now()): boolean {
  if (running) return false;
  return !lastStartedAt || now - Date.parse(lastStartedAt) >= PUBLIC_LOOK_GAP_MS;
}
