// HTTPS in the app itself, through the built Worker: Strict-Transport-Security (30 days) on the page and its files
// (public/_headers, served by Workers Assets) and on the Worker's own answers (src/worker/hsts.ts); and the https guard
// at the top of the page does nothing on the test host (every Chrome test here runs on http://127.0.0.1).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openChrome } from "./support/chrome";
import { startChief, type Chief } from "./support/harness";

let chief: Chief;
beforeAll(async () => {
  chief = await startChief();
});
afterAll(() => chief?.close());

describe("Strict-Transport-Security", () => {
  it("on the page, its files and the single-page fallback (Workers Assets), 30 days, nothing more", async () => {
    for (const path of ["/", "/og.png", "/bumpwise-logo.png", "/danger/plan", "/how"]) {
      const r = await chief.fetch(path);
      expect(r.status, path).toBe(200);
      expect(r.headers.get("strict-transport-security"), path).toBe("max-age=2592000");
    }
    // The rules file itself is never served: asking for it gets the page.
    const rules = await chief.fetch("/_headers");
    expect(rules.headers.get("content-type")).toMatch(/^text\/html\b/);
    expect(await rules.text()).not.toContain("Strict-Transport-Security: max-age");
  });

  it("on the Worker's own answers, refusals and not-founds included", async () => {
    const cases: [string, { method?: string; body?: unknown; headers?: Record<string, string> }, number][] = [
      ["/api/health", {}, 200],
      ["/api/limits", {}, 200],
      ["/api/public/plans", {}, 200],
      ["/api/no-such-route", {}, 404],
      ["/api/peek", { method: "POST", body: { address: "not-an-address" } }, 400],
      ["/api/peek", { method: "POST", body: { address: "x" }, headers: { origin: "https://elsewhere.example" } }, 403],
    ];
    for (const [path, init, status] of cases) {
      const r = await chief.fetch(path, init);
      expect(r.status, path).toBe(status);
      expect(r.headers.get("strict-transport-security"), `${path} ${status}`).toBe("max-age=2592000");
    }
  });
});

const chrome = await openChrome("https.e2e.ts");

describe.skipIf(!chrome.available)("the https guard on the test host", { timeout: 60_000 }, () => {
  afterAll(() => chrome.close());
  it("stays on http://127.0.0.1 and the page runs", async () => {
    const { context, page } = await chrome.freshPage({ viewport: { width: 390, height: 844 } });
    try {
      await page.goto(chief.url.href);
      await page.locator("#paste").waitFor();
      expect(new URL(page.url()).protocol).toBe("http:");
      expect(new URL(page.url()).hostname).toBe(chief.url.hostname);
    } finally {
      await context.close();
    }
  });
});
