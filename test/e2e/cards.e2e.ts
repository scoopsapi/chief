// The inbox, end to end: cards appear after a run; tapping one builds and checks its transaction on the server; the
// test key signs it as a wallet would; the server checks the signed bytes, sends them and records the result. Also how
// Claude's answers are handled, including one that tries to break every rule.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Card, ChiefState } from "../../src/core/types";
import { startChief, type Chief } from "./support/harness";
import { newKey, signWire, type TestKey } from "./support/keys";
import { describeTx, signedBy } from "./support/tx";
import { JUP_HELD, standardWallet, type Standard } from "./support/wallets";
import { ATTACKER, compliantClaude, failingClaude, hostileClaude, JUP_MINT, lookupThenSubmitClaude, walletData, World } from "./support/world";

let chief: Chief;
const world = new World();
beforeAll(async () => {
  chief = await startChief(world);
});
afterAll(() => chief?.close());
beforeEach(() => {
  world.claude = compliantClaude();
  world.landErr = null;
});

const open = (s: ChiefState, kind?: Card["kind"]) => s.cards.filter((c) => c.status === "open" && (!kind || c.kind === kind));

async function owner(): Promise<{ key: TestKey; w: Standard; cookie: string; state: ChiefState }> {
  const key = await newKey();
  const w = await standardWallet(world, key.address);
  const { cookie, state } = await chief.signInAndFirstRun(key);
  return { key, w, cookie, state };
}

type Built = { transaction: string; simulation?: { ok: boolean }; quote?: { inAmount: string; outAmount: string; minOut: string; route: string[] }; error?: string };
type Submitted = { signature: string; solscan: string; confirmed: boolean; ok: boolean; error?: string };

describe("cards appear, and each kind signs end to end", () => {
  it("a run fills the inbox with one card per kind, every fact tied to a call of that run", async () => {
    const { w, state } = await owner();
    const run = state.lastRun!;
    expect(run.stage).toBe("done");
    expect(open(state).map((c) => c.kind).sort()).toEqual(["exit", "reclaim", "revoke"]);
    expect(open(state).every((c) => c.wording === "claude")).toBe(true);
    const callIds = new Set(run.calls.map((c) => c.id));
    for (const card of open(state)) {
      for (const f of card.facts) {
        if (f.ours) continue;
        expect(f.callIds.length, `${card.kind} fact "${f.label}" has no call ids`).toBeGreaterThan(0);
        for (const id of f.callIds) expect(callIds.has(id), `${card.kind} fact "${f.label}" cites ${id}, not a call of run ${run.id}`).toBe(true);
      }
    }
    // The MEANCOIN case: an unpriced holding in a shallow pool is never burned, and the run says why.
    const reclaim = open(state, "reclaim")[0];
    expect(reclaim.action.type === "close_accounts" && reclaim.action.accounts.map((a) => a.account)).not.toContain(w.accounts.mean);
    expect(run.blocks.filter((b) => b.mint === w.mints.MEAN).map((b) => b.rule)).toEqual([expect.stringMatching(/^(no_price|liquidity_unknown)$/)]);
  });

  // BUG (wording, not safety): the unpriced MEANCOIN is kept, but the run console says "CoinGecko gave no liquidity
  // figure for MEANCOIN this run", not that it has no price. Cause: look() fetches pool stats only for small *priced*
  // holdings (src/core/look.ts, `small`), so for an unpriced token poolLiquidityUsd() answers pool_stats_missing and
  // judgeForReclaim() (src/core/policy.ts) returns liquidity_unknown before it reaches the no_price rule. Smallest fix:
  // in judgeForReclaim, return the no_price verdict right after the burn_value_over_1usd check, before the liquidity
  // check, so "never burn what we can't value" no longer depends on pool data being fetched.
  it("explains a kept unpriced holding as unpriced (no_price), not as missing liquidity", async () => {
    const { w, state } = await owner();
    expect(state.lastRun!.blocks).toContainEqual(expect.objectContaining({ mint: w.mints.MEAN, rule: "no_price" }));
  });

  it("reclaim with a pick: only the picked accounts are built, signed and counted; a burn left unticked is not touched", async () => {
    const { key, w, cookie, state } = await owner();
    const card = open(state, "reclaim")[0];
    const picked = [w.accounts.empty1, w.accounts.empty2];
    expect((await chief.post(`/api/cards/${card.id}/build`, { accounts: [...picked, w.accounts.mean] }, cookie)).status).toBe(400); // not on the card
    const built = await chief.post<Built>(`/api/cards/${card.id}/build`, { accounts: picked }, cookie);
    expect(built.status).toBe(200);
    const tx = describeTx(built.body.transaction);
    expect(tx.ixs.filter((i) => i.name === "BurnChecked")).toEqual([]); // the dust burn was not picked
    expect(tx.ixs.filter((i) => i.name === "CloseAccount").map((c) => c.accounts[0]).sort()).toEqual([...picked].sort());
    const res = await chief.post<Submitted>(`/api/cards/${card.id}/submit`, { signedTransaction: await signWire(built.body.transaction, key) }, cookie);
    expect(res.body).toMatchObject({ confirmed: true, ok: true });
    const after = await chief.state(key.address);
    const refs = card.action.type === "close_accounts" ? card.action.accounts.filter((a) => picked.includes(a.account)) : [];
    expect(after.reclaimedLamports).toBe(refs.reduce((n, a) => n + a.lamports, 0)); // only what was picked
  });

  it("reclaim: build, sign, submit; the card turns signed, the counter grows, the receipt and history hold", async () => {
    const { key, w, cookie, state } = await owner();
    const card = open(state, "reclaim")[0];
    const built = await chief.post<Built>(`/api/cards/${card.id}/build`, {}, cookie);
    expect(built.status).toBe(200);
    expect(built.body.simulation?.ok).toBe(true);
    const tx = describeTx(built.body.transaction);
    expect(tx.feePayer).toBe(key.address);
    expect(tx.signers).toEqual([key.address]);
    expect(tx.lookupTables).toEqual([]);
    // Only closes (and the one priced dust burn), each refunding the owner; the unpriced MEANCOIN is not touched.
    const burns = tx.ixs.filter((i) => i.name === "BurnChecked");
    expect(burns.map((b) => b.accounts[0])).toEqual([w.accounts.dust]);
    const closes = tx.ixs.filter((i) => i.name === "CloseAccount");
    expect(closes.map((c) => c.accounts[0]).sort()).toEqual([w.accounts.empty1, w.accounts.empty2, w.accounts.empty3, w.accounts.empty4, w.accounts.wsol, w.accounts.dust].sort());
    for (const c of closes) expect(c.accounts[1]).toBe(key.address);
    expect(tx.ixs.flatMap((i) => i.accounts)).not.toContain(w.accounts.mean);
    expect(tx.memo).toEqual([`chief:v1 run=${state.lastRun!.id} h=${state.lastRun!.logHash!.slice(0, 16)}`]);

    const signedTx = await signWire(built.body.transaction, key);
    const sent = world.sent.length;
    const res = await chief.post<Submitted>(`/api/cards/${card.id}/submit`, { signedTransaction: signedTx }, cookie);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ confirmed: true, ok: true });
    // Exactly the bytes the wallet signed went to Solana, once, with a valid signature by the owner.
    expect(world.sent.slice(sent).map((t) => t.wire)).toEqual([signedTx]);
    expect(await signedBy(world.sent.at(-1)!.wire, key)).toBe(true);

    const after = await chief.state(key.address);
    const signed = after.cards.find((c) => c.id === card.id)!;
    expect(signed).toMatchObject({ status: "signed", signature: res.body.signature });
    const lamports = card.action.type === "close_accounts" ? card.action.accounts.reduce((s, a) => s + a.lamports, 0) : 0;
    expect(after.reclaimedLamports).toBe(state.reclaimedLamports + lamports);
    expect(lamports).toBeGreaterThan(w.emptyLamports);

    // Signing twice is refused; nothing more is sent.
    const again = await chief.post(`/api/cards/${card.id}/submit`, { signedTransaction: signedTx }, cookie);
    expect(again.status).toBe(409);
    expect(world.sent.length).toBe(sent + 1);

    // The public receipt: the run, the memo read back from the chain, and the receipt page itself.
    const run = await chief.call<{ id: string; logHash: string }>(`/api/runs/${key.address}/${state.lastRun!.id}`, { cookie }); // a private wallet's run: its owner only
    expect(run.status).toBe(200);
    expect(run.body.logHash.startsWith(state.lastRun!.logHash!.slice(0, 16))).toBe(true);
    const memo = await chief.call<{ memo: string }>(`/api/tx/${res.body.signature}/memo`);
    expect(memo.body.memo).toBe(tx.memo[0]);
    expect((await chief.fetch(`/r/${key.address}/${state.lastRun!.id}?tx=${res.body.signature}`)).status).toBe(200);

    // The chain now reflects the clean-up; the next run keeps the signed card as history and the counter as it was.
    world.setWallet(key.address, world.wallets.get(key.address)!.accounts.filter((a) => !closes.some((c) => c.accounts[0] === a.address)));
    await chief.purgeCache();
    const next = await chief.tick(key.address);
    expect(next.lastRun!.id).not.toBe(state.lastRun!.id);
    expect(next.cards.find((c) => c.id === card.id)).toMatchObject({ status: "signed", signature: res.body.signature });
    expect(open(next, "reclaim")).toEqual([]);
    expect(next.reclaimedLamports).toBe(after.reclaimedLamports);
    expect(next.timeline.map((t) => t.runId).slice(0, 2)).toEqual([next.lastRun!.id, state.lastRun!.id]);
  });

  it("revoke: only the approved account is revoked, on the owner's authority", async () => {
    const { key, w, cookie, state } = await owner();
    const card = open(state, "revoke")[0];
    const built = await chief.post<Built>(`/api/cards/${card.id}/build`, {}, cookie);
    expect(built.status).toBe(200);
    const tx = describeTx(built.body.transaction);
    expect(tx.ixs.filter((i) => i.name === "Revoke").map((i) => i.accounts)).toEqual([[w.accounts.dlg, key.address]]);
    expect(tx.ixs.map((i) => i.name)).toEqual(["ComputeBudget", "ComputeBudget", "Revoke", "Memo"]);
    const res = await chief.post<Submitted>(`/api/cards/${card.id}/submit`, { signedTransaction: await signWire(built.body.transaction, key) }, cookie);
    expect(res.body).toMatchObject({ confirmed: true, ok: true });
    const after = await chief.state(key.address);
    expect(after.cards.find((c) => c.id === card.id)?.status).toBe("signed");
    expect(after.reclaimedLamports).toBe(state.reclaimedLamports); // a revoke returns no rent
  });

  it("exit: a Jupiter route to USDC with lookup tables, checked against the tables read from Solana", async () => {
    const { key, cookie, state } = await owner();
    const card = open(state, "exit")[0];
    expect(card.action).toMatchObject({ type: "swap_to_usdc", mint: JUP_MINT, amountRaw: JUP_HELD.toString(), maxSlippageBps: 100 });
    const built = await chief.post<Built>(`/api/cards/${card.id}/build`, {}, cookie);
    expect(built.status, JSON.stringify(built.body)).toBe(200);
    expect(built.body.quote).toMatchObject({ inAmount: JUP_HELD.toString() });
    const tx = describeTx(built.body.transaction, world.lookupTables);
    expect(tx.lookupTables.length).toBeGreaterThan(0);
    expect(tx.ixs.map((i) => i.name)).toEqual(["ComputeBudget", "ComputeBudget", "CreateATA", "Jupiter", "Memo"]);
    const jup = world.since(0, "jupiter").at(-1)!;
    const q = new URL(jup.url).searchParams;
    expect(Object.fromEntries(q)).toMatchObject({ inputMint: JUP_MINT, amount: JUP_HELD.toString(), taker: key.address, slippageBps: "100", wrapAndUnwrapSol: "false", maxBytes: "900", useSharedAccounts: "true" });
    const res = await chief.post<Submitted>(`/api/cards/${card.id}/submit`, { signedTransaction: await signWire(built.body.transaction, key) }, cookie);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ confirmed: true, ok: true });
    expect((await chief.state(key.address)).cards.find((c) => c.id === card.id)?.status).toBe("signed");
  });

  it("a transaction that lands with an error marks the card failed and counts nothing", async () => {
    const { key, cookie, state } = await owner();
    const card = open(state, "reclaim")[0];
    const built = await chief.post<Built>(`/api/cards/${card.id}/build`, {}, cookie);
    world.landErr = { InstructionError: [3, { Custom: 1 }] };
    const res = await chief.post<Submitted>(`/api/cards/${card.id}/submit`, { signedTransaction: await signWire(built.body.transaction, key) }, cookie);
    expect(res.body).toMatchObject({ confirmed: true, ok: false });
    const after = await chief.state(key.address);
    expect(after.cards.find((c) => c.id === card.id)?.status).toBe("failed");
    expect(after.reclaimedLamports).toBe(state.reclaimedLamports);
  });

  it("refuses to build when the wallet changed since the card was made, or the simulation fails", async () => {
    const { key, cookie, state } = await owner();
    const reclaim = open(state, "reclaim")[0];
    const revoke = open(state, "revoke")[0];
    world.simulateErr = { InstructionError: [2, "InvalidAccountData"] };
    const sim = await chief.post<{ error: string }>(`/api/cards/${revoke.id}/build`, {}, cookie);
    world.simulateErr = null;
    expect(sim.status).toBe(422);
    expect(sim.body.error).toMatch(/would fail right now/);
    // The dust is now worth $5: the card that would burn it is refused at build time.
    const dust = [...world.markets.values()].find((m) => m.symbol === "DUST")!;
    world.addMarket({ ...dust, priceUsd: 0.001 });
    await chief.purgeCache();
    const changed = await chief.post<{ error: string; blocks: { rule: string }[] }>(`/api/cards/${reclaim.id}/build`, {}, cookie);
    world.addMarket(dust);
    await chief.purgeCache();
    expect(changed.status).toBe(422);
    expect(changed.body.blocks.map((b) => b.rule)).toContain("burn_value_over_1usd");
    expect(world.sent.filter((t) => describeTx(t.wire).feePayer === key.address)).toEqual([]);
  });
});

describe("Claude decides, and never decides the transaction", () => {
  it("an answer that breaks the rules is refused and sent back; the fixed answer is used, its extras ignored", async () => {
    world.claude = hostileClaude(1);
    const before = world.claudeRequests.length;
    const { state } = await owner();
    const cards = open(state);
    expect(cards.map((c) => c.kind).sort()).toEqual(["exit", "reclaim", "revoke"]);
    expect(cards.every((c) => c.wording === "claude")).toBe(true);
    const text = JSON.stringify(state);
    expect(text).not.toContain(ATTACKER);
    expect(text).not.toContain("<script>");
    expect(text).not.toContain("transfer");
    // The second request carries the validator's reasons back to Claude.
    const mine = world.claudeRequests.slice(before);
    expect(mine.length).toBe(2);
    const back = JSON.stringify(mine[1].messages.at(-1));
    for (const reason of ["digits outside a placeholder", "unknown placeholder {f99}", "unknown candidate id", "appears twice", "markup"]) expect(back).toContain(reason);
    // Actions are the detectors' own, whatever Claude wrote.
    expect(cards.find((c) => c.kind === "exit")!.action).toEqual({ type: "swap_to_usdc", mint: JUP_MINT, amountRaw: JUP_HELD.toString(), decimals: 6, maxSlippageBps: 100 });
  });

  it("twice wrong: plain template wording from the facts, and the run says so", async () => {
    world.claude = hostileClaude(9);
    const { state } = await owner();
    expect(open(state).length).toBe(3);
    expect(open(state).every((c) => c.wording === "template")).toBe(true);
    expect(state.lastRun!.skipped.map((s) => s.reason)).toContain("plain wording (invalid twice)");
    expect(JSON.stringify(state)).not.toContain(ATTACKER);
  });

  it("Claude unavailable: template wording, and the run still finishes", async () => {
    world.claude = failingClaude(529);
    const { state } = await owner();
    expect(state.lastRun!.stage).toBe("done");
    expect(open(state).every((c) => c.wording === "template")).toBe(true);
    expect(state.lastRun!.skipped.map((s) => s.reason)).toContain("plain wording (claude error)");
  });

  it("Claude's own lookups go to CoinGecko through our client and show in the run as asked by Claude", async () => {
    world.claude = lookupThenSubmitClaude("get_token_info");
    const { state } = await owner();
    const asked = state.lastRun!.calls.filter((c) => /asked by Claude/.test(c.note ?? ""));
    expect(asked.map((c) => c.path)).toEqual(["/onchain/networks/solana/tokens/{address}/info"]);
    expect(open(state).every((c) => c.wording === "claude")).toBe(true);
  });

  it("what Claude is sent: candidates as c1, c2, no wallet or token addresses, stranger-written text quoted as data", async () => {
    const before = world.claudeRequests.length;
    const { key, w } = await owner();
    const req = world.claudeRequests.slice(before)[0];
    const text = JSON.stringify(req);
    expect(text).not.toContain(key.address);
    for (const a of Object.values(w.accounts)) expect(text).not.toContain(a);
    for (const m of [...Object.values(w.mints), JUP_MINT]) expect(text).not.toContain(m);
    expect(walletData(req).candidates.map((c) => c.id)).toEqual(["c1", "c2", "c3"]);
    expect(req.tools?.map((t) => t.name)).toEqual(["get_token_info", "get_pool_candles", "get_news", "submit_inbox"]);
  });

  it("an unchanged wallet costs no second Claude call: the next run keeps the open cards", async () => {
    const { key, state } = await owner();
    const before = world.claudeRequests.length;
    await chief.purgeCache();
    const next = await chief.tick(key.address);
    expect(world.claudeRequests.length).toBe(before);
    expect(next.lastRun!.skipped.map((s) => s.reason)).toContain("nothing changed since the last decision, so Claude was not asked");
    expect(open(next).map((c) => c.id).sort()).toEqual(open(state).map((c) => c.id).sort());
  });

  // Dec 15, live on an example: a kept card said "worth $101.98" above a sale line of $94.85, the first from the look
  // that made the card and the second from the latest. A kept card's words and facts now follow each look.
  it("a kept card shows the next run's figures: its sentence, its facts and its sale line agree after a price move", async () => {
    const { key, state } = await owner();
    const worth = (c: Card) => c.facts.find((f) => /is worth now, at CoinGecko's price$/.test(f.label))!;
    const card = open(state, "exit")[0];
    expect(card.body).toContain(worth(card).display);
    expect(card.sale!.usd).toBeCloseTo(worth(card).value as number, 6);
    const m = world.markets.get(JUP_MINT)!;
    const was = m.priceUsd!;
    m.priceUsd = was * 0.9;
    try {
      const before = world.claudeRequests.length;
      await chief.purgeCache();
      const next = await chief.tick(key.address);
      expect(world.claudeRequests.length).toBe(before); // Claude was not asked again
      expect(next.lastRun!.skipped.map((s) => s.reason)).toContain("nothing changed since the last decision, so Claude was not asked");
      const kept = open(next, "exit")[0];
      expect(kept.id).toBe(card.id);
      expect(kept.title).toBe(card.title);
      expect(kept.action).toEqual(card.action);
      expect(worth(kept).value as number).toBeCloseTo((worth(card).value as number) * 0.9, 6);
      expect(worth(kept).display).not.toBe(worth(card).display);
      expect(kept.body).toBe(card.body.replace(worth(card).display, worth(kept).display));
      expect(kept.body).not.toContain(worth(card).display);
      expect(kept.sale!.usd).toBeCloseTo(worth(kept).value as number, 6);
      // Every fact of every kept card is tied to a call of this run, and is as new as this run.
      const callIds = new Set(next.lastRun!.calls.map((c) => c.id));
      for (const c of open(next)) {
        for (const f of c.facts) {
          if (!f.ours) for (const id of f.callIds) expect(callIds.has(id), `${c.kind} fact "${f.label}" cites ${id}`).toBe(true);
          expect(Date.parse(f.asOf)).toBeGreaterThanOrEqual(Date.parse(next.lastRun!.startedAt) - 60_000);
        }
      }
    } finally {
      m.priceUsd = was;
    }
  });
});
