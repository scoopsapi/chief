// A trade from the Trade tab: one Jupiter exact-in swap, quoted at build time and checked against our caps, assembled
// by us with our compute settings and (when SOL is one side) our own wrapping around it, lookup tables read from
// Solana, simulated, sized, and checked by the trade rules in ../trade.ts before anyone sees it.
import { address, fetchAddressesForLookupTables, getBase64EncodedWireTransaction, getTransactionSize, type Base64EncodedWireTransaction } from "@solana/kit";
import type { Jupiter, JupBuild } from "../jupiter";
import { maxMicroLamports, priorityFee, type Rpc } from "../solana";
import { checkTradeProposal, checkTradeQuote, checkTradeTransaction, inputMintOf, outputMintOf, solWrapping, tradeContextFrom, WSOL, type TradeAction, type TradeContext } from "../trade";
import type { WalletSnapshot } from "../types";
import { MAX_CU, TX_SIZE_LIMIT, WALLET_GUARD_CU, WALLET_GUARD_RESERVE_BYTES } from "./index";
import { compileSwap, ROUTE_MAX_BYTES, swapMinOut, SwapRefused } from "./swap";

/** Jupiter's route failed in simulation (a pool error, usually) or has a shape we refuse: worth one more quote that
 * avoids those DEXes. */
class SimFailed extends SwapRefused {}

export type BuiltTrade = {
  wire: Base64EncodedWireTransaction;
  context: TradeContext;
  quote: { inAmount: string; outAmount: string; minOut: string; slippageBps: number; priceImpactPct: number; route: string[]; inputDecimals: number; outputDecimals: number; gapPct: number | null };
};

export async function buildTradeForUser(deps: { jupiter: Jupiter; rpc: Rpc; rpcUrl: string }, a: TradeAction, owner: string, snapshot: WalletSnapshot): Promise<BuiltTrade> {
  const refusals = checkTradeProposal(a, snapshot);
  if (refusals.length) throw new SwapRefused(refusals);
  let last: string[] = [];
  const avoid: string[] = []; // DEXes whose pool failed in simulation: one more quote routes around them
  const tries: number[] = [...ROUTE_MAX_BYTES, ROUTE_MAX_BYTES[0]];
  for (const maxBytes of tries) {
    const base = await tradeContextFrom({}, owner, a, snapshot);
    let build: JupBuild;
    try {
      ({ build } = await deps.jupiter.build({ inputMint: inputMintOf(a), outputMint: outputMintOf(a), amount: a.amountRaw, taker: owner, slippageBps: base.slippageCapBps, maxBytes, sharedAccounts: true, excludeDexes: avoid }));
    } catch (e) {
      if (avoid.length) throw new SwapRefused([...last, "Jupiter found no other route for it."]);
      throw e;
    }
    const quoteReasons = checkTradeQuote(build, a, base);
    if (quoteReasons.length) throw new SwapRefused(quoteReasons);
    let out: Awaited<ReturnType<typeof assemble>>;
    try {
      out = await assemble(deps, build, a, owner, snapshot);
    } catch (e) {
      if (e instanceof SimFailed && !avoid.length) {
        avoid.push(...build.routeLabels);
        last = e.reasons;
        continue;
      }
      throw e;
    }
    if ("tooLarge" in out) {
      last = [out.tooLarge === null ? "Jupiter's route uses more accounts than one transaction holds." : `Jupiter's route needs ${out.tooLarge} bytes, more than one transaction holds with room for your wallet's checks.`];
      continue;
    }
    const gap = Math.abs(Number(build.outAmount) / 10 ** out.context.outputDecimals * out.context.outputPriceUsd - Number(build.inAmount) / 10 ** out.context.inputDecimals * out.context.inputPriceUsd);
    const valueIn = (Number(build.inAmount) / 10 ** out.context.inputDecimals) * out.context.inputPriceUsd;
    return {
      ...out,
      quote: { inAmount: build.inAmount, outAmount: build.outAmount, minOut: swapMinOut(build), slippageBps: build.slippageBps, priceImpactPct: build.priceImpactPct, route: build.routeLabels, inputDecimals: out.context.inputDecimals, outputDecimals: out.context.outputDecimals, gapPct: valueIn > 0 ? (gap / valueIn) * 100 : null },
    };
  }
  throw new SwapRefused(last);
}

async function assemble(deps: { rpc: Rpc; rpcUrl: string }, build: JupBuild, a: TradeAction, owner: string, snapshot: WalletSnapshot): Promise<{ wire: Base64EncodedWireTransaction; context: TradeContext } | { tooLarge: number | null }> {
  const tables = build.lookupTables.length ? await fetchAddressesForLookupTables(build.lookupTables.map((t) => address(t)), deps.rpc) : {};
  const context = await tradeContextFrom(tables, owner, a, snapshot);
  const wrap = solWrapping(a, owner, context.wsolAccount);
  // We open your wrapped SOL account ourselves before wrapping; Jupiter's own creation of it would come too late.
  const ours = a.quote === "SOL" ? { ...build, setupInstructions: build.setupInstructions.filter((i) => !i.accounts.some((x) => x.pubkey === context.wsolAccount) || !i.accounts.some((x) => x.pubkey === WSOL)) } : build;
  const { value: blockhash } = await deps.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const compile = (units: number, micro: number) => compileSwap(ours, tables, owner, blockhash, units, micro, wrap.after, wrap.before);
  let draft: ReturnType<typeof compile>;
  try {
    draft = compile(MAX_CU, 0);
  } catch {
    return { tooLarge: null };
  }
  const bytes = getTransactionSize(draft);
  if (bytes + WALLET_GUARD_RESERVE_BYTES > TX_SIZE_LIMIT) return { tooLarge: bytes };
  const draftWire = getBase64EncodedWireTransaction(draft);
  const sim = await deps.rpc.simulateTransaction(draftWire, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }).send();
  if (sim.value.err !== null || sim.value.unitsConsumed == null) {
    const logs = (sim.value.logs ?? []).filter((l) => /error|failed|insufficient|exceeds|slippage/i.test(l)).slice(-2).join(" / ").slice(0, 240);
    throw new SimFailed([`This trade would fail right now (Solana's simulation: ${logs || JSON.stringify(sim.value.err).slice(0, 120)}). Try a smaller amount or again in a moment.`]);
  }
  const units = Math.min(MAX_CU, Math.ceil(Number(sim.value.unitsConsumed) * 1.2) + WALLET_GUARD_CU);
  const micro = Math.min(await priorityFee(deps.rpcUrl, draftWire), maxMicroLamports(units));
  const wire = getBase64EncodedWireTransaction(compile(units, micro));
  const check = checkTradeTransaction(wire, owner, a, context);
  if (!check.ok) {
    // A route shaped in a way we refuse (your wallet or the System program inside the route, an extra account of
    // yours) is the route's doing, not the trade's: worth one more quote around those DEXes.
    const routeShape = check.reasons.every((r) => /swap route|creates a token account other than/i.test(r));
    throw routeShape ? new SimFailed(check.reasons) : new SwapRefused(check.reasons);
  }
  return { wire, context };
}
