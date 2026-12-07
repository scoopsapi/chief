// Chrome for the browser test files (browser.e2e.ts, trade-page.e2e.ts): one launch per file, and a fresh context and
// page per test that can't hang the file.
//
// Why: twice in full runs, every test of one browser file timed out at 90 s in `newContext()` / `newPage()`, before any
// app code; its Chrome had launched but stopped answering, while the other file's Chrome was fine. It did not happen
// in 9 instrumented full runs (5 one after another, 4 as two suites at once), so the cause is not known. This keeps it
// from failing the file: each step has a time limit, and on a stall the file says so (which step, and what Chrome's
// processes were doing), drops that Chrome, launches a new one and tries once more.
//
// Uses the Chrome already installed on this machine (playwright-core, channel "chrome"); Playwright's own Chromium is
// not downloaded. Without Chrome the suite is skipped. To use Playwright's Chromium instead:
//   npx playwright-core install chromium && E2E_BROWSER=chromium npm run test:e2e -- browser
// E2E_HEADED=1 shows the browser.
import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { freshIp, ROOT } from "./harness";

/**
 * A Content-Security-Policy violation the page reported (its securitypolicyviolation event). "enforce" means the
 * browser blocked something; "report" means the report-only policy would have. Every page these tests open reports
 * here: an enforced one fails the file, and each file's list is written to test-results/csp/<file>.json.
 */
export type CspViolation = { file: string; url: string; disposition: string; directive: string; blocked: string; source: string; sample: string };
export const CSP_DIR = join(ROOT, "test-results/csp");

/** Listens on every page of the context and hands each violation to `report`. */
async function watchCsp(context: BrowserContext, report: (v: Omit<CspViolation, "file">) => void) {
  await context.exposeBinding("__e2eCsp", (_src, v: Omit<CspViolation, "file">) => report(v));
  await context.addInitScript(() => {
    document.addEventListener(
      "securitypolicyviolation",
      (e) => {
        const send = (window as unknown as { __e2eCsp?: (v: unknown) => void }).__e2eCsp;
        send?.({ url: location.href, disposition: e.disposition, directive: e.effectiveDirective, blocked: e.blockedURI, source: `${e.sourceFile}:${e.lineNumber}`, sample: e.sample });
      },
      true,
    );
  });
}

/** How long one setup step (a context, a page, closing a stuck Chrome) may take before it counts as a stall. */
export const SETUP_LIMIT_MS = 20_000;

class Stalled extends Error {}

async function within<T>(ms: number, what: string, p: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Stalled(`${what} took over ${ms / 1000} s`)), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

/** What the test Chromes' main processes are doing (state T is stopped, U is stuck), for the warning on a stall. */
function chromeProcesses(): string {
  try {
    return execSync("ps -axo pid,stat,%cpu,etime,command | grep 'playwright_chromiumdev_profile' | grep -v -- '--type=' | grep -v grep | cut -c1-120 | head -10", { encoding: "utf8" }).trim();
  } catch {
    return "(ps failed)";
  }
}

export type Chrome = {
  available: boolean;
  /** A fresh context and page; on a stall, a new Chrome and one more try. */
  freshPage(o: Parameters<Browser["newContext"]>[0]): Promise<{ context: BrowserContext; page: Page }>;
  /** Restarts it after a stall: how many times this file had to. */
  restarts: number;
  /** Every Content-Security-Policy violation this file's pages reported. */
  csp: CspViolation[];
  close(): Promise<void>;
};

export async function openChrome(file: string): Promise<Chrome> {
  const launch = async (): Promise<Browser | null> => {
    const opts = { headless: process.env.E2E_HEADED !== "1" };
    try {
      return process.env.E2E_BROWSER === "chromium" ? await chromium.launch(opts) : await chromium.launch({ ...opts, channel: process.env.E2E_BROWSER || "chrome" });
    } catch (e) {
      console.warn(`${file}: skipped, no browser could be launched (${(e as Error).message.split("\n")[0]})`);
      return null;
    }
  };
  let browser = await launch();
  const chrome: Chrome = {
    available: browser !== null,
    restarts: 0,
    csp: [],
    async freshPage(o) {
      for (let attempt = 1; ; attempt++) {
        let context: BrowserContext | undefined;
        try {
          // Each test's browser is one network of its own (the Worker counts visitors and new sign-ins per network).
          context = await within(SETUP_LIMIT_MS, "newContext()", browser!.newContext({ ...o, extraHTTPHeaders: { "cf-connecting-ip": freshIp(), ...o?.extraHTTPHeaders } }));
          await within(SETUP_LIMIT_MS, "watching for policy violations", watchCsp(context, (v) => chrome.csp.push({ file, ...v })));
          const page = await within(SETUP_LIMIT_MS, "newPage()", context.newPage());
          return { context, page };
        } catch (e) {
          if (!(e instanceof Stalled) || attempt > 1) throw e;
          console.warn(`${file}: Chrome stopped answering (${e.message}; connected: ${browser!.isConnected()}). Starting a new Chrome and trying again.\n${chromeProcesses()}`);
          const stuck = browser!;
          await within(5_000, "closing the stuck Chrome", stuck.close()).catch(() => undefined); // Playwright ends it when the worker exits
          const fresh = await launch();
          if (!fresh) throw new Error(`${file}: Chrome stopped answering and could not be started again`);
          browser = fresh;
          chrome.restarts++;
        }
      }
    },
    async close() {
      await within(10_000, "closing Chrome", browser?.close() ?? Promise.resolve()).catch((e) => console.warn(`${file}: ${(e as Error).message}`));
      if (!browser) return;
      mkdirSync(CSP_DIR, { recursive: true });
      writeFileSync(join(CSP_DIR, `${basename(file)}.json`), JSON.stringify(chrome.csp, null, 1));
      const line = (v: CspViolation) => `${v.disposition} ${v.directive}: ${v.blocked || "(inline)"} at ${v.source} on ${v.url}${v.sample ? ` (${v.sample.slice(0, 60)})` : ""}`;
      const reported = chrome.csp.filter((v) => v.disposition !== "enforce");
      if (reported.length) console.warn(`${file}: the report-only policy would have blocked ${reported.length}:\n${reported.map(line).join("\n")}`);
      const blocked = chrome.csp.filter((v) => v.disposition === "enforce");
      if (blocked.length) throw new Error(`${file}: the enforced Content-Security-Policy blocked ${blocked.length}:\n${blocked.map(line).join("\n")}`);
    },
  };
  return chrome;
}
