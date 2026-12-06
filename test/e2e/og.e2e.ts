// The link preview card in the built Worker: /og.png is served as the file itself (an image, the bytes of public/og.png),
// not swallowed by the single-page fallback that answers any other unknown path with the page; and the page it serves
// carries the card's tags.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, it } from "vitest";
import { ROOT, startChief, type Chief } from "./support/harness";

let chief: Chief;
beforeAll(async () => {
  chief = await startChief();
});
afterAll(() => chief?.close());

describe("the link preview card, served", () => {
  it("/og.png is the image file, byte for byte", async ({ expect }) => {
    const r = await chief.fetch("/og.png");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toMatch(/^image\/png\b/);
    const body = Buffer.from(await r.arrayBuffer());
    expect(body.equals(readFileSync(join(ROOT, "public/og.png")))).toBe(true);
  });

  it("the page carries the card's tags; an unknown path still gets the page (the fallback /og.png skipped)", async ({ expect }) => {
    for (const path of ["/", "/no-such-page"]) {
      const r = await chief.fetch(path);
      expect(r.status, path).toBe(200);
      expect(r.headers.get("content-type"), path).toMatch(/^text\/html\b/);
      const page = await r.text();
      expect(page).toContain('<meta property="og:image" content="https://chief.bumpwise.trade/og.png" />');
      expect(page).toContain('<meta name="twitter:card" content="summary_large_image" />');
    }
  });
});
