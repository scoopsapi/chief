// The limits' pure parts: who counts as one person (a network: IPv4 as is, IPv6 by /64), the fixed windows and when
// they reset, the numbers table, the watcher keeping returning owners' tokens, and the page's wording of a count.
import { describe, expect, it } from "vitest";
import { COUNTER_SHARDS, LIMITS, NETWORK_LOOKS, NEW_AGENTS_PER_DAY, NEW_WALLETS_PER_NETWORK, OTHERS_SHARE, networkOf, shardName, windowOf } from "../src/worker/limits";
import { keepWatched } from "../src/worker/watcher.logic";
import { limitLine, localTime, type LimitStatus } from "../src/web/limits";

describe("one person without a sign-in is one network", () => {
  it("takes an IPv4 address as is", () => {
    expect(networkOf("203.0.113.9")).toBe("v4:203.0.113.9");
    expect(networkOf(" 203.0.113.9 ")).toBe("v4:203.0.113.9");
  });

  it("groups IPv6 by /64, however the address is written", () => {
    const a = networkOf("2001:db8:85a3:42:1:2:3:4");
    expect(a).toBe("v6:2001:db8:85a3:42::/64");
    // Another address in the same /64 (a phone's privacy address changes often) is the same person.
    expect(networkOf("2001:0db8:85a3:0042:ffff:eeee:dddd:cccc")).toBe(a);
    expect(networkOf("2001:DB8:85A3:42::9")).toBe(a);
    // The next /64 is someone else.
    expect(networkOf("2001:db8:85a3:43::1")).not.toBe(a);
    expect(networkOf("2001:db8::1")).toBe("v6:2001:db8:0:0::/64");
    expect(networkOf("::1")).toBe("v6:0:0:0:0::/64");
  });

  it("reads an IPv4 address written as IPv6 as that IPv4 address", () => {
    expect(networkOf("::ffff:203.0.113.9")).toBe("v4:203.0.113.9");
    expect(networkOf("::ffff:cb00:7109")).toBe("v4:203.0.113.9");
  });

  it("falls back to one network, 'no-ip', when the header is missing or not an address", () => {
    for (const bad of [null, "", "  ", "not-an-ip", "999.1.1.1", "1:2:3", "1::2::3", "<script>"]) expect(networkOf(bad)).toBe("no-ip");
  });
});

describe("fixed windows", () => {
  const at = Date.parse("2026-12-04T14:37:12.345Z");
  it("an hour runs from the top of the UTC hour to the next", () => {
    const w = windowOf("hour", at);
    expect(new Date(w.start).toISOString()).toBe("2026-12-04T14:00:00.000Z");
    expect(new Date(w.end).toISOString()).toBe("2026-12-04T15:00:00.000Z");
    // The last millisecond is still this window; the next one starts the next.
    expect(windowOf("hour", w.end - 1).start).toBe(w.start);
    expect(windowOf("hour", w.end).start).toBe(w.end);
  });
  it("a day runs from 00:00 UTC to the next, as the shared budget does", () => {
    const w = windowOf("day", at);
    expect(new Date(w.start).toISOString()).toBe("2026-12-04T00:00:00.000Z");
    expect(new Date(w.end).toISOString()).toBe("2026-12-05T00:00:00.000Z");
  });
});

describe("the numbers table", () => {
  it("holds the starting numbers", () => {
    expect(LIMITS.wallet).toEqual({
      looks: { limit: 20, window: "hour" },
      run_now: { limit: 10, window: "hour" },
      why: { limit: 30, window: "hour" },
      order_preview: { limit: 20, window: "day" },
      receipt: { limit: 60, window: "hour" },
      trade_quote: { limit: 30, window: "hour" },
      card_build: { limit: 30, window: "hour" },
    });
    expect(LIMITS.visitor).toEqual({ looks: { limit: 10, window: "hour" }, why: { limit: 10, window: "hour" }, receipt: { limit: 30, window: "hour" } });
    expect(NETWORK_LOOKS).toEqual({ limit: 40, window: "hour" });
    expect(NEW_WALLETS_PER_NETWORK).toEqual({ limit: 25, window: "day" });
    expect(NEW_AGENTS_PER_DAY).toBe(50);
    expect(OTHERS_SHARE).toBe(0.4);
  });
  it("gives a visitor no more than a signed-in wallet, and nothing a visitor can't reach", () => {
    for (const [k, r] of Object.entries(LIMITS.visitor)) expect(r!.limit).toBeLessThanOrEqual(LIMITS.wallet[k as keyof typeof LIMITS.wallet]!.limit);
    expect(LIMITS.visitor.run_now).toBeUndefined();
    expect(LIMITS.visitor.trade_quote).toBeUndefined();
  });
});

describe("the per-person counters' shards", () => {
  it("puts one key always in the same shard, and spreads keys over all of them", () => {
    expect(shardName("w:abc")).toBe(shardName("w:abc"));
    const seen = new Set(Array.from({ length: 2000 }, (_, i) => shardName(`v4:10.0.${i >> 8}.${i & 255}`)));
    expect(seen.size).toBe(COUNTER_SHARDS);
    for (const s of seen) expect(s).toMatch(/^limits-(\d|1[0-5])$/);
  });
});

describe("the watcher's 100 slots when full", () => {
  const tokens = (n: number, wallet: (i: number) => string[]) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`m${i}`, { wallets: wallet(i) }]));

  it("keeps everything while there is room", () => {
    const t = tokens(5, () => ["a"]);
    expect(keepWatched(t, {}, {}, 100, 10)).toEqual(Object.keys(t));
  });

  it("keeps the tokens of owners who came back last; idle and throwaway wallets give way", () => {
    // 100 tokens from 10 wallets that signed in once, long ago; then a returning owner reports 10 new tokens.
    const t = { ...tokens(100, (i) => [`idle${Math.floor(i / 10)}`]), ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`real${i}`, { wallets: ["owner"] }])) };
    const visited = { ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`idle${i}`, 1_000 + i])), owner: 9_000 };
    const kept = keepWatched(t, visited, {}, 100, 10);
    expect(kept).toHaveLength(100);
    for (let i = 0; i < 10; i++) expect(kept).toContain(`real${i}`);
    // The oldest idle wallet's tokens were the ones let go.
    for (let i = 0; i < 10; i++) expect(kept).not.toContain(`m${i}`);
  });

  it("ranks a token held by several wallets by its most recent owner", () => {
    const t = { shared: { wallets: ["old", "fresh"] }, lonely: { wallets: ["old"] }, other: { wallets: ["mid"] } };
    expect(keepWatched(t, { old: 1, fresh: 10, mid: 5 }, {}, 2, 10)).toEqual(["shared", "other"]);
  });

  it("keeps the order they were added in when owners tie (as before)", () => {
    const t = tokens(4, () => ["a"]);
    expect(keepWatched(t, {}, {}, 2, 10)).toEqual(["m0", "m1"]);
  });

  it("puts the public wallets' tokens below every owner, however recent, and lets them hold at most their share", () => {
    const t = { ...tokens(15, () => ["demo"]), o1: { wallets: ["owner"] }, both: { wallets: ["demo", "owner2"] } };
    // Room for everything, but the public wallets hold 10 at most; a token an owner holds too is the owner's.
    const roomy = keepWatched(t, { demo: 9e12, owner: 1, owner2: 1 }, { demo: true }, 100, 10);
    expect(roomy).toHaveLength(12);
    expect(roomy).toEqual(expect.arrayContaining(["o1", "both"]));
    // Full: owners first, even ones who visited long ago; public tokens get only what is left.
    const tight = keepWatched(t, { demo: 9e12, owner: 1, owner2: 1 }, { demo: true }, 3, 10);
    expect(tight).toEqual(["m0", "o1", "both"]);
    expect(keepWatched(t, {}, { demo: true }, 2, 10)).toEqual(["o1", "both"]);
  });
});

describe("the page's wording of a count", () => {
  const now = new Date(2026, 11, 4, 14, 20).getTime(); // local time
  const l = (used: number, end: Date, window: "hour" | "day" = "hour"): LimitStatus => ({ key: "run_now", label: "Run now on your wallet", used, limit: 10, window, resetsAt: end.toISOString() });
  it("says how many are left and when they come back, in local time", () => {
    const end = new Date(2026, 11, 4, 15, 0);
    expect(limitLine(l(6, end), now)).toBe(`4 of 10 left this hour, resets at ${end.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`);
    expect(limitLine(l(10, end), now)).toMatch(/^None of 10 left this hour, resets at /);
  });
  it("names tomorrow when the reset is not today", () => {
    const end = new Date(2026, 11, 5, 0, 30);
    expect(localTime(end.toISOString(), now)).toMatch(/^tomorrow at /);
    expect(limitLine(l(3, end, "day"), now)).toMatch(/^7 of 10 left today, resets tomorrow at /);
  });
  it("shows a full window once its reset time has passed (before the page reads the counts again)", () => {
    expect(limitLine(l(10, new Date(now - 1000)), now)).toBe("10 of 10 left this hour");
  });
});
