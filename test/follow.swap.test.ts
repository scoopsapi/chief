// The desk's checks on Jupiter's answer for the vault, and on the transaction the on-chain part built, before the Chief
// key signs; plus the depth test and the feed's silence note through the desk.
import { getBase64Decoder, getBase64Encoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { ACCEPT_PHRASE, ACCEPT_VERSION } from "../src/core/follow/contract";
import { Desk, type DeskStore } from "../src/core/follow/desk";
import { checkChainTx, checkFollowSwap, vaultAccount, type SwapExpect } from "../src/core/follow/swap";
import { ROUTE_ACCOUNTS, USDC_MINT, type JupBuild } from "../src/core/jupiter";
import { addr } from "./support/wallet";
import { BREAKOUT_MINT, FakeDeskWorld, pushEvent, TOKEN_PROGRAM, vaultRoute } from "./e2e/support/follow";
import { newKey, signWire } from "./e2e/support/keys";

const VAULT = addr("vault:test");

async function buyCase(): Promise<{ b: JupBuild; x: SwapExpect }> {
  const { build } = await vaultRoute(VAULT, USDC_MINT, BREAKOUT_MINT, 5_000_000n, 10_000_000n);
  const x: SwapExpect = {
    side: "buy",
    vault: VAULT,
    inputMint: USDC_MINT,
    outputMint: BREAKOUT_MINT,
    amountRaw: 5_000_000n,
    slippageCapBps: 100,
    inputAccount: await vaultAccount(VAULT, USDC_MINT, TOKEN_PROGRAM),
    outputAccount: await vaultAccount(VAULT, BREAKOUT_MINT, TOKEN_PROGRAM),
    prices: { inputUsd: 1, outputUsd: 0.5, inputDecimals: 6, outputDecimals: 6 },
  };
  return { b: build, x };
}
const withAccount = (b: JupBuild, k: number, to: string): JupBuild => ({ ...b, swapInstruction: { ...b.swapInstruction, accounts: b.swapInstruction.accounts.map((a, i) => (i === k ? { ...a, pubkey: to } : a)) } });
function withData(b: JupBuild, at: number, write: (v: DataView) => void): JupBuild {
  const d = Uint8Array.from(getBase64Encoder().encode(b.swapInstruction.data));
  write(new DataView(d.buffer));
  void at;
  return { ...b, swapInstruction: { ...b.swapInstruction, data: getBase64Decoder().decode(d) } };
}

describe("Jupiter's answer for the vault", () => {
  it("passes the vault's own swap", async () => {
    const { b, x } = await buyCase();
    expect(checkFollowSwap(b, x)).toEqual([]);
  });

  it("refuses anything that sends the tokens elsewhere or lets someone else authorise it", async () => {
    const { b, x } = await buyCase();
    const thief = addr("thief");
    expect(checkFollowSwap(withAccount(b, ROUTE_ACCOUNTS.destination, thief), x)).toContain("Its swap would send the tokens to an account that isn't the vault's.");
    expect(checkFollowSwap(withAccount(b, ROUTE_ACCOUNTS.authority, thief), x)).toContain("Its swap is authorised by someone other than the vault.");
    expect(checkFollowSwap(withAccount(b, ROUTE_ACCOUNTS.source, thief), x)).toContain("Its swap takes tokens from an account other than the vault's own.");
    expect(checkFollowSwap(withAccount(b, 20, "11111111111111111111111111111111"), x)).toContain("Its swap route names the System program, which could move SOL.");
    expect(checkFollowSwap(withAccount(b, 20, VAULT), x)).toContain("Its swap route uses the vault beyond authorising the swap.");
    expect(checkFollowSwap({ ...b, setupInstructions: [{ ...b.setupInstructions[0], accounts: b.setupInstructions[0].accounts.map((a, i) => (i === 2 ? { ...a, pubkey: thief } : a)) }] }, x)).toContain("Jupiter's route sets up something other than the vault's own token account.");
  });

  it("refuses fees, a kept better price, other amounts, extra instructions, and a buy far from CoinGecko's price", async () => {
    const { b, x } = await buyCase();
    expect(checkFollowSwap(withData(b, 0, (v) => v.setUint16(9 + 18, 50, true)), x)).toContain("Jupiter's swap instruction pays a platform fee.");
    expect(checkFollowSwap(withData(b, 0, (v) => v.setUint16(9 + 20, 10, true)), x)).toContain("Jupiter's swap instruction would keep part of any better price than quoted.");
    expect(checkFollowSwap({ ...b, inAmount: "6000000" }, x)).toContain("Jupiter quoted a different amount.");
    expect(checkFollowSwap({ ...b, tipInstruction: b.swapInstruction }, x)).toContain("Jupiter's route adds instructions we don't accept (cleanup, extras or a tip).");
    expect(checkFollowSwap({ ...b, priceImpactPct: 0.06 }, x)).toContain("This buy would move the price 6.0%, above the 5% limit.");
    expect(checkFollowSwap(b, { ...x, prices: { ...x.prices!, outputUsd: 0.6 } })[0]).toMatch(/away from CoinGecko's, above the 10% limit/);
    // A sale is never held back by the market checks: only by where the tokens go.
    expect(checkFollowSwap({ ...b, priceImpactPct: 0.5 }, { ...x, side: "sell", prices: undefined })).toEqual([]);
  });
});

describe("the on-chain part's transaction", () => {
  it("must be paid and signed by the Chief key alone and carry the ticket's memo once", async () => {
    const w = await FakeDeskWorld.create();
    const chain = w.chain();
    const owner = await newKey();
    const { account } = await chain.setup({ owner: owner.address, chiefKey: w.chiefKey, depositUsdcRaw: 1n, usdcDailyCapUsd: 10, perSwapMaxUsd: 5 });
    const { b } = await buyCase();
    const good = (await chain.policySwap({ account, side: "buy", swap: b, memo: "chief-follow:v1 trade=1 t=abc", computeUnits: 200_000, microLamports: 1_000 })).transaction;
    expect(checkChainTx(good, w.chiefKey, "chief-follow:v1 trade=1 t=abc")).toEqual([]);
    expect(checkChainTx(good, w.chiefKey, "chief-follow:v1 trade=2 t=abc")).toEqual(["It does not carry this ticket's memo exactly once."]);
    expect(checkChainTx(good, owner.address, "chief-follow:v1 trade=1 t=abc")).toEqual(["Chief's key is not the one paying for it."]);
    const ownerPays = (await chain.ownerAction({ account, kind: "stop" })).transaction;
    expect(checkChainTx(ownerPays, w.chiefKey, "x")).toContain("Chief's key is not the one paying for it.");
    const pricey = (await chain.policySwap({ account, side: "sell", swap: b, memo: "m", computeUnits: 200_000, microLamports: 20_000_000 })).transaction;
    expect(checkChainTx(pricey, w.chiefKey, "m")).toEqual(["Its priority fee is above the sell ladder's top step."]);
    expect(checkChainTx("bm90IGEgdHg=", w.chiefKey, "m")).toEqual(["The on-chain part's transaction could not be read."]);
  });
});

class MapStore implements DeskStore {
  m = new Map<string, string>();
  get(k: string) {
    return this.m.get(k) ?? null;
  }
  put(k: string, v: string) {
    this.m.set(k, v);
  }
}

async function deskRig() {
  const w = await FakeDeskWorld.create();
  const owner = await newKey();
  const desk = new Desk(new MapStore(), w, w.chain(), owner.address);
  await desk.accept(ACCEPT_VERSION, ACCEPT_PHRASE);
  const s = await desk.prepareSetup({ depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25 });
  await desk.submitSetup(s.body.setupId, await Promise.all((s.body.transactions as string[]).map((t) => signWire(t, owner))));
  await desk.tick();
  return { w, desk };
}

describe("the desk's depth test and the feed's silence", () => {
  it("refuses a buy whose round trip at our size loses more than 3% (deep)", async () => {
    const { w, desk } = await deskRig();
    w.route = (p) => ({ price: p.inputMint === USDC_MINT ? 0.5 : 0.48 }); // sell back 4% lower
    await desk.onEvents([pushEvent("opened", 140)]);
    await desk.tick();
    const row = desk.state().journal.find((e) => e.ticketId.startsWith("tk:140"))!;
    expect(row.state).toBe("refused");
    expect(row.why).toMatch(/^depth test: a round trip at our size loses 4\.\d+%, over 3%/);
  });

  it("writes a note, and sells nothing, when the feed is quiet for 90 minutes with a position open", async () => {
    const { w, desk } = await deskRig();
    await desk.onEvents([pushEvent("opened", 141)]);
    await desk.tick();
    w.site = new Error("site down");
    w.clock += 91 * 60_000;
    await desk.tick();
    const s = desk.state();
    expect(s.journal[0].why).toBe("Note: no word from Breakout's feed for 90 minutes; the backstops keep watching. Nothing was sold.");
    expect(s.positions[0].status).toBe("open");
    await desk.tick();
    expect(desk.state().journal.filter((e) => e.ticketId.startsWith("note:quiet"))).toHaveLength(1);
    void BREAKOUT_MINT;
  });
});
