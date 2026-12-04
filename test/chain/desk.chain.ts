// The follow desk (src/core/follow/desk.ts, used as is) driving the real on-chain part (SquadsFollowChain) on the
// Surfpool copy of mainnet: the owner sets up through the desk's own routes; Breakout's events come in as pushes;
// the desk buys after its sell probe, sells part, sells the rest, and a raised stop flag refuses the next buy. The
// desk's journal and positions are checked against the vault's real balances after every step.
// The outside world here (DeskIo): Solana is the copy (simulate, send and watch, statuses); Jupiter is the real
// keyless /swap/v2/build with the copy's pool exclusions and JUPITER_BUILD_HINTS; CoinGecko is stood in for (no live
// calls but Jupiter's), with JUP's price taken from a Jupiter quote and facts of a deep, old, widely held token.
import { beforeAll, describe, expect, inject, it } from "vitest";
import { address, createSolanaRpc, generateKeyPairSigner, getBase64Encoder, getBase64EncodedWireTransaction, getTransactionDecoder, partiallySignTransaction, type KeyPairSigner, type Transaction } from "@solana/kit";
import { chiefSigner } from "../../src/core/follow/chief";
import { ACCEPT_PHRASE, ACCEPT_VERSION, type FollowAccount, type FollowEvent, type FollowState } from "../../src/core/follow/contract";
import { Desk, type DeskStore } from "../../src/core/follow/desk";
import type { DeskIo } from "../../src/core/follow/io";
import { mintFacts } from "../../src/core/follow/rules";
import { parseBuild, USDC_MINT } from "../../src/core/jupiter";
import { sendAndWatch } from "../../src/core/solana";
import { ataOf, JUPITER_BUILD_HINTS, SquadsFollowChain, USDC } from "../../src/core/squads";
import { newChiefKey, pushEvent, setUpOneByOne } from "../e2e/support/follow";
import { COPY_EXCLUDED, errName, jupBuild, newKey, rpc, setLamports, setToken, tokenAmount, writeProgram } from "./support/fork";

const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

class MapStore implements DeskStore {
  m = new Map<string, string>();
  get(k: string) {
    return this.m.get(k) ?? null;
  }
  put(k: string, v: string) {
    this.m.set(k, v);
  }
}

let owner: KeyPairSigner;
let chain: SquadsFollowChain;
let desk: Desk;
let account: FollowAccount;
let jupPrice = 0;
const calls: string[] = [];

/** The desk's outside world on the copy. */
async function forkIo(): Promise<DeskIo> {
  const chief = await newChiefKey();
  const signer = (await chiefSigner(chief.secret))!;
  await setLamports(chief.address, 5_000_000_000n);
  const r = createSolanaRpc(inject("rpcUrl"));
  return {
    now: () => Date.now(),
    async fetchSite() {
      throw new Error("no site in this test: events come by push");
    },
    async prices(mints) {
      return { prices: Object.fromEntries(mints.filter((m) => m === JUP).map((m) => [m, jupPrice])), budgetOut: false };
    },
    async marketFacts(mint) {
      if (mint !== JUP) return { facts: null, priceUsd: null, symbol: null, budgetOut: false };
      return { facts: { liquidityUsd: 20_000_000, poolCreatedAt: "2024-02-01T00:00:00Z", holders: 800_000, top10Pct: 20, categories: [] }, priceUsd: jupPrice, symbol: "JUP", budgetOut: false };
    },
    async mintAccount(mint) {
      const { value } = await r.getAccountInfo(address(mint), { encoding: "base64" }).send();
      return value ? mintFacts(value.owner, getBase64Encoder().encode(value.data[0]) as Uint8Array) : null;
    },
    async jupiter(p) {
      // What the Worker's io should pass too: at most JUPITER_BUILD_HINTS.maxAccounts, Manifest left out (plus, on the
      // copy only, the pools that do not work on a copy).
      calls.push(`jupiter ${p.inputMint === USDC_MINT ? "buy" : "sell"} ${p.amount}`);
      const body = await jupBuild({ inputMint: p.inputMint, outputMint: p.outputMint ?? USDC_MINT, amount: BigInt(p.amount), taker: p.taker, slippageBps: p.slippageBps, maxAccounts: JUPITER_BUILD_HINTS.maxAccounts, exclude: [...(p.excludeDexes ?? [])] });
      return parseBuild(body);
    },
    async simulate(wire) {
      const { value } = await r.simulateTransaction(wire as never, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }).send();
      calls.push(`simulate ${value.err === null ? "ok" : errName(value.logs)}`);
      return { ok: value.err === null, unitsConsumed: value.unitsConsumed === undefined ? null : Number(value.unitsConsumed), why: value.err === null ? null : errName(value.logs) };
    },
    async send(wire, signature) {
      const out = await sendAndWatch(r as never, wire as never, signature, { polls: 40, waitMs: 500 });
      calls.push(`send ${out.kind}${out.kind === "landed" ? (out.ok ? " ok" : " failed") : ""}`);
      return out;
    },
    async status(signature) {
      const { value } = await r.getSignatureStatuses([signature as never]).send();
      const s = value[0];
      return s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized") ? { found: true, ok: !s.err } : { found: false };
    },
    async blockhashValid(blockhash) {
      return (await r.isBlockhashValid(blockhash as never).send()).value;
    },
    chiefKey: signer.address,
    sign: (wire) => signer.sign(wire),
  };
}

async function ownerSigns(wire: string): Promise<string> {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wire)) as Transaction;
  return getBase64EncodedWireTransaction(await partiallySignTransaction([owner.keyPair], tx));
}
/** What a wallet's simulation says about a transaction on the copy now: null when it would succeed, else the error. */
async function simulateOnCopy(wire: string): Promise<string | null> {
  const { value } = await rpc().simulateTransaction(wire as never, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }).send();
  return value.err === null ? null : (errName(value.logs) ?? JSON.stringify(value.err));
}
async function push(...events: FollowEvent[]): Promise<FollowState> {
  await desk.onEvents(events);
  await desk.tick();
  return desk.state();
}
const ev = (kind: Parameters<typeof pushEvent>[0], tradeSeq: number, extra: Partial<FollowEvent> = {}) =>
  pushEvent(kind, tradeSeq, { mint: JUP, symbol: "JUP", priceUsd: kind === "opened" ? jupPrice : null, plan: { stopUsd: jupPrice * 0.8, targetUsd: jupPrice * 1.3, exitBy: new Date(Date.now() + 12 * 3600_000).toISOString(), trailBps: null }, ...extra });
/** The vault's real balances, read from the chain directly (not through the desk). */
async function vault() {
  const v = address(account.vault);
  return { usdc: (await tokenAmount(await ataOf(v, USDC))) ?? 0n, jup: (await tokenAmount(await ataOf(v, address(JUP)))) ?? 0n };
}
const rows = (s: FollowState, tradeSeq: number) => s.journal.filter((e) => e.tradeSeq === tradeSeq);

beforeAll(async () => {
  const guardId = (await generateKeyPairSigner()).address;
  await writeProgram(guardId, inject("guardSoPath"));
  owner = await newKey(10n);
  await setToken(owner.address, USDC, 50_000_000n);
  chain = new SquadsFollowChain({ rpc: rpc(), guardProgram: guardId });
  // JUP's price, from Jupiter itself (what CoinGecko would say, near enough)
  const q = parseBuild(await jupBuild({ inputMint: USDC, outputMint: JUP, amount: 1_000_000n, taker: owner.address, maxAccounts: 20 }));
  jupPrice = 1 / (Number(q.outAmount) / 1e6);
  desk = new Desk(new MapStore(), await forkIo(), chain, owner.address);
});

describe("the follow desk with the real on-chain part", () => {
  it("sets up through the desk's routes, one step at a time: each simulated (as Phantom does), signed, sent and confirmed before the next", async () => {
    expect((await desk.accept(ACCEPT_VERSION, ACCEPT_PHRASE)).status).toBe(200);
    // The wallet's simulation runs against the copy as it is when each step comes (it would refuse a failing step).
    const { answers } = await setUpOneByOne(desk, owner, ownerSigns, simulateOnCopy, { depositUsd: 20, usdcDailyCapUsd: 10, perSwapMaxUsd: 5 });
    expect(answers.map((a) => a.status), JSON.stringify(answers.map((a) => a.body.error ?? null))).toEqual([200, 200, 200, 200, 200]);
    await desk.tick();
    const st = desk.state();
    account = st.account!;
    expect(st.status, JSON.stringify(st.problem)).toBe("watching");
    expect(account.createdSignatures).toHaveLength(4);
    expect((await chain.read(account)).problems).toEqual([]);
    expect((await chain.setupProgress(account)).done).toEqual([true, true, true, true]);
    expect((await vault()).usdc).toBe(20_000_000n);
  });

  it("a Breakout buy: the sell probe (simulated, never sent), then a real buy through the permission and the guard", async () => {
    calls.length = 0;
    const before = await vault();
    const s = await push(ev("opened", 300, { traderPaidUsd: 100 }));
    const buy = rows(s, 300).find((e) => e.side === "buy")!;
    expect(buy, JSON.stringify(s.journal)).toMatchObject({ action: "BUY", state: "landed", mint: JUP });
    // the probe was simulated (two permission calls in one transaction) before the buy's own simulation and send
    expect(calls.filter((c) => c.startsWith("simulate"))).toEqual(["simulate ok", "simulate ok"]);
    expect(calls.filter((c) => c.startsWith("send"))).toEqual(["send landed ok"]);
    const landed = await rpc().getTransaction(buy.signature as never, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" }).send();
    expect(landed!.meta!.logMessages!.filter((l) => l.startsWith(`Program ${account.guardProgram} invoke`))).toHaveLength(2);
    expect((landed!.transaction.message as { addressTableLookups?: unknown[] }).addressTableLookups?.length ?? 0).toBeGreaterThan(0); // through lookup tables (the account's own among them)
    const after = await vault();
    const pos = s.positions.find((p) => p.tradeSeq === 300)!;
    expect(pos.status).toBe("open");
    expect(BigInt(pos.heldRaw)).toBe(after.jup - before.jup); // the desk holds exactly what arrived
    expect(Math.round(pos.costUsd * 1e6)).toBe(Number(before.usdc - after.usdc)); // and paid exactly what left
    expect(pos.costUsd).toBe(5);
  });

  it("a part sale (40%), then the exit sells the rest: positions match the vault's real balances", async () => {
    const start = await vault();
    const held0 = BigInt(desk.state().positions.find((p) => p.tradeSeq === 300)!.heldRaw);
    let s = await push(ev("exit_partial", 300, { sharePct: 40 }));
    const part = rows(s, 300).find((e) => e.action === "SELL_PART")!;
    expect(part, JSON.stringify(s.journal)).toMatchObject({ side: "sell", state: "landed" });
    let v = await vault();
    let pos = s.positions.find((p) => p.tradeSeq === 300)!;
    expect(start.jup - v.jup).toBe((held0 * 4000n) / 10_000n);
    expect(BigInt(pos.heldRaw)).toBe(v.jup);
    expect(Math.round(pos.realizedUsd! * 1e6)).toBe(Number(v.usdc - start.usdc));
    s = await push(ev("exit_started", 300));
    const exit = rows(s, 300).find((e) => e.action === "SELL_ALL")!;
    expect(exit, JSON.stringify(s.journal)).toMatchObject({ side: "sell", state: "landed" });
    v = await vault();
    pos = s.positions.find((p) => p.tradeSeq === 300)!;
    expect(pos.status).toBe("closed");
    expect(v.jup).toBe(0n);
    expect(Math.round(pos.realizedUsd! * 1e6)).toBe(Number(v.usdc - start.usdc));
    // and the desk's own view of the vault is the chain's
    expect(desk.state().vaultBalances?.find((b) => b.mint === USDC)?.amountRaw ?? (await chain.read(account)).balancesRaw[USDC]).toBe(String(v.usdc));
  });

  it("the owner raises the stop flag through the desk: the next buy is not made, and the chain would refuse it anyway", async () => {
    const a = await desk.prepareOwnerAction({ kind: "stop" });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    const done = await desk.submitOwnerAction(a.body.actionId, await ownerSigns(a.body.transaction as string));
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(desk.state().status).toBe("stopped");
    const before = await vault();
    calls.length = 0;
    const s = await push(ev("opened", 301, { traderPaidUsd: 100 }));
    expect(calls.filter((c) => c.startsWith("send"))).toEqual([]);
    expect(rows(s, 301).some((e) => e.state === "landed")).toBe(false);
    expect(await vault()).toEqual(before);
    // what the desk did not send, the chain would have refused: the guard sees the flag
    const route = parseBuild(await jupBuild({ inputMint: USDC, outputMint: JUP, amount: 1_000_000n, taker: account.vault, maxAccounts: 20 }));
    const t = await chain.policySwap({ account, side: "buy", swap: route, memo: "chief-follow:v1 trade=301 t=stopped0", computeUnits: 1_400_000, microLamports: 0 });
    const { value } = await rpc().simulateTransaction(t.transaction as never, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true }).send();
    expect(errName(value.logs)).toBe(`${account.guardProgram}: custom program error: 0xd`);
  });

  it("reports what the desk did", () => {
    const s = desk.state();
    console.log(`DESK ${JSON.stringify({ journal: s.journal.map((e) => ({ t: e.tradeSeq, a: e.action, side: e.side, state: e.state, usd: e.usd, why: e.why })), positions: s.positions.map((p) => ({ t: p.tradeSeq, held: p.heldRaw, cost: p.costUsd, back: p.realizedUsd, status: p.status })), calls })}`);
    expect(s.journal.length).toBeGreaterThan(0);
  });
});

export { COPY_EXCLUDED };
