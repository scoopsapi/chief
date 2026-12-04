// Every Solana RPC request on the Danger Zone path has a time limit, and a read that times out is asked once more; a
// request that sets its own signal (sendAndWatch) keeps it. Plus the desk: a buy whose outside call fails is tried
// again on the next pass, never marked missed at once and never bought twice.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACCEPT_PHRASE, ACCEPT_VERSION } from "../src/core/follow/contract";
import { Desk, type DeskStore } from "../src/core/follow/desk";
import { createTimedSolanaRpc, timedTransport } from "../src/core/follow/timedRpc";
import { FakeDeskWorld, pushEvent, setUpOneByOne } from "./e2e/support/follow";
import { newKey, signWire } from "./e2e/support/keys";

type Call = { payload: unknown; signal?: AbortSignal };
/** A transport that answers from `answers` in order ("hang" never answers, but stops when its signal aborts). */
function fakeTransport(answers: ("hang" | "ok" | Error)[]) {
  const calls: Call[] = [];
  const t = (config: Call) => {
    calls.push(config);
    const a = answers.shift() ?? "ok";
    if (a === "ok") return Promise.resolve({ jsonrpc: "2.0", id: 1, result: 42 });
    if (a instanceof Error) return Promise.reject(a);
    return new Promise((_, reject) => config.signal?.addEventListener("abort", () => reject(config.signal!.reason)));
  };
  return { t: t as never, calls };
}

describe("timed RPC transport", () => {
  it("gives a request with no signal a time limit, and asks a timed-out read once more", async () => {
    const f = fakeTransport(["hang", "ok"]);
    const r = await timedTransport(f.t, { timeoutMs: 30 })({ payload: { method: "getAccountInfo" } });
    expect(r).toMatchObject({ result: 42 });
    expect(f.calls).toHaveLength(2);
    expect(f.calls.every((c) => c.signal instanceof AbortSignal)).toBe(true);
  });
  it("ends a read that never answers with a plain error after its tries", async () => {
    const f = fakeTransport(["hang", "hang", "ok"]);
    await expect(timedTransport(f.t, { timeoutMs: 30 })({ payload: { method: "getSlot" } })).rejects.toThrow("Solana's RPC did not answer getSlot within 0 s (asked 2 times)");
    expect(f.calls).toHaveLength(2);
  });
  it("never resends a transaction itself, and keeps a caller's own signal as it is", async () => {
    const f = fakeTransport(["hang"]);
    await expect(timedTransport(f.t, { timeoutMs: 30 })({ payload: { method: "sendTransaction" } })).rejects.toThrow(/did not answer sendTransaction/);
    expect(f.calls).toHaveLength(1);
    const g = fakeTransport(["ok"]);
    const own = new AbortController().signal;
    await timedTransport(g.t, { timeoutMs: 30 })({ payload: { method: "sendTransaction" }, signal: own });
    expect(g.calls[0].signal).toBe(own);
  });
  it("passes other errors through untouched, without asking again", async () => {
    const f = fakeTransport([new Error("node refused it")]);
    await expect(timedTransport(f.t, { timeoutMs: 30 })({ payload: { method: "getSlot" } })).rejects.toThrow("node refused it");
    expect(f.calls).toHaveLength(1);
  });

  describe("over HTTP, against a server that never answers", () => {
    let server: Server;
    let url = "";
    let hits = 0;
    beforeAll(async () => {
      server = createServer(() => {
        hits++; // never answers
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(() => {
      server.closeAllConnections();
      server.close();
    });
    it("ends with a plain error instead of waiting forever", async () => {
      const rpc = createTimedSolanaRpc(url, { timeoutMs: 150 });
      const t = Date.now();
      await expect(rpc.getSlot().send()).rejects.toThrow("Solana's RPC did not answer getSlot within 0 s (asked 2 times)");
      expect(Date.now() - t).toBeLessThan(2_000);
      expect(hits).toBe(2);
    });
  });
});

class MapStore implements DeskStore {
  m = new Map<string, string>();
  get(k: string) {
    return this.m.get(k) ?? null;
  }
  put(k: string, v: string) {
    this.m.set(k, v);
  }
}

describe("the desk, when an outside call fails", () => {
  it("keeps a buy queued with one note and tries it again on the next pass", async () => {
    const w = await FakeDeskWorld.create();
    const owner = await newKey();
    const desk = new Desk(new MapStore(), w, w.chain(), owner.address);
    await desk.accept(ACCEPT_VERSION, ACCEPT_PHRASE);
    await setUpOneByOne(desk, owner, (t) => signWire(t, owner), (t) => w.simulateNow(t));
    const real = w.mintAccount.bind(w);
    let fails = 2;
    w.mintAccount = async () => {
      if (fails-- > 0) throw new Error("Solana's RPC did not answer getAccountInfo within 10 s (asked 2 times)");
      return real();
    };
    await desk.onEvents([pushEvent("opened", 160)]);
    await desk.tick();
    let rows = desk.state().journal.filter((e) => e.ticketId.startsWith("tk:160"));
    expect(rows).toEqual([expect.objectContaining({ state: "note", side: "buy" })]);
    expect(rows[0].why).toMatch(/^an outside service failed \(Solana's RPC did not answer getAccountInfo/);
    await desk.tick(); // fails again: still one note
    expect(desk.state().journal.filter((e) => e.ticketId.startsWith("tk:160"))).toHaveLength(1);
    await desk.tick();
    rows = desk.state().journal.filter((e) => e.ticketId.startsWith("tk:160"));
    expect(rows[0]).toMatchObject({ state: "landed" });
    expect(w.sent.filter((x) => x.effect?.kind === "swap")).toHaveLength(1);
  });
});
