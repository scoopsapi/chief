// The Trade tab's rules: the four shapes it builds pass, and every way to bend them is refused.
import { describe, expect, it } from "vitest";
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  blockhash,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Instruction,
} from "@solana/kit";
import { getSetComputeUnitLimitInstruction, getSetComputeUnitPriceInstruction } from "@solana-program/compute-budget";
import { getAddMemoInstruction } from "@solana-program/memo";
import { chainMinOut, decodeRouteArgs, JUPITER_PROGRAM, ROUTE_V2, SHARED_ACCOUNTS_ROUTE_V2, USDC_MINT, type JupBuild } from "../src/core/jupiter";
import { checkTradeProposal, checkTradeQuote, checkTradeTransaction, solWrapping, tradeContextFrom, WSOL, type TradeAction, type TradeContext } from "../src/core/trade";
import type { WalletSnapshot } from "../src/core/types";
import { addr, JUP, market, OWNER, snapshot } from "./support/wallet";

const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const owner = address(OWNER);

function wallet(): WalletSnapshot {
  const s = snapshot(
    [
      { label: "jup", mint: JUP.mint, amount: 100_000_000n, decimals: 6 }, // 100 JUP
      { label: "usdc", mint: USDC_MINT, amount: 50_000_000n, decimals: 6 }, // 50 USDC
    ],
    { markets: [{ ...JUP, priceUsd: 1 }, market(USDC_MINT, "USDC", 1, 1_000_000)], solUsd: 100 },
  );
  return { ...s, solLamports: 2_000_000_000 }; // 2 SOL
}

const sell = (quote: "SOL" | "USDC", amountRaw = "10000000"): TradeAction => ({ type: "trade", side: "sell", mint: JUP.mint, quote, amountRaw, maxSlippageBps: 300 });
const buy = (quote: "SOL" | "USDC", amountRaw: string): TradeAction => ({ type: "trade", side: "buy", mint: JUP.mint, quote, amountRaw, maxSlippageBps: 300 });

type RouteOpts = { source: string; destination: string; sourceMint: string; destinationMint: string; inAmount: bigint; out: bigint; slippage?: number; fee?: number; positive?: number; kind?: "shared" | "route_v2"; extra?: string[] };

/**
 * A Jupiter swap instruction with the accounts and amounts given: shared_accounts_route_v2 (the only kind the policy
 * accepts: 0 Jupiter's program authority, 1 you, 3 and 4 Jupiter's own accounts) unless `kind` asks for route_v2.
 */
function route(o: RouteOpts): Instruction {
  const shared = (o.kind ?? "shared") === "shared";
  const at = shared ? 9 : 8; // the shared variant carries an id byte after the discriminator
  const data = new Uint8Array(at + 8 + 8 + 2 + 2 + 2);
  data.set(shared ? SHARED_ACCOUNTS_ROUTE_V2 : ROUTE_V2, 0);
  const v = new DataView(data.buffer);
  v.setBigUint64(at, o.inAmount, true);
  v.setBigUint64(at + 8, o.out, true);
  v.setUint16(at + 16, o.slippage ?? 50, true);
  v.setUint16(at + 18, o.fee ?? 0, true);
  v.setUint16(at + 20, o.positive ?? 0, true);
  const acct = (a: string, role = AccountRole.READONLY) => ({ address: address(a), role });
  const me = { address: owner, role: AccountRole.READONLY_SIGNER };
  const extra = (o.extra ?? []).map((x) => acct(x));
  return {
    programAddress: address(JUPITER_PROGRAM),
    accounts: shared
      ? [
          acct(addr("jupiter-program-authority")),
          me,
          acct(o.source, AccountRole.WRITABLE),
          acct(addr("jupiter-source"), AccountRole.WRITABLE),
          acct(addr("jupiter-destination"), AccountRole.WRITABLE),
          acct(o.destination, AccountRole.WRITABLE),
          acct(o.sourceMint),
          acct(o.destinationMint),
          acct(TOKEN),
          acct(TOKEN),
          acct(addr("event-authority")),
          acct(JUPITER_PROGRAM),
          ...extra,
        ]
      : [
          me,
          acct(o.source, AccountRole.WRITABLE),
          acct(o.destination, AccountRole.WRITABLE),
          acct(o.sourceMint),
          acct(o.destinationMint),
          acct(TOKEN),
          acct(TOKEN),
          acct(JUPITER_PROGRAM),
          acct(addr("event-authority")),
          acct(JUPITER_PROGRAM),
          ...extra,
        ],
    data,
  };
}

function wire(ixs: Instruction[], o: { price?: number } = {}) {
  return getBase64EncodedWireTransaction(
    compileTransaction(
      pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayer(owner, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash("EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N"), lastValidBlockHeight: 9n }, m),
        (m) => appendTransactionMessageInstructions([getSetComputeUnitLimitInstruction({ units: 200_000 }), getSetComputeUnitPriceInstruction({ microLamports: o.price ?? 1_000 }), ...ixs], m),
      ),
    ),
  );
}

/** The transaction the builder would make for this trade, with the route's amounts given. */
async function honest(a: TradeAction, out: bigint, patch: Partial<Parameters<typeof route>[0]> = {}) {
  const s = wallet();
  const c = await tradeContextFrom({}, OWNER, a, s);
  const w = solWrapping(a, OWNER, c.wsolAccount);
  const inputMint = a.side === "sell" ? JUP.mint : a.quote === "SOL" ? WSOL : USDC_MINT;
  const outputMint = a.side === "sell" ? (a.quote === "SOL" ? WSOL : USDC_MINT) : JUP.mint;
  const r = route({ source: c.inputAccounts[0], destination: c.outputAccount, sourceMint: inputMint, destinationMint: outputMint, inAmount: BigInt(a.amountRaw), out, ...patch });
  return { s, c, w, r, ixs: [...w.before, r, ...w.after] };
}

const ok = (a: TradeAction, c: TradeContext, w: string) => expect(checkTradeTransaction(w, OWNER, a, c)).toEqual({ ok: true, reasons: [] });
const refused = (a: TradeAction, c: TradeContext, w: string, match: RegExp) => {
  const r = checkTradeTransaction(w, OWNER, a, c);
  expect(r.ok).toBe(false);
  expect(r.reasons.join(" | ")).toMatch(match);
};

describe("the four trades the tab builds", () => {
  it("sell 10 JUP for USDC", async () => {
    const a = sell("USDC");
    const { c, ixs } = await honest(a, 10_000_000n); // 10 USDC
    ok(a, c, wire(ixs));
  });
  it("sell 10 JUP for SOL: wrapped account opened, then closed back to you after the swap", async () => {
    const a = sell("SOL");
    const { c, ixs } = await honest(a, 100_000_000n); // 0.1 SOL at $100
    ok(a, c, wire(ixs));
  });
  it("buy JUP with 10 USDC", async () => {
    const a = buy("USDC", "10000000");
    const { c, ixs } = await honest(a, 10_000_000n); // 10 JUP
    ok(a, c, wire(ixs));
  });
  it("buy JUP with 0.1 SOL: transfer exactly that into your wrapped account, sync, swap, close", async () => {
    const a = buy("SOL", "100000000");
    const { c, ixs } = await honest(a, 10_000_000n);
    ok(a, c, wire(ixs));
  });
});

describe("what a trade may never do", () => {
  it("send SOL anywhere else, or a different amount", async () => {
    const a = buy("SOL", "100000000");
    const { c, w, r } = await honest(a, 10_000_000n);
    const [create, transfer, sync] = w.before;
    const toThief = { ...transfer, accounts: [transfer.accounts![0], { address: address(addr("thief")), role: AccountRole.WRITABLE }] };
    refused(a, c, wire([create, toThief, sync, r, ...w.after]), /sends SOL somewhere other/);
    const more = { ...transfer, data: Uint8Array.from(transfer.data!) };
    new DataView(more.data.buffer).setBigUint64(4, 2_000_000_000n, true);
    refused(a, c, wire([create, more, sync, r, ...w.after]), /sends SOL somewhere other/);
    // A sale has no business sending SOL at all.
    const s = await honest(sell("SOL"), 100_000_000n);
    refused(sell("SOL"), s.c, wire([...s.ixs, transfer]), /sends SOL somewhere other/);
  });
  it("close your wrapped SOL to someone else, or close another account", async () => {
    const a = sell("SOL");
    const { c, w, r } = await honest(a, 100_000_000n);
    const close = w.after[0];
    const toThief = { ...close, accounts: [close.accounts![0], { address: address(addr("thief")), role: AccountRole.WRITABLE }, close.accounts![2]] };
    refused(a, c, wire([...w.before, r, toThief]), /token instruction outside the trade/);
    const other = { ...close, accounts: [{ address: address(c.inputAccounts[0]), role: AccountRole.WRITABLE }, close.accounts![1], close.accounts![2]] };
    refused(a, c, wire([...w.before, r, other]), /token instruction outside the trade|must unwrap/);
  });
  it("leave your SOL wrapped, or unwrap before the swap", async () => {
    const a = sell("SOL");
    const { c, w, r } = await honest(a, 100_000_000n);
    refused(a, c, wire([...w.before, r]), /must unwrap/);
    refused(a, c, wire([...w.before, ...w.after, r]), /out of order/);
  });
  it("swap into someone else's account, a different token, or a different amount", async () => {
    const a = sell("USDC");
    const { c } = await honest(a, 10_000_000n);
    const base = { source: c.inputAccounts[0], destination: c.outputAccount, sourceMint: JUP.mint, destinationMint: USDC_MINT, inAmount: 10_000_000n, out: 10_000_000n };
    refused(a, c, wire([route({ ...base, destination: addr("thief-usdc") })]), /send the tokens to an account that isn't yours/);
    refused(a, c, wire([route({ ...base, destinationMint: addr("other-mint") })]), /buys a different token/);
    refused(a, c, wire([route({ ...base, inAmount: 99_000_000n })]), /different amount/);
    refused(a, c, wire([route({ ...base, source: addr("someone-else") })]), /takes tokens from an account that isn't yours/);
  });
  it("a fee, too much slippage, a far-off price, a second swap or a memo", async () => {
    const a = sell("USDC");
    const { c } = await honest(a, 10_000_000n);
    const base = { source: c.inputAccounts[0], destination: c.outputAccount, sourceMint: JUP.mint, destinationMint: USDC_MINT, inAmount: 10_000_000n, out: 10_000_000n };
    refused(a, c, wire([route({ ...base, fee: 50 })]), /platform fee/);
    refused(a, c, wire([route({ ...base, slippage: 900 })]), /slippage/);
    refused(a, c, wire([route({ ...base, out: 5_000_000n })]), /10% away from CoinGecko/);
    refused(a, c, wire([route(base), route(base)]), /more than one Jupiter/);
    refused(a, c, wire([route(base), getAddMemoInstruction({ memo: "hi" })]), /memo/);
    refused(a, c, wire([route(base)], { price: 50_000_000 }), /priority fee/);
  });
  it("keep part of a better price than quoted (positive slippage)", async () => {
    const a = sell("USDC");
    const { c } = await honest(a, 10_000_000n);
    const base = { source: c.inputAccounts[0], destination: c.outputAccount, sourceMint: JUP.mint, destinationMint: USDC_MINT, inAmount: 10_000_000n, out: 10_000_000n };
    refused(a, c, wire([route({ ...base, positive: 50 })]), /better price/);
  });
  it("use Jupiter's plain route_v2, or put your wallet in the route beyond authorising the swap", async () => {
    const a = sell("USDC");
    const { c } = await honest(a, 10_000_000n);
    const base = { source: c.inputAccounts[0], destination: c.outputAccount, sourceMint: JUP.mint, destinationMint: USDC_MINT, inAmount: 10_000_000n, out: 10_000_000n };
    refused(a, c, wire([route({ ...base, kind: "route_v2" })]), /not Jupiter's shared-accounts route/);
    // route_v2's pool steps name your wallet as their authority: refused, not exempted.
    refused(a, c, wire([route({ ...base, kind: "route_v2", extra: [OWNER] })]), /your wallet beyond authorising the swap/);
    refused(a, c, wire([route({ ...base, extra: [OWNER] })]), /your wallet beyond authorising the swap/);
  });
});

describe("checkTradeQuote: Jupiter's answer for a trade", () => {
  /** Jupiter's answer for selling 10 JUP for 10 USDC, carrying the given swap instruction. */
  const answer = (r: Instruction, o: Partial<JupBuild> = {}): JupBuild => ({
    inputMint: JUP.mint,
    outputMint: USDC_MINT,
    inAmount: "10000000",
    outAmount: "10000000",
    otherAmountThreshold: "9950000",
    swapMode: "ExactIn",
    slippageBps: 50,
    priceImpactPct: 0.001,
    routeLabels: ["Whirlpool"],
    computeBudgetInstructions: [],
    setupInstructions: [],
    swapInstruction: { programId: JUPITER_PROGRAM, accounts: [], data: Buffer.from(r.data!).toString("base64") },
    cleanupInstruction: null,
    otherInstructions: [],
    tipInstruction: null,
    lookupTables: [],
    transactionVersion: 0,
    ...o,
  });
  const setup = async () => {
    const a = sell("USDC");
    const { c } = await honest(a, 10_000_000n);
    const base = { source: c.inputAccounts[0], destination: c.outputAccount, sourceMint: JUP.mint, destinationMint: USDC_MINT, inAmount: 10_000_000n, out: 10_000_000n };
    return { a, c, base };
  };

  it("accepts the shared-accounts route with matching slippage and no positive slippage", async () => {
    const { a, c, base } = await setup();
    expect(checkTradeQuote(answer(route(base)), a, c)).toEqual([]);
  });
  it("refuses route_v2", async () => {
    const { a, c, base } = await setup();
    expect(checkTradeQuote(answer(route({ ...base, kind: "route_v2" })), a, c).join(" ")).toMatch(/not its shared-accounts route/);
  });
  it("refuses an instruction whose slippage differs from the answer's, even under the cap", async () => {
    const { a, c, base } = await setup();
    expect(c.slippageCapBps).toBeGreaterThan(50);
    expect(checkTradeQuote(answer(route({ ...base, slippage: 40 })), a, c).join(" ")).toMatch(/different slippage than its answer/);
    expect(checkTradeQuote(answer(route(base), { slippageBps: 40 }), a, c).join(" ")).toMatch(/different slippage than its answer/);
  });
  it("refuses positive slippage", async () => {
    const { a, c, base } = await setup();
    expect(checkTradeQuote(answer(route({ ...base, positive: 10 })), a, c).join(" ")).toMatch(/better price/);
  });
});

describe("chainMinOut: the minimum Jupiter's program enforces", () => {
  it("is the quoted output less the instruction's slippage, rounded down", () => {
    const base = { source: addr("s"), destination: addr("d"), sourceMint: JUP.mint, destinationMint: USDC_MINT, inAmount: 1n };
    const args = (out: bigint, slippage: number) => decodeRouteArgs(route({ ...base, out, slippage }).data!)!;
    expect(chainMinOut(args(223_250n, 100))).toBe(221_017n); // 221,017.5 rounded down
    expect(chainMinOut(args(10_000_000n, 50))).toBe(9_950_000n);
    expect(chainMinOut(args(10_000_000n, 0))).toBe(10_000_000n);
  });
});

describe("whether a trade may be built at all", () => {
  it("only tokens you hold, never more than you hold, and always some SOL left for fees", () => {
    const s = wallet();
    expect(checkTradeProposal(sell("USDC", "10000000"), s)).toEqual([]);
    expect(checkTradeProposal(sell("USDC", "500000000"), s).join(" ")).toMatch(/don't hold that much/);
    expect(checkTradeProposal({ ...buy("USDC", "1000000"), mint: addr("never-held") }, s).join(" ")).toMatch(/don't hold this token/);
    expect(checkTradeProposal(buy("USDC", "60000000"), s).join(" ")).toMatch(/don't have that much USDC/);
    expect(checkTradeProposal(buy("SOL", "1990000000"), s).join(" ")).toMatch(/keeping 0.01 SOL/);
    expect(checkTradeProposal(buy("SOL", "1000000000"), s)).toEqual([]);
    expect(checkTradeProposal({ ...sell("SOL"), mint: USDC_MINT }, s).join(" ")).toMatch(/not against each other/);
  });
});
