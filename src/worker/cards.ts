// Tap to sign. The page only ever sends a card id. The server re-reads the accounts the card touches, re-checks the
// proposal against today's prices and our rules, builds the transaction with a fresh blockhash and the run's receipt
// memo, simulates it, and checks the transaction itself against the safety policy. After the wallet signs, the signed
// bytes are checked again before anything is sent.
import { createSolanaRpc, type Address } from "@solana/kit";
import { matchesBuilt } from "../core/compare";
import { CallLog } from "../core/calls";
import { countedJupiterLog } from "./counted";
import { CoinGecko } from "../core/cg";
import { Helius } from "../core/helius";
import { thresholdsFor } from "../core/memory";
import { Jupiter } from "../core/jupiter";
import { checkProposal, checkTransaction, type SwapContext } from "../core/policy";
import { buildForUser, inspectSigned, memoInstruction, sendAndWatch, simulate } from "../core/solana";
import { buildAction, receiptMemoText } from "../core/tx";
import { buildSwapForUser, SwapRefused } from "../core/tx/swap";
import { narrowCard } from "../core/pick";
import type { Candidate, Card, WalletSnapshot } from "../core/types";
import { workersCache, type ChiefAgent } from "./agent";
import { heliusRpcUrl, type AppEnv } from "./env";

type AgentStub = DurableObjectStub<ChiefAgent>;

const MEMO_CU = 2_000;
const WSOL_MINT = "So11111111111111111111111111111111111111112";

function mintsOf(card: Card): string[] {
  const a = card.action;
  if (a.type === "swap_to_usdc") return [a.mint];
  if (a.type === "none") return [];
  return [...new Set(a.accounts.map((r) => r.mint))];
}

/** A small, fresh snapshot covering only what this card touches: the wallet's token accounts and these tokens' prices. */
async function freshSnapshot(env: AppEnv, owner: string, card: Card, log: CallLog): Promise<WalletSnapshot> {
  const cache = workersCache(env);
  const helius = new Helius(env.HELIUS_API_KEY, log, cache);
  const cg = new CoinGecko(env.COINGECKO_API_KEY, log, cache);
  const [accounts, markets] = await Promise.all([helius.tokenAccounts(owner), cg.tokensMulti(mintsOf(card).filter(Boolean), 2)]);
  // Burns need evidence that each token's top pool is shallow, and an exit card re-checks its warning signs, so read
  // those pools (and, for an exit, the token's safety details) fresh too.
  const topPools = [...new Set(markets.tokens.map((t) => t.topPool).filter((p): p is string => Boolean(p)))];
  const exitMint = card.action.type === "swap_to_usdc" ? card.action.mint : null;
  // Wrapped SOL is only unwrapped when it is a leftover under the dust line, which needs SOL's price to show.
  const touchesWsol = mintsOf(card).includes(WSOL_MINT);
  const [poolStats, exitInfo, solPrice] = await Promise.all([
    topPools.length ? cg.poolsMulti(topPools).catch(() => null) : Promise.resolve(null),
    exitMint ? cg.tokenInfo(exitMint).catch(() => null) : Promise.resolve(null),
    touchesWsol ? cg.solPriceUsd().catch(() => null) : Promise.resolve(null),
  ]);
  const snapshot: WalletSnapshot = {
    wallet: owner,
    asOf: new Date().toISOString(),
    solLamports: 0,
    solUsd: solPrice?.priceUsd ?? null,
    accounts: accounts.accounts,
    markets: Object.fromEntries(markets.tokens.map((t) => [t.mint, t])),
    pnl: {},
    info: exitMint && exitInfo ? { [exitMint]: exitInfo.info } : {},
    pools: Object.fromEntries((poolStats?.pools ?? []).map((p) => [p.pool, p])),
    callIds: { accounts: accounts.calls.map((c) => c.id), sol: null, solUsd: solPrice?.call.id ?? null, markets: Object.fromEntries(markets.tokens.map((t) => [t.mint, markets.calls[0]?.id ?? ""])), pnl: null, info: exitMint && exitInfo ? { [exitMint]: exitInfo.call.id } : {}, pools: Object.fromEntries((poolStats?.pools ?? []).map((p) => [p.pool, poolStats!.call.id])) },
    // Only mints CoinGecko answered for without a market count as unpriced; unlooked ones never do.
    unpriced: mintsOf(card).filter((m) => !markets.tokens.some((t) => t.mint === m) && !markets.leftOut.includes(m)),
  };
  return snapshot;
}

const asCandidate = (card: Card): Candidate => ({ id: card.candidateId, kind: card.kind, subject: {}, severity: card.severity, facts: card.facts, action: card.action, reasonCodes: [], ...(card.orderId ? { orderId: card.orderId } : {}) });

/** `log` collects the CoinGecko and Helius calls, so the route can count them against the day's budget. */
export async function buildCard(env: AppEnv, agent: AgentStub, owner: string, cardId: string, selected?: string[], log = new CallLog(4)) {
  const got0 = await agent.getCard(cardId);
  if (!got0 || got0.wallet !== owner) return { status: 404, body: { error: "no such card for this wallet" } };
  if (got0.card.status !== "open") return { status: 409, body: { error: `this card is already ${got0.card.status}` } };
  if (got0.card.action.type === "none") return { status: 400, body: { error: "this card is information only: there is nothing to sign" } };
  const narrowed = narrowCard(got0.card, selected);
  if ("error" in narrowed) return { status: 400, body: { error: narrowed.error } };
  const got = { ...got0, card: narrowed.card };

  const snapshot = await freshSnapshot(env, owner, got.card, log);
  const proposal = checkProposal(asCandidate(got.card), snapshot, thresholdsFor(got.memory), got.card.orderId ? await agent.getOrders() : undefined);
  if (!proposal.ok) return { status: 422, body: { error: "the wallet changed since this card was made; the next run will update it", blocks: proposal.blocks } };

  const memo = got.receipt ? memoInstruction(receiptMemoText(got.receipt.runId, got.receipt.hash16)) : null;
  const rpcUrl = heliusRpcUrl(env);
  const rpc = createSolanaRpc(rpcUrl);

  // Exit card: a Jupiter swap to USDC, quoted now and checked against our caps, assembled and policy-checked by us.
  if (got.card.action.type === "swap_to_usdc") {
    try {
      const jupiter = new Jupiter(countedJupiterLog(env), env.JUPITER_API_KEY);
      const swap = await buildSwapForUser({ jupiter, rpc, rpcUrl }, got.card.action, owner, snapshot, memo ? [memo] : []);
      await agent.rememberBuild(cardId, swap.wire, JSON.stringify(swap.context));
      return { status: 200, body: { transaction: swap.wire, quote: swap.quote, microLamports: swap.microLamports } };
    } catch (e) {
      if (e instanceof SwapRefused) return { status: 422, body: { error: `not right now: ${e.reasons.join(" ")}` } };
      throw e;
    }
  }

  const { instructions, computeUnits } = buildAction(got.card.action, owner);
  const built = await buildForUser(rpc, rpcUrl, owner as Address, memo ? [...instructions, memo] : instructions, computeUnits + (memo ? MEMO_CU : 0));
  const check = checkTransaction(built.wire, owner, got.card.action);
  if (!check.ok) return { status: 403, body: { error: `refused by our safety rules: ${check.reasons.join("; ")}` } };
  const sim = await simulate(rpc, built.wire);
  if (!sim.ok) return { status: 422, body: { error: "this transaction would fail right now; the next run will update the card", simulation: sim } };
  // What was picked is kept with the build: the signed transaction is checked against exactly that.
  await agent.rememberBuild(cardId, built.wire, selected ? JSON.stringify({ selected }) : null);
  return { status: 200, body: { transaction: built.wire, simulation: { ok: true, unitsConsumed: sim.unitsConsumed }, microLamports: built.microLamports } };
}

export async function submitCard(env: AppEnv, agent: AgentStub, owner: string, cardId: string, signedTransaction: string) {
  const got = await agent.getCard(cardId);
  if (!got || got.wallet !== owner) return { status: 404, body: { error: "no such card for this wallet", notSent: true } };
  if (got.card.status !== "open") return { status: 409, body: { error: `this card is already ${got.card.status}` } };

  let tx;
  try {
    tx = inspectSigned(signedTransaction);
  } catch {
    return { status: 400, body: { error: "not a transaction", notSent: true } };
  }
  if (!tx.signed) return { status: 400, body: { error: "the transaction is not signed", notSent: true } };
  const built = await agent.builtFor(cardId);
  if (!built) return { status: 409, body: { error: "build this card again before signing", notSent: true } };
  // The swap context (lookup table contents read from Solana at build time, your USDC account) is ours, kept server-side;
  // for a cleanup card the build keeps the accounts that were picked instead.
  const stored = built.context ? (JSON.parse(built.context) as SwapContext & { selected?: string[] }) : undefined;
  const picked = got.card.action.type === "close_accounts" ? stored?.selected : undefined;
  const narrowed = narrowCard(got.card, picked);
  if ("error" in narrowed) return { status: 409, body: { error: "build this card again before signing", notSent: true } };
  const action = narrowed.card.action;
  const context = got.card.action.type === "swap_to_usdc" ? stored : undefined;
  const check = checkTransaction(signedTransaction, owner, action, context);
  // Every refusal is logged with its reason (never the transaction or any key), so a refused signing can be explained.
  const refused = (why: string) => {
    console.warn(JSON.stringify({ event: "submit_refused", card: cardId, kind: got.card.kind, why }));
    return { status: 403, body: { error: why, notSent: true } };
  };
  if (!check.ok) return refused(`our final safety check stopped it: ${check.reasons.join(" ")}`);
  const mismatch = matchesBuilt(built.wire, signedTransaction, context?.lookupTables ?? {});
  if (mismatch) return refused(`your wallet changed the transaction (${mismatch}), so we didn't send it`);

  // Sent once: a second tap, or a retry while this one is on its way, is refused until the first can no longer land.
  if (!(await agent.claimCardSend(cardId))) return { status: 409, body: { error: "this card was just sent; check your wallet's activity before signing it again" } };
  const signature = tx.signature!;
  const solscan = `https://solscan.io/tx/${signature}`;
  const outcome = await sendAndWatch(createSolanaRpc(heliusRpcUrl(env)), tx.wire, signature);
  if (outcome.kind === "refused") {
    await agent.releaseCardSend(cardId);
    console.warn(JSON.stringify({ event: "submit_refused", card: cardId, kind: got.card.kind, why: `Solana refused it: ${outcome.why}` }));
    return { status: 422, body: { error: `Solana refused it before sending (${outcome.why}). Tap the card to try again.`, notSent: true } };
  }
  if (outcome.kind === "landed") {
    if (!outcome.ok) {
      await agent.cardFailed(cardId, "the transaction failed on Solana");
      return { status: 200, body: { signature, solscan, confirmed: true, ok: false } };
    }
    const lamports = action.type === "close_accounts" ? action.accounts.reduce((sum, a) => sum + a.lamports, 0) : 0;
    await agent.cardSigned(cardId, signature, lamports);
    return { status: 200, body: { signature, solscan, confirmed: true, ok: true, lamports } };
  }
  return { status: 202, body: { signature, solscan, confirmed: false, ...(outcome.kind === "unknown" ? { unknown: true } : {}) } };
}
