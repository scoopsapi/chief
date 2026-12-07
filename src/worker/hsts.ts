// The browser protections on every answer the Worker gives. The page and its files carry the same headers from
// public/_headers (Workers Assets); test/https.test.ts checks the two lists are the same, value for value.

/**
 * HTTPS only, for 30 days, on everything the Worker answers (the page and its files carry it from public/_headers):
 * a browser that has seen the site over https never asks for it over plain http again, where the agent's socket and
 * every POST are refused as cross-site. No includeSubDomains, no preload.
 */
export const HSTS = "max-age=2592000";

/**
 * Enforced. Only directives that cannot block the app's own scripts, styles or connections:
 * - frame-ancestors 'none': no other site may show Chief inside a frame (clickjacking). Nothing frames it on purpose:
 *   wallets' in-app browsers (Phantom, Solflare) open it as the top page, and the phone QR code only opens a link.
 * - base-uri 'none': the page has no <base>, so a planted one can't move where its relative links and scripts point.
 * - object-src 'none': no <object> or <embed> anywhere.
 * - form-action 'self': the page's three forms (the two wallet-address boxes and standing orders) are handled in
 *   script and never post anywhere; if one ever did, only to this site.
 */
export const CSP = "frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'";

/**
 * The full policy, reported only (it blocks nothing): to be tried with real wallets before it is enforced. Built from
 * what the page loads:
 * - scripts: the built bundle from this site, and the two inline scripts in index.html by hash (the https guard and
 *   the theme script; test/https.test.ts fails if either changes without its hash here);
 * - styles and fonts: this site's own stylesheet (React sets inline styles through the DOM, which a policy allows);
 * - images: this site, data: (the icons wallets give for themselves), and CoinGecko's and GeckoTerminal's hosts
 *   (token logos);
 * - connections: this site (its API and the agent's socket: 'self' covers ws and wss to the same host), the agent's
 *   socket on the live host by name, and the public Solana RPC the receipt page reads when the Worker can't;
 * - no frames, no plugins, no <base>, forms only to this site, never framed.
 */
export const CSP_REPORT_ONLY = [
  "default-src 'self'",
  "script-src 'self' 'sha256-Pc8pynrsxw5iqWvZbONT8AxTlNfC+5ME3VB9NofuOcA=' 'sha256-rB74s/grrNoUWjj8Tl9u9YfikKr43o1Mt9y/9eOl4Ss='",
  "style-src 'self'",
  "img-src 'self' data: https://*.coingecko.com https://*.geckoterminal.com",
  "font-src 'self'",
  "connect-src 'self' wss://chief.bumpwise.trade https://api.mainnet-beta.solana.com",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** Every header the Worker adds; public/_headers sends the same with the page and its files. */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "strict-transport-security": HSTS,
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
  "content-security-policy": CSP,
  "content-security-policy-report-only": CSP_REPORT_ONLY,
};

const setAll = (h: Headers) => {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) h.set(k, v);
};

/** Adds SECURITY_HEADERS to a Worker answer (the name is kept from when it added Strict-Transport-Security alone). */
export function withHsts(res: Response): Response {
  // A WebSocket's 101 answer goes through as it is.
  if (res.status === 101 || (res as Response & { webSocket?: unknown }).webSocket) return res;
  try {
    setAll(res.headers);
    return res;
  } catch {
    // Headers of a response from fetch or the cache can't be changed: a copy can.
    const copy = new Response(res.body, res);
    setAll(copy.headers);
    return copy;
  }
}
