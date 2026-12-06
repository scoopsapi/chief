// The link preview card: index.html carries the Open Graph and X tags, their image is public/og.png (served from the
// site's own address), and that image is a 1200x630 PNG. That the built Worker serves /og.png as a file is in
// test/e2e/og.e2e.ts.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const png = readFileSync(new URL("../public/og.png", import.meta.url));

/** Every <meta property|name=… content=…> in the page's head, by its property or name. */
function metas(page: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const m of page.matchAll(/<meta\s+(?:property|name)="([^"]+)"\s+content="([^"]*)"\s*\/?>/g)) out.set(m[1], [...(out.get(m[1]) ?? []), m[2]]);
  return out;
}
const one = (tags: Map<string, string[]>, k: string) => {
  expect(tags.get(k), k).toHaveLength(1);
  return tags.get(k)![0];
};

/** A PNG's width and height, from its IHDR chunk. */
function pngSize(b: Buffer): { width: number; height: number } {
  expect(b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
  expect(b.subarray(12, 16).toString("latin1")).toBe("IHDR");
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

describe("the link preview card", () => {
  const tags = metas(html);
  const title = html.match(/<title>([^<]+)<\/title>/)![1];
  const description = one(tags, "description");

  it("index.html carries the Open Graph tags, with the page's own title and description", () => {
    expect(one(tags, "og:type")).toBe("website");
    expect(one(tags, "og:url")).toBe("https://chief.bumpwise.trade/");
    expect(one(tags, "og:title")).toBe(title);
    expect(one(tags, "og:description")).toBe(description);
    expect(one(tags, "og:image")).toBe("https://chief.bumpwise.trade/og.png");
    expect(one(tags, "og:image:width")).toBe("1200");
    expect(one(tags, "og:image:height")).toBe("630");
    expect(one(tags, "og:image:alt").length).toBeGreaterThan(20);
  });

  it("and the X tags: a large image card, the same title, description and image", () => {
    expect(one(tags, "twitter:card")).toBe("summary_large_image");
    expect(one(tags, "twitter:title")).toBe(title);
    expect(one(tags, "twitter:description")).toBe(description);
    expect(one(tags, "twitter:image")).toBe(one(tags, "og:image"));
  });

  it("the image is public/og.png, a 1200x630 PNG, as the tags say", () => {
    expect(new URL(one(tags, "og:image")).pathname).toBe("/og.png");
    expect(pngSize(png)).toEqual({ width: 1200, height: 630 });
    expect(png.length).toBeLessThan(5_000_000); // X's limit for a card image
  });
});
