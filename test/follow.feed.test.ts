// Breakout's cards in site.json, turned into events; the signed push's checks; events into tickets.
import { describe, expect, it } from "vitest";
import { PUSH_MAX_BYTES, PUSH_MAX_EVENTS, type FollowEvent } from "../src/core/follow/contract";
import { diffSite, emptySiteMemory, parseSiteTrades, siteUrlAt } from "../src/core/follow/feed";
import { pushKeyFrom, verifyPush } from "../src/core/follow/push";
import { emptyTicketMemory, memoFor, ticketsFor } from "../src/core/follow/tickets";
import { newPushKey, pushBody, pushEvent, siteBody, siteCard } from "./e2e/support/follow";

const T0 = "2026-12-04T10:00:00.000Z";
const at = (min: number) => new Date(Date.parse(T0) + min * 60_000).toISOString();
const read = (cards: unknown[]) => parseSiteTrades(siteBody(cards)).trades;

describe("site.json: Breakout's cards", () => {
  it("reads only Breakout's trades (profile momentum), with the plan as of now", () => {
    const trades = read([siteCard(7, { openedAt: T0, stops: [0.45, 0.48] }), siteCard(8, { profile: "steady" }), { seq: "x", profile: "momentum" }]);
    expect(trades).toHaveLength(1);
    expect(trades[0]).toMatchObject({ seq: 7, open: true, entryPrice: 0.5, inUsd: 100, plan: { stopUsd: 0.48, targetUsd: 0.6, exitBy: at(720), trailBps: null } });
  });

  it("acts on nothing at the first read, then makes one event per change", () => {
    let m = diffSite(emptySiteMemory(), read([siteCard(5, { openedAt: T0 }), siteCard(4, { open: false, closedAt: T0, exitReason: "stop_loss" })]), at(1)).memory;
    expect(diffSite(emptySiteMemory(), read([siteCard(5)]), at(1)).events).toEqual([]);
    // A new trade opens.
    let r = diffSite(m, read([siteCard(6, { openedAt: at(2) }), siteCard(5, { openedAt: T0 })]), at(3));
    expect(r.events.map((e) => e.id)).toEqual(["site:6:opened:1"]);
    expect(r.events[0]).toMatchObject({ source: "site", ledgerSeq: null, trader: "breakout", tradeSeq: 6, kind: "opened", at: at(2), priceUsd: 0.5, traderPaidUsd: 100 });
    m = r.memory;
    // The same file again: nothing.
    expect(diffSite(m, read([siteCard(6, { openedAt: at(2) })]), at(4)).events).toEqual([]);
    // The stop is raised, a part is sold, then it sells early, then it closes.
    r = diffSite(m, read([siteCard(6, { openedAt: at(2), stops: [0.45, 0.5], partials: [{ at: at(5), price: 0.55, share_pct: 50 }] })]), at(6));
    expect(r.events.map((e) => e.id)).toEqual(["site:6:plan_changed:1", "site:6:exit_partial:1"]);
    expect(r.events[1]).toMatchObject({ sharePct: 50, priceUsd: 0.55 });
    m = r.memory;
    r = diffSite(m, read([siteCard(6, { openedAt: at(2), stops: [0.45, 0.5], partials: [{ at: at(5), price: 0.55, share_pct: 50 }], checkins: [{ at: at(8), action: "Sold early" }] })]), at(9));
    expect(r.events.map((e) => e.id)).toEqual(["site:6:exit_started:1"]);
    m = r.memory;
    r = diffSite(m, read([siteCard(6, { openedAt: at(2), stops: [0.45, 0.5], partials: [{ at: at(5), price: 0.55, share_pct: 50 }], open: false, closedAt: at(10), exitReason: "close_early", exit: 0.52 })]), at(11));
    expect(r.events.map((e) => e.id)).toEqual(["site:6:closed:1"]);
    expect(r.events[0]).toMatchObject({ priceUsd: 0.52, exitReason: "close_early", at: at(10) });
  });

  it("an exit seen only as a close is a closed event", () => {
    const m = diffSite(emptySiteMemory(), read([siteCard(9, { openedAt: T0 })]), at(1)).memory;
    const r = diffSite(m, read([siteCard(9, { openedAt: T0, open: false, closedAt: at(30), exitReason: "take_profit" })]), at(31));
    expect(r.events.map((e) => e.kind)).toEqual(["closed"]);
  });

  it("an added entry shows as Breakout's paid amount growing", () => {
    const m = diffSite(emptySiteMemory(), read([siteCard(3, { openedAt: T0 })]), at(1)).memory;
    const r = diffSite(m, read([siteCard(3, { openedAt: T0, inUsd: 150 })]), at(2));
    expect(r.events.map((e) => e.id)).toEqual(["site:3:entry_added:1"]);
    expect(r.events[0].traderPaidUsd).toBe(150);
  });

  it("asks for a fresh copy every minute", () => {
    expect(siteUrlAt(Date.parse(T0))).toBe(`https://bumpwise.dev/data/site.json?t=${Math.floor(Date.parse(T0) / 60_000)}`);
  });
});

describe("the signed push", () => {
  const NOW = Date.now();
  async function setup() {
    const k = await newPushKey();
    return { k, key: pushKeyFrom(k.keyId, k.pubkey) };
  }
  const bytes = (s: string) => new TextEncoder().encode(s);

  it("accepts a good push and reports the new highest ledger number", async () => {
    const { k, key } = await setup();
    const events = [pushEvent("opened", 70), pushEvent("plan_changed", 70)];
    const body = pushBody(events, k.keyId);
    const v = await verifyPush(bytes(body), await k.sign(body), key, 0, NOW);
    expect(v).toMatchObject({ ok: true, lastLedgerSeq: events[1].ledgerSeq });
  });

  it("refuses a forged push: another key, a changed body, or a signature over the body alone", async () => {
    const { k, key } = await setup();
    const other = await newPushKey(k.keyId);
    const body = pushBody([pushEvent("opened", 71)], k.keyId);
    expect(await verifyPush(bytes(body), await other.sign(body), key, 0, NOW)).toMatchObject({ ok: false, status: 401 });
    const sig = await k.sign(body);
    expect(await verifyPush(bytes(body.replace('"opened"', '"closed"')), sig, key, 0, NOW)).toMatchObject({ ok: false, status: 401 });
    const bare = await crypto.subtle.sign({ name: "Ed25519" }, (await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign"]) as CryptoKeyPair).privateKey, bytes(body));
    expect(await verifyPush(bytes(body), Buffer.from(bare).toString("base64"), key, 0, NOW)).toMatchObject({ ok: false, status: 401 });
    expect(await verifyPush(bytes(body), null, key, 0, NOW)).toMatchObject({ ok: false, status: 401 });
    // Signed by the right key but naming another key id.
    const named = pushBody([pushEvent("opened", 71)], "someone-else");
    expect(await verifyPush(bytes(named), await k.sign(named), key, 0, NOW)).toMatchObject({ ok: false, why: "the push names a key this desk does not hold" });
  });

  it("refuses a replay: a ledger number not above the last one accepted", async () => {
    const { k, key } = await setup();
    const e = pushEvent("opened", 72);
    const body = pushBody([e], k.keyId);
    const sig = await k.sign(body);
    expect((await verifyPush(bytes(body), sig, key, 0, NOW)).ok).toBe(true);
    expect(await verifyPush(bytes(body), sig, key, e.ledgerSeq!, NOW)).toMatchObject({ ok: false, status: 409 });
    // Within one push the numbers must rise too.
    const a = pushEvent("opened", 73);
    const b = pushEvent("plan_changed", 73);
    const down = pushBody([b, a], k.keyId);
    expect(await verifyPush(bytes(down), await k.sign(down), key, 0, NOW)).toMatchObject({ ok: false, status: 409 });
  });

  it("refuses a stale push (sentAt more than 120 s away)", async () => {
    const { k, key } = await setup();
    const body = pushBody([pushEvent("opened", 74)], k.keyId, new Date(NOW - 121_000).toISOString());
    expect(await verifyPush(bytes(body), await k.sign(body), key, 0, NOW)).toMatchObject({ ok: false, why: "the push is not fresh" });
    const future = pushBody([pushEvent("opened", 74)], k.keyId, new Date(NOW + 121_000).toISOString());
    expect(await verifyPush(bytes(future), await k.sign(future), key, 0, NOW)).toMatchObject({ ok: false, why: "the push is not fresh" });
  });

  it("refuses an oversized push and too many events", async () => {
    const { k, key } = await setup();
    const big = pushBody([pushEvent("opened", 75, { exitReason: null, symbol: "B".repeat(20) })], k.keyId) + " ".repeat(PUSH_MAX_BYTES);
    expect(await verifyPush(bytes(big), await k.sign(big), key, 0, NOW)).toMatchObject({ ok: false, status: 413 });
    const many = pushBody(Array.from({ length: PUSH_MAX_EVENTS + 1 }, () => pushEvent("plan_changed", 75)), k.keyId);
    expect(await verifyPush(bytes(many), await k.sign(many), key, 0, NOW)).toMatchObject({ ok: false, status: 413 });
  });

  it("refuses another trader's event, or a malformed one", async () => {
    const { k, key } = await setup();
    for (const bad of [{ trader: "trend" }, { source: "site" }, { id: "push:1" }, { mint: "not an address" }, { kind: "rugged" }, { sharePct: 150 }] as Partial<FollowEvent>[]) {
      const body = pushBody([pushEvent("opened", 76, bad)], k.keyId);
      expect(await verifyPush(bytes(body), await k.sign(body), key, 0, NOW)).toMatchObject({ ok: false, status: 400 });
    }
  });

  it("refuses everything when no key is set up", async () => {
    expect(pushKeyFrom(undefined, undefined)).toBeNull();
    expect(pushKeyFrom("k", "notbase58!")).toBeNull();
    expect(await verifyPush(bytes("{}"), "AA==", null, 0, NOW)).toMatchObject({ ok: false, status: 503 });
  });
});

describe("tickets (the follow build's reader)", () => {
  it("maps each kind to its action", () => {
    const evs = [pushEvent("opened", 80), pushEvent("entry_added", 80), pushEvent("plan_changed", 80), pushEvent("exit_partial", 80), pushEvent("paused", 0), pushEvent("resumed", 0), pushEvent("exit_started", 80)];
    const { tickets } = ticketsFor(emptyTicketMemory(), evs);
    expect(tickets.map((t) => t.action)).toEqual(["BUY", "BUY_MORE", "STORE", "SELL_PART", "PAUSE", "RESUME", "SELL_ALL"]);
    expect(tickets.map((t) => t.id).slice(0, 4)).toEqual(["tk:80:opened:1", "tk:80:entry_added:1", "tk:80:plan_changed:1", "tk:80:exit_partial:1"]);
  });

  it("a later close continues the SELL ALL the exit started; a close seen first starts it", () => {
    let r = ticketsFor(emptyTicketMemory(), [pushEvent("opened", 81), pushEvent("exit_started", 81)]);
    const exit = r.tickets[1];
    r = ticketsFor(r.memory, [pushEvent("closed", 81)]);
    expect(r.tickets).toEqual([expect.objectContaining({ action: "SELL_ALL", continues: exit.id })]);
    // A close first, then a late exit_started: nothing new.
    let s = ticketsFor(emptyTicketMemory(), [pushEvent("opened", 82), pushEvent("closed", 82)]);
    expect(s.tickets[1]).toMatchObject({ action: "SELL_ALL", continues: null });
    s = ticketsFor(s.memory, [pushEvent("exit_started", 82)]);
    expect(s.tickets).toEqual([]);
    expect(s.duplicates).toBe(1);
  });

  it("never doubles a change that came by push and then by the site (matched by trade, kind and count)", () => {
    const push = ticketsFor(emptyTicketMemory(), [pushEvent("opened", 90), pushEvent("exit_partial", 90, { sharePct: 40 })]);
    expect(push.tickets).toHaveLength(2);
    const siteEvents = diffSite(
      diffSite(emptySiteMemory(), [], T0).memory,
      parseSiteTrades(siteBody([siteCard(90, { openedAt: T0, partials: [{ at: at(5), price: 0.6, share_pct: 40 }] })])).trades,
      at(6),
    ).events;
    expect(siteEvents.map((e) => e.id)).toEqual(["site:90:opened:1", "site:90:exit_partial:1"]);
    const again = ticketsFor(push.memory, siteEvents);
    expect(again.tickets).toEqual([]);
    expect(again.duplicates).toBe(2);
    // A second part sale seen first on the site, then pushed: one ticket.
    const siteSecond = { ...siteEvents[1], id: "site:90:exit_partial:2" };
    const s2 = ticketsFor(again.memory, [siteSecond]);
    expect(s2.tickets.map((t) => t.id)).toEqual(["tk:90:exit_partial:2"]);
    const p2 = ticketsFor(s2.memory, [pushEvent("exit_partial", 90, { sharePct: 30 })]);
    expect(p2.tickets).toEqual([]);
  });

  it("puts the trade and a short ticket id in the memo", () => {
    const { tickets } = ticketsFor(emptyTicketMemory(), [pushEvent("opened", 91)]);
    expect(memoFor(tickets[0])).toMatch(/^chief-follow:v1 trade=91 t=[0-9a-z]{7}$/);
  });
});
