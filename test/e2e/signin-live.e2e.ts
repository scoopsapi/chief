// Sign-in (Sign In With Solana and the signMessage fallback), enrolment and the first run, the live state stream over
// the agent WebSocket, and the agent's refusal of anything a client tries to write. The real Worker runs in workerd;
// CoinGecko, Helius, Jupiter and Claude are faked at the fetch level.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startChief, type Chief } from "./support/harness";
import { fallbackMessage, newKey, siwsMessage, signText, type Nonce } from "./support/keys";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";

let chief: Chief;
const world = new World();
beforeAll(async () => {
  chief = await startChief(world);
});
afterAll(() => chief?.close());

const nonce = async () => (await chief.post<Nonce>("/api/auth/nonce")).body;

describe("sign-in", () => {
  it("accepts a Sign In With Solana answer, sets an HttpOnly session cookie, and enrols the wallet", async () => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const { cookie, res } = await chief.signIn(key, "siws");
    expect(res.body.address).toBe(key.address);
    expect(res.setCookie).toMatch(/chief_session=.+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=604800/);
    expect(Date.parse(res.body.nextRunAt) - Date.now()).toBeGreaterThan(3500_000); // the hourly loop is scheduled
    expect((await chief.call("/api/me", { cookie })).body).toEqual({ address: key.address });
    expect((await chief.call("/api/me")).body).toEqual({ address: null });
  });

  it("accepts the signMessage fallback (Solflare's in-app browser) the same way", async () => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const { cookie } = await chief.signIn(key, "message");
    expect((await chief.call("/api/me", { cookie })).body).toEqual({ address: key.address });
  });

  it("refuses another domain, another address, a reused or forged nonce, an expired token and a wrong signature", async () => {
    const key = await newKey();
    const other = await newKey();
    const verify = (body: unknown) => chief.post<{ error: string }>("/api/auth/verify", body);

    let n = await nonce();
    let r = await verify({ address: key.address, ...(await signText(key, siwsMessage({ ...n, domain: "evil.example" }, key.address))), nonceToken: n.nonceToken });
    expect([r.status, r.body.error]).toEqual([401, "wrong domain"]);

    n = await nonce();
    r = await verify({ address: key.address, ...(await signText(key, siwsMessage(n, other.address))), nonceToken: n.nonceToken });
    expect([r.status, r.body.error]).toEqual([401, "wrong address"]);

    n = await nonce();
    const n2 = await nonce();
    r = await verify({ address: key.address, ...(await signText(key, siwsMessage(n, key.address))), nonceToken: n2.nonceToken });
    expect([r.status, r.body.error]).toEqual([401, "wrong nonce"]);

    n = await nonce();
    const [nn, , mac] = n.nonceToken.split(".");
    r = await verify({ address: key.address, ...(await signText(key, siwsMessage(n, key.address))), nonceToken: `${nn}.${Date.now() + 99_999_999}.${mac}` });
    expect([r.status, r.body.error]).toEqual([401, "sign-in request expired or invalid; try again"]);
    r = await verify({ address: key.address, ...(await signText(key, siwsMessage(n, key.address))), nonceToken: `${nn}.${Date.now() - 1000}.${mac}` });
    expect(r.status).toBe(401);

    n = await nonce();
    const forged = await signText(other, fallbackMessage(n, key.address)); // the right text, signed by someone else
    r = await verify({ address: key.address, ...forged, nonceToken: n.nonceToken });
    expect([r.status, r.body.error]).toEqual([401, "signature does not match"]);

    expect((await chief.post("/api/auth/verify", "not json")).status).toBe(400);
  });

  it("a signed answer signs in once: the same answer sent again is refused, and a fresh sign-in still works", async () => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const n = await nonce();
    const answer = { address: key.address, ...(await signText(key, siwsMessage(n, key.address))), nonceToken: n.nonceToken };
    const first = await chief.post<{ address: string }>("/api/auth/verify", answer);
    expect(first.status).toBe(200);
    expect(first.setCookie).toMatch(/chief_session=/);
    const again = await chief.post<{ error: string }>("/api/auth/verify", answer);
    expect([again.status, again.body.error]).toEqual([401, "this sign-in was already used; sign in again"]);
    expect(again.setCookie).toBeNull();
    // A refused answer (wrong signature) does not use up the nonce: the wallet's own answer to it still signs in.
    const n2 = await nonce();
    const other = await newKey();
    const wrong = await chief.post("/api/auth/verify", { address: key.address, ...(await signText(other, siwsMessage(n2, key.address))), nonceToken: n2.nonceToken });
    expect(wrong.status).toBe(401);
    const right = await chief.post("/api/auth/verify", { address: key.address, ...(await signText(key, siwsMessage(n2, key.address))), nonceToken: n2.nonceToken });
    expect(right.status).toBe(200);
    // TEST-ONLY: the claim sits in the shared cache's own storage, where its reads (and the hourly prune) see it.
    const ns = (await chief.mf.getDurableObjectNamespace("SharedCache")) as unknown as DurableObjectNamespace;
    const cache = ns.get(ns.idFromName("global")) as unknown as { get(k: string): Promise<{ value: string } | null> };
    expect((await cache.get(`signin-nonce:${n.nonce}`))?.value).toBe("claimed");
  });

  it("starts the first run about two seconds after sign-in, as the schedule (enrol)", async () => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const t0 = Date.now();
    const { state } = await chief.signInAndFirstRun(key);
    expect(state.wallet).toBe(key.address);
    expect(state.lastRun).toMatchObject({ trigger: "schedule", stage: "done", wallet: key.address });
    expect(Date.parse(state.lastRun!.startedAt) - t0).toBeGreaterThanOrEqual(1000);
    expect(state.cards.filter((c) => c.status === "open").map((c) => c.kind).sort()).toEqual(["exit", "reclaim", "revoke"]);
    expect(state.timeline[0]).toMatchObject({ runId: state.lastRun!.id, trigger: "schedule", cards: 3 });
    expect(state.nextRunAt).not.toBeNull();
  });

  it("logout (this browser only, the default) clears the cookie; the old cookie still names the wallet until it expires", async () => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const { cookie } = await chief.signIn(key);
    const out = await chief.post("/api/auth/logout", {}, cookie);
    expect(out.status).toBe(200);
    expect(out.setCookie).toMatch(/chief_session=; Path=\/; HttpOnly; SameSite=Strict; Max-Age=0/);
    expect((await chief.call("/api/me")).body).toEqual({ address: null });
    // The default sign-out is this browser's (the cookie is cleared there), as the page does by itself when the wallet
    // switches account: a copy kept elsewhere still names the wallet. Sign out everywhere is in signout.e2e.ts.
    expect((await chief.call("/api/me", { cookie })).body).toEqual({ address: key.address });
  });
});

describe("the live agent connection", () => {
  it("streams a run as it happens: running, each stage, calls waiting, then idle with the result", async () => {
    // A read-only look at a wallet nobody signed in with: its own "peek-" agent, watched before the run starts.
    const key = await newKey();
    await standardWallet(world, key.address);
    const ws = await chief.socket(`peek-${key.address}`);
    await ws.waitFrame((f) => f.type === "cf_agent_identity");
    const r = await chief.post<{ started: boolean; runId: string; agentName: string }>("/api/peek", { address: key.address });
    expect(r.body).toMatchObject({ started: true, agentName: `peek-${key.address}` });
    const done = await ws.waitState((s) => s.status === "idle" && s.lastRun?.id === r.body.runId);
    const running = ws.states.filter((s) => s.status === "running");
    const stages = [...new Set(running.map((s) => s.currentRun!.stage))];
    expect(stages).toEqual(["look", "detect", "decide", "build", "remember"]);
    expect(running.some((s) => (s.inFlight ?? []).length > 0)).toBe(true); // a call visibly waiting
    expect(running.some((s) => s.currentRun!.calls.length > 0)).toBe(true);
    expect(done.currentRun).toBeNull();
    expect(done.inFlight).toEqual([]);
    expect(done.lastRun).toMatchObject({ trigger: "peek", stage: "done" });
    expect(done.cards.filter((c) => c.status === "open").length).toBe(3);
    ws.close();
  });

  it("refuses a client's attempt to write state, and its attempts to call the agent's methods", async () => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const { cookie } = await chief.signInAndFirstRun(key);
    const before = await chief.state(key.address);
    const ws = await chief.socket(key.address, cookie);
    await ws.waitState(() => true);
    ws.send({ type: "cf_agent_state", state: { ...before, reclaimedLamports: 9e12, cards: [], memory: [{ key: "bar:reclaim", text: "x", why: "y", value: 0, createdAt: "" }] } });
    const err = await ws.waitFrame((f) => f.type === "cf_agent_state_error");
    expect(err.error).toBe("State update rejected");
    for (const method of ["forget", "cardSigned", "rejectCard", "enroll", "runNow", "rememberBuild"]) {
      ws.send({ type: "rpc", id: `x-${method}`, method, args: ["anything", "sig", 1] });
      const res = await ws.waitFrame((f) => f.type === "rpc" && f.id === `x-${method}`);
      expect(res.success).toBe(false);
    }
    const after = await chief.state(key.address);
    expect(after.reclaimedLamports).toBe(before.reclaimedLamports);
    expect(after.cards).toEqual(before.cards);
    expect(after.memory).toEqual(before.memory);
    // A plain HTTP request to the agent's URL changes nothing either.
    const http = await chief.fetch(`/agents/chief-agent/${key.address}`, { method: "POST", body: { type: "cf_agent_state", state: { ...before, cards: [] } } });
    expect(http.status).toBeGreaterThanOrEqual(400);
    expect((await chief.state(key.address)).cards).toEqual(before.cards);
    ws.close();
  });

  it("sends a newly connected page the current state at once", async () => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const { state, cookie } = await chief.signInAndFirstRun(key);
    const ws = await chief.socket(key.address, cookie);
    const first = await ws.waitState(() => true);
    expect(first.lastRun?.id).toBe(state.lastRun?.id);
    expect(first.cards.map((c) => c.id)).toEqual(state.cards.map((c) => c.id));
    ws.close();
  });
});

describe("no sample data in the live Worker", () => {
  it("never answers with the page's mock content; mock mode is a page-only switch (?mock=1)", async () => {
    const key = await newKey();
    await standardWallet(world, key.address);
    const { state } = await chief.signInAndFirstRun(key);
    const text = JSON.stringify(state);
    for (const s of ["KELPY", "dead accounts", "Sample data", "mock"]) expect(text).not.toContain(s);
    // The Worker ignores ?mock=1 entirely: the same live answers with or without it.
    expect((await chief.call("/api/me?mock=1")).body).toEqual({ address: null });
    const landing = await chief.fetch("/?mock=1");
    expect(landing.status).toBe(200);
    expect(await landing.text()).not.toContain("KELPY"); // the HTML shell carries no data; mock content lives in the page bundle
  });
});
