// HTTPS and the browser protections in the app itself, through the built Worker: Strict-Transport-Security (30 days)
// and the rest of SECURITY_HEADERS on the page and its files (public/_headers, served by Workers Assets) and on the
// Worker's own answers (src/worker/hsts.ts), never on the agent socket's 101; and the https guard at the top of the page
// does nothing on the test host (every Chrome test here runs on http://127.0.0.1).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_WALLET } from "../../src/web/config";
import { SECURITY_HEADERS } from "../../src/worker/hsts";
import { openChrome } from "./support/chrome";
import { startChief, type Chief } from "./support/harness";

const expectAll = (r: Response, what: string) => {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) expect(r.headers.get(k), `${what}: ${k}`).toBe(v);
};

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
      expectAll(r, path);
    }
    // The built bundle's own files, found from the page.
    const page = await (await chief.fetch("/")).text();
    const files = [...page.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]!);
    expect(files.some((f) => f.endsWith(".js")) && files.some((f) => f.endsWith(".css"))).toBe(true);
    for (const f of files) {
      const r = await chief.fetch(f);
      expect(r.status, f).toBe(200);
      expect(r.headers.get("content-type"), f).toMatch(f.endsWith(".js") ? /javascript/ : /^text\/css/);
      expectAll(r, f);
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
      expectAll(r, `${path} ${status}`);
    }
  });

  it("the agent socket still opens, and its 101 answer goes through as it is", async () => {
    const raw = (await chief.mf.dispatchFetch(new URL(`/agents/chief-agent/${DEMO_WALLET}`, chief.url), { headers: { upgrade: "websocket", "cf-connecting-ip": "10.250.0.1" } })) as unknown as Response & { webSocket?: WebSocket | null };
    expect(raw.status).toBe(101);
    expect(raw.webSocket).toBeTruthy();
    for (const k of Object.keys(SECURITY_HEADERS)) expect(raw.headers.get(k), k).toBeNull();
    raw.webSocket!.accept?.();
    raw.webSocket!.close();
    // The page's own connection: opens and is sent the agent's state.
    const s = await chief.socket(DEMO_WALLET);
    try {
      await s.waitFrame((f) => f.type === "cf_agent_state");
    } finally {
      s.close();
    }
  });
});

const chrome = await openChrome("https.e2e.ts");

describe.skipIf(!chrome.available)("the https guard on the test host", { timeout: 60_000 }, () => {
  afterAll(() => chrome.close());
  it("the policy watcher every Chrome test has sees what the report-only policy would block, without blocking it", async () => {
    const { context, page } = await chrome.freshPage({ viewport: { width: 390, height: 844 } });
    try {
      await page.goto(chief.url.href);
      await page.locator("#paste").waitFor();
      const before = chrome.csp.length;
      // A <style> element made in script: not allowed by style-src 'self', so reported, and still applied.
      const applied = await page.evaluate(() => {
        const s = document.createElement("style");
        s.textContent = "#paste { outline: 3px solid rgb(1, 2, 3) }";
        document.head.appendChild(s);
        return getComputedStyle(document.getElementById("paste")!).outlineColor;
      });
      expect(applied).toBe("rgb(1, 2, 3)");
      await expect.poll(() => chrome.csp.length).toBe(before + 1);
      expect(chrome.csp.at(-1)).toMatchObject({ disposition: "report", directive: "style-src-elem", blocked: "inline" });
      chrome.csp.splice(before); // made on purpose: kept out of this file's list
    } finally {
      await context.close();
    }
  });

  it("no other page may show Chief in a frame", async () => {
    const { context, page } = await chrome.freshPage({ viewport: { width: 390, height: 844 } });
    try {
      await page.setContent(`<iframe id="f" src="${chief.url.href}" width="390" height="600"></iframe>`);
      await page.waitForTimeout(2_000);
      const frame = page.frames().find((f) => f !== page.mainFrame())!;
      expect(frame).toBeTruthy();
      expect(await frame.locator("#paste").count()).toBe(0); // the page never ran inside the frame
    } finally {
      await context.close();
    }
  });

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
