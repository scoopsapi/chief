// Setup on the Surfpool copy of mainnet with the real Squads program and the guard: what broke in Phantom, and the
// step-by-step setup that replaces it. A Phantom-like wallet is played here: before signing, it simulates the
// transaction against the chain as it is now and refuses one that fails.
//   - the old way: all four built at once; simulated before signing, step 2 fails (AccountNotInitialized), as on mainnet;
//   - the new way through the desk: one step simulated, signed, sent and confirmed at a time;
//   - a resume after step 2 from a new desk (a restart), from the chain alone;
//   - Squads' index moved before step 1 was signed: step 1 is built again at the new index and setup completes;
//   - setup() still builds the same four transactions it always did (only how they are built and ordered changed).
import { beforeAll, describe, expect, inject, it } from "vitest";
import { createSolanaRpc, generateKeyPairSigner, getBase64EncodedWireTransaction, getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder, partiallySignTransaction, type KeyPairSigner, type Transaction } from "@solana/kit";
import { chiefSigner } from "../../src/core/follow/chief";
import { ACCEPT_PHRASE, ACCEPT_VERSION, SETUP_STEPS, type FollowAccount } from "../../src/core/follow/contract";
import { Desk, type DeskStore } from "../../src/core/follow/desk";
import type { DeskIo } from "../../src/core/follow/io";
import { sendAndWatch } from "../../src/core/solana";
import { SquadsFollowChain, USDC } from "../../src/core/squads";
import { newChiefKey, setUpOneByOne, WalletRefused } from "../e2e/support/follow";
import { errName, newKey, rpc, setLamports, setToken, signAndSend, writeProgram } from "./support/fork";

class MapStore implements DeskStore {
  m = new Map<string, string>();
  get(k: string) {
    return this.m.get(k) ?? null;
  }
  put(k: string, v: string) {
    this.m.set(k, v);
  }
}

const AMOUNTS = { depositUsd: 5, usdcDailyCapUsd: 10, perSwapMaxUsd: 5 };
let chain: SquadsFollowChain;
let chiefAddress: string;
let io: DeskIo;

/** Only what setup needs from the desk's outside world: Solana is the copy. */
async function setupIo(): Promise<DeskIo> {
  const chief = await newChiefKey();
  const signer = (await chiefSigner(chief.secret))!;
  chiefAddress = signer.address;
  const r = createSolanaRpc(inject("rpcUrl"));
  const none = async () => {
    throw new Error("not used in setup");
  };
  return {
    now: () => Date.now(),
    fetchSite: none,
    prices: none,
    marketFacts: none,
    mintAccount: none,
    jupiter: none,
    simulate: none,
    async send(wire, signature) {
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
    chiefKey: signer.address,
    sign: (wire) => signer.sign(wire),
  };
}

const signer = (k: KeyPairSigner) => async (wire: string) => {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wire)) as Transaction;
  return getBase64EncodedWireTransaction(await partiallySignTransaction([k.keyPair], tx));
};
/** A Phantom-like wallet's simulation on the copy, now: null when it would succeed, else Solana's words. */
async function simulateNow(wire: string): Promise<string | null> {
  const { value } = await rpc().simulateTransaction(wire as never, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }).send();
  if (value.err === null) return null;
  return (value.logs ?? []).filter((l) => /Error|failed/i.test(l)).slice(-2).join(" / ") || errName(value.logs) || JSON.stringify(value.err);
}
async function owner(): Promise<KeyPairSigner> {
  const k = await newKey(10n);
  await setToken(k.address, USDC, 50_000_000n);
  return k;
}
async function deskFor(k: KeyPairSigner, store = new MapStore()) {
  const d = new Desk(store, io, chain, k.address);
  await d.accept(ACCEPT_VERSION, ACCEPT_PHRASE);
  return { d, store };
}

beforeAll(async () => {
  const guardId = (await generateKeyPairSigner()).address;
  await writeProgram(guardId, inject("guardSoPath"));
  chain = new SquadsFollowChain({ rpc: rpc(), guardProgram: guardId });
  io = await setupIo();
  await setLamports(chiefAddress, 1_000_000_000n);
});

describe("setup on the copy", () => {
  it("the old way: all four built at once fail a wallet that simulates before signing (step 2: AccountNotInitialized)", async () => {
    const k = await owner();
    const { transactions } = await chain.setup({ owner: k.address, chiefKey: chiefAddress, depositUsdcRaw: 5_000_000n, ...AMOUNTS });
    expect(transactions).toHaveLength(SETUP_STEPS);
    expect(await simulateNow(transactions[0])).toBeNull();
    expect(await simulateNow(transactions[1])).toMatch(/AccountNotInitialized|3012/);
    expect(await simulateNow(transactions[2])).toMatch(/AccountNotInitialized|3012/);
    expect(await simulateNow(transactions[3])).toBeNull();
  });

  it("the new way: each step simulated, signed, sent and confirmed before the next; the account is complete on chain", async () => {
    const k = await owner();
    const { d } = await deskFor(k);
    const { answers } = await setUpOneByOne(d, k, signer(k), simulateNow, AMOUNTS);
    expect(answers.map((a) => a.status), JSON.stringify(answers.map((a) => a.body.error ?? null))).toEqual([200, 200, 200, 200, 200]);
    const a = d.state().account as FollowAccount;
    expect(a.createdSignatures).toHaveLength(SETUP_STEPS);
    expect((await chain.read(a)).problems).toEqual([]);
    expect((await chain.setupProgress(a)).done).toEqual([true, true, true, true]);
  });

  it("a new visit after step 2 resumes from step 3, decided from the chain alone", async () => {
    const k = await owner();
    const first = await deskFor(k);
    const { last } = await setUpOneByOne(first.d, k, signer(k), simulateNow, AMOUNTS, 2);
    expect(last.body.done).toEqual([1, 2]);
    const a = last.body.account as FollowAccount;
    expect((await chain.setupProgress(a)).done).toEqual([true, true, false, false]);
    // A restarted desk with the same storage: it knows nothing but the run, and reads the chain.
    const again = new Desk(first.store, io, chain, k.address);
    const r = await again.startSetup({});
    expect(r.body).toMatchObject({ done: [1, 2], next: { index: 3 } });
    const { answers } = await setUpOneByOne({ startSetup: async () => r, submitSetupStep: (x, y, z) => again.submitSetupStep(x, y, z) }, k, signer(k), simulateNow);
    expect(answers.at(-1)!.body).toMatchObject({ ok: true, done: [1, 2, 3, 4] });
    expect(again.state().account!.settings).toBe(a.settings);
    expect((await chain.read(again.state().account!)).problems).toEqual([]);
  });

  it("Squads' index moved before step 1 was signed: the wallet refuses it, and step 1 is built again at the new index", async () => {
    const k = await owner();
    const { d } = await deskFor(k);
    const start = await d.startSetup(AMOUNTS);
    const oldSettings = (start.body.account as FollowAccount).settings;
    // Someone else creates a smart account first: their step 1 takes the index this one was built for.
    const other = await owner();
    const theirs = await chain.setupStep({ owner: other.address, chiefKey: chiefAddress, depositUsdcRaw: 1_000_000n, ...AMOUNTS, step: 1, account: null });
    expect(theirs.account.settings).toBe(oldSettings);
    expect((await signAndSend(theirs.transaction, [other])).status).toBe("executed");
    const refused = await setUpOneByOne({ startSetup: async () => start, submitSetupStep: (x, y, z) => d.submitSetupStep(x, y, z) }, k, signer(k), simulateNow).catch((e: Error) => e);
    expect(refused).toBeInstanceOf(WalletRefused);
    // Trying again: the desk reads the chain (nothing of this account landed) and builds step 1 at the new index.
    const { answers } = await setUpOneByOne({ startSetup: () => d.startSetup({}), submitSetupStep: (x, y, z) => d.submitSetupStep(x, y, z) }, k, signer(k), simulateNow);
    expect(answers.at(-1)!.body).toMatchObject({ ok: true, done: [1, 2, 3, 4] });
    const a = d.state().account!;
    expect(a.settings).not.toBe(oldSettings);
    expect((await chain.read(a)).problems).toEqual([]);
    // Once step 1 landed, the account is fixed: the chain refuses to build step 1 for it again.
    await expect(chain.setupStep({ owner: k.address, chiefKey: chiefAddress, depositUsdcRaw: 5_000_000n, ...AMOUNTS, step: 1, account: a })).rejects.toThrow(/already on chain/);
  });

  it("setup() still builds the same four transactions as the steps, instruction for instruction", async () => {
    const k = await owner();
    const all = await chain.setup({ owner: k.address, chiefKey: chiefAddress, depositUsdcRaw: 5_000_000n, ...AMOUNTS });
    const p = { owner: k.address, chiefKey: chiefAddress, depositUsdcRaw: 5_000_000n, ...AMOUNTS };
    const s1 = await chain.setupStep({ ...p, step: 1, account: null });
    expect(s1.account.settings).toBe(all.account.settings);
    const s2 = await chain.setupStep({ ...p, step: 2, account: s1.account });
    const s3 = await chain.setupStep({ ...p, step: 3, account: s1.account });
    const body = (wire: string) => {
      const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wire));
      const m = getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as { staticAccounts: string[]; instructions: { programAddressIndex: number; accountIndices?: number[]; data?: Uint8Array }[] };
      return m.instructions.map((ix) => [m.staticAccounts[ix.programAddressIndex], (ix.accountIndices ?? []).map((i) => m.staticAccounts[i]), Array.from(ix.data ?? [])]);
    };
    expect(body(s1.transaction)).toEqual(body(all.transactions[0]));
    expect(body(s2.transaction)).toEqual(body(all.transactions[1]));
    expect(body(s3.transaction)).toEqual(body(all.transactions[2]));
  });
});
