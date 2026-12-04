// The sell probe (FollowChain.policyProbe) on the Surfpool copy of mainnet: one transaction, simulated only, that buys
// through the buy permission and sells the buy's guaranteed minimum through the sell permission, both inside the guard.
// A liquid token probes fine; a sale whose only route cannot go through a permission (Manifest) fails the probe.
// Sizes are measured: two permission calls in one version 0 transaction are close to the 1,232-byte limit.
import { beforeAll, describe, expect, inject, it } from "vitest";
import { address, generateKeyPairSigner, getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder, type KeyPairSigner } from "@solana/kit";
import { chainMinOut, decodeRouteArgs, parseBuild, type JupBuild } from "../../src/core/jupiter";
import type { FollowAccount } from "../../src/core/follow/contract";
import { ataOf, createLookupTableIx, extendLookupTableIx, JUPITER_BUILD_HINTS, JUPITER_RETRY_MAX_ACCOUNTS, lookupTablePda, SquadsFollowChain, USDC } from "../../src/core/squads";
import { errName, jupBuild, newKey, rpc, sendIxs, setToken, signAndSend, tokenAmount, writeProgram } from "./support/fork";

const JUP = address("JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN");
const WSOL = address("So11111111111111111111111111111111111111112");
let owner: KeyPairSigner;
let chief: KeyPairSigner;
let chain: SquadsFollowChain;
let account: FollowAccount;
const measured: Record<string, unknown>[] = [];

const minOut = (b: JupBuild) => chainMinOut(decodeRouteArgs(getBase64Encoder().encode(b.swapInstruction.data) as Uint8Array)!);

let accountTable = "";

/** Real routes for the probe: 1 USDC into `mint`, and the sale of the buy's guaranteed minimum back to USDC. */
async function routes(mint: string, n: number, sellDexes?: string[]) {
  const buy = parseBuild(await jupBuild({ inputMint: USDC, outputMint: mint, amount: 1_000_000n, taker: account.vault, maxAccounts: n }));
  const sell = parseBuild(await jupBuild({ inputMint: mint, outputMint: USDC, amount: minOut(buy), taker: account.vault, maxAccounts: n, dexes: sellDexes }));
  return { buy, sell };
}
/** The probe as built, its size, or the size it would have been ("too large: N bytes"). */
async function probe(r: { buy: JupBuild; sell: JupBuild }, withTable: boolean, label: string) {
  try {
    const p = await chain.policyProbe({ account, ...r, memo: "probe 1234", computeUnits: 1_400_000, accountTables: withTable ? [accountTable] : undefined });
    const size = getBase64Encoder().encode(p.transaction).length;
    measured.push({ label, accountTable: withTable, size, memoIncluded: p.memoIncluded, routes: [r.buy.routeLabels, r.sell.routeLabels] });
    return p;
  } catch (e) {
    if (!/too large/.test((e as Error).message)) throw e;
    measured.push({ label, accountTable: withTable, tooLarge: /(\d+) bytes/.exec((e as Error).message)![1], routes: [r.buy.routeLabels, r.sell.routeLabels] });
    return null;
  }
}
async function simulate(wire: string) {
  const { value } = await rpc().simulateTransaction(wire as never, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }).send();
  return { err: value.err, error: errName(value.logs), units: value.unitsConsumed, logs: value.logs ?? [] };
}

beforeAll(async () => {
  const guardId = (await generateKeyPairSigner()).address;
  await writeProgram(guardId, inject("guardSoPath"));
  owner = await newKey(10n);
  chief = await newKey(10n);
  await setToken(owner.address, USDC, 50_000_000n);
  chain = new SquadsFollowChain({ rpc: rpc(), guardProgram: guardId });
  const r = await chain.setup({ owner: owner.address, chiefKey: chief.address, depositUsdcRaw: 20_000_000n, usdcDailyCapUsd: 15, perSwapMaxUsd: 5 });
  account = r.account;
  for (const t of r.transactions) expect((await signAndSend(t, [owner])).error).toBe(null);
  // The proposed per-account lookup table, made here by the Chief key on the copy (on mainnet: at setup).
  const slot = await rpc().getSlot({ commitment: "finalized" }).send();
  const [table, bump] = await lookupTablePda(chief.address, slot);
  accountTable = table;
  const made = await sendIxs(chief, [
    createLookupTableIx({ table, bump, recentSlot: slot, authority: chief.address, payer: chief.address }),
    extendLookupTableIx({ table, authority: chief.address, payer: chief.address, addresses: await chain.accountTableAddresses(account) }),
  ]);
  expect(made.error).toBe(null);
  await new Promise((r) => setTimeout(r, 2_000)); // a table is usable from the next slot
});

describe("the sell probe", () => {
  it("a liquid token (JUP) probes fine with the account's lookup table; sizes with and without it are recorded", async () => {
    const vaultUsdc = await ataOf(address(account.vault), USDC);
    const before = await tokenAmount(vaultUsdc);
    let p = null;
    for (const n of [JUPITER_BUILD_HINTS.maxAccounts, JUPITER_RETRY_MAX_ACCOUNTS]) {
      const r = await routes(JUP, n);
      await probe(r, false, `JUP probe, ${n} accounts`);
      p = await probe(r, true, `JUP probe, ${n} accounts`);
      // one swap, for comparison: the buy alone through policySwap, with and without the table
      for (const withTable of [false, true]) {
        const one = await chain.policySwap({ account, side: "buy", swap: r.buy, memo: "copy 1234", computeUnits: 1_400_000, microLamports: 1, accountTables: withTable ? [accountTable] : undefined });
        measured.push({ label: `JUP buy alone, ${n} accounts`, accountTable: withTable, size: getBase64Encoder().encode(one.transaction).length });
      }
      if (p) break;
    }
    expect(p, "the probe fits in one transaction with the account's lookup table").not.toBe(null);
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(p!.transaction));
    const m = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    expect(m.version).toBe(0);
    expect(m.staticAccounts[0]).toBe(chief.address);
    expect(m.header.numSignerAccounts).toBe(1);
    const sim = await simulate(p!.transaction);
    measured.push({ label: "JUP probe simulated", result: sim.err === null ? "ok" : sim.error, units: String(sim.units) });
    expect(sim.err, sim.logs.slice(-6).join("\n")).toBe(null);
    expect(sim.logs.filter((l) => l.startsWith(`Program ${account.guardProgram} invoke`)).length).toBe(4); // the guard before and after each swap
    expect(await tokenAmount(vaultUsdc)).toBe(before); // simulated only: nothing changed
  });

  it("fails when the sale cannot go through: the stop flag raised (the guard), or a sale that cannot complete", async () => {
    const r = await routes(JUP, JUPITER_RETRY_MAX_ACCOUNTS);
    const stop = await chain.ownerAction({ account, kind: "stop" });
    expect((await signAndSend(stop.transaction, [owner])).error).toBe(null);
    const stopped = await simulate((await probe(r, true, "JUP probe while stopped"))!.transaction);
    measured.push({ label: "probe while stopped", result: stopped.error });
    expect(stopped.error).toBe(`${account.guardProgram}: custom program error: 0xd`);
    const resume = await chain.ownerAction({ account, kind: "resume" });
    expect((await signAndSend(resume.transaction, [owner])).error).toBe(null);
    // the sale's promised output raised a hundredfold: the sale itself cannot complete, so the probe fails
    const data = Uint8Array.from(getBase64Encoder().encode(r.sell.swapInstruction.data));
    const v = new DataView(data.buffer);
    v.setBigUint64(17, v.getBigUint64(17, true) * 100n, true);
    const impossible = { ...r.sell, swapInstruction: { ...r.sell.swapInstruction, data: Buffer.from(data).toString("base64") } };
    const failed = await simulate((await probe({ buy: r.buy, sell: impossible }, true, "JUP probe, impossible sale"))!.transaction);
    measured.push({ label: "probe with an impossible sale", result: failed.error });
    expect(failed.err).not.toBe(null);
    expect(failed.error).toMatch(/^JUP6Lkb/); // Jupiter refused the sale, after the buy went through
  });

  it("records what a Manifest-only sale does through the sell permission (the follow build found it refused)", async () => {
    const r = await routes(WSOL, JUPITER_RETRY_MAX_ACCOUNTS, ["Manifest"]);
    expect(r.sell.routeLabels.every((l) => l === "Manifest")).toBe(true);
    const p = await probe(r, true, "wSOL probe, Manifest-only sale");
    const sim = await simulate(p!.transaction);
    measured.push({ label: "Manifest-only sale simulated", result: sim.err === null ? "ok" : sim.error });
  });

  it("refuses to build a probe whose sale sells more than the buy is sure to get, or another token", async () => {
    const buy = parseBuild(await jupBuild({ inputMint: USDC, outputMint: JUP, amount: 1_000_000n, taker: account.vault, maxAccounts: 14 }));
    const tooMuch = parseBuild(await jupBuild({ inputMint: JUP, outputMint: USDC, amount: minOut(buy) + 1n, taker: account.vault, maxAccounts: 14 }));
    await expect(chain.policyProbe({ account, buy, sell: tooMuch, memo: "x", computeUnits: 1_400_000 })).rejects.toThrow(/more than its buy is sure to receive/);
    await setToken(account.vault, WSOL, 0n);
    const other = parseBuild(await jupBuild({ inputMint: WSOL, outputMint: USDC, amount: 1_000_000n, taker: account.vault, maxAccounts: 14 }));
    await expect(chain.policyProbe({ account, buy, sell: other, memo: "x", computeUnits: 1_400_000 })).rejects.toThrow(/does not sell what its buy bought/);
  });

  it("reports the measured probes", () => {
    console.log(`PROBES ${JSON.stringify(measured)}`);
    expect(measured.length).toBeGreaterThan(0);
  });
});
