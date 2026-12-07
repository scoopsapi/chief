// The limits' pure parts: who counts as one person (a network: IPv4 as is, IPv6 by /64; mass creation by /48), the fixed windows and when
// they reset, the numbers table, the watcher keeping returning owners' tokens, and the page's wording of a count.
import { describe, expect, it } from "vitest";
import { COUNTER_SHARDS, LIMITS, NETWORK_LOOKS, NEW_AGENTS_PER_DAY, NEW_WALLETS_PER_NETWORK, OTHERS_SHARE, networkKeys, networkOf, shardName, windowOf } from "../src/worker/limits";
import { keepWatched } from "../src/worker/watcher.logic";
import { limitLine, localTime, madeAt, type LimitStatus } from "../src/web/limits";
import { whyIsSaved, WHY_VERSION } from "../src/core/whyFresh";
import { CHECK_INTERVAL_MS, PUBLIC_LOOK_GAP_MS, publicLookDue } from "../src/worker/schedule";
import { DEMO_WALLET, isExampleWallet, SAMPLE_WALLETS } from "../src/web/config";

describe("one person without a sign-in is one network", () => {
  it("takes an IPv4 address as is", () => {
    expect(networkOf("203.0.113.9")).toBe("v4:203.0.113.9");
    expect(networkOf(" 203.0.113.9 ")).toBe("v4:203.0.113.9");
  });

  it("an IPv6 visitor is its /64, however the address is written; mass creation counts its /48", () => {
    const k = networkKeys("2001:db8:85a3:42:1:2:3:4");
    expect(k).toEqual({ visitor: "v6:2001:db8:85a3:42::/64", creation: "v6:2001:db8:85a3::/48" });
    expect(networkOf("2001:db8:85a3:42:1:2:3:4")).toBe(k.visitor);
    // Another address in the same /64 (a phone's privacy address changes often) is the same visitor.
    expect(networkKeys("2001:0db8:85a3:0042:ffff:eeee:dddd:cccc")).toEqual(k);
    expect(networkKeys("2001:DB8:85A3:42::9")).toEqual(k);
    // Another /64 of the same /48 (another phone on the same carrier block): its own visitor, the same creation key.
    const other = networkKeys("2001:db8:85a3:43::1");
    expect(other.visitor).not.toBe(k.visitor);
    expect(other.creation).toBe(k.creation);
    // The next /48 is someone else on both.
    expect(networkKeys("2001:db8:85a4::1").creation).not.toBe(k.creation);
    expect(networkKeys("2001:db8::1")).toEqual({ visitor: "v6:2001:db8:0:0::/64", creation: "v6:2001:db8:0::/48" });
    // IPv4, and no address: one key for both.
    expect(networkKeys("203.0.113.9")).toEqual({ visitor: "v4:203.0.113.9", creation: "v4:203.0.113.9" });
    expect(networkKeys("::ffff:203.0.113.9")).toEqual({ visitor: "v4:203.0.113.9", creation: "v4:203.0.113.9" });
    expect(networkKeys(null)).toEqual({ visitor: "no-ip", creation: "no-ip" });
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
      looks: { limit: 5, window: "day" },
      run_now: { limit: 1, window: "day" },
      why: { limit: 30, window: "day" },
      order_preview: { limit: 20, window: "day" },
      receipt: { limit: 60, window: "hour" },
      trade_quote: { limit: 30, window: "hour" },
      card_build: { limit: 30, window: "hour" },
    });
    expect(LIMITS.visitor).toEqual({ looks: { limit: 3, window: "day" }, why: { limit: 10, window: "day" }, receipt: { limit: 30, window: "hour" } });
    expect(NETWORK_LOOKS).toEqual({ limit: 75, window: "day" });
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
  it("says a once-a-day limit as 1 left today, then used today with when it resets", () => {
    const end = new Date(2026, 11, 4, 19, 0);
    const one = (used: number): LimitStatus => ({ key: "run_now", label: "Run now on your wallet", used, limit: 1, window: "day", resetsAt: end.toISOString() });
    expect(limitLine(one(0), now)).toBe("1 left today");
    expect(limitLine(one(1), now)).toBe(`Used today, resets at ${end.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`);
    expect(limitLine(one(1), end.getTime() + 1)).toBe("1 left today");
  });

  it("says when a saved result was made: the time today, the date and time another day", () => {
    expect(madeAt(new Date(2026, 11, 4, 14, 14).toISOString(), now)).toBe(new Date(2026, 11, 4, 14, 14).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }));
    expect(madeAt(new Date(2026, 11, 3, 14, 14).toISOString(), now)).toMatch(/^Dec 3, /);
  });

  it("shows a full window once its reset time has passed (before the page reads the counts again)", () => {
    expect(limitLine(l(10, new Date(now - 1000)), now)).toBe("10 of 10 left this hour");
  });
});

describe("a saved Why? answer", () => {
  const at = (iso: string) => ({ v: WHY_VERSION, at: iso }) as Parameters<typeof whyIsSaved>[0];
  const now = Date.parse("2026-12-04T22:00:00Z");
  it("is shown again all of its UTC day, and within 3 hours across midnight", () => {
    expect(whyIsSaved(at("2026-12-04T00:05:00Z"), now)).toBe(true);
    expect(whyIsSaved(at("2026-12-03T23:30:00Z"), now)).toBe(false);
    expect(whyIsSaved(at("2026-12-04T23:30:00Z"), Date.parse("2026-12-05T01:00:00Z"))).toBe(true);
    expect(whyIsSaved({ ...at("2026-12-04T21:00:00Z"), v: WHY_VERSION - 1 } as Parameters<typeof whyIsSaved>[0], now)).toBe(false);
    expect(whyIsSaved(undefined, now)).toBe(false);
  });
});

describe("example wallets are free to open, and visits can't run them faster than the check interval (4 hours)", () => {
  const now = Date.parse("2026-12-06T12:00:00Z");
  const ago = (min: number) => new Date(now - min * 60_000).toISOString();
  it("starts a fresh look on a visit only when the last began 4 hours ago or more (the check interval), and none is under way", () => {
    expect(PUBLIC_LOOK_GAP_MS).toBe(CHECK_INTERVAL_MS);
    expect(CHECK_INTERVAL_MS).toBe(4 * 3600_000);
    expect(publicLookDue(undefined, false, now)).toBe(true); // never looked at
    expect(publicLookDue(null, false, now)).toBe(true);
    expect(publicLookDue(ago(30), false, now)).toBe(false);
    expect(publicLookDue(ago(239), false, now)).toBe(false);
    expect(publicLookDue(ago(239.99), false, now)).toBe(false);
    expect(publicLookDue(ago(240), false, now)).toBe(true);
    expect(publicLookDue(ago(241), true, now)).toBe(false); // a look under way: none started beside it
    expect(publicLookDue(undefined, true, now)).toBe(false);
    // Woken after a week asleep (no visit for 7 days): its last look is that old, so the first visit looks at once.
    expect(publicLookDue(ago(8 * 24 * 60), false, now)).toBe(true);
  });
  it("so a day of visits, however many, starts at most 6 looks per example (4 examples: 24), besides each one's own 6 checks", () => {
    // Visits every second for a day: count the looks the gate lets start, each starting the gap again.
    let last: string | undefined;
    let started = 0;
    for (let t = now; t < now + 86_400_000; t += 1000) {
      if (publicLookDue(last, false, t)) {
        started++;
        last = new Date(t).toISOString();
      }
    }
    expect(started).toBe(6);
    expect(started * (1 + SAMPLE_WALLETS.length)).toBe(24);
    expect(86_400_000 / CHECK_INTERVAL_MS).toBe(6); // each example's own checks a day, on top
  });
  it("knows the examples: the demo and every sample, nothing else", () => {
    expect(isExampleWallet(DEMO_WALLET)).toBe(true);
    for (const s of SAMPLE_WALLETS) expect(isExampleWallet(s.address)).toBe(true);
    expect(isExampleWallet("So11111111111111111111111111111111111111112")).toBe(false);
    expect(isExampleWallet(null)).toBe(false);
    expect(isExampleWallet("")).toBe(false);
  });
});
