// Account switching at the Worker: sign in as A, sign out, sign in as B. Each session reaches only its own agent and
// its own cards; a cookie for A can never build, sign, reject or forget anything of B's, and asking about another
// wallet only ever opens a read-only peek, never that wallet's own agent.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChiefState } from "../../src/core/types";
import { startChief, type Chief } from "./support/harness";
import { newKey, signWire, type TestKey } from "./support/keys";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";

let chief: Chief;
const world = new World();
let A: TestKey, B: TestKey;
let cookieA: string, cookieB: string, signedOutA: string;
let stateA: ChiefState, stateB: ChiefState;

beforeAll(async () => {
  chief = await startChief(world);
  A = await newKey();
  B = await newKey();
  await standardWallet(world, A.address);
  await standardWallet(world, B.address);
  ({ cookie: signedOutA, state: stateA } = await chief.signInAndFirstRun(A));
  expect((await chief.post("/api/auth/logout", {}, signedOutA)).status).toBe(200);
  ({ cookie: cookieB, state: stateB } = await chief.signInAndFirstRun(B, "message"));
  // A signs in again for the checks below (signing out ended every session A had, its first cookie included).
  ({ cookie: cookieA } = await chief.signIn(A));
});
afterAll(() => chief?.close());

const openIds = (s: ChiefState) => s.cards.filter((c) => c.status === "open").map((c) => c.id);
const accountsIn = (s: ChiefState) => s.cards.flatMap((c) => (c.action.type === "swap_to_usdc" || c.action.type === "none" ? [] : c.action.accounts.map((a) => a.account)));

describe("sign in as A, sign out, sign in as B", () => {
  it("each session names its own wallet, and each agent holds only its own wallet's inbox", async () => {
    expect((await chief.call("/api/me", { cookie: cookieB })).body).toEqual({ address: B.address });
    expect((await chief.call("/api/me", { cookie: signedOutA })).body).toEqual({ address: null }); // signed out: over
    expect((await chief.call("/api/me", { cookie: cookieA })).body).toEqual({ address: A.address });
    expect(stateA.wallet).toBe(A.address);
    expect(stateB.wallet).toBe(B.address);
    const ownA = new Set(world.wallets.get(A.address)!.accounts.map((a) => a.address));
    const ownB = new Set(world.wallets.get(B.address)!.accounts.map((a) => a.address));
    expect(accountsIn(stateA).every((a) => ownA.has(a))).toBe(true);
    expect(accountsIn(stateB).every((a) => ownB.has(a))).toBe(true);
    expect(openIds(stateA).filter((id) => openIds(stateB).includes(id))).toEqual([]);
  });

  it("B's session cannot build, submit, reject or forget on A's cards, and A's own cookie cannot touch B's", async () => {
    const aCard = stateA.cards.find((c) => c.kind === "reclaim" && c.status === "open")!;
    const bCard = stateB.cards.find((c) => c.kind === "reclaim" && c.status === "open")!;
    expect((await chief.post(`/api/cards/${aCard.id}/build`, {}, cookieB)).status).toBe(404);
    expect((await chief.post(`/api/cards/${bCard.id}/build`, {}, cookieA)).status).toBe(404);
    // Even with a transaction B's session built and signed for its own card, A's card id is unknown to B's agent.
    const built = await chief.post<{ transaction: string }>(`/api/cards/${bCard.id}/build`, {}, cookieB);
    expect((await chief.post(`/api/cards/${aCard.id}/submit`, { signedTransaction: await signWire(built.body.transaction, B) }, cookieB)).status).toBe(404);
    expect((await chief.post(`/api/cards/${aCard.id}/reject`, { reason: "wrong" }, cookieB)).body).toEqual({ ok: false });
    expect((await chief.post(`/api/cards/${bCard.id}/reject`, { reason: "wrong" }, cookieA)).body).toEqual({ ok: false });
    const a = await chief.state(A.address);
    expect(a.cards.find((c) => c.id === aCard.id)?.status).toBe("open");
    expect(a.memory).toEqual([]);
    expect((await chief.state(B.address)).cards.find((c) => c.id === bCard.id)?.status).toBe("open");
  });

  it("naming the other wallet in a request body only ever starts a read-only peek, never its own agent", async () => {
    const before = (await chief.state(B.address)).timeline.length;
    const viaRunNow = await chief.post<{ agentName: string }>("/api/agent/run-now", { wallet: B.address }, cookieA);
    expect(viaRunNow.body.agentName).toBe(`peek-${B.address}`);
    const viaPeek = await chief.post<{ agentName: string }>("/api/peek", { address: B.address });
    expect(viaPeek.body.agentName).toBe(`peek-${B.address}`);
    expect((await chief.state(B.address)).timeline.length).toBe(before);
    // The owner's own Run now goes to the owner's own agent.
    expect((await chief.post<{ agentName: string }>("/api/agent/run-now", {}, cookieB)).body.agentName).toBe(B.address);
    expect((await chief.post<{ wallet: string }>("/api/agent/enroll", {}, cookieA)).body.wallet).toBe(A.address);
  });

  it("a cookie edited to name B, or with no signature, is no session at all", async () => {
    const [, value] = cookieA.split("=");
    const [, expires, mac] = value.split(".");
    for (const forged of [`chief_session=${B.address}.${expires}.${mac}`, `chief_session=${B.address}.${expires}.`, `chief_session=${B.address}`]) {
      expect((await chief.call("/api/me", { cookie: forged })).body).toEqual({ address: null });
      expect((await chief.post(`/api/cards/${stateB.cards[0].id}/build`, {}, forged)).status).toBe(401);
    }
  });

  it("a wallet's own agent is private: no session, or another wallet's, can read its live state, its runs or its watch", async () => {
    // Opening the live connection: refused without A's session, and with B's; A's own session gets A's state.
    await expect(chief.socket(A.address)).rejects.toThrow(/failed to open/);
    await expect(chief.socket(A.address, cookieB)).rejects.toThrow(/failed to open/);
    const mine = await chief.socket(A.address, cookieA);
    expect((await mine.waitState(() => true)).wallet).toBe(A.address);
    mine.close();
    // The same rule over HTTP: the agent route, a stored run, and what the watcher is doing for the wallet.
    expect((await chief.call(`/agents/chief-agent/${A.address}`)).status).toBe(403);
    const runId = stateA.lastRun!.id;
    expect((await chief.call(`/api/runs/${A.address}/${runId}`)).status).toBe(403);
    expect((await chief.call(`/api/runs/${A.address}/${runId}`, { cookie: cookieB })).status).toBe(403);
    expect((await chief.call(`/api/runs/${A.address}/${runId}`, { cookie: cookieA })).status).toBe(200);
    expect((await chief.call(`/api/watch/status?wallet=${A.address}`)).status).toBe(403);
    expect((await chief.call(`/api/watch/status?wallet=${A.address}`, { cookie: cookieA })).status).toBe(200);
    // The same agent named through paths the router reads the same way (empty path pieces are dropped): still refused.
    for (const p of [`/agents//chief-agent/${A.address}`, `/agents/chief-agent//${A.address}`, `//agents/chief-agent/${A.address}`, `/agents/chief-agent/${A.address}//`]) {
      await expect(chief.socketAt(p), p).rejects.toThrow(/failed to open/);
      await expect(chief.socketAt(p, cookieB), p).rejects.toThrow(/failed to open/);
      const r = await chief.call(p);
      // "//agents/..." is outside the Worker-first paths (/agents/*), so it never reaches the Worker: the static page
      // shell answers it, with no agent data. Every other spelling reaches the Worker and is refused there.
      if (p.startsWith("//")) expect([r.status, r.headers.get("content-type"), String(r.body).includes('id="root"')], p).toEqual([200, "text/html; charset=utf-8", true]);
      else expect(r.status, p).toBe(403);
    }
    // A name the router would pass on undecoded (a percent-encoded letter) is not an agent name at all: not found, even
    // with A's own session, so no spelling of the path opens an object other than the one the guard checked.
    const last = A.address.slice(-1);
    const encodedLast = `%${last.charCodeAt(0).toString(16).toUpperCase()}`;
    for (const p of [`/agents/chief-agent/${A.address.slice(0, -1)}${encodedLast}`, `/agents/chief-agent/peek-${A.address.slice(0, -1)}${encodedLast}`, `/agents/chief-agent/%70eek-${A.address}`]) {
      await expect(chief.socketAt(p, cookieA), p).rejects.toThrow(/failed to open/);
      expect((await chief.call(p, { cookie: cookieA })).status, p).toBe(404);
    }
    // Only the agents namespace pages use is served: the global objects behind other bindings are not reachable here.
    for (const p of ["/agents/budget/global", `/agents/watcher/${A.address}`, `/agents/shared-cache/${A.address}`]) {
      expect((await chief.call(p, { cookie: cookieA })).status, p).toBe(404);
    }
    // A read-only look at A's address is still open to anyone: it holds only public data.
    await chief.post("/api/peek", { address: A.address });
    const look = await chief.socket(`peek-${A.address}`);
    expect((await look.waitState(() => true)).memory).toEqual([]);
    look.close();
  });

  it("a page on another site cannot act or listen with the owner's cookie; the site's own pages can", async () => {
    const own = chief.url.origin;
    const order = { text: "tell me if SOL drops 10%" };
    const ordersPost = (headers: Record<string, string>) => chief.call("/api/orders", { method: "POST", body: order, cookie: cookieA, headers });
    const asked = world.claudeRequests.length;
    const foreign: Record<string, string>[] = [{ origin: "https://evil.example" }, { origin: "null" }, { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }, { origin: own, "sec-fetch-site": "cross-site" }];
    for (const headers of foreign) {
      const r = await ordersPost(headers);
      expect(r.status, JSON.stringify(headers)).toBe(403);
    }
    expect(world.claudeRequests.length).toBe(asked); // refused before the agent read the order
    expect((await chief.state(A.address)).orders ?? []).toEqual([]);
    // The site's own page (Origin is this site, Sec-Fetch-Site same-origin) reaches the route as before.
    const mine = await ordersPost({ origin: own, "sec-fetch-site": "same-origin" });
    expect(mine.status).not.toBe(403);
    expect(world.claudeRequests.length).toBeGreaterThan(asked);
    // The live connection: another site's page is refused even with A's cookie; A's own page connects.
    await expect(chief.socket(A.address, cookieA, { origin: "https://evil.example" })).rejects.toThrow(/failed to open/);
    await expect(chief.socket(A.address, cookieA, { "sec-fetch-site": "cross-site" })).rejects.toThrow(/failed to open/);
    expect((await chief.call(`/agents/chief-agent/${A.address}`, { cookie: cookieA, headers: { origin: "https://evil.example" } })).status).toBe(403);
    const ws = await chief.socket(A.address, cookieA, { origin: own, "sec-fetch-site": "same-origin" });
    expect((await ws.waitState(() => true)).wallet).toBe(A.address);
    ws.close();
  });

  it("forget with B's session changes only B's memory", async () => {
    const aRule = stateA.cards.find((c) => c.kind === "revoke" && c.status === "open")!;
    expect((await chief.post(`/api/cards/${aRule.id}/reject`, { reason: "not_now" }, cookieA)).body).toMatchObject({ ok: true });
    expect((await chief.post("/api/memory/forget", { key: "snooze:revoke" }, cookieB)).body).toEqual({ ok: true });
    expect((await chief.state(A.address)).memory.map((m) => m.key)).toEqual(["snooze:revoke"]);
  });
});
