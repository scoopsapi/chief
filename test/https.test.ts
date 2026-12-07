// HTTPS in the app itself: the guard at the top of index.html moves a page that loaded over plain http on a real host
// to https before anything else runs, and never touches local or test hosts. Run here on the guard's own code, as it
// is in index.html, against stand-in locations. That the headers are sent is in test/e2e/https.e2e.ts.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CSP, CSP_REPORT_ONLY, HSTS, SECURITY_HEADERS, withHsts } from "../src/worker/hsts";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const guard = html.match(/<script id="https-guard">([\s\S]*?)<\/script>/)![1];

/** Where the guard sends a page at `href` (null: it stays). */
function guardSends(href: string): string | null {
  const u = new URL(href);
  let sent: string | null = null;
  const location = { protocol: u.protocol, hostname: u.hostname, host: u.host, pathname: u.pathname, search: u.search, hash: u.hash, replace: (to: string) => (sent = to) };
  new Function("location", guard)(location);
  return sent;
}

describe("the https guard in index.html", () => {
  it("is the first script on the page, before the theme script and the app", () => {
    expect(html.indexOf('<script id="https-guard">')).toBeGreaterThan(0);
    expect(html.indexOf('<script id="https-guard">')).toBe(html.indexOf("<script"));
  });

  it("moves a plain-http page on a real host to https, keeping its path, query and hash", () => {
    expect(guardSends("http://chief.bumpwise.trade/")).toBe("https://chief.bumpwise.trade/");
    expect(guardSends("http://chief.bumpwise.trade/danger/plan?mock=1#top")).toBe("https://chief.bumpwise.trade/danger/plan?mock=1#top");
    expect(guardSends("http://chief.example.workers.dev:8080/?w=abc")).toBe("https://chief.example.workers.dev:8080/?w=abc");
  });

  it("leaves https alone, and never touches local or test hosts", () => {
    expect(guardSends("https://chief.bumpwise.trade/")).toBeNull();
    for (const href of ["http://localhost:5173/", "http://127.0.0.1:8787/danger", "http://[::1]:8787/", "http://chief.localhost/", "http://chief.test/", "http://192.168.1.20:5173/", "http://10.0.0.7/"])
      expect(guardSends(href), href).toBeNull();
  });
});

describe("the Worker's own answers carry Strict-Transport-Security", () => {
  it("30 days, no includeSubDomains, no preload", () => {
    expect(HSTS).toBe("max-age=2592000");
    expect(withHsts(new Response("x")).headers.get("strict-transport-security")).toBe("max-age=2592000");
  });
  it("a response whose headers can't change gets a copy that carries it", () => {
    // Response.redirect's headers are immutable, as a fetched or cached answer's are in the Worker.
    const res = Response.redirect("https://chief.test/elsewhere", 302);
    expect(() => res.headers.set("x-a", "1")).toThrow();
    const out = withHsts(res);
    expect(out).not.toBe(res);
    expect(out.status).toBe(302);
    expect(out.headers.get("location")).toBe("https://chief.test/elsewhere");
    expect(out.headers.get("strict-transport-security")).toBe("max-age=2592000");
  });
});

/** public/_headers' rules for "/*", as lower-case name → value. */
function assetHeaders(): Record<string, string> {
  const lines = readFileSync(new URL("../public/_headers", import.meta.url), "utf8").split("\n");
  const out: Record<string, string> = {};
  let inAll = false;
  for (const l of lines) {
    if (l.startsWith("#") || !l.trim()) continue;
    if (!/^\s/.test(l)) {
      inAll = l.trim() === "/*";
      continue;
    }
    if (!inAll) continue;
    const at = l.indexOf(":");
    out[l.slice(0, at).trim().toLowerCase()] = l.slice(at + 1).trim();
  }
  return out;
}
const directives = (policy: string) => Object.fromEntries(policy.split(";").map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));

describe("the browser protections", () => {
  it("the page and its files (public/_headers) carry exactly what the Worker adds to its own answers", () => {
    expect(assetHeaders()).toEqual(SECURITY_HEADERS);
    expect(Object.keys(SECURITY_HEADERS).sort()).toEqual(["content-security-policy", "content-security-policy-report-only", "referrer-policy", "strict-transport-security", "x-content-type-options", "x-frame-options"]);
    expect(SECURITY_HEADERS["x-content-type-options"]).toBe("nosniff");
    expect(SECURITY_HEADERS["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(SECURITY_HEADERS["x-frame-options"]).toBe("DENY");
  });

  it("the enforced policy holds only directives that can't block the app's own scripts, styles or connections", () => {
    expect(directives(CSP)).toEqual({ "frame-ancestors": ["'none'"], "base-uri": ["'none'"], "object-src": ["'none'"], "form-action": ["'self'"] });
  });

  it("the report-only policy allows the two inline scripts in index.html by their exact hashes, and no other inline script", () => {
    const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash("sha256").update(m[1]!, "utf8").digest("base64")}'`);
    expect(inline).toHaveLength(2);
    const script = directives(CSP_REPORT_ONLY)["script-src"];
    expect(script).toEqual(["'self'", ...inline]);
    expect(CSP_REPORT_ONLY).not.toMatch(/unsafe-inline|unsafe-eval|\*(?!\.)/);
  });

  it("the report-only policy: this site, the logo hosts, the live socket and the public RPC, nothing wider", () => {
    expect(directives(CSP_REPORT_ONLY)).toEqual({
      "default-src": ["'self'"],
      "script-src": expect.any(Array),
      "style-src": ["'self'"],
      "img-src": ["'self'", "data:", "https://*.coingecko.com", "https://*.geckoterminal.com"],
      "font-src": ["'self'"],
      "connect-src": ["'self'", "wss://chief.bumpwise.trade", "https://api.mainnet-beta.solana.com"],
      "frame-src": ["'none'"],
      "object-src": ["'none'"],
      "base-uri": ["'none'"],
      "form-action": ["'self'"],
      "frame-ancestors": ["'none'"],
    });
  });

  it("every header on a Worker answer, a copy of one whose headers can't change, and none on a WebSocket's 101", () => {
    const res = withHsts(new Response("{}", { headers: { "content-type": "application/json" } }));
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) expect(res.headers.get(k), k).toBe(v);
    expect(res.headers.get("content-type")).toBe("application/json");
    const copy = withHsts(Response.redirect("https://chief.test/elsewhere", 302));
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) expect(copy.headers.get(k), k).toBe(v);
    // Node can't make a real 101, so a stand-in with the WebSocket a Worker's upgrade answer carries.
    const upgrade = Object.assign(new Response(null, { status: 200 }), { webSocket: {} });
    expect(withHsts(upgrade)).toBe(upgrade);
    for (const k of Object.keys(SECURITY_HEADERS)) expect(upgrade.headers.get(k), k).toBeNull();
  });
});
