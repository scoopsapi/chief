import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { detectMove, parseTokenPrices } from "../src/worker/watcher.logic";

const MIN = 60_000;

describe("the watcher's move detection", () => {
  const now = 1_000 * MIN;
  it("wakes on a 12% rise or fall within 15 minutes", () => {
    expect(detectMove([[now - 10 * MIN, 1.0], [now, 1.13]], now)?.changePct).toBeCloseTo(13, 0);
    expect(detectMove([[now - 10 * MIN, 1.0], [now, 0.87]], now)?.changePct).toBeCloseTo(-13, 0);
  });
  it("ignores small moves, moves older than the window, and single points", () => {
    expect(detectMove([[now - 10 * MIN, 1.0], [now, 1.05]], now)).toBeNull();
    expect(detectMove([[now - 30 * MIN, 1.0], [now, 1.5]], now)).toBeNull();
    expect(detectMove([[now, 1.5]], now)).toBeNull();
  });
  it("measures from the furthest point in the window, and survives zero or broken prices", () => {
    const m = detectMove([[now - 14 * MIN, 2.0], [now - 5 * MIN, 1.9], [now, 1.5]], now);
    expect(m?.fromUsd).toBe(2.0);
    expect(detectMove([[now - 5 * MIN, 0], [now, 1]], now)).toBeNull();
  });
});

describe("CoinGecko's batched onchain price answer", () => {
  it("parses the recorded live answer into prices by address", () => {
    const body = JSON.parse(readFileSync(new URL("./fixtures/onchain-token-price.json", import.meta.url), "utf8"));
    const p = parseTokenPrices(body);
    expect(Object.keys(p)).toEqual(expect.arrayContaining(["EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"]));
    for (const v of Object.values(p)) expect(v).toBeGreaterThan(0);
  });
  it("drops missing, zero and non-numeric prices", () => {
    expect(parseTokenPrices({ data: { attributes: { token_prices: { a: "1.5", b: null, c: "0", d: "x" } } } })).toEqual({ a: 1.5 });
    expect(parseTokenPrices(null)).toEqual({});
  });
});
