// The builder's own follow account on the public Breakout view, end to end: the built Worker with BUILDER_FOLLOW_OWNER
// naming an allowlisted owner, that owner set up through the real routes (fake chain, test-only), then
// GET /api/public/breakout for anyone: the `builder` block with exactly its public fields (no owner wallet, journal,
// settings, rules or keys), read once for many visitors, still limited per network; and the card in Chrome, signed out.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACCEPT_PHRASE, ACCEPT_VERSION, type BreakoutPublic, type FollowState } from "../../src/core/follow/contract";
import { PUBLIC_RECORD_PER_NETWORK_HOUR } from "../../src/core/follow/publicRecord";
import { solscanAccount } from "../../src/web/config";
import { openChrome } from "./support/chrome";
import { installFollowWorld, newChiefKey, siteBody, siteCard, type FollowWorld } from "./support/follow";
import { sleep, startChief, type Chief } from "./support/harness";
import { newKey, signWire, type TestKey } from "./support/keys";
import { World } from "./support/world";

const chrome = await openChrome("builder-follow.e2e.ts");
let chief: Chief;
let fw: FollowWorld;
let builder: TestKey;
const world = new World();

type Progress = { setupId: string; steps: number; done: number[]; next: { index: number; transaction: string } | null };

beforeAll(async () => {
  builder = await newKey();
  const ck = await newChiefKey();
  fw = installFollowWorld(world, ck.address);
  fw.site = siteBody([siteCard(701, { open: false, closedAt: new Date().toISOString(), pnlUsd: 3, pnlPct: 3, inUsd: 100, exitReason: "take_profit" })]);
  chief = await startChief(world, { secrets: { FOLLOW_WALLETS: builder.address, FOLLOW_CHIEF_KEY: ck.secret, FOLLOW_FAKE_CHAIN: "1", BUILDER_FOLLOW_OWNER: builder.address } });
});
afterAll(async () => {
  await chief?.close();
  await chrome.close();
});

const record = (ip = "203.0.113.10") => chief.call<BreakoutPublic>("/api/public/breakout", { headers: { "cf-connecting-ip": ip } });

/** The builder signs in, accepts and sets up a $100 account through the routes, then the desk's first pass. */
async function setUpBuilder(): Promise<FollowState> {
  const { cookie } = await chief.signIn(builder);
  expect((await chief.post("/api/follow/accept", { version: ACCEPT_VERSION, typed: ACCEPT_PHRASE }, cookie)).status).toBe(200);
  const s = await chief.post<Progress>("/api/follow/setup", { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25 }, cookie);
  expect(s.status, JSON.stringify(s.body)).toBe(200);
  let p = s.body;
  while (p.next) {
    expect(fw.simulateNow(p.next.transaction)).toBeNull();
    const r = await chief.post<Progress>("/api/follow/setup/step", { setupId: p.setupId, index: p.next.index, signedTransaction: await signWire(p.next.transaction, builder) }, cookie);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    p = r.body;
  }
  for (const until = Date.now() + 45_000; Date.now() < until; await sleep(250)) {
    const st = (await chief.call<FollowState>("/api/follow/state", { cookie })).body;
    if (st.status === "watching" && st.feed.lastCheckedAt !== null && st.vaultValue.length > 0) return st;
  }
  throw new Error("the builder's desk never got going");
}

describe("the builder's account on the public Breakout record", () => {
  let own: FollowState;

  it("before the named owner has an account: no block (and the record is unchanged)", async () => {
    const r = await record();
    expect(r.status).toBe(200);
    expect(Object.keys(r.body).sort()).toEqual(["readAt", "totals", "trades", "updatedAt"]);
  });

  it("with an account: exactly the public fields, nothing of the owner's beyond them", async () => {
    own = await setUpBuilder();
    await chief.purgeCache(); // the "no account" answer above is kept for BREAKOUT_PUBLIC_TTL_S
    const r = await record();
    expect(r.status).toBe(200);
    expect(Object.keys(r.body).sort()).toEqual(["builder", "readAt", "totals", "trades", "updatedAt"]);
    const b = r.body.builder!;
    expect(Object.keys(b).sort()).toEqual(["nowUsd", "openCopies", "putInUsd", "series", "since", "smartAccount", "status", "takenOutUsd", "vault"]);
    expect(b.vault).toBe(own.account!.vault);
    expect(b.smartAccount).toBe(own.account!.settings);
    expect(b.since).toBe(own.account!.createdAt);
    expect(b.status).toBe("watching");
    expect(b.putInUsd).toBe(100);
    expect(b.takenOutUsd).toBe(0);
    expect(b.openCopies).toBe(0);
    expect(b.series.length).toBeGreaterThan(0);
    for (const pt of b.series) expect(Object.keys(pt).sort()).toEqual(["at", "usd"]);
    // Nothing else of the desk's: not the owner wallet, the Chief key, the permissions, the stop flag or the table.
    const text = JSON.stringify(r.body);
    for (const hidden of [builder.address, own.account!.chiefKey, own.account!.buyPolicy, own.account!.sellPolicy, own.account!.stopFlag, own.account!.lookupTable]) expect(text).not.toContain(hidden);
  });

  it("read from the desk once for many visitors: answered from the shared copy, not the desk", async () => {
    await chief.purgeCache();
    const first = (await record()).body.builder!;
    // The shared copy holds it; mark it, and drop only the edge cache: the next answer is the marked copy.
    const ns = (await chief.mf.getDurableObjectNamespace("SharedCache")) as unknown as DurableObjectNamespace;
    const cache = ns.get(ns.idFromName("global")) as unknown as { get(k: string): Promise<{ value: string } | null>; put(k: string, v: string, ttl: number): Promise<void> };
    const held = JSON.parse((await cache.get("public:breakout:builder"))!.value) as { owner: string; builder: BreakoutPublic["builder"] };
    expect(held).toEqual({ owner: builder.address, builder: first });
    await cache.put("public:breakout:builder", JSON.stringify({ ...held, builder: { ...first, openCopies: 99 } }), 300);
    await chief.mf.purgeCache();
    expect((await record()).body.builder!.openCopies).toBe(99);
    await chief.purgeCache();
  });

  it(`still ${PUBLIC_RECORD_PER_NETWORK_HOUR} asks a network an hour with the block in it, then refused plainly`, async () => {
    const ip = "198.51.100.60";
    for (let i = 0; i < PUBLIC_RECORD_PER_NETWORK_HOUR; i++) expect((await record(ip)).status).toBe(200);
    const over = await chief.call<{ error: string }>("/api/public/breakout", { headers: { "cf-connecting-ip": ip } });
    expect(over.status).toBe(429);
    expect(over.body.error).toBe("Too many asks for Breakout's record from your network this hour. Try again later.");
  });

  it("named but unset again: no block (BUILDER_FOLLOW_OWNER unset means nothing is shown)", async () => {
    const other = await startChief(world, { secrets: { FOLLOW_WALLETS: builder.address, FOLLOW_FAKE_CHAIN: "1" } });
    try {
      const r = await other.call<BreakoutPublic>("/api/public/breakout");
      expect(r.status).toBe(200);
      expect("builder" in r.body).toBe(false);
    } finally {
      await other.close();
    }
  });

  describe.skipIf(!chrome.available)("in Chrome, signed out", () => {
    it("the public Breakout view shows the builder's card: the line, put in and worth, the vault on Solscan", async () => {
      const { context, page } = await chrome.freshPage({ viewport: { width: 1280, height: 900 } });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      try {
        await page.goto(`${chief.url.origin}/danger/breakout`);
        const card = page.locator(".dz-builder");
        await card.waitFor();
        await card.getByText("The builder's own account follows Breakout live, with real money, under the same rules.").waitFor();
        expect(await card.locator(".dz-builder-money").textContent()).toMatch(/^Put in \$100\.00 · now worth \$[\d,.]+ \([+−-]?[\d.]+%\)$/);
        const link = card.getByRole("link", { name: /see every trade on chain/ });
        expect(await link.getAttribute("href")).toBe(solscanAccount(own.account!.vault));
        // Under the Breakout heading, before Breakout's own record; and only on the public view's one chapter.
        expect(await page.locator("#dz-breakout .dz-builder + .dz-record").count()).toBe(1);
        expect(await page.locator(".dz-builder").count()).toBe(1);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
  });
});
