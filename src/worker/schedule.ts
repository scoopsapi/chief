// How often each wallet's own agent checks it on its own. One constant: the schedule itself, "next check in", and
// whether signing in or opening the page starts a fresh look (only when the last one is older than this) all read it.
// The owner has decided on every 4 hours (4 * 3600); the redesign switches it on. Until then: every hour.
export const CHECK_INTERVAL_S = 3600;
export const CHECK_INTERVAL_MS = CHECK_INTERVAL_S * 1000;
