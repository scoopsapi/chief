// Signing out, through the real Worker, two kinds. POST /api/auth/logout by default is this browser's only (the cookie
// cleared), as the page does by itself when the wallet switches account or goes away: another device stays signed in.
// With { everywhere: true } (the person pressing Sign out) every session of that wallet ends, on every device, a copied
// cookie included (its "sessions valid after" record, signedIn.ts); a new sign-in works again; another wallet is
// untouched; and a WebSocket open to the wallet's own agent is closed, not left streaming.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startChief, type Chief } from "./support/harness";
import { newKey } from "./support/keys";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";

const world = new World();
let chief: Chief;
beforeAll(async () => {
  chief = await startChief(world);
});
afterAll(() => chief?.close());

const me = async (cookie: string) => (await chief.call<{ address: string | null }>("/api/me", { cookie })).body.address;
const upgrade = { upgrade: "websocket", connection: "Upgrade", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13" };

describe("signing out", () => {
  it("this browser only, by default: its cookie is cleared, another device stays signed in, its socket stays open", async () => {
    const A = await newKey();
    await standardWallet(world, A.address);
    const phone = (await chief.signIn(A)).cookie;
    const laptop = (await chief.signIn(A)).cookie;
    const r = await chief.fetch(`/agents/chief-agent/${A.address}`, { cookie: phone, headers: upgrade });
    expect(r.status).toBe(101);
    const sock = (r as unknown as { webSocket: WebSocket & { accept(): void } }).webSocket;
    let closedWith: number | null = null;
    sock.addEventListener("close", (e) => void (closedWith = (e as CloseEvent).code));
    sock.accept();
    for (const body of [{}, { everywhere: false }, { everywhere: "yes" }]) {
      const out = await chief.post<{ ok: boolean; everywhere: boolean }>("/api/auth/logout", body, laptop);
      expect(out.body).toEqual({ ok: true, everywhere: false });
      expect(out.setCookie).toMatch(/^chief_session=; Path=\/; HttpOnly; SameSite=Strict; Max-Age=0/); // this browser's, cleared
    }
    expect(await me(phone)).toBe(A.address); // the phone is still signed in
    expect((await chief.call("/api/plan/state", { cookie: phone })).status).not.toBe(401);
    await new Promise((res) => setTimeout(res, 300));
    expect(closedWith).toBeNull(); // the phone's socket stays open
    sock.close();
  });

  it("everywhere: ends every session of the wallet, a copied cookie included; a new sign-in works; another wallet is untouched", async () => {
    const [A, B] = [await newKey(), await newKey()];
    for (const k of [A, B]) await standardWallet(world, k.address);
    const phone = (await chief.signIn(A)).cookie;
    const laptop = (await chief.signIn(A)).cookie;
    const copied = phone; // someone holding a copy of the phone's cookie
    const other = (await chief.signIn(B)).cookie;
    expect(await me(copied)).toBe(A.address);
    const out = await chief.post<{ ok: boolean }>("/api/auth/logout", { everywhere: true }, laptop);
    expect(out.body).toEqual({ ok: true, everywhere: true });
    for (const c of [phone, laptop, copied]) {
      expect(await me(c)).toBeNull();
      expect((await chief.call("/api/plan/state", { cookie: c })).status).toBe(401);
      expect((await chief.fetch(`/agents/chief-agent/${A.address}`, { cookie: c, headers: upgrade })).status).toBe(403);
    }
    expect(await me(other)).toBe(B.address); // B never signed out
    const again = (await chief.signIn(A)).cookie;
    expect(await me(again)).toBe(A.address);
    expect(await me(copied)).toBeNull(); // the old cookie stays over
  });

  it("closes a WebSocket open to the wallet's own agent", async () => {
    const A = await newKey();
    await standardWallet(world, A.address);
    const { cookie } = await chief.signIn(A);
    const r = await chief.fetch(`/agents/chief-agent/${A.address}`, { cookie, headers: upgrade });
    expect(r.status).toBe(101);
    const sock = (r as unknown as { webSocket: WebSocket & { accept(): void } }).webSocket;
    const closed = new Promise<{ code: number; reason: string }>((resolve) => sock.addEventListener("close", (e) => resolve({ code: (e as CloseEvent).code, reason: (e as CloseEvent).reason })));
    sock.accept();
    await chief.post("/api/auth/logout", { everywhere: true }, (await chief.signIn(A)).cookie);
    expect(await closed).toEqual({ code: 4401, reason: "signed out" });
  });

  it("without a session: answers ok and ends nothing", async () => {
    const A = await newKey();
    await standardWallet(world, A.address);
    const { cookie } = await chief.signIn(A);
    expect((await chief.post<{ ok: boolean }>("/api/auth/logout", { everywhere: true }, null)).body).toEqual({ ok: true, everywhere: false });
    expect(await me(cookie)).toBe(A.address);
  });
});
