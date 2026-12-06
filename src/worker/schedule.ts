// How often each wallet's own agent checks it on its own. One constant: the schedule itself, "next check in", and
// whether signing in or opening the page starts a fresh look (only when the last one is older than this) all read it.
// Every 4 hours (the owner's decision). Between checks the watcher wakes the agent at once on a sharp move (MOVE_PCT).
export const CHECK_INTERVAL_S = 4 * 3600;
export const CHECK_INTERVAL_MS = CHECK_INTERVAL_S * 1000;

/**
 * The example wallets (the demo and the samples) are free to open. A visit starts a fresh look only when the example's
 * last look (its own check, a wake-up or a visit's) began at least this long ago and none is under way: the same
 * CHECK_INTERVAL as every wallet's own check. So while an example is awake its own checks keep it fresh and visits only
 * fill a gap, or wake one that slept a week without visits; however many people (or scripts) open it, visits start at
 * most one look per example per CHECK_INTERVAL.
 */
export const PUBLIC_LOOK_GAP_MS = CHECK_INTERVAL_MS;

/** Whether a visit to an example wallet starts a fresh look now (see PUBLIC_LOOK_GAP_MS). */
export function publicLookDue(lastStartedAt: string | null | undefined, running: boolean, now = Date.now()): boolean {
  if (running) return false;
  return !lastStartedAt || now - Date.parse(lastStartedAt) >= PUBLIC_LOOK_GAP_MS;
}
