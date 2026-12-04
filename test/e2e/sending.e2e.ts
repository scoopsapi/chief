// Sending, when the connection to Solana misbehaves. A trade or card is sent at most once: two taps, or a retry while
// the first is on its way, never send it twice. Only a refusal by Solana itself is reported as "not sent"; a lost answer
// or a failed status read never is, because the transaction may have gone out.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Card, ChiefState } from "../../src/core/types";
import { USDC_MINT } from "../../src/core/jupiter";
import { startChief, type Chief } from "./support/harness";
import { newKey, signWire, type TestKey } from "./support/keys";
import { JUP_PRICE, standardWallet } from "./support/wallets";
import { JUP_MINT, jupiterRoute, signatureOf, World } from "./support/world";

let chief: Chief;
const world = new World();
beforeAll(async () => {
  chief = await startChief(world);
});
afterAll(() => chief?.close());
beforeEach(() => {
  world.sendFaults = [];
  world.statusFaults = 0;
  world.sendHangs = 0;
  world.statusHangs = 0;
  world.landErr = null;
});

type Quoted = { tradeId: string; transaction: string };
type Sent = { signature: string; confirmed?: boolean; ok?: boolean; unknown?: boolean; error?: string; notSent?: boolean };

async function owner(): Promise<{ key: TestKey; cookie: string; state: ChiefState }> {
  const key = await newKey();
  await standardWallet(world, key.address);
  const { cookie, state } = await chief.signInAndFirstRun(key);
  return { key, cookie, state };
}

/** A quoted and signed sale of 10 JUP for USDC, ready to submit. */
async function signedSale(key: TestKey, cookie: string) {
  const raw = 10_000_000n;
  const { answer, tables } = await jupiterRoute(key.address, JUP_MINT, USDC_MINT, raw, BigInt(Math.floor(10 * JUP_PRICE * 1e6)));
  Object.assign(world.lookupTables, tables);
  const before = world.jupiter;
  world.jupiter = (q) => (q.get("inputMint") === JUP_MINT && q.get("taker") === key.address && q.get("amount") === raw.toString() ? answer : before(q));
  const q = await chief.post<Quoted>("/api/trade/quote", { mint: JUP_MINT, side: "sell", quote: "USDC", amountRaw: raw.toString() }, cookie);
  expect(q.status, JSON.stringify(q.body)).toBe(200);
  return { tradeId: q.body.tradeId, signed: await signWire(q.body.transaction, key) };
}

const submitTrade = (cookie: string, s: { tradeId: string; signed: string }) => chief.post<Sent>("/api/trade/submit", { tradeId: s.tradeId, signedTransaction: s.signed }, cookie);

describe("a trade is sent at most once, and its outcome is never misreported", () => {
  it("two taps at once: one is sent, the other refused, and it is not called 'not sent'", async () => {
    const { key, cookie } = await owner();
    const s = await signedSale(key, cookie);
    const sent = world.sent.length;
    const [a, b] = await Promise.all([submitTrade(cookie, s), submitTrade(cookie, s)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(world.sent.length).toBe(sent + 1);
    const refused = a.status === 409 ? a : b;
    expect(refused.body.notSent).toBeUndefined();
    expect(refused.body.error).toMatch(/check your wallet's activity/);
  });

  it("the answer to the send is lost, but it went out: watched until it confirms, reported as done", async () => {
    const { key, cookie } = await owner();
    const s = await signedSale(key, cookie);
    world.sendFaults = ["answer-lost"];
    const r = await submitTrade(cookie, s);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ confirmed: true, ok: true, signature: signatureOf(s.signed) });
    expect((await submitTrade(cookie, s)).status).toBe(409);
  });

  it("status reads fail for a while: still watched, still reported as done (no 'outside service' error)", async () => {
    const { key, cookie } = await owner();
    const s = await signedSale(key, cookie);
    world.statusFaults = 3;
    const r = await submitTrade(cookie, s);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ confirmed: true, ok: true });
  });

  it("a status read never answers: it times out, watching goes on, and the trade is reported as done", { timeout: 60_000 }, async () => {
    const { key, cookie } = await owner();
    const s = await signedSale(key, cookie);
    world.statusHangs = 1; // the first status read never answers
    const t0 = Date.now();
    const r = await submitTrade(cookie, s);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ confirmed: true, ok: true, signature: signatureOf(s.signed) });
    expect(Date.now() - t0).toBeLessThan(30_000); // one 5 s time limit and a few 2 s waits
  });

  it("the send never answers: it times out, and the trade ends 'unknown' with its signature within a bounded time", { timeout: 85_000 }, async () => {
    const { key, cookie } = await owner();
    const s = await signedSale(key, cookie);
    world.sendHangs = 1;
    const sent = world.sent.length;
    const t0 = Date.now();
    const r = await submitTrade(cookie, s);
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    expect(r.body).toMatchObject({ confirmed: false, unknown: true, signature: signatureOf(s.signed) });
    expect(r.body.notSent).toBeUndefined();
    expect(Date.now() - t0).toBeLessThan(70_000); // the 15 s send limit, then about 30 s of watching
    expect(world.sent.length).toBe(sent);
    expect((await submitTrade(cookie, s)).status).toBe(409);
  });

  it("the send fails in a way that can't tell whether it went out: 'unknown' with its signature, and the quote can't be sent again", async () => {
    const { key, cookie } = await owner();
    const s = await signedSale(key, cookie);
    world.sendFaults = ["http-error"];
    const sent = world.sent.length;
    const r = await submitTrade(cookie, s);
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    expect(r.body).toMatchObject({ confirmed: false, unknown: true, signature: signatureOf(s.signed) });
    expect(r.body.notSent).toBeUndefined();
    expect((await submitTrade(cookie, s)).status).toBe(409);
    expect(world.sent.length).toBe(sent);
    expect((await chief.state(key.address)).trades?.[0]).toMatchObject({ status: "sent", signature: signatureOf(s.signed) });
  });

  it("Solana refuses it outright (preflight): 'not sent', and nothing went out", async () => {
    const { key, cookie } = await owner();
    const s = await signedSale(key, cookie);
    world.sendFaults = ["refused"];
    const sent = world.sent.length;
    const r = await submitTrade(cookie, s);
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.notSent).toBe(true);
    expect(world.sent.length).toBe(sent);
  });
});

describe("a card is sent at most once, and its outcome is never misreported", () => {
  const reclaim = (s: ChiefState): Card => s.cards.find((c) => c.status === "open" && c.kind === "reclaim")!;
  async function signedCard(key: TestKey, cookie: string, card: Card) {
    const built = await chief.post<{ transaction: string }>(`/api/cards/${card.id}/build`, {}, cookie);
    expect(built.status, JSON.stringify(built.body)).toBe(200);
    return signWire(built.body.transaction, key);
  }
  const submitCard = (cookie: string, card: Card, signed: string) => chief.post<Sent>(`/api/cards/${card.id}/submit`, { signedTransaction: signed }, cookie);

  it("two taps at once: one is sent, the other refused", async () => {
    const { key, cookie, state } = await owner();
    const card = reclaim(state);
    const signed = await signedCard(key, cookie, card);
    const sent = world.sent.length;
    const [a, b] = await Promise.all([submitCard(cookie, card, signed), submitCard(cookie, card, signed)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(world.sent.length).toBe(sent + 1);
  });

  it("Solana refuses it outright: 'not sent', and the card can be signed again and goes through", async () => {
    const { key, cookie, state } = await owner();
    const card = reclaim(state);
    world.sendFaults = ["refused"];
    const first = await submitCard(cookie, card, await signedCard(key, cookie, card));
    expect(first.status, JSON.stringify(first.body)).toBe(422);
    expect(first.body.notSent).toBe(true);
    const again = await submitCard(cookie, card, await signedCard(key, cookie, card));
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body).toMatchObject({ confirmed: true, ok: true });
  });

  it("unknown whether it went out: 'unknown', and a second send of the card is held back", async () => {
    const { key, cookie, state } = await owner();
    const card = reclaim(state);
    world.sendFaults = ["http-error"];
    const r = await submitCard(cookie, card, await signedCard(key, cookie, card));
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    expect(r.body).toMatchObject({ confirmed: false, unknown: true });
    const again = await submitCard(cookie, card, await signedCard(key, cookie, card));
    expect(again.status).toBe(409);
    expect(again.body.notSent).toBeUndefined();
  });
});
