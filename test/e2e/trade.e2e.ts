// The Trade tab, end to end: a signed-in owner asks for a quote (the server reads the wallet, asks Jupiter, builds and
// checks the trade and keeps it), the test key signs it as a wallet would, and the server checks the signed bytes,
// sends them and records the trade in the owner's private agent. Plus what is refused.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChiefState } from "../../src/core/types";
import { startChief, type Chief } from "./support/harness";
import { newKey, signWire, type TestKey } from "./support/keys";
import { withExtraInstruction } from "./support/tx";
import { standardWallet, type Standard } from "./support/wallets";
import { ATTACKER, jupiterAnswerFor, JUP_MINT, World } from "./support/world";
import { USDC_MINT } from "../../src/core/jupiter";

let chief: Chief;
const world = new World();
beforeAll(async () => {
  chief = await startChief(world);
});
afterAll(() => chief?.close());

async function owner(): Promise<{ key: TestKey; w: Standard; cookie: string; state: ChiefState }> {
  const key = await newKey();
  const w = await standardWallet(world, key.address);
  const { cookie, state } = await chief.signInAndFirstRun(key);
  return { key, w, cookie, state };
}

type Quoted = { tradeId: string; transaction: string; quote: { inUi: number; outUi: number; minOutUi: number; priceImpactPct: number; route: string[] }; error?: string };
type Sent = { signature: string; confirmed: boolean; ok: boolean; error?: string; notSent?: boolean };

/** Jupiter answers a sale of `raw` JUP for USDC for this owner (the recorded route, moved onto the owner). */
async function jupiterSells(owner: string, raw: bigint) {
  const { answer, tables } = await jupiterAnswerFor(owner, raw, 0.2232);
  Object.assign(world.lookupTables, tables);
  const before = world.jupiter;
  world.jupiter = (q) => (q.get("inputMint") === JUP_MINT && q.get("outputMint") === USDC_MINT && q.get("taker") === owner && q.get("amount") === raw.toString() ? answer : before(q));
}

describe("the Trade tab", () => {
  it("sells part of a holding for USDC: quoted, signed, sent, and recorded in your private history", async () => {
    const { key, cookie } = await owner();
    const raw = 25_000_000n; // 25 of 100 JUP
    await jupiterSells(key.address, raw);
    const q = await chief.post<Quoted>("/api/trade/quote", { mint: JUP_MINT, side: "sell", quote: "USDC", amountRaw: raw.toString() }, cookie);
    expect(q.status, JSON.stringify(q.body)).toBe(200);
    expect(q.body.quote.inUi).toBe(25);
    const sent = world.sent.length;
    const r = await chief.post<Sent>("/api/trade/submit", { tradeId: q.body.tradeId, signedTransaction: await signWire(q.body.transaction, key) }, cookie);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ confirmed: true, ok: true });
    expect(world.sent.length).toBe(sent + 1);
    const s = await chief.state(key.address);
    expect(s.trades?.[0]).toMatchObject({ side: "sell", mint: JUP_MINT, quote: "USDC", inUi: 25, status: "confirmed", signature: r.body.signature });
    expect(s.timeline[0]).toMatchObject({ trigger: "trade" });
    expect(s.timeline[0].headline).toMatch(/^Sold 25 JUP for about .* USDC \(you signed it\)$/);
    // A quote is used once.
    const again = await chief.post<Sent>("/api/trade/submit", { tradeId: q.body.tradeId, signedTransaction: await signWire(q.body.transaction, key) }, cookie);
    expect(again.status).toBe(409);
  });

  it("unused quotes don't pile up: a new one clears those older than ten minutes (used ones too), and keeps the fresh", async () => {
    const { key, cookie } = await owner();
    const raw = 5_000_000n;
    await jupiterSells(key.address, raw);
    const old = JSON.stringify({ body: "{\"x\":1}", at: Date.now() - 11 * 60_000 });
    await chief.agentKv(key.address, "trade:old-unused", old);
    await chief.agentKv(key.address, "trade:old-used", JSON.stringify({ body: "{}", at: 0 }));
    await chief.agentKv(key.address, "trade:fresh-unused", JSON.stringify({ body: "{\"y\":1}", at: Date.now() - 60_000 }));
    const q = await chief.post<Quoted>("/api/trade/quote", { mint: JUP_MINT, side: "sell", quote: "USDC", amountRaw: raw.toString() }, cookie);
    expect(q.status, JSON.stringify(q.body)).toBe(200);
    expect(await chief.agentKv(key.address, "trade:old-unused")).toBeNull();
    expect(await chief.agentKv(key.address, "trade:old-used")).toBeNull();
    expect(await chief.agentKv(key.address, "trade:fresh-unused")).not.toBeNull();
    expect(await chief.agentKv(key.address, `trade:${q.body.tradeId}`)).not.toBeNull();
  });

  it("shows as the minimum the figure the signed swap enforces, not Jupiter's own", async () => {
    const { key, cookie } = await owner();
    const raw = 10_000_000n; // 10 JUP at $0.2232: 2.232 USDC quoted, 1% slippage
    const { answer, tables } = await jupiterAnswerFor(key.address, raw, 0.2232);
    // Jupiter's answer claims a higher minimum than its instruction enforces; the page must show the instruction's.
    answer.otherAmountThreshold = answer.outAmount;
    Object.assign(world.lookupTables, tables);
    const before = world.jupiter;
    world.jupiter = (q) => (q.get("taker") === key.address && q.get("amount") === raw.toString() ? answer : before(q));
    const q = await chief.post<Quoted>("/api/trade/quote", { mint: JUP_MINT, side: "sell", quote: "USDC", amountRaw: raw.toString() }, cookie);
    expect(q.status, JSON.stringify(q.body)).toBe(200);
    expect(q.body.quote.outUi).toBe(2.232);
    expect(q.body.quote.minOutUi).toBe(2.20968); // 2,232,000 less 1%, as the swap instruction says
  });

  it("refuses a signed trade with anything added, and sends nothing", async () => {
    const { key, cookie } = await owner();
    const raw = 10_000_000n;
    await jupiterSells(key.address, raw);
    const q = await chief.post<Quoted>("/api/trade/quote", { mint: JUP_MINT, side: "sell", quote: "USDC", amountRaw: raw.toString() }, cookie);
    expect(q.status).toBe(200);
    const sent = world.sent.length;
    const stolen = await withExtraInstruction(q.body.transaction, key, ATTACKER, world.lookupTables);
    const r = await chief.post<Sent>("/api/trade/submit", { tradeId: q.body.tradeId, signedTransaction: stolen }, cookie);
    expect(r.status).toBe(403);
    expect(r.body.notSent).toBe(true);
    expect(world.sent.length).toBe(sent);
  });

  it("only for your own signed-in wallet, only tokens you hold, never more than you hold", async () => {
    const { cookie } = await owner();
    expect((await chief.post("/api/trade/quote", { mint: JUP_MINT, side: "sell", quote: "USDC", amountRaw: "1000000" })).status).toBe(401);
    const notHeld = await chief.post<{ error: string }>("/api/trade/quote", { mint: "So11111111111111111111111111111111111111112", side: "buy", quote: "USDC", amountRaw: "1000000" }, cookie);
    expect(notHeld.status).toBe(422);
    const tooMuch = await chief.post<{ error: string }>("/api/trade/quote", { mint: JUP_MINT, side: "sell", quote: "USDC", amountRaw: "999000000" }, cookie);
    expect(tooMuch.status).toBe(422);
    expect(tooMuch.body.error).toMatch(/don't hold that much/);
    expect((await chief.post("/api/trade/submit", { tradeId: "nope", signedTransaction: "AA==" }, cookie)).status).toBe(409);
  });
});
