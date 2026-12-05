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
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { freshIp } from "./harness";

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
    async freshPage(o) {
      for (let attempt = 1; ; attempt++) {
        let context: BrowserContext | undefined;
        try {
          // Each test's browser is one network of its own (the Worker counts visitors and new sign-ins per network).
          context = await within(SETUP_LIMIT_MS, "newContext()", browser!.newContext({ ...o, extraHTTPHeaders: { "cf-connecting-ip": freshIp(), ...o?.extraHTTPHeaders } }));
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
    },
  };
  return chrome;
}
