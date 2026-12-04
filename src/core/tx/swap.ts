// The exit card's transaction: a Jupiter swap of the whole holding to USDC, quoted at build time (never trusted from
// the page), checked against our caps, assembled by us from Jupiter's instructions with our own compute settings,
// compressed with lookup tables whose contents we read from Solana, simulated, sized, and checked by the policy.
import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  fetchAddressesForLookupTables,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getTransactionSize,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Base64EncodedWireTransaction,
  type Blockhash,
  type Instruction,
} from "@solana/kit";
import { getSetComputeUnitLimitInstruction, getSetComputeUnitPriceInstruction } from "@solana-program/compute-budget";
import { chainMinOut, decodeRouteArgs, toKitInstruction, type Jupiter, type JupBuild } from "../jupiter";
import { checkSwapQuote, checkTransaction, swapContextFrom, swapSlippageCapBps, type SwapContext } from "../policy";
import { maxMicroLamports, priorityFee, type Rpc } from "../solana";
import type { CandidateAction, WalletSnapshot } from "../types";
import { MAX_CU, TX_SIZE_LIMIT, WALLET_GUARD_CU, WALLET_GUARD_RESERVE_BYTES } from "./index";

type SwapAction = Extract<CandidateAction, { type: "swap_to_usdc" }>;

/** A swap we won't build, with the plain-words reasons. */
export class SwapRefused extends Error {
  constructor(readonly reasons: string[]) {
    super(reasons.join(" "));
  }
}

/**
 * Byte budgets we ask Jupiter to route within (its `maxBytes`, which counts the bare swap). Measured live on Dec 3: at
 * 900 our whole transaction, with compute settings and the receipt memo, came to 881 to 894 bytes (inside 1,232 minus
 * the 200 kept for the wallet) at almost the same price; without a budget routes ran 1,101 to 1,290 bytes. 800 is the
 * second try when a route still doesn't fit.
 */
export const ROUTE_MAX_BYTES = [900, 800] as const;

export type BuiltSwap = {
  wire: Base64EncodedWireTransaction;
  lastValidBlockHeight: bigint;
  microLamports: number;
  computeUnits: number;
  bytes: number;
  context: SwapContext; // pass to checkTransaction again for the signed bytes
  quote: { inAmount: string; outAmount: string; minOut: string; slippageBps: number; priceImpactPct: number; route: string[]; callId: string };
};

/**
 * Builds an exit card's transaction for `owner`. `extra` (the receipt memo) goes after the swap. Throws SwapRefused
 * when Jupiter's quote breaks a cap, the route can't fit one transaction, simulation fails, or the policy refuses.
 */
export async function buildSwapForUser(
  deps: { jupiter: Jupiter; rpc: Rpc; rpcUrl: string },
  action: SwapAction,
  owner: string,
  snapshot: WalletSnapshot,
  extra: Instruction[] = [],
): Promise<BuiltSwap> {
  const cap = swapSlippageCapBps(action.mint, snapshot);
  if (action.maxSlippageBps > cap) throw new SwapRefused([`The card allows ${action.maxSlippageBps / 100}% slippage, above our ${cap / 100}% cap.`]);
  const slippageBps = Math.min(action.maxSlippageBps, cap);

  let lastReasons: string[] = [];
  for (const maxBytes of ROUTE_MAX_BYTES) {
    const { build, callId } = await deps.jupiter.build({ inputMint: action.mint, amount: action.amountRaw, taker: owner, slippageBps, maxBytes, sharedAccounts: true });
    const quoteReasons = checkSwapQuote(build, action, snapshot);
    if (quoteReasons.length) throw new SwapRefused(quoteReasons);
    const out = await assemble(deps, build, action, owner, snapshot, extra);
    if ("tooLarge" in out) {
      lastReasons = [
        out.tooLarge === null
          ? "Jupiter's route uses more accounts than one transaction holds."
          : `Jupiter's route needs ${out.tooLarge} bytes, more than one transaction holds with room for your wallet's checks.`,
      ];
      continue;
    }
    return { ...out, quote: { inAmount: build.inAmount, outAmount: build.outAmount, minOut: swapMinOut(build), slippageBps: build.slippageBps, priceImpactPct: build.priceImpactPct, route: build.routeLabels, callId } };
  }
  throw new SwapRefused(lastReasons);
}

/**
 * The "at least" to show for a checked build: the minimum Jupiter's program enforces from the swap instruction we put
 * in the transaction (see chainMinOut), not the answer's own `otherAmountThreshold`. Call it only after the quote check.
 */
export function swapMinOut(build: JupBuild): string {
  const args = decodeRouteArgs(getBase64Encoder().encode(build.swapInstruction.data));
  if (!args) throw new SwapRefused(["Jupiter's swap instruction is not the exact-in swap we accept."]);
  return chainMinOut(args).toString();
}

async function assemble(
  deps: { rpc: Rpc; rpcUrl: string },
  build: JupBuild,
  action: SwapAction,
  owner: string,
  snapshot: WalletSnapshot,
  extra: Instruction[],
): Promise<Omit<BuiltSwap, "quote"> | { tooLarge: number | null }> {
  // Lookup table contents come from Solana, never from Jupiter's answer.
  const tables = build.lookupTables.length ? await fetchAddressesForLookupTables(build.lookupTables.map((t) => address(t)), deps.rpc) : {};
  const { value: blockhash } = await deps.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const compile = (units: number, microLamports: number) => compileSwap(build, tables, owner, blockhash, units, microLamports, extra);

  let draft: ReturnType<typeof compile>;
  try {
    draft = compile(MAX_CU, 0);
  } catch {
    return { tooLarge: null }; // more accounts than one transaction may lock
  }
  const bytes = getTransactionSize(draft);
  if (bytes + WALLET_GUARD_RESERVE_BYTES > TX_SIZE_LIMIT) return { tooLarge: bytes };
  const draftWire = getBase64EncodedWireTransaction(draft);
  const sim = await deps.rpc.simulateTransaction(draftWire, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }).send();
  if (sim.value.err !== null || sim.value.unitsConsumed == null) throw new SwapRefused(["This swap would fail right now (simulation failed); the next run will look again."]);
  const units = Math.min(MAX_CU, Math.ceil(Number(sim.value.unitsConsumed) * 1.2) + WALLET_GUARD_CU);
  const microLamports = Math.min(await priorityFee(deps.rpcUrl, draftWire), maxMicroLamports(units));
  const final = compile(units, microLamports);
  const wire = getBase64EncodedWireTransaction(final);

  const context = await swapContextFrom(tables, owner, action, snapshot);
  const check = checkTransaction(wire, owner, action, context);
  if (!check.ok) throw new SwapRefused(check.reasons);
  return { wire, lastValidBlockHeight: blockhash.lastValidBlockHeight, microLamports, computeUnits: units, bytes: getTransactionSize(final), context };
}

/**
 * The swap transaction itself: our compute limit and price, Jupiter's setup (your USDC account) and swap instructions
 * (Jupiter's own compute budget instructions are dropped), then `extra`, compressed with the given lookup tables.
 */
export function compileSwap(
  build: JupBuild,
  tables: Record<string, readonly string[]>,
  owner: string,
  lifetime: { blockhash: Blockhash; lastValidBlockHeight: bigint },
  units: number,
  microLamports: number,
  extra: Instruction[] = [],
  pre: Instruction[] = [],
) {
  const body = [...pre, ...build.setupInstructions.map(toKitInstruction), toKitInstruction(build.swapInstruction), ...extra];
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(address(owner) as Address, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => appendTransactionMessageInstructions([getSetComputeUnitLimitInstruction({ units }), getSetComputeUnitPriceInstruction({ microLamports }), ...body], m),
  );
  const t = Object.fromEntries(Object.entries(tables).map(([k, v]) => [address(k), v.map((x) => address(x))]));
  return compileTransaction(compressTransactionMessageUsingAddressLookupTables(msg, t));
}
