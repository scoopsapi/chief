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
import { JUPITER_PROGRAM, ROUTE_V2, USDC_MINT } from "../src/core/jupiter";
import { checkTradeProposal, checkTradeTransaction, solWrapping, tradeContextFrom, WSOL, type TradeAction, type TradeContext } from "../src/core/trade";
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

/** A route_v2 swap instruction with the accounts and amounts given. */
function route(o: { source: string; destination: string; sourceMint: string; destinationMint: string; inAmount: bigint; out: bigint; slippage?: number; fee?: number }): Instruction {
  const data = new Uint8Array(8 + 8 + 8 + 2 + 2 + 2);
  data.set(ROUTE_V2, 0);
  const v = new DataView(data.buffer);
  v.setBigUint64(8, o.inAmount, true);
  v.setBigUint64(16, o.out, true);
  v.setUint16(24, o.slippage ?? 50, true);
  v.setUint16(26, o.fee ?? 0, true);
  v.setUint16(28, 0, true);
  const acct = (a: string, role = AccountRole.READONLY) => ({ address: address(a), role });
  return {
    programAddress: address(JUPITER_PROGRAM),
    accounts: [
      { address: owner, role: AccountRole.READONLY_SIGNER },
      acct(o.source, AccountRole.WRITABLE),
      acct(o.destination, AccountRole.WRITABLE),
      acct(o.sourceMint),
      acct(o.destinationMint),
      acct(TOKEN),
      acct(TOKEN),
      acct(JUPITER_PROGRAM),
      acct(addr("event-authority")),
      acct(JUPITER_PROGRAM),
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
