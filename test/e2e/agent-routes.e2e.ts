// The agents route, through the real Worker: only exactly /agents/chief-agent/<name> reaches an agent; anything after
// the name (the agents library's "/sub/<class>/<name>" child routing above all) is 404 before any object is asked; and
// the agent itself refuses every child agent (onBeforeSubAgent), in case a request ever reached it.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_WALLET } from "../../src/web/config";
import { startChief, type Chief } from "./support/harness";
import { newKey } from "./support/keys";
import { World } from "./support/world";

let chief: Chief;
beforeAll(async () => {
  chief = await startChief(new World());
});
afterAll(() => chief?.close());

const upgrade = { upgrade: "websocket", connection: "Upgrade", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13" };

describe("the agents route", () => {
  it("refuses anything after the agent's name: child agents (/sub/...), extra pieces, by HTTP or WebSocket", async () => {
    const peek = `peek-${(await newKey()).address}`;
    for (const path of [
      `/agents/chief-agent/${DEMO_WALLET}/sub/chief-agent/anything`,
      `/agents/chief-agent/${peek}/sub/chief-agent/child-1`,
      `/agents/chief-agent/${peek}/sub/watcher/x`,
      `/agents/chief-agent/${DEMO_WALLET}/extra`,
      `/agents/chief-agent//${DEMO_WALLET}/sub/chief-agent/x`,
      `/agents/chief-agent/${DEMO_WALLET}/sub`,
    ]) {
      for (const headers of [undefined, upgrade]) {
        const r = await chief.fetch(path, { headers });
        expect(r.status, `${path} ${headers ? "ws" : "http"}`).toBe(404);
      }
    }
  });

  it("still opens exactly /agents/chief-agent/<name> (a WebSocket to an example wallet's agent)", async () => {
    const r = await chief.fetch(`/agents/chief-agent/${DEMO_WALLET}`, { headers: upgrade });
    expect(r.status).toBe(101);
    (r as unknown as { webSocket?: { accept(): void; close(): void } }).webSocket?.accept();
    (r as unknown as { webSocket?: { close(): void } }).webSocket?.close();
  });

  it("the agent refuses every child agent itself (onBeforeSubAgent)", async () => {
    const ns = (await chief.mf.getDurableObjectNamespace("ChiefAgent")) as unknown as DurableObjectNamespace;
    const stub = ns.get(ns.idFromName(DEMO_WALLET));
    const url = `https://chief.test/agents/chief-agent/${DEMO_WALLET}/sub/chief-agent/child`;
    const named = { "x-partykit-room": DEMO_WALLET, "x-partykit-namespace": "chief-agent" };
    expect((await stub.fetch(url, { headers: named })).status).toBe(404);
    // A WebSocket is answered the library's way: upgraded only to be closed at once with 4000 + 404 (no child made).
    const ws = await stub.fetch(url, { headers: { ...upgrade, ...named } });
    expect(ws.status).toBe(101);
    const sock = (ws as unknown as { webSocket: WebSocket & { accept(): void } }).webSocket;
    const closed = new Promise<{ code: number; reason: string }>((resolve) => sock.addEventListener("close", (e) => resolve({ code: (e as CloseEvent).code, reason: (e as CloseEvent).reason })));
    sock.accept();
    expect(await closed).toEqual({ code: 4404, reason: "Sub-agent connection rejected (404)" });
  });
});

describe("a card id with a malformed %", () => {
  it("is the caller's mistake: 400, never a 502 \"outside service\" answer", async () => {
    const key = await newKey();
    const { cookie } = await chief.signIn(key);
    for (const id of ["%", "%E0%A4%A", "abc%zz"]) {
      const r = await chief.post<{ error: string }>(`/api/cards/${id}/build`, {}, cookie);
      expect(r.status, id).toBe(400);
      expect(r.body.error, id).toBe("that is not a card id");
    }
    // A well-formed id that isn't a card is still "not found", as before.
    expect((await chief.post(`/api/cards/no-such-card/build`, {}, cookie)).status).toBe(404);
  });
});
