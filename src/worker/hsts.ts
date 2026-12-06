// Strict-Transport-Security for every answer the Worker gives (the page and its files carry it from public/_headers).
/**
 * HTTPS only, for 30 days, on everything the Worker answers (the page and its files carry it from public/_headers):
 * a browser that has seen the site over https never asks for it over plain http again, where the agent's socket and
 * every POST are refused as cross-site. No includeSubDomains, no preload.
 */
export const HSTS = "max-age=2592000";
export function withHsts(res: Response): Response {
  // A WebSocket's 101 answer goes through as it is.
  if (res.status === 101 || (res as Response & { webSocket?: unknown }).webSocket) return res;
  try {
    res.headers.set("strict-transport-security", HSTS);
    return res;
  } catch {
    // Headers of a response from fetch or the cache can't be changed: a copy can.
    const copy = new Response(res.body, res);
    copy.headers.set("strict-transport-security", HSTS);
    return copy;
  }
}
