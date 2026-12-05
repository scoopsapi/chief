// How often each wallet's own agent checks it on its own. One constant: the schedule itself, "next check in", and
// whether signing in or opening the page starts a fresh look (only when the last one is older than this) all read it.
// Every 4 hours (the owner's decision). Between checks the watcher wakes the agent at once on a sharp move (MOVE_PCT).
export const CHECK_INTERVAL_S = 4 * 3600;
export const CHECK_INTERVAL_MS = CHECK_INTERVAL_S * 1000;
