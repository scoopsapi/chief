// The link preview card that X, iMessage and Telegram show for a link to Chief (index.html's og:image and
// twitter:image): scripts/og-card.html rendered to a 1200x630 PNG in Chrome, with the real logo files from public/
// (never redrawn), so the card can be made again after a change to its wording or look.
//
//   node scripts/make-og.mjs                                  writes public/og.png from scripts/og-card.html
//   node scripts/make-og.mjs --template <html> --out <png>    another design, written where you say (to compare)
//
// Uses the Chrome installed on this machine through playwright-core, as the end-to-end tests do (E2E_BROWSER=chromium
// for Playwright's own Chromium). The page's fonts are the system's, so a card made on another machine may differ by a
// few pixels; it is always 1200x630.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const OG_SIZE = { width: 1200, height: 630 };

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? resolve(process.argv[i + 1]) : fallback;
}
const template = arg("--template", join(ROOT, "scripts/og-card.html"));
const out = arg("--out", join(ROOT, "public/og.png"));

// The logo files as data URLs: a page set from a string can use them as CSS masks without a server.
const dataUrl = (rel) => `data:image/png;base64,${readFileSync(join(ROOT, rel)).toString("base64")}`;
const html = readFileSync(template, "utf8")
  .replaceAll("{{B_INK}}", dataUrl("public/brand/b-ink.png"))
  .replaceAll("{{B_BLUE}}", dataUrl("public/brand/b-blue.png"))
  .replaceAll("{{LOGO}}", dataUrl("public/bumpwise-logo.png"));

const browser = process.env.E2E_BROWSER === "chromium" ? await chromium.launch() : await chromium.launch({ channel: process.env.E2E_BROWSER || "chrome" });
try {
  const page = await browser.newPage({ viewport: OG_SIZE, deviceScaleFactor: 1 });
  await page.setContent(html, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  const over = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
  if (over.w > OG_SIZE.width || over.h > OG_SIZE.height) throw new Error(`the card's content is ${over.w}x${over.h}, larger than ${OG_SIZE.width}x${OG_SIZE.height}`);
  await page.screenshot({ path: out, type: "png" });
  console.log(`wrote ${out} (${OG_SIZE.width}x${OG_SIZE.height}) from ${template}`);
} finally {
  await browser.close();
}
