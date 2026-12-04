// What comes back from the wallet is checked against what the server built. A page or wallet that changes the signed
// transaction in any way (an extra instruction, another blockhash, another fee payer, another lookup table or entry)
// is refused at submit, and nothing reaches Solana. The honest transaction still goes through afterwards.
import {
  address,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  decompileTransactionMessage,
  getBase64Decoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  getTransactionEncoder,
  signBytes,
} from "@solana/kit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Card, ChiefState } from "../../src/core/types";
import { addr } from "../support/wallet";
import { startChief, type Chief } from "./support/harness";
import { newKey, signWire, type TestKey } from "./support/keys";
import { lighthouseAssertion, withBlockhash, withExtraInstruction, withFeePayer, withLookupIndex, withLookupTable, withWalletComputeBudget } from "./support/tx";
import { standardWallet } from "./support/wallets";
import { World } from "./support/world";

let chief: Chief;
const world = new World();
beforeAll(async () => {
  chief = await startChief(world);
});
afterAll(() => chief?.close());

type Built = { transaction: string };
const open = (s: ChiefState, kind: Card["kind"]) => s.cards.find((c) => c.status === "open" && c.kind === kind)!;

async function owner() {
  const key = await newKey();
  const w = await standardWallet(world, key.address);
  const { cookie, state } = await chief.signInAndFirstRun(key);
  return { key, w, cookie, state };
}

async function submit(cookie: string, card: Card, signedTransaction: string) {
  return chief.post<{ error?: string; signature?: string; ok?: boolean; notSent?: boolean }>(`/api/cards/${card.id}/submit`, { signedTransaction }, cookie);
}

/** Every refusal leaves the card open and sends nothing; then the honest signed transaction goes through. */
async function expectRefusedThenHonest(key: TestKey, cookie: string, card: Card, built: string, attempts: [string, string, RegExp][]) {
  const sent = world.sent.length;
  for (const [what, wire, reason] of attempts) {
    const r = await submit(cookie, card, wire);
    expect(r.status, `${what}: ${JSON.stringify(r.body)}`).toBe(403);
    if (process.env.E2E_VERBOSE) console.log(`${what} -> ${r.body.error}`);
    expect(r.body.error, what).toMatch(reason);
  }
  expect(world.sent.length).toBe(sent);
  expect((await chief.state(key.address)).cards.find((c) => c.id === card.id)?.status).toBe("open");
  const ok = await submit(cookie, card, await signWire(built, key));
  expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  expect(ok.body.ok).toBe(true);
  expect(world.sent.length).toBe(sent + 1);
}

describe("a reclaim card's signed transaction must be the one we built", () => {
  it("refuses an extra instruction, another blockhash, another fee payer and an added lookup table", async () => {
    const { key, w, cookie, state } = await owner();
    const card = open(state, "reclaim");
    const built = (await chief.post<Built>(`/api/cards/${card.id}/build`, {}, cookie)).body.transaction;
    const attacker = await newKey();

    // A lookup table holding the card's own accounts: the same instructions, with addresses hidden in a table.
    const table = addr("attacker-table");
    world.lookupTables[table] = [w.accounts.empty1, w.accounts.empty2, w.accounts.empty3];
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(built));
    const compiled = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    const msg = decompileTransactionMessage(compiled as never);
    const withTable = compressTransactionMessageUsingAddressLookupTables(msg as never, { [address(table)]: world.lookupTables[table].map((a) => address(a)) } as never);
    const tabled = await signWire(getBase64EncodedWireTransaction(compileTransaction(withTable as never)), key);

    await expectRefusedThenHonest(key, cookie, card, built, [
      ["System transfer added", await withExtraInstruction(built, key, attacker.address), /System program/],
      ["another blockhash", await withBlockhash(built, key, addr("another-blockhash")), /different blockhash/],
      ["another fee payer", await withFeePayer(built, key, attacker), /Someone other than you would pay the fee/],
      ["a lookup table added", tabled, /lookup tables/],
    ]);
  });

  it("refuses an unsigned, a garbled, or an unbuilt transaction, and a forged signature never lands", async () => {
    const { key, cookie, state } = await owner();
    const card = open(state, "revoke");
    // Before any build there is nothing to compare with.
    const early = await chief.post<Built>(`/api/cards/${open(state, "reclaim").id}/build`, {}, cookie);
    expect((await submit(cookie, card, await signWire(early.body.transaction, key))).status).toBe(409);
    const built = (await chief.post<Built>(`/api/cards/${card.id}/build`, {}, cookie)).body.transaction;
    expect((await submit(cookie, card, built)).body.error).toBe("the transaction is not signed");
    expect((await submit(cookie, card, "bm90IGEgdHJhbnNhY3Rpb24=")).body.error).toBe("not a transaction");
    expect((await chief.post(`/api/cards/${card.id}/submit`, {}, cookie)).status).toBe(400);
    // The right bytes with a signature by someone else in the owner's slot: the server relays it, Solana refuses it
    // (a definite refusal, so the page may say nothing left the wallet), and the card stays open and can be signed
    // again. (The server does not verify signatures itself; Solana does.)
    const other = await newKey();
    const signed = await signWire(built, key);
    const forgedTx = getTransactionDecoder().decode(getBase64Encoder().encode(signed));
    const forged = getBase64Decoder().decode(getTransactionEncoder().encode({ ...forgedTx, signatures: { [key.address]: await signBytes(other.keyPair.privateKey, forgedTx.messageBytes) } as never }));
    const sent = world.sent.length;
    const r = await submit(cookie, card, forged);
    expect(r.status).toBe(422);
    expect(r.body.notSent).toBe(true);
    expect(world.sent.length).toBe(sent);
    expect((await chief.state(key.address)).cards.find((c) => c.id === card.id)?.status).toBe("open");
  });

  it("accepts the one thing a wallet may add: an assertion-only guard instruction (Phantom's Lighthouse)", async () => {
    const { key, cookie, state } = await owner();
    const card = open(state, "revoke");
    const built = (await chief.post<Built>(`/api/cards/${card.id}/build`, {}, cookie)).body.transaction;
    const guarded = await withExtraInstruction(built, key, key.address, {}, lighthouseAssertion(key.address));
    const r = await submit(cookie, card, guarded);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(world.sent.at(-1)!.wire).toBe(guarded);
  });
});

describe("a wallet guard check per account (regression: Dec 3, a 9-account cleanup signed in a wallet was refused)", () => {
  it("accepts one assertion-only guard instruction for every account a cleanup card touches", async () => {
    const { key, cookie, state } = await owner();
    const card = open(state, "reclaim");
    const n = card.action.type === "close_accounts" ? card.action.accounts.length : 0;
    expect(n).toBeGreaterThan(3);
    let wire = (await chief.post<Built>(`/api/cards/${card.id}/build`, {}, cookie)).body.transaction;
    for (let i = 0; i < n + 1; i++) wire = await withExtraInstruction(wire, key, key.address, {}, lighthouseAssertion(key.address));
    const r = await submit(cookie, card, wire);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.ok).toBe(true);
  });
});

describe("a wallet re-estimating the compute budget (regression: Dec 3, a cleanup was refused because the wallet changed it)", () => {
  it("accepts a wallet's own compute limit and priority fee, and still refuses a fee far above our cap", async () => {
    const { key, cookie, state } = await owner();
    const card = open(state, "reclaim");
    const built = (await chief.post<Built>(`/api/cards/${card.id}/build`, {}, cookie)).body.transaction;
    const greedy = await withWalletComputeBudget(built, key, 200_000, 50_000_000); // 10 SOL of priority fee
    const refused = await submit(cookie, card, greedy);
    expect(refused.status).toBe(403);
    expect(JSON.stringify(refused.body)).toMatch(/priority fee/);
    const tuned = await withWalletComputeBudget(built, key, 120_000, 5_000); // what a wallet typically sets
    const r = await submit(cookie, card, tuned);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.ok).toBe(true);
  });
});

describe("an exit card's swap must use exactly the lookup tables read from Solana at build time", () => {
  it("refuses another table with the same contents, a moved index, an extra instruction, another blockhash or payer", async () => {
    const { key, cookie, state } = await owner();
    const card = open(state, "exit");
    const built = (await chief.post<Built>(`/api/cards/${card.id}/build`, {}, cookie)).body.transaction;
    const tables = { ...world.lookupTables };
    const used = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(getBase64Encoder().encode(built)).messageBytes);
    if (used.version !== 0) throw new Error("not v0");
    const first = used.addressTableLookups![0].lookupTableAddress as string;
    // An attacker's copy of the table: Solana would resolve the same addresses, but it is not the table we built with.
    const copy = addr("attacker-copy-of-table");
    world.lookupTables[copy] = [...world.lookupTables[first]];
    const attacker = await newKey();
    await expectRefusedThenHonest(key, cookie, card, built, [
      ["the table swapped for a copy", await withLookupTable(built, key, first, copy), /lookup table we did not (build with|read from Solana)/],
      ["an index moved within the table", await withLookupIndex(built, key, 1), /instruction \d+ differs from the one we built/],
      ["System transfer added", await withExtraInstruction(built, key, attacker.address, tables), /System program/],
      ["another blockhash", await withBlockhash(built, key, addr("another-blockhash-2"), tables), /different blockhash/],
      ["another fee payer", await withFeePayer(built, key, attacker, tables), /Someone other than you would pay the fee/],
    ]);
  });
});
