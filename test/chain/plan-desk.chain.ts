// A plan end to end through the desk (src/core/follow/desk.ts as a plan desk, used as is) on the real on-chain part
// (SquadsFollowChain) and the Surfpool copy of mainnet: set up through the desk's routes (the trading key made by the
// desk receives its gas in step 1), a rule buys a listed token, a rule for an unlisted token is refused, the owner
// changes the tokens to a 7-token list (two owner-signed transactions: `more`), no buys between them while a rule that
// sells still sells, then the new list buys. The trading key pays every swap; the desk's records match the vault.
// The outside world (DeskIo): Solana is the copy; Jupiter is the real keyless /swap/v2/build with the copy's pool
// exclusions; CoinGecko is stood in for (prices from Jupiter quotes, facts of a deep, old, widely held token).
import { beforeAll, describe, expect, inject, it } from "vitest";
import { address, createSolanaRpc, generateKeyPairSigner, getBase64Encoder, getBase64EncodedWireTransaction, getTransactionDecoder, partiallySignTransaction, type Address, type KeyPairSigner, type Transaction } from "@solana/kit";
import { PLAN_ACCEPT_PHRASE, PLAN_ACCEPT_VERSION, PLAN_GAS_LAMPORTS, type FollowAccount, type FollowRule, type PlanState } from "../../src/core/follow/contract";
import { Desk, type DeskStore } from "../../src/core/follow/desk";
import type { DeskIo } from "../../src/core/follow/io";
import { planKeyRing } from "../../src/core/follow/planKey";
import { mintFacts } from "../../src/core/follow/rules";
import { parseBuild, USDC_MINT } from "../../src/core/jupiter";
import { sendAndWatch } from "../../src/core/solana";
import { ataOf, JUPITER_BUILD_HINTS, SquadsFollowChain, TOKEN_PROGRAM, USDC } from "../../src/core/squads";
import { mintData, setUpOneByOne, testWrapSecret } from "../e2e/support/follow";
import { errName, jupBuild, newKey, raw, rpc, setToken, tokenAmount, writeProgram } from "./support/fork";

const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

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
/** Five more clean token mints, made on the copy (no authorities), for the 7-token list. */
let extra: string[] = [];
const price: Record<string, number> = {};
const sends: { signature: string; payer: string }[] = [];

/** What CoinGecko would say, near enough: Jupiter's price for a $2 buy, routed as the desk routes (its hints). */
async function quotePrice(mint: string, decimals: number) {
  const q = parseBuild(await jupBuild({ inputMint: USDC, outputMint: mint, amount: 2_000_000n, taker: owner.address, maxAccounts: JUPITER_BUILD_HINTS.maxAccounts }));
  return 2 / (Number(q.outAmount) / 10 ** decimals);
}

function forkIo(): DeskIo {
  const r = createSolanaRpc(inject("rpcUrl"));
  const good = { liquidityUsd: 20_000_000, poolCreatedAt: "2024-02-01T00:00:00Z", holders: 800_000, top10Pct: 20, categories: [] };
  return {
    now: () => Date.now(),
    async fetchSite() {
      throw new Error("a plan never reads Breakout's site");
    },
    async prices(mints) {
      return { prices: Object.fromEntries(mints.filter((m) => price[m] !== undefined).map((m) => [m, price[m]])), budgetOut: false };
    },
    async marketFacts(mint) {
      return { facts: good, priceUsd: price[mint] ?? null, symbol: mint === JUP ? "JUP" : mint === BONK ? "BONK" : "TKN", name: null, budgetOut: false };
    },
    async mintAccount(mint) {
      const { value } = await r.getAccountInfo(address(mint), { encoding: "base64" }).send();
      return value ? mintFacts(value.owner, getBase64Encoder().encode(value.data[0]) as Uint8Array) : null;
    },
    async jupiter(p) {
      const body = await jupBuild({ inputMint: p.inputMint, outputMint: p.outputMint ?? USDC_MINT, amount: BigInt(p.amount), taker: p.taker, slippageBps: p.slippageBps, maxAccounts: JUPITER_BUILD_HINTS.maxAccounts, exclude: [...(p.excludeDexes ?? [])] });
      return parseBuild(body);
    },
    async simulate(wire) {
      const { value } = await r.simulateTransaction(wire as never, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }).send();
      return { ok: value.err === null, unitsConsumed: value.unitsConsumed === undefined ? null : Number(value.unitsConsumed), why: value.err === null ? null : errName(value.logs) };
    },
    async send(wire, signature) {
      const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wire));
      const payer = (await import("@solana/kit")).getCompiledTransactionMessageDecoder().decode(tx.messageBytes).staticAccounts[0] as string;
      sends.push({ signature, payer });
      return sendAndWatch(r as never, wire as never, signature, { polls: 40, waitMs: 500 });
    },
    async status(signature) {
      const { value } = await r.getSignatureStatuses([signature as never]).send();
      const s = value[0];
      return s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized") ? { found: true, ok: !s.err } : { found: false };
    },
    async blockhashValid(blockhash) {
      return (await r.isBlockhashValid(blockhash as never).send()).value;
    },
    async solBalance(a) {
      return BigInt((await r.getBalance(address(a)).send()).value);
    },
    // A plan never signs with Chief's key: the desk's own trading key signs.
    chiefKey: "",
    sign: () => Promise.reject(new Error("a plan signs only with its own trading key")),
  };
}

async function ownerSigns(wire: string): Promise<string> {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wire)) as Transaction;
  return getBase64EncodedWireTransaction(await partiallySignTransaction([owner.keyPair], tx));
}
async function simulateOnCopy(wire: string): Promise<string | null> {
  const { value } = await rpc().simulateTransaction(wire as never, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }).send();
  return value.err === null ? null : (errName(value.logs) ?? JSON.stringify(value.err));
}
async function addRule(shape: unknown): Promise<string> {
  const p = await desk.previewRule({ rule: shape });
  expect(p.body.ok, JSON.stringify(p.body)).toBe(true);
  const s = await desk.saveRule(p.body.previewId);
  expect(s.status, JSON.stringify(s.body)).toBe(200);
  return (s.body.rule as FollowRule).id;
}
async function ownerAction(body: Parameters<Desk["prepareOwnerAction"]>[0]) {
  const a = await desk.prepareOwnerAction(body);
  expect(a.status, JSON.stringify(a.body)).toBe(200);
  const done = await desk.submitOwnerAction(a.body.actionId, await ownerSigns(a.body.transaction as string));
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  expect(done.body.ok, JSON.stringify(done.body)).toBe(true);
  return { built: a.body, done: done.body };
}
const plan = (): PlanState => desk.planState(true);
const held = async (mint: string) => (await tokenAmount(await ataOf(address(account.vault), address(mint)))) ?? 0n;
const lamports = async (a: string) => BigInt((await rpc().getBalance(address(a)).send()).value);
const buyRule = (mint: string, symbol: string, usd: number) => ({ scope: { kind: "token", mint, symbol }, trigger: { kind: "price_below", usd: price[mint] * 1.5 }, action: { kind: "buy", usd }, once: true });
const sellNow = (sharePct: number, mint?: string, symbol?: string) => ({ scope: mint ? { kind: "token", mint, symbol } : { kind: "any_token" }, trigger: { kind: "at_time", at: new Date(Date.now() + 1_500).toISOString() }, action: { kind: "sell", sharePct }, once: true });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  const guardId = (await generateKeyPairSigner()).address;
  await writeProgram(guardId, inject("guardSoPath"));
  owner = await newKey(10n);
  await setToken(owner.address, USDC, 50_000_000n);
  chain = new SquadsFollowChain({ rpc: rpc(), guardProgram: guardId });
  price[JUP] = await quotePrice(JUP, 6);
  price[BONK] = await quotePrice(BONK, 5);
  // Five clean mints made on the copy (never traded here: they only fill the 7-token list).
  for (let i = 0; i < 5; i++) {
    const a = (await generateKeyPairSigner()).address;
    await raw("surfnet_setAccount", [a, { lamports: 1_461_600, owner: TOKEN_PROGRAM, data: Buffer.from(mintData()).toString("hex") }]);
    extra.push(a);
  }
  const store = new MapStore();
  desk = new Desk(store, forkIo(), chain, owner.address, { kind: "plan", keys: planKeyRing(store, testWrapSecret(), owner.address), planOpen: () => true });
});

describe("a plan through the desk, with the real on-chain part", () => {
  it("sets up through the desk's routes: the desk's own trading key gets its gas in step 1", async () => {
    for (const m of extra) expect(await forkIo().mintAccount(m)).not.toBeNull();
    expect((await desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE)).status).toBe(200);
    const { answers } = await setUpOneByOne(desk, owner, ownerSigns, simulateOnCopy, { depositUsd: 20, usdcDailyCapUsd: 10, perSwapMaxUsd: 5, buyMints: [JUP] });
    expect(answers.map((a) => a.status), JSON.stringify(answers.map((a) => a.body.error ?? null))).toEqual([200, 200, 200, 200, 200]);
    await desk.setSettings({ perTradeUsd: 5, sharePct: null, minUsd: 1, maxOpenUsd: 20, perDayUsd: 10, paused: false });
    await desk.tick();
    const s = plan();
    account = s.account!;
    expect(s.status, JSON.stringify(s.problem)).toBe("running");
    expect(account.feature).toBe("plan");
    expect(account.buyMints).toEqual([JUP]);
    expect(account.chiefKey).toBe(s.trader!.address);
    expect(BigInt(s.trader!.solLamports)).toBe(PLAN_GAS_LAMPORTS);
    expect(await lamports(s.trader!.address)).toBe(PLAN_GAS_LAMPORTS);
    expect((await chain.read(account)).problems).toEqual([]);
  });

  it("a rule buys the listed token (JUP), paid by the plan's trading key; a rule for an unlisted token (BONK) is refused", async () => {
    const trader = plan().trader!.address;
    const gas0 = await lamports(trader);
    const id = await addRule(buyRule(JUP, "JUP", 3));
    await desk.tick();
    await desk.tick();
    const s = plan();
    const buy = s.journal.find((e) => e.ruleId === id && e.side === "buy")!;
    expect(buy, JSON.stringify(s.journal.slice(0, 5))).toMatchObject({ state: "landed", mint: JUP, source: "rule" });
    expect(sends.find((x) => x.signature === buy.signature)!.payer).toBe(trader);
    expect(await lamports(trader)).toBeLessThan(gas0);
    const pos = s.positions.find((p) => p.status === "open" && p.mint === JUP)!;
    expect(BigInt(pos.heldRaw)).toBe(await held(JUP));
    const unlisted = await desk.previewRule({ rule: buyRule(BONK, "BONK", 2) });
    expect(unlisted.body.ok).toBe(false);
    expect(String(unlisted.body.why)).toMatch(/only buy the tokens it lists/);
  });

  it("the owner changes to 7 tokens in two signed steps (more): no buys between them, a rule that sells still sells; then the new list buys", async () => {
    const list = [JUP, BONK, ...extra];
    const before = account;
    // Step 1: the old buy permission's removal alone.
    const first = await ownerAction({ kind: "tokens", buyMints: list });
    expect(first.built.more).toBe(true);
    expect(first.done.more).toBe(true);
    expect((await rpc().getAccountInfo(address(before.buyPolicy)).send()).value).toBe(null); // gone on chain
    let s = plan();
    expect(s.account).toEqual(before); // nothing new stored yet
    expect(s.status, JSON.stringify(s.problem)).toBe("running"); // the removal is expected half way, not a problem
    expect((await desk.prepareOwnerAction({ kind: "tokens", buyMints: [JUP] })).status).toBe(409); // a new list mid-way
    // Half way: a buy is skipped; a rule that sells half the JUP still sells.
    const jup0 = await held(JUP);
    const buyId = await addRule(buyRule(JUP, "JUP", 2));
    const sellId = await addRule(sellNow(50, JUP, "JUP"));
    await wait(1_600);
    await desk.tick();
    await desk.tick();
    s = plan();
    expect(s.journal.find((e) => e.ruleId === buyId && e.side === "buy")).toMatchObject({ state: "skipped", why: "the plan's token list is being changed: no buys until the change is in place; sells go on" });
    expect(s.journal.find((e) => e.ruleId === sellId && e.side === "sell"), JSON.stringify(s.journal.slice(0, 6))).toMatchObject({ state: "landed" });
    expect(await held(JUP)).toBe(jup0 - jup0 / 2n);
    // Step 2: the new permission; the chain's account is stored.
    const second = await ownerAction({ kind: "tokens", buyMints: list });
    expect(second.built.more).toBeUndefined();
    s = plan();
    account = s.account!;
    expect(account.buyMints).toEqual(list);
    expect(account.buyPolicy).not.toBe(before.buyPolicy);
    expect((await chain.read(account)).problems).toEqual([]);
    expect(s.status).toBe("running");
    // The new list buys BONK.
    const id = await addRule(buyRule(BONK, "BONK", 2));
    await desk.tick();
    await desk.tick();
    s = plan();
    expect(s.journal.find((e) => e.ruleId === id && e.side === "buy"), JSON.stringify(s.journal.slice(0, 5))).toMatchObject({ state: "landed", mint: BONK });
    expect(await held(BONK)).toBeGreaterThan(0n);
  });

  it("a sell rule sells everything back to USDC; the desk's positions match the vault", async () => {
    const usdc0 = await held(USDC);
    const id = await addRule(sellNow(100));
    await wait(1_600);
    await desk.tick();
    const s = plan();
    expect(s.journal.filter((e) => e.ruleId === id && e.side === "sell").map((e) => [e.mint, e.state])).toEqual(expect.arrayContaining([[JUP, "landed"], [BONK, "landed"]]));
    expect(await held(JUP)).toBe(0n);
    expect(await held(BONK)).toBe(0n);
    expect(await held(USDC)).toBeGreaterThan(usdc0);
    expect(s.positions.filter((p) => p.status === "open")).toEqual([]);
    // Gas: the owner tops up the trading key through the desk.
    const trader = s.trader!.address as Address;
    const g0 = await lamports(trader);
    await ownerAction({ kind: "gas", amountRaw: "5000000" });
    expect(await lamports(trader)).toBe(g0 + 5_000_000n);
    expect(BigInt(plan().trader!.solLamports)).toBe(g0 + 5_000_000n);
  });
});
