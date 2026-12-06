// HTTPS in the app itself: the guard at the top of index.html moves a page that loaded over plain http on a real host
// to https before anything else runs, and never touches local or test hosts. Run here on the guard's own code, as it
// is in index.html, against stand-in locations. That the header is sent is in test/e2e/https.e2e.ts.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HSTS, withHsts } from "../src/worker/hsts";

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
