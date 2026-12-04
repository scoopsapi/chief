// Card C's swap: the builder (Jupiter and Solana mocked; the Jupiter answer is a recorded live /build answer for
// 1 JUP to USDC with a throwaway taker), the quote caps, and hostile swap transactions against the policy.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  blockhash,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createNoopSigner,
  createTransactionMessage,
  getBase64Decoder,
  getBase64EncodedWireTransaction,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  getBase64Encoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Instruction,
} from "@solana/kit";
import { getSetComputeUnitLimitInstruction, getSetComputeUnitPriceInstruction } from "@solana-program/compute-budget";
import { getAddMemoInstruction } from "@solana-program/memo";
import { findAssociatedTokenPda, getCreateAssociatedTokenIdempotentInstruction, getTransferInstruction, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { CallLog } from "../src/core/calls";
import { decodeRouteArgs, JUPITER_PROGRAM, Jupiter, parseBuild, ROUTE_ACCOUNTS, ROUTE_V2_ACCOUNTS, toKitInstruction, USDC_MINT } from "../src/core/jupiter";
import { checkProposal, checkSwapQuote, checkTransaction, swapContextFrom, WALLET_GUARD_PROGRAMS, type SwapContext } from "../src/core/policy";
import { buildSwapForUser, SwapRefused } from "../src/core/tx/swap";
import { DEFAULT_THRESHOLDS, type CandidateAction, type WalletSnapshot } from "../src/core/types";
import { addr, info, JUP, poolOf, snapshot } from "./support/wallet";

const RECORDED = JSON.parse(readFileSync(new URL("./fixtures/jupiter-build-jup-usdc.json", import.meta.url), "utf8"));
const TABLES: Record<string, string[]> = RECORDED.addressesByLookupTableAddress; // what Solana holds for these tables
const TAKER = RECORDED.swapInstruction.accounts[ROUTE_ACCOUNTS.authority].pubkey as string;
const SOURCE = RECORDED.swapInstruction.accounts[ROUTE_ACCOUNTS.source].pubkey as string; // the taker's JUP account
const owner = address(TAKER);
const me = createNoopSigner(owner);
const attacker = address(addr("attacker"));
const SWAP: Extract<CandidateAction, { type: "swap_to_usdc" }> = { type: "swap_to_usdc", mint: JUP.mint, amountRaw: "1000000", decimals: 6, maxSlippageBps: 100 };

/** The taker holds 1 JUP (plus some WIF); JUP shows two warning signs; CoinGecko's recorded price is about $0.223. */
function wallet(o: { price?: number | null; poolReserve?: number } = {}): WalletSnapshot {
  const pool = { ...poolOf(JUP), reserveUsd: o.poolReserve ?? poolOf(JUP).reserveUsd };
  return snapshot(
    [
      { label: "jup", address: SOURCE, mint: JUP.mint, amount: 1_000_000n, owner: TAKER },
      { label: "wif", mint: addr("wif-mint"), amount: 5n, owner: TAKER },
    ],
    {
      wallet: TAKER,
      markets: [{ ...JUP, priceUsd: o.price === undefined ? JUP.priceUsd : o.price, reserveUsd: o.poolReserve ?? JUP.reserveUsd }],
      pools: [pool],
      info: [info(JUP.mint, { mintAuthority: "yes", top10Pct: 80 })],
    },
  );
}
const otherTokenAccount = () => wallet().accounts.find((a) => a.mint !== JUP.mint)!.account;

// ---------------------------------------------------------------------------------------------- mocks

const lookupTableAccount = (addresses: string[]) => ({
  data: { parsed: { type: "lookupTable", info: { addresses, authority: null, deactivationSlot: "18446744073709551615", lastExtendedSlot: "1", lastExtendedSlotStartIndex: 0 } }, program: "address-lookup-table", space: BigInt(56 + 32 * addresses.length) },
  executable: false,
  lamports: 1_000_000n,
  owner: "AddressLookupTab1e1111111111111111111111111",
  rentEpoch: 0n,
  space: BigInt(56 + 32 * addresses.length),
});
function mockRpc(tables: Record<string, string[]> = TABLES, units = 150_000n, simErr: unknown = null) {
  const calls: string[] = [];
  return {
    calls,
    rpc: {
      getMultipleAccounts: (addrs: string[]) => ({ send: async () => (calls.push("getMultipleAccounts"), { context: { slot: 1n }, value: addrs.map((a) => (tables[a] ? lookupTableAccount(tables[a]) : null)) }) }),
      getLatestBlockhash: () => ({ send: async () => ({ value: { blockhash: blockhash("EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N"), lastValidBlockHeight: 99n } }) }),
      simulateTransaction: () => ({ send: async () => (calls.push("simulate"), { value: { err: simErr, unitsConsumed: units, logs: [] } }) }),
    } as never,
  };
}
function mockJupiter(answer: unknown = RECORDED) {
  const urls: string[] = [];
  const fetchImpl = (async (url: string) => {
    urls.push(String(url));
    return new Response(JSON.stringify(typeof answer === "function" ? (answer as (u: string) => unknown)(String(url)) : answer), { status: 200 });
  }) as unknown as typeof fetch;
  return { jupiter: new Jupiter(new CallLog(2), undefined, fetchImpl, 0), urls };
}
const realFetch = globalThis.fetch;
beforeEach(() => {
  // Helius's priority fee estimate.
  globalThis.fetch = (async () => new Response(JSON.stringify({ result: { priorityFeeEstimate: 20_000 } }))) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const withSwapData = (patch: (d: Uint8Array, v: DataView) => void) => {
  const d = getBase64Encoder().encode(RECORDED.swapInstruction.data).slice();
  patch(d, new DataView(d.buffer));
  return { ...RECORDED, swapInstruction: { ...RECORDED.swapInstruction, data: getBase64Decoder().decode(d) } };
};

// ---------------------------------------------------------------------------------------------- the builder

describe("buildSwapForUser", () => {
  it("asks Jupiter for an exact-in shared-accounts route to USDC with our slippage and no SOL wrapping, and assembles a checked transaction", async () => {
    const { jupiter, urls } = mockJupiter();
    const { rpc, calls } = mockRpc();
    const memo = getAddMemoInstruction({ memo: "chief:v1 run=abc h=0123456789abcdef" });
    const built = await buildSwapForUser({ jupiter, rpc, rpcUrl: "https://example.invalid" }, SWAP, TAKER, wallet(), [memo]);
    const q = new URL(urls[0]).searchParams;
    expect(urls[0]).toMatch(/^https:\/\/api\.jup\.ag\/swap\/v2\/build\?/);
    expect(Object.fromEntries(q)).toMatchObject({ inputMint: JUP.mint, outputMint: USDC_MINT, amount: "1000000", taker: TAKER, slippageBps: "100", wrapAndUnwrapSol: "false", maxBytes: "900", useSharedAccounts: "true" });
    expect(calls).toEqual(["getMultipleAccounts", "simulate"]); // tables read from Solana, then simulated
    expect(built.computeUnits).toBe(150_000 * 1.2 + 5_000);
    expect(built.microLamports).toBe(20_000);
    expect(built.bytes).toBeLessThanOrEqual(1232 - 200);
    expect(built.quote).toMatchObject({ inAmount: "1000000", outAmount: "223250", slippageBps: 100, route: ["Raydium CLMM", "1DEX", "Deriverse"] });
    // The "at least" is what Jupiter's program enforces from the instruction (223,250 less 1%, rounded down), not the
    // answer's own otherAmountThreshold (221,018, rounded up).
    expect(RECORDED.otherAmountThreshold).toBe("221018");
    expect(built.quote.minOut).toBe("221017");
    const msg = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(getBase64Encoder().encode(built.wire)).messageBytes);
    expect(msg.version === 0 && (msg.addressTableLookups?.length ?? 0) > 0).toBe(true);
    expect(checkTransaction(built.wire, TAKER, SWAP, built.context)).toEqual({ ok: true, reasons: [] });
    console.log(`recorded 3-hop route: ${built.bytes} bytes with lookup tables (limit 1232, 200 kept for the wallet)`);
  });

  it("clamps the priority fee to our ceiling", async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ result: { priorityFeeEstimate: 9e12 } }))) as typeof fetch;
    const { jupiter } = mockJupiter();
    const built = await buildSwapForUser({ jupiter, ...mockRpc() , rpcUrl: "x" } as never, SWAP, TAKER, wallet());
    expect(BigInt(built.microLamports) * BigInt(built.computeUnits) / 1_000_000n).toBeLessThanOrEqual(1_000_000n);
  });

  it("refuses when Jupiter's answer breaks a cap, when simulation fails, or when the card asks for more slippage than allowed", async () => {
    const run = (answer: unknown, rpc = mockRpc(), action = SWAP) => buildSwapForUser({ jupiter: mockJupiter(answer).jupiter, rpc: rpc.rpc, rpcUrl: "x" }, action, TAKER, wallet());
    await expect(run({ ...RECORDED, priceImpactPct: "0.08" })).rejects.toThrow(/5% limit/);
    await expect(run(RECORDED, mockRpc(TABLES, 150_000n, { InstructionError: [3, "Custom"] }))).rejects.toThrow(/simulation failed/);
    await expect(run(RECORDED, mockRpc(), { ...SWAP, maxSlippageBps: 300 })).rejects.toBeInstanceOf(SwapRefused);
    await expect(run({ ...RECORDED, swapInstruction: undefined })).rejects.toThrow(/swapInstruction/);
  });

  it("asks again with a smaller byte budget when the route doesn't fit, and gives up after that", async () => {
    // A route padded past the limit: the swap names 40 more accounts that no lookup table holds.
    const padded = { ...RECORDED, swapInstruction: { ...RECORDED.swapInstruction, accounts: [...RECORDED.swapInstruction.accounts, ...Array.from({ length: 40 }, (_, i) => ({ pubkey: addr(`pad-${i}`), isSigner: false, isWritable: false }))] } };
    const second = mockJupiter((url: string) => (new URL(url).searchParams.get("maxBytes") === "900" ? padded : RECORDED));
    const built = await buildSwapForUser({ jupiter: second.jupiter, ...mockRpc(), rpcUrl: "x" } as never, SWAP, TAKER, wallet());
    expect(second.urls.map((u) => new URL(u).searchParams.get("maxBytes"))).toEqual(["900", "800"]);
    expect(built.bytes).toBeLessThanOrEqual(1032);
    const never = mockJupiter(padded);
    await expect(buildSwapForUser({ jupiter: never.jupiter, ...mockRpc(), rpcUrl: "x" } as never, SWAP, TAKER, wallet())).rejects.toThrow(/more (accounts than|than) one transaction holds/);
  });

  it("refuses a lookup table Solana doesn't have", async () => {
    const [first] = Object.keys(TABLES);
    const { [first]: _gone, ...rest } = TABLES;
    void _gone;
    await expect(buildSwapForUser({ jupiter: mockJupiter().jupiter, rpc: mockRpc(rest).rpc, rpcUrl: "x" }, SWAP, TAKER, wallet())).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------------------------- quote caps

describe("checkSwapQuote: the caps on Jupiter's answer", () => {
  const quote = (b: unknown, snap = wallet(), action = SWAP) => checkSwapQuote(parseBuild(b), action, snap);

  it("accepts the recorded answer", () => {
    expect(quote(RECORDED)).toEqual([]);
  });

  it("caps slippage at 1%, or 3% for a pool under $50k", () => {
    expect(quote({ ...RECORDED, slippageBps: 150 }).join(" ")).toMatch(/1% cap/);
    const thin = wallet({ poolReserve: 30_000 });
    const action = { ...SWAP, maxSlippageBps: 300 };
    const at250 = withSwapData((_d, v) => v.setUint16(25, 250, true));
    expect(quote({ ...at250, slippageBps: 250, otherAmountThreshold: "217669" }, thin, action)).toEqual([]);
    expect(quote({ ...at250, slippageBps: 350 }, thin, action).join(" ")).toMatch(/3% cap/);
  });

  it("refuses price impact over 5%", () => {
    expect(quote({ ...RECORDED, priceImpactPct: "0.0501" }).join(" ")).toMatch(/5% limit/);
    expect(quote({ ...RECORDED, priceImpactPct: "0.05" })).toEqual([]);
  });

  it("refuses when Jupiter's price is more than 10% from CoinGecko's, or CoinGecko has none", () => {
    expect(quote(RECORDED, wallet({ price: 0.26 })).join(" ")).toMatch(/away from CoinGecko's/); // Jupiter ≈ $0.223
  });

  it("measures the gap both ways", () => {
    expect(quote(RECORDED, wallet({ price: 0.199 })).join(" ")).toMatch(/away from CoinGecko's/);
    expect(quote(RECORDED, wallet({ price: 0.21 }))).toEqual([]);
    expect(quote(RECORDED, wallet({ price: null })).join(" ")).toMatch(/no CoinGecko price/);
  });

  it("refuses a minimum output below the cap, fees, tips, extra instructions and other pairs or amounts", () => {
    expect(quote({ ...RECORDED, otherAmountThreshold: "200000" }).join(" ")).toMatch(/minimum output/);
    expect(quote(withSwapData((_d, v) => v.setUint16(27, 50, true))).join(" ")).toMatch(/platform fee/);
    expect(quote({ ...RECORDED, tipInstruction: RECORDED.setupInstructions[0] }).join(" ")).toMatch(/tip/);
    expect(quote({ ...RECORDED, otherInstructions: [RECORDED.setupInstructions[0]] }).join(" ")).toMatch(/extras/);
    expect(quote({ ...RECORDED, outputMint: JUP.mint }).join(" ")).toMatch(/pair/);
    expect(quote({ ...RECORDED, inAmount: "2000000" }).join(" ")).toMatch(/amount/);
    expect(quote(withSwapData((_d, v) => v.setBigUint64(9, 5_000_000n, true))).join(" ")).toMatch(/different amount than its quote/);
    expect(quote(withSwapData((d) => (d[0] ^= 1))).join(" ")).toMatch(/exact-in swap/);
  });

  it("refuses an instruction whose slippage differs from the answer's, even under the cap", () => {
    expect(quote(withSwapData((_d, v) => v.setUint16(25, 80, true))).join(" ")).toMatch(/different slippage than its answer/);
    expect(quote({ ...RECORDED, slippageBps: 80 }).join(" ")).toMatch(/different slippage than its answer/);
  });

  it("refuses an instruction that keeps part of a better price (positive slippage)", () => {
    expect(quote(withSwapData((_d, v) => v.setUint16(29, 50, true))).join(" ")).toMatch(/better price/);
  });
});

// ---------------------------------------------------------------------------------------------- hostile transactions

const SWAP_IX = toKitInstruction(RECORDED.swapInstruction);
const SETUP_IX = toKitInstruction(RECORDED.setupInstructions[0]);
let CTX: SwapContext;
beforeEach(async () => {
  CTX = await swapContextFrom(TABLES, TAKER, SWAP, wallet());
});

function wire(ixs: Instruction[], tables: Record<string, string[]> = TABLES, o: { units?: number; price?: bigint; payer?: Address } = {}) {
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(o.payer ?? owner, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash("EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N"), lastValidBlockHeight: 1n }, m),
    (m) => appendTransactionMessageInstructions([getSetComputeUnitLimitInstruction({ units: o.units ?? 200_000 }), getSetComputeUnitPriceInstruction({ microLamports: o.price ?? 10_000n }), ...ixs], m),
  );
  const t = Object.fromEntries(Object.entries(tables).map(([k, v]) => [address(k), v.map((x) => address(x))]));
  return getBase64EncodedWireTransaction(compileTransaction(compressTransactionMessageUsingAddressLookupTables(msg, t)));
}
const swapWith = (patch: { accounts?: Record<number, string>; data?: (v: DataView) => void; extra?: string[] }): Instruction => {
  const accounts = SWAP_IX.accounts!.map((a, i) => (patch.accounts?.[i] ? { ...a, address: address(patch.accounts[i]) } : a));
  for (const x of patch.extra ?? []) accounts.push({ address: address(x), role: AccountRole.WRITABLE });
  const data = Uint8Array.from(SWAP_IX.data!);
  patch.data?.(new DataView(data.buffer));
  return { ...SWAP_IX, accounts, data };
};
const systemTransfer = (to: Address): Instruction => {
  const data = new Uint8Array(12);
  new DataView(data.buffer).setUint32(0, 2, true);
  new DataView(data.buffer).setBigUint64(4, 1_000_000n, true);
  return { programAddress: address("11111111111111111111111111111111"), accounts: [{ address: owner, role: AccountRole.WRITABLE_SIGNER }, { address: to, role: AccountRole.WRITABLE }], data };
};
const check = (w: string, ctx: SwapContext | undefined = CTX, action = SWAP) => checkTransaction(w, TAKER, action, ctx);
const refused = (r: { ok: boolean; reasons: string[] }, match: RegExp) => {
  expect(r.ok).toBe(false);
  for (const x of r.reasons) expect(x).toMatch(/^[A-Z].+\.$/);
  expect(r.reasons.join(" ")).toMatch(match);
};

describe("checkTransaction for exit cards", () => {
  it("accepts the swap with its USDC account setup, a receipt memo and Phantom's Lighthouse assertion", () => {
    const lighthouse: Instruction = { programAddress: address(WALLET_GUARD_PROGRAMS[0]), accounts: [{ address: owner, role: AccountRole.READONLY }], data: new Uint8Array([5, 1, 2]) };
    expect(check(wire([SETUP_IX, SWAP_IX, getAddMemoInstruction({ memo: "chief:v1 run=r h=00" }), lighthouse]))).toEqual({ ok: true, reasons: [] });
    expect(check(wire([SWAP_IX]))).toEqual({ ok: true, reasons: [] }); // USDC account already exists
  });

  it("needs its context: lookup tables read from Solana and your USDC account", () => {
    const w = wire([SETUP_IX, SWAP_IX]);
    refused(checkTransaction(w, TAKER, SWAP), /lookup tables, your USDC account/);
    const msg = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(getBase64Encoder().encode(w)).messageBytes);
    const first = msg.version === 0 ? msg.addressTableLookups![0].lookupTableAddress : "";
    refused(check(w, { ...CTX, lookupTables: { ...CTX.lookupTables, [first]: [] } }), /past the end/);
    const { [first]: _x, ...partial } = CTX.lookupTables;
    void _x;
    refused(check(w, { ...CTX, lookupTables: partial }), /did not read from Solana/);
  });

  const cases: [string, () => string, RegExp][] = [
    ["USDC sent to another owner's account", () => wire([SETUP_IX, swapWith({ accounts: { [ROUTE_ACCOUNTS.destination]: addr("attacker-usdc") } })]), /isn't your USDC account/],
    ["an extra System transfer", () => wire([SETUP_IX, SWAP_IX, systemTransfer(attacker)]), /System program/],
    ["an extra token transfer", () => wire([SETUP_IX, SWAP_IX, getTransferInstruction({ source: address(SOURCE), destination: attacker, authority: me, amount: 1n })]), /outside the swap/],
    ["an inflated amount", () => wire([SETUP_IX, swapWith({ data: (v) => v.setBigUint64(9, 1_000_000_000n, true) })]), /different amount/],
    ["more slippage in the instruction", () => wire([SETUP_IX, swapWith({ data: (v) => v.setUint16(25, 2_000, true) })]), /slippage/],
    ["a platform fee", () => wire([SETUP_IX, swapWith({ data: (v) => v.setUint16(27, 100, true) })]), /platform fee/],
    ["positive slippage kept from a better price", () => wire([SETUP_IX, swapWith({ data: (v) => v.setUint16(29, 50, true) })]), /better price/],
    ["a quoted price far from CoinGecko's", () => wire([SETUP_IX, swapWith({ data: (v) => v.setBigUint64(17, 100_000n, true) })]), /CoinGecko's price/],
    ["a different token sold", () => wire([SETUP_IX, swapWith({ accounts: { [ROUTE_ACCOUNTS.sourceMint]: addr("other-mint") } })]), /different token/],
    ["buying something other than USDC", () => wire([SETUP_IX, swapWith({ accounts: { [ROUTE_ACCOUNTS.destinationMint]: addr("other-mint") } })]), /other than USDC/],
    ["someone else authorising", () => wire([SETUP_IX, swapWith({ accounts: { [ROUTE_ACCOUNTS.authority]: attacker } })]), /someone other than you/],
    ["a source account that isn't yours", () => wire([SETUP_IX, swapWith({ accounts: { [ROUTE_ACCOUNTS.source]: addr("not-mine") } })]), /isn't yours/],
    ["another of your token accounts in the route", () => wire([SETUP_IX, swapWith({ extra: [otherTokenAccount()] })]), /another of your token accounts/],
    ["your wallet in the route", () => wire([SETUP_IX, swapWith({ extra: [TAKER] })]), /your wallet beyond/],
    ["an unknown program", () => wire([SETUP_IX, SWAP_IX, { programAddress: address(addr("evil")), accounts: [], data: new Uint8Array([1]) }]), /program we don't allow/],
    ["a second Jupiter instruction", () => wire([SETUP_IX, SWAP_IX, SWAP_IX]), /more than one Jupiter/],
    ["another Jupiter instruction (exact-out)", () => wire([SETUP_IX, swapWith({ data: (v) => v.setUint8(0, 0x35) })]), /exact-in swap we accept/],
    [
      "a token account created for someone else",
      () => wire([getCreateAssociatedTokenIdempotentInstruction({ payer: me, ata: address(addr("ata")), owner: attacker, mint: address(USDC_MINT) }), SWAP_IX]),
      /for someone other than you/,
    ],
    ["no compute limit and a huge fee", () => wire([SETUP_IX, SWAP_IX], TABLES, { units: 1_400_000, price: 10_000_000n }), /priority fee/],
    ["a fee payer other than you", () => wire([SETUP_IX, SWAP_IX], TABLES, { payer: attacker }), /pay the fee/],
    ["no swap at all", () => wire([SETUP_IX]), /does nothing/],
  ];
  for (const [name, make, match] of cases) it(`refuses ${name}`, () => refused(check(make()), match));

  it("refuses a lookup table that hides a transfer destination", () => {
    // The attacker's USDC account sits in a lookup table, so the transaction bytes never show it. We resolve the table
    // from Solana and the resolved destination is refused.
    const evilTable = addr("evil-table");
    const tables = { ...TABLES, [evilTable]: [addr("attacker-usdc"), attacker] };
    const w = wire([SETUP_IX, swapWith({ accounts: { [ROUTE_ACCOUNTS.destination]: addr("attacker-usdc") } }), systemTransfer(attacker)], tables);
    const msg = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(getBase64Encoder().encode(w)).messageBytes);
    expect(msg.version === 0 && msg.addressTableLookups!.some((l) => l.lookupTableAddress === evilTable)).toBe(true);
    expect(msg.staticAccounts).not.toContain(addr("attacker-usdc"));
    const r = check(w, { ...CTX, lookupTables: tables });
    refused(r, /isn't your USDC account/);
    refused(r, /System program/);
  });

  it("refuses lookup tables on reclaim and revoke cards, and swaps on them", () => {
    refused(checkTransaction(wire([SETUP_IX, SWAP_IX]), TAKER, { type: "revoke", accounts: [] }), /lookup tables/);
  });

  it("refuses every one of 200 random hostile mixes", () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
    const hostile: (() => Instruction)[] = [
      () => systemTransfer(pick([attacker, owner])),
      () => getTransferInstruction({ source: address(SOURCE), destination: attacker, authority: me, amount: 1n }),
      () => swapWith({ accounts: { [ROUTE_ACCOUNTS.destination]: addr(`dest-${rand()}`) } }),
      () => swapWith({ data: (v) => v.setBigUint64(9, BigInt(1_000_001 + Math.floor(rand() * 1e9)), true) }),
      () => swapWith({ data: (v) => v.setUint16(25, 101 + Math.floor(rand() * 9000), true) }),
      () => swapWith({ extra: [pick([TAKER, otherTokenAccount()])] }),
      () => SWAP_IX,
      () => ({ programAddress: address(addr(`p-${rand()}`)), accounts: [], data: new Uint8Array([2]) }),
      () => getCreateAssociatedTokenIdempotentInstruction({ payer: me, ata: address(addr(`a-${rand()}`)), owner: pick([attacker, owner]), mint: address(pick([USDC_MINT, JUP.mint])) }),
    ];
    let refusedCount = 0;
    for (let i = 0; i < 200; i++) {
      const ixs: Instruction[] = [SETUP_IX, SWAP_IX];
      const n = 1 + Math.floor(rand() * 2);
      for (let k = 0; k < n; k++) ixs.splice(Math.floor(rand() * (ixs.length + 1)), 0, pick(hostile)());
      let w: string;
      try {
        w = wire(ixs);
      } catch {
        continue;
      }
      const r = check(w);
      expect(r.ok, `mix ${i}`).toBe(false);
      refusedCount++;
    }
    expect(refusedCount).toBeGreaterThan(150);
  });
});

describe("the recorded answer, decoded", () => {
  it("is Jupiter's exact-in shared-accounts swap from the taker's JUP account to the taker's USDC account", async () => {
    expect(RECORDED.swapInstruction.programId).toBe(JUPITER_PROGRAM);
    const args = decodeRouteArgs(SWAP_IX.data!)!;
    expect(args).toMatchObject({ inAmount: 1_000_000n, quotedOutAmount: 223_250n, slippageBps: 100, platformFeeBps: 0 });
    const [usdcAta] = await findAssociatedTokenPda({ owner, mint: address(USDC_MINT), tokenProgram: TOKEN_PROGRAM_ADDRESS });
    const [jupAta] = await findAssociatedTokenPda({ owner, mint: address(JUP.mint), tokenProgram: TOKEN_PROGRAM_ADDRESS });
    expect(SWAP_IX.accounts![ROUTE_ACCOUNTS.destination].address).toBe(usdcAta);
    expect(SWAP_IX.accounts![ROUTE_ACCOUNTS.source].address).toBe(jupAta);
    expect(CTX.usdcAccount).toBe(usdcAta);
  });

  it("passes checkProposal for the matching exit card", () => {
    const c = { id: `exit:${JUP.mint}`, kind: "exit" as const, subject: {}, severity: "medium" as const, facts: [], action: SWAP, reasonCodes: [] };
    // 1 JUP is about $0.22, under the $5 bar: the bar is what refuses it, nothing else.
    expect(checkProposal(c, wallet(), DEFAULT_THRESHOLDS).blocks.map((b) => b.rule)).toEqual(["position_too_small"]);
  });
});

describe("route_v2, the other swap Jupiter can return (recorded live answer): refused", () => {
  const V2 = JSON.parse(readFileSync(new URL("./fixtures/jupiter-build-route-v2.json", import.meta.url), "utf8"));
  const L = ROUTE_V2_ACCOUNTS;
  const taker = V2.swapInstruction.accounts[L.authority].pubkey as string;
  const source = V2.swapInstruction.accounts[L.source].pubkey as string;
  const tables: Record<string, string[]> = V2.addressesByLookupTableAddress ?? {};
  const action: Extract<CandidateAction, { type: "swap_to_usdc" }> = { type: "swap_to_usdc", mint: JUP.mint, amountRaw: "1000000", decimals: 6, maxSlippageBps: 100 };
  const out = Number(V2.outAmount) / 1e6; // the recorded quote's own price stands in for CoinGecko's
  const snap = () =>
    snapshot([{ label: "jup", address: source, mint: JUP.mint, amount: 1_000_000n, owner: taker }], {
      wallet: taker,
      markets: [{ ...JUP, priceUsd: out }],
      pools: [poolOf(JUP)],
      info: [info(JUP.mint, { mintAuthority: "yes", top10Pct: 80 })],
    });
  const ix = toKitInstruction(V2.swapInstruction);
  const setup = toKitInstruction(V2.setupInstructions[0]);
  const patched = (accounts: Record<number, string> = {}, data?: (v: DataView) => void): Instruction => {
    const d = Uint8Array.from(ix.data!);
    data?.(new DataView(d.buffer));
    return { ...ix, data: d, accounts: ix.accounts!.map((a, i) => (accounts[i] ? { ...a, address: address(accounts[i]) } : a)) };
  };
  const build = (ixs: Instruction[]) => {
    const msg = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(address(taker), m),
      (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash("EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N"), lastValidBlockHeight: 1n }, m),
      (m) => appendTransactionMessageInstructions([getSetComputeUnitLimitInstruction({ units: 200_000 }), ...ixs], m),
    );
    const t = Object.fromEntries(Object.entries(tables).map(([k, v]) => [address(k), v.map((x) => address(x))]));
    return getBase64EncodedWireTransaction(compileTransaction(compressTransactionMessageUsingAddressLookupTables(msg, t)));
  };
  const checkV2 = async (ixs: Instruction[]) => checkTransaction(build(ixs), taker, action, await swapContextFrom(tables, taker, action, snap()));

  it("decodes as route_v2 with the taker's own accounts, and is refused by the quote check and the policy", async () => {
    const args = decodeRouteArgs(ix.data!)!;
    expect(args.kind).toBe("route_v2");
    expect(args).toMatchObject({ inAmount: 1_000_000n, slippageBps: 100, platformFeeBps: 0, positiveSlippageBps: 0 });
    expect(ix.accounts![L.destinationOverride].address).toBe(JUPITER_PROGRAM); // the optional override, unused
    // In route_v2 the taker signs for a pool step directly (account 12 of this recorded route).
    expect(ix.accounts!.findIndex((a, i) => i !== L.authority && a.address === taker)).toBeGreaterThan(L.program);
    expect(checkSwapQuote(parseBuild(V2), action, snap())).toEqual([expect.stringMatching(/not its shared-accounts route/)]);
    const r = await checkV2([setup, ix]);
    refused(r, /not Jupiter's shared-accounts route/);
    refused(r, /your wallet beyond authorising the swap/);
  });

  it("refuses the optional destination override pointed elsewhere, another destination, and a bigger amount", async () => {
    refused(await checkV2([setup, patched({ [L.destinationOverride]: addr("attacker-usdc") })]), /isn't your USDC account/);
    refused(await checkV2([setup, patched({ [L.destination]: addr("attacker-usdc") })]), /isn't your USDC account/);
    refused(await checkV2([setup, patched({}, (v) => v.setBigUint64(8, 2_000_000n, true))]), /different amount/);
    refused(await checkV2([setup, patched({ [L.authority]: attacker })]), /someone other than you/);
  });

  it("never your wallet as a pool step's authority, the System program or your other accounts in the route", async () => {
    const withExtra = (extra: string): Instruction => ({ ...ix, accounts: [...ix.accounts!, { address: address(extra), role: AccountRole.READONLY }] });
    refused(await checkV2([setup, withExtra(taker)]), /your wallet beyond authorising the swap/);
    refused(await checkV2([setup, withExtra("11111111111111111111111111111111")]), /System program/);
    const other = addr("v2-other-account");
    const snapWithOther = snapshot([{ label: "jup", address: source, mint: JUP.mint, amount: 1_000_000n, owner: taker }, { label: "o", address: other, mint: addr("m2"), amount: 5n, owner: taker }], {
      wallet: taker, markets: [{ ...JUP, priceUsd: out }], pools: [poolOf(JUP)], info: [info(JUP.mint, { mintAuthority: "yes", top10Pct: 80 })],
    });
    refused(checkTransaction(build([setup, withExtra(other)]), taker, action, await swapContextFrom(tables, taker, action, snapWithOther)), /another of your token accounts/);
  });
});
