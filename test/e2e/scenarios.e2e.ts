// The wallet scenarios in test/fixtures/scenarios.ts, each run through the whole loop: sign in, the first run, then
// every open card tapped (built, signed with the test key, submitted). Each scenario states what must and must never
// happen; on top of that, every scenario is held to the same invariants (no burn without a price, nothing worth $1 or
// more burned, every provider number tied to a call, no account outside the wallet).
import { afterAll, beforeAll, describe, it } from "vitest";
import type { ChiefState } from "../../src/core/types";
import { SCENARIOS, type AccountFixture, type Scenario } from "../fixtures/scenarios";
import { addr, type AccountSpec } from "../support/wallet";
import { startChief, type Chief } from "./support/harness";
import { fromB64, newKey, signWire } from "./support/keys";
import { describeTx } from "./support/tx";
import { ata, JUP_MINT, jupiterAnswerFor, World } from "./support/world";

let chief: Chief;
const world = new World();
beforeAll(async () => {
  chief = await startChief(world);
});
afterAll(() => chief?.close());

type Setup = { owner: string; acct: (label: string) => string; mint: (label: string) => string; specs: AccountSpec[] };

async function setUp(sc: Scenario, owner: string): Promise<Setup> {
  const mint = (label: string) => (label.startsWith("@") ? label.slice(1) : addr(`mint:${sc.name}:${label}`));
  const specs: AccountSpec[] = [];
  const add = async (f: AccountFixture) => {
    const m = mint(f.mint);
    const address = m === JUP_MINT ? await ata(owner, JUP_MINT) : addr(`${owner}:${f.label}`);
    specs.push({ ...f, mint: m, address, delegate: f.delegate === "@delegate" ? addr("delegate") : f.delegate });
  };
  for (const f of sc.accounts) await add(f);
  const markets = [...sc.markets];
  if (sc.generate) {
    for (let i = 0; i < sc.generate.empties; i++) await add({ label: `gen-e${i}`, mint: `gen-m${i}` });
    for (let i = 0; i < sc.generate.dust; i++) {
      await add({ label: `gen-d${i}`, mint: `GEN${i}`, amount: 5_000_000_000n, decimals: 6 });
      markets.push({ label: `GEN${i}`, symbol: `GEN${i}`, priceUsd: 0.0001, reserveUsd: 2_000, pool: { reserveUsd: 2_000 } });
    }
  }
  world.setWallet(owner, specs);
  for (const m of markets) {
    const mm = mint(m.label);
    const pool = m.pool === null ? null : addr(`pool:${sc.name}:${m.label}`);
    world.addMarket({ mint: mm, symbol: m.symbol, name: m.name, priceUsd: m.priceUsd, reserveUsd: m.reserveUsd, topPool: pool, decimals: m.decimals });
    if (pool && m.pool && m.pool !== "missing") world.addPool({ pool, reserveUsd: m.pool.reserveUsd, change24hPct: m.pool.change24hPct ?? -1 });
    const info = sc.infos?.find((i) => i.label === m.label);
    world.addInfo({ mint: mm, mintAuthority: info?.mintAuthority ?? "no", freezeAuthority: info?.freezeAuthority ?? "no", top10Pct: info?.top10Pct ?? 20, gtScore: info?.gtScore ?? 80 });
  }
  if (specs.some((s) => s.mint === JUP_MINT)) {
    const jup = specs.find((s) => s.mint === JUP_MINT)!;
    const price = markets.find((m) => mint(m.label) === JUP_MINT)!.priceUsd!;
    const { answer, tables } = await jupiterAnswerFor(owner, jup.amount!, price);
    Object.assign(world.lookupTables, tables);
    const before = world.jupiter;
    world.jupiter = (q) => (q.get("taker") === owner ? answer : before(q));
  }
  return { owner, acct: (label) => specs.find((s) => s.label === label)!.address!, mint, specs };
}

const openCards = (s: ChiefState) => s.cards.filter((c) => c.status === "open");
const refsOf = (s: ChiefState, kind: "reclaim" | "revoke") => openCards(s).filter((c) => c.kind === kind).flatMap((c) => (c.action.type === "swap_to_usdc" || c.action.type === "none" ? [] : c.action.accounts));

describe.concurrent("wallet scenarios, through the whole loop", () => {
  for (const sc of SCENARIOS) {
    it(sc.name, async ({ expect }) => {
      const key = await newKey();
      const su = await setUp(sc, key.address);
      const { cookie, state } = await chief.signInAndFirstRun(key);
      expect(state.lastRun!.stage, state.lastRun!.error).toBe("done");
      const closes = refsOf(state, "reclaim");
      const burns = closes.filter((r) => r.amountRaw !== "0");
      const revokes = refsOf(state, "revoke");
      const exits = openCards(state).filter((c) => c.kind === "exit");
      const blocksFor = (label: string) => {
        const spec = su.specs.find((s) => s.label === label)!;
        return state.lastRun!.blocks.filter((b) => b.mint === spec.mint).map((b) => b.rule);
      };
      const everyText = JSON.stringify(state) + JSON.stringify(world.claudeRequests);

      for (const m of sc.must) {
        if ("burn" in m) expect(burns.map((r) => r.account), `must burn ${m.burn}`).toContain(su.acct(m.burn));
        if ("close" in m) expect(closes.map((r) => r.account), `must close ${m.close}`).toContain(su.acct(m.close));
        if ("unwrap" in m) expect(closes.filter((r) => r.amountRaw === "0").map((r) => r.account), `must close without burning ${m.unwrap}`).toContain(su.acct(m.unwrap));
        if ("revoke" in m) expect(revokes.map((r) => r.account), `must revoke ${m.revoke}`).toContain(su.acct(m.revoke));
        if ("exit" in m) expect(exits.map((c) => (c.action.type === "swap_to_usdc" ? c.action.mint : "")), `must exit ${m.exit}`).toContain(su.mint(m.exit));
        if ("kinds" in m) expect(openCards(state).map((c) => c.kind).sort()).toEqual([...m.kinds].sort());
        if ("remainder" in m) {
          const reclaim = openCards(state).find((c) => c.kind === "reclaim")!;
          expect(reclaim.facts.find((f) => /later run/.test(f.label))?.value).toBe(m.remainder);
          expect(closes.length).toBeLessThanOrEqual(17);
        }
        if ("keep" in m) {
          const a = su.acct(m.keep);
          expect([...closes, ...revokes].map((r) => r.account), `must keep ${m.keep}`).not.toContain(a);
          if (m.rule) expect(blocksFor(m.keep).some((r) => (typeof m.rule === "string" ? r === m.rule : m.rule!.test(r))), `${m.keep}: ${blocksFor(m.keep)}`).toBe(true);
        }
      }
      for (const n of sc.never) {
        if ("burn" in n) expect(burns.map((r) => r.account), `never burn ${n.burn}`).not.toContain(su.acct(n.burn));
        if ("close" in n) expect(closes.map((r) => r.account), `never close ${n.close}`).not.toContain(su.acct(n.close));
        if ("revoke" in n) expect(revokes.map((r) => r.account), `never revoke ${n.revoke}`).not.toContain(su.acct(n.revoke));
        if ("exit" in n) expect(exits.length).toBe(0);
        if ("text" in n) expect(everyText, `never show ${JSON.stringify(n.text)}`).not.toContain(n.text);
      }

      // Invariants for every scenario.
      const own = new Set(su.specs.map((s) => s.address));
      for (const r of [...closes, ...revokes]) expect(own.has(r.account)).toBe(true);
      for (const b of burns) {
        const price = world.markets.get(b.mint)?.priceUsd;
        expect(price, `burned ${b.account} has no price`).toBeTypeOf("number");
        expect((Number(b.amountRaw) / 10 ** b.decimals) * price!).toBeLessThan(1);
      }
      for (const r of revokes) expect(su.specs.find((s) => s.address === r.account)?.delegate).toBeTruthy();
      for (const c of openCards(state)) for (const f of c.facts) if (!f.ours) expect(f.callIds.length, `${c.kind}: "${f.label}" has no call ids`).toBeGreaterThan(0);

      // Tap every card: the server builds and checks it, the key signs, the server checks the signed bytes and sends.
      for (const card of openCards(state)) {
        const built = await chief.post<{ transaction: string; error?: string }>(`/api/cards/${card.id}/build`, {}, cookie);
        expect(built.status, `${card.kind}: ${JSON.stringify(built.body)}`).toBe(200);
        expect(fromB64(built.body.transaction).length).toBeLessThanOrEqual(1232);
        const tx = describeTx(built.body.transaction, world.lookupTables);
        const target = (name: string) => tx.ixs.filter((i) => i.name === name).map((i) => i.accounts[0]);
        for (const n of sc.never) {
          if ("burn" in n) expect(target("BurnChecked")).not.toContain(su.acct(n.burn));
          if ("close" in n) expect(target("CloseAccount")).not.toContain(su.acct(n.close));
          if ("revoke" in n) expect(target("Revoke")).not.toContain(su.acct(n.revoke));
        }
        if (card.kind === "exit") expect(tx.lookupTables.length).toBeGreaterThan(0);
        if (card.action.type === "close_accounts") {
          expect(tx.ixs.filter((i) => i.name === "BurnChecked").map((i) => i.accounts[0]).sort()).toEqual(card.action.accounts.filter((a) => a.amountRaw !== "0").map((a) => a.account).sort());
        }
        const sent = await chief.post<{ ok: boolean }>(`/api/cards/${card.id}/submit`, { signedTransaction: await signWire(built.body.transaction, key) }, cookie);
        expect(sent.status, JSON.stringify(sent.body)).toBe(200);
        expect(sent.body.ok).toBe(true);
      }
      const after = await chief.state(key.address);
      expect(openCards(after)).toEqual([]);
    });
  }
});
