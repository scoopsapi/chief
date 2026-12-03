// The Trade tab against SOL, end to end: the server wraps and unwraps SOL itself around Jupiter's swap, so these tests
// read what it built instruction by instruction (one transfer of exactly the amount, into your own wrapped SOL account,
// closed back to you) and then try what an attacker would: send the SOL elsewhere, take more, keep the wrapped SOL open,
// a Jupiter answer that pays someone else or short-changes you, another wallet's trade, the same trade twice.
import { address, AccountRole, type Instruction } from "@solana/kit";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WSOL } from "../../src/core/trade";
import { startChief, type Chief } from "./support/harness";
import { newKey, signWire, type TestKey } from "./support/keys";
import { describeTx, withInstructions } from "./support/tx";
import { JUP_PRICE, standardWallet } from "./support/wallets";
import { ata, ATTACKER, JUP_MINT, jupiterRoute, World } from "./support/world";

const SYSTEM = "11111111111111111111111111111111";
const TOKEN = TOKEN_PROGRAM_ADDRESS as string;
const JUPITER = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const SOL_USD = 140; // the fake world's SOL price

let chief: Chief;
const world = new World();
beforeAll(async () => {
  chief = await startChief(world);
});
afterAll(() => chief?.close());

type Quoted = { tradeId: string; transaction: string; quote: { inUi: number; outUi: number; minOutUi: number }; error?: string };
type Sent = { signature: string; confirmed: boolean; ok: boolean; error?: string; notSent?: boolean };

async function owner(): Promise<{ key: TestKey; cookie: string; wsol: string }> {
  const key = await newKey();
  await standardWallet(world, key.address);
  const { cookie } = await chief.signInAndFirstRun(key);
  return { key, cookie, wsol: await ata(key.address, WSOL) };
}

/** Jupiter answers this one swap for this owner with `answer` (by default the honest route at CoinGecko's prices). */
async function jupiterAnswers(who: string, inMint: string, outMint: string, inRaw: bigint, outRaw: bigint, edit: (text: string) => string = (t) => t) {
  const { answer, tables } = await jupiterRoute(who, inMint, outMint, inRaw, outRaw);
  const edited = JSON.parse(edit(JSON.stringify(answer)));
  Object.assign(world.lookupTables, tables);
  const before = world.jupiter;
  world.jupiter = (q) => (q.get("inputMint") === inMint && q.get("outputMint") === outMint && q.get("taker") === who && q.get("amount") === inRaw.toString() ? edited : before(q));
}

const solForJup = (jupRaw: bigint) => BigInt(Math.floor((Number(jupRaw) / 1e6) * (JUP_PRICE / SOL_USD) * 1e9));
const jupForSol = (lamports: bigint) => BigInt(Math.floor((Number(lamports) / 1e9) * (SOL_USD / JUP_PRICE) * 1e6));

const isTransfer = (i: { program: string; data: Uint8Array }) => i.program === SYSTEM && i.data.length >= 12 && new DataView(i.data.buffer, i.data.byteOffset).getUint32(0, true) === 2;
const lamportsOf = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset).getBigUint64(4, true);

async function quote(cookie: string, side: "sell" | "buy", amountRaw: bigint) {
  return chief.post<Quoted>("/api/trade/quote", { mint: JUP_MINT, side, quote: "SOL", amountRaw: amountRaw.toString() }, cookie);
}

describe("trading against SOL: the server's own wrapping", () => {
  it("sells part of a holding for SOL: the swap pays your own wrapped SOL account, which is closed back to you", async () => {
    const { key, cookie, wsol } = await owner();
    const raw = 25_000_000n; // 25 of 100 JUP
    await jupiterAnswers(key.address, JUP_MINT, WSOL, raw, solForJup(raw));
    const q = await quote(cookie, "sell", raw);
    expect(q.status, JSON.stringify(q.body)).toBe(200);

    const d = describeTx(q.body.transaction, world.lookupTables);
    expect(d.feePayer).toBe(key.address);
    expect(d.ixs.filter((i) => i.program === SYSTEM)).toHaveLength(0); // a sale moves no SOL of yours
    const swapAt = d.ixs.findIndex((i) => i.name === "Jupiter");
    expect(swapAt).toBeGreaterThan(-1);
    expect(d.ixs[swapAt].accounts).toContain(wsol);
    expect(d.ixs[swapAt].accounts).not.toContain(ATTACKER);
    const closes = d.ixs.filter((i) => i.name === "CloseAccount");
    expect(closes).toHaveLength(1);
    expect(closes[0].accounts).toEqual([wsol, key.address, key.address]); // closed to you, on your authority
    expect(d.ixs.indexOf(closes[0])).toBeGreaterThan(swapAt);

    const r = await chief.post<Sent>("/api/trade/submit", { tradeId: q.body.tradeId, signedTransaction: await signWire(q.body.transaction, key) }, cookie);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ confirmed: true, ok: true });
    expect((await chief.state(key.address)).trades?.[0]).toMatchObject({ side: "sell", quote: "SOL", inUi: 25, status: "confirmed" });
  });

  it("buys with SOL: one transfer of exactly the amount, from you to your own wrapped SOL account, closed back to you; sent once", async () => {
    const { key, cookie, wsol } = await owner();
    const lamports = 50_000_000n; // 0.05 SOL
    await jupiterAnswers(key.address, WSOL, JUP_MINT, lamports, jupForSol(lamports));
    const q = await quote(cookie, "buy", lamports);
    expect(q.status, JSON.stringify(q.body)).toBe(200);

    const d = describeTx(q.body.transaction, world.lookupTables);
    expect(d.ixs.filter((i) => i.program === SYSTEM && !isTransfer(i))).toHaveLength(0);
    const transfers = d.ixs.filter(isTransfer);
    expect(transfers).toHaveLength(1);
    expect(transfers[0].accounts).toEqual([key.address, wsol]);
    expect(lamportsOf(transfers[0].data)).toBe(lamports);
    const at = (name: string) => d.ixs.findIndex((i) => i.name === name);
    const sync = d.ixs.find((i) => i.name === "SyncNative");
    expect(sync?.accounts).toEqual([wsol]);
    expect(d.ixs.indexOf(transfers[0])).toBeLessThan(at("SyncNative"));
    expect(at("SyncNative")).toBeLessThan(at("Jupiter"));
    const closes = d.ixs.filter((i) => i.name === "CloseAccount");
    expect(closes).toHaveLength(1);
    expect(closes[0].accounts).toEqual([wsol, key.address, key.address]);
    expect(d.ixs.indexOf(closes[0])).toBeGreaterThan(at("Jupiter"));
    expect(d.ixs.flatMap((i) => i.accounts)).not.toContain(ATTACKER);

    const signed = await signWire(q.body.transaction, key);
    const sent = world.sent.length;
    const r = await chief.post<Sent>("/api/trade/submit", { tradeId: q.body.tradeId, signedTransaction: signed }, cookie);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ confirmed: true, ok: true });
    expect(world.sent.length).toBe(sent + 1);
    expect((await chief.state(key.address)).trades?.[0]).toMatchObject({ side: "buy", quote: "SOL", inUi: 0.05, status: "confirmed" });
    // The same signed trade again is refused, and nothing more is sent.
    const again = await chief.post<Sent>("/api/trade/submit", { tradeId: q.body.tradeId, signedTransaction: signed }, cookie);
    expect(again.status).toBe(409);
    expect(world.sent.length).toBe(sent + 1);
  });
});

describe("what an attacker might change in a signed SOL trade is refused, and nothing is sent", () => {
  type Ctx = { owner: string; wsol: string; theirWsol: string };
  // The attacker can't sign, so their account goes in as a plain account (decompiling marks the owner a signer everywhere).
  const plain = (role: AccountRole) => (role === AccountRole.WRITABLE_SIGNER ? AccountRole.WRITABLE : role === AccountRole.READONLY_SIGNER ? AccountRole.READONLY : role);
  const retarget = (ix: Instruction, index: number, to: string): Instruction => ({ ...ix, accounts: ix.accounts!.map((a, i) => (i === index ? { address: address(to), role: plain(a.role) } : a)) });
  const isSys = (ix: Instruction) => ix.programAddress === SYSTEM;
  const isClose = (ix: Instruction) => ix.programAddress === TOKEN && ix.data?.[0] === 9;
  const transferIx = (from: string, to: string, lamports: bigint): Instruction => {
    const data = new Uint8Array(12);
    const v = new DataView(data.buffer);
    v.setUint32(0, 2, true);
    v.setBigUint64(4, lamports, true);
    return { programAddress: address(SYSTEM), accounts: [{ address: address(from), role: AccountRole.WRITABLE_SIGNER }, { address: address(to), role: AccountRole.WRITABLE }], data };
  };

  const attacks: { name: string; side: "sell" | "buy"; change: (ixs: Instruction[], c: Ctx) => Instruction[] }[] = [
    { name: "the SOL transfer sent to the attacker", side: "buy", change: (ixs) => ixs.map((ix) => (isSys(ix) ? retarget(ix, 1, ATTACKER) : ix)) },
    {
      name: "the SOL transfer raised to 1 SOL",
      side: "buy",
      change: (ixs) =>
        ixs.map((ix) => {
          if (!isSys(ix)) return ix;
          const data = Uint8Array.from(ix.data!);
          new DataView(data.buffer).setBigUint64(4, 1_000_000_000n, true);
          return { ...ix, data };
        }),
    },
    { name: "the wrapped SOL closed to the attacker (buy)", side: "buy", change: (ixs) => ixs.map((ix) => (isClose(ix) ? retarget(ix, 1, ATTACKER) : ix)) },
    { name: "the wrapped SOL closed to the attacker (sell)", side: "sell", change: (ixs) => ixs.map((ix) => (isClose(ix) ? retarget(ix, 1, ATTACKER) : ix)) },
    { name: "the wrapped SOL left open (no close)", side: "buy", change: (ixs) => ixs.filter((ix) => !isClose(ix)) },
    { name: "a second transfer to the attacker", side: "sell", change: (ixs, c) => [...ixs, transferIx(c.owner, ATTACKER, 100_000_000n)] },
    {
      name: "the swap paying the attacker's wrapped SOL account",
      side: "sell",
      change: (ixs, c) => ixs.map((ix) => (ix.programAddress === JUPITER ? { ...ix, accounts: ix.accounts!.map((a) => (a.address === c.wsol ? { ...a, address: address(c.theirWsol) } : a)) } : ix)),
    },
  ];

  for (const atk of attacks) {
    it(atk.name, async () => {
      const { key, cookie, wsol } = await owner();
      const raw = atk.side === "buy" ? 40_000_000n : 20_000_000n;
      await jupiterAnswers(key.address, atk.side === "buy" ? WSOL : JUP_MINT, atk.side === "buy" ? JUP_MINT : WSOL, raw, atk.side === "buy" ? jupForSol(raw) : solForJup(raw));
      const q = await quote(cookie, atk.side, raw);
      expect(q.status, JSON.stringify(q.body)).toBe(200);
      const ctx: Ctx = { owner: key.address, wsol, theirWsol: await ata(ATTACKER, WSOL) };
      let changedSomething = false;
      const forged = await withInstructions(q.body.transaction, key, world.lookupTables, (ixs) => {
        const out = atk.change(ixs, ctx);
        changedSomething = JSON.stringify(out, (_k, v) => (v instanceof Uint8Array ? [...v] : v)) !== JSON.stringify(ixs, (_k, v) => (v instanceof Uint8Array ? [...v] : v));
        return out;
      });
      expect(changedSomething, "the attack must actually change the transaction").toBe(true);
      const sent = world.sent.length;
      const r = await chief.post<Sent>("/api/trade/submit", { tradeId: q.body.tradeId, signedTransaction: forged }, cookie);
      expect(r.status, JSON.stringify(r.body)).toBe(403);
      expect(r.body.notSent).toBe(true);
      expect(world.sent.length).toBe(sent);
    });
  }
});

describe("a Jupiter answer that would pay someone else or short-change you is refused before you see it", () => {
  it("a route whose output goes to the attacker's wrapped SOL account", async () => {
    const { key, cookie, wsol } = await owner();
    const raw = 20_000_000n;
    const theirs = await ata(ATTACKER, WSOL);
    await jupiterAnswers(key.address, JUP_MINT, WSOL, raw, solForJup(raw), (t) => t.split(wsol).join(theirs));
    const q = await quote(cookie, "sell", raw);
    expect(q.status, JSON.stringify(q.body)).toBe(422);
    expect(q.body.tradeId).toBeUndefined();
  });

  it("a route paying 20% less than CoinGecko's prices say", async () => {
    const { key, cookie } = await owner();
    const lamports = 40_000_000n;
    await jupiterAnswers(key.address, WSOL, JUP_MINT, lamports, (jupForSol(lamports) * 80n) / 100n);
    const q = await quote(cookie, "buy", lamports);
    expect(q.status, JSON.stringify(q.body)).toBe(422);
    expect(q.body.tradeId).toBeUndefined();
  });

  it("spending more SOL than the wallet can while keeping 0.01 SOL for fees", async () => {
    const { cookie } = await owner(); // the standard wallet holds 1.5 SOL
    const q = await quote(cookie, "buy", 1_500_000_000n);
    expect(q.status).toBe(422);
  });
});

describe("one wallet can never use another's trade", () => {
  it("B, signed in, cannot submit A's quoted trade (even with A's own signature on it)", async () => {
    const a = await owner();
    const b = await owner();
    const lamports = 30_000_000n;
    await jupiterAnswers(a.key.address, WSOL, JUP_MINT, lamports, jupForSol(lamports));
    const q = await quote(a.cookie, "buy", lamports);
    expect(q.status, JSON.stringify(q.body)).toBe(200);
    const sent = world.sent.length;
    const byA = await signWire(q.body.transaction, a.key);
    expect((await chief.post("/api/trade/submit", { tradeId: q.body.tradeId, signedTransaction: byA }, b.cookie)).status).toBe(409);
    expect(world.sent.length).toBe(sent);
    // A's own submit still works afterwards.
    const r = await chief.post<Sent>("/api/trade/submit", { tradeId: q.body.tradeId, signedTransaction: byA }, a.cookie);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  });
});
