// The watcher's pure logic, kept apart so it runs in Node tests.
export const MOVE_PCT = 12; // a move this big (up or down) within the window wakes the agent
export const WINDOW_MIN = 15;

export type MoveEvent = { mint: string; symbol?: string; changePct: number; windowMinutes: number; fromUsd: number; toUsd: number; at: string };

/** The biggest move within the window ending at the newest price, if it crosses the threshold. Pure, for tests. */
export function detectMove(history: [number, number][], now: number, movePct = MOVE_PCT, windowMin = WINDOW_MIN): { changePct: number; fromUsd: number; toUsd: number } | null {
  const recent = history.filter(([t]) => now - t <= windowMin * 60_000);
  if (recent.length < 2) return null;
  const toUsd = recent[recent.length - 1][1];
  let best: { changePct: number; fromUsd: number; toUsd: number } | null = null;
  for (const [, p] of recent.slice(0, -1)) {
    if (!(p > 0) || !(toUsd > 0)) continue;
    const change = ((toUsd - p) / p) * 100;
    if (Math.abs(change) >= movePct && (!best || Math.abs(change) > Math.abs(best.changePct))) best = { changePct: change, fromUsd: p, toUsd };
  }
  return best;
}

/** CoinGecko's batched onchain price answer: { data: { attributes: { token_prices: { address: "price" } } } }. */
export function parseTokenPrices(body: unknown): Record<string, number> {
  const prices = (body as { data?: { attributes?: { token_prices?: Record<string, string | number | null> } } })?.data?.attributes?.token_prices ?? {};
  const out: Record<string, number> = {};
  for (const [mint, v] of Object.entries(prices)) {
    const n = typeof v === "number" ? v : Number(v);
    if (Number.isFinite(n) && n > 0) out[mint] = n;
  }
  return out;
}


/**
 * Which watched tokens to keep when there are more than `max`: first the tokens of real owners, those whose owner last
 * visited (signed in) most recently first (a token held by several wallets counts its most recent owner); then, below
 * every owner, tokens only the public demo and sample wallets hold, at most `publicMax` of them. A wallet nobody visits,
 * a sleeping one or a throwaway signed in once never holds a slot a returning owner needs. Ties keep the order tokens
 * were added in.
 */
export function keepWatched(tokens: Record<string, { wallets: string[] }>, visited: Record<string, number>, isPublic: Record<string, boolean>, max: number, publicMax: number): string[] {
  const mints = Object.keys(tokens);
  const owners = (m: string) => tokens[m].wallets.filter((w) => !isPublic[w]);
  const ownerMints = mints.filter((m) => owners(m).length > 0);
  const publicMints = mints.filter((m) => owners(m).length === 0);
  if (ownerMints.length <= max && publicMints.length <= Math.min(publicMax, max - ownerMints.length)) return mints;
  const rank = (m: string) => Math.max(0, ...owners(m).map((w) => visited[w] ?? 0));
  const keptOwners = ownerMints
    .map((m, i) => ({ m, i, r: rank(m) }))
    .sort((a, b) => b.r - a.r || a.i - b.i)
    .slice(0, max)
    .map((x) => x.m);
  const room = Math.max(0, Math.min(publicMax, max - keptOwners.length));
  const kept = new Set([...keptOwners, ...publicMints.slice(0, room)]);
  return mints.filter((m) => kept.has(m));
}
