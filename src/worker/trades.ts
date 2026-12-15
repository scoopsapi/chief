// The Trade tab's two server steps. Quote: read the wallet fresh, check the trade, ask Jupiter, build and check the
// transaction, and keep it server-side under an id. Submit: check the signed bytes against what was built and the trade
// rules, then send, confirm and record. Only the wallet's signed-in owner reaches either.
import { createSolanaRpc } from "@solana/kit";
import { CallLog } from "../core/calls";
import { CoinGecko } from "../core/cg";
import { matchesBuilt } from "../core/compare";
import { Helius } from "../core/helius";
import { Jupiter } from "../core/jupiter";
import { inspectSigned, sendAndWatch } from "../core/solana";
import { checkTradeTransaction, type TradeAction, type TradeContext, type TradeQuote, type TradeSide } from "../core/trade";
import { buildTradeForUser } from "../core/tx/trade";
import { SwapRefused } from "../core/tx/swap";
import { SWAP_SLIPPAGE_THIN_BPS } from "../core/policy";
import type { TradeRecord, WalletSnapshot } from "../core/types";
import { workersCache, type ChiefAgent } from "./agent";
import { heliusRpcUrl, type AppEnv } from "./env";
import { countedJupiterLog } from "./counted";

type AgentStub = DurableObjectStub<ChiefAgent>;
// inUi, outUi and minOutUi are amounts as wallets show them: the token side times its UI scale (scaled Token-2022).
type Stored = { action: TradeAction; wire: string; context: TradeContext; symbol: string | null; inUi: number; outUi: number; minOutUi: number };
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** A small, fresh snapshot for one trade: your token accounts and SOL, the token's market, SOL's price, its top pool. */
async function tradeSnapshot(env: AppEnv, owner: string, mint: string, log: CallLog): Promise<WalletSnapshot> {
  const cache = workersCache(env);
  const helius = new Helius(env.HELIUS_API_KEY, log, cache);
  const cg = new CoinGecko(env.COINGECKO_API_KEY, log, cache);
  const [accounts, sol, markets, solUsd] = await Promise.all([helius.tokenAccounts(owner), helius.solBalance(owner), cg.tokensMulti([mint], 1), cg.solPriceUsd().catch(() => null)]);
  const m = markets.tokens.find((t) => t.mint === mint);
  const pools = m?.topPool ? await cg.poolsMulti([m.topPool]).catch(() => null) : null;
  return {
    wallet: owner,
    asOf: new Date().toISOString(),
    solLamports: sol.lamports,
    solUsd: solUsd?.priceUsd ?? null,
    accounts: accounts.accounts,
    markets: m ? { [mint]: m } : {},
    pnl: {},
    info: {},
    pools: Object.fromEntries((pools?.pools ?? []).map((p) => [p.pool, p])),
    callIds: { accounts: [], sol: null, solUsd: null, markets: {}, pnl: null, info: {}, pools: Object.fromEntries((pools?.pools ?? []).map((p) => [p.pool, pools!.call.id])) },
    unpriced: [],
  };
}

/** `log` collects the CoinGecko and Helius calls, so the route can count them against the day's budget. */
export async function quoteTrade(env: AppEnv, agent: AgentStub, owner: string, body: { mint?: unknown; side?: unknown; quote?: unknown; amountRaw?: unknown }, log = new CallLog(4)) {
  const side = body.side as TradeSide;
  const quote = body.quote as TradeQuote;
  if ((side !== "sell" && side !== "buy") || (quote !== "SOL" && quote !== "USDC") || typeof body.mint !== "string" || !ADDRESS.test(body.mint) || typeof body.amountRaw !== "string" || !/^\d{1,20}$/.test(body.amountRaw)) {
    return { status: 400, body: { error: "a trade needs a token, a side (sell or buy), SOL or USDC, and a whole-number amount" } };
  }
  const action: TradeAction = { type: "trade", side, mint: body.mint, quote, amountRaw: body.amountRaw, maxSlippageBps: SWAP_SLIPPAGE_THIN_BPS };
  const snapshot = await tradeSnapshot(env, owner, action.mint, log);
  const rpcUrl = heliusRpcUrl(env);
  try {
    const built = await buildTradeForUser({ jupiter: new Jupiter(countedJupiterLog(env), env.JUPITER_API_KEY), rpc: createSolanaRpc(rpcUrl), rpcUrl }, action, owner, snapshot);
    const id = crypto.randomUUID();
    const q = built.quote;
    // The token is the input on a sale and the output on a buy; only its side is scaled.
    const k = built.context.tokenUiScale > 0 ? built.context.tokenUiScale : 1;
    const inScale = side === "sell" ? k : 1;
    const outScale = side === "buy" ? k : 1;
    const stored: Stored = {
      action,
      wire: built.wire,
      context: built.context,
      symbol: snapshot.markets[action.mint]?.symbol ?? null,
      inUi: (Number(q.inAmount) / 10 ** q.inputDecimals) * inScale,
      outUi: (Number(q.outAmount) / 10 ** q.outputDecimals) * outScale,
      minOutUi: (Number(q.minOut) / 10 ** q.outputDecimals) * outScale,
    };
    await agent.rememberTrade(id, JSON.stringify(stored));
    // A SOL trade closes your wrapped SOL account, so any wrapped SOL already in it comes back as SOL too: say so.
    const wsolHeld = quote === "SOL" ? BigInt(built.context.wsolHeldRaw ?? "0") : 0n;
    const alsoUnwraps = wsolHeld > 0n ? { alsoUnwrapsUi: Number(wsolHeld) / 1e9 } : {};
    return { status: 200, body: { tradeId: id, transaction: built.wire, quote: { ...q, inUi: stored.inUi, outUi: stored.outUi, minOutUi: stored.minOutUi, symbol: stored.symbol, ...alsoUnwraps, ...quotePrices(snapshot, action.mint, log) } } };
  } catch (e) {
    if (e instanceof SwapRefused) return { status: 422, body: { error: e.reasons.join(" ") } };
    throw e;
  }
}

/**
 * For the page only: CoinGecko's price for the token that this quote read (per token as wallets show it, the price the
 * checks used) and when CoinGecko gave it (a cached answer keeps its own time), and SOL's price. Never sent back.
 */
function quotePrices(snapshot: WalletSnapshot, mint: string, log: CallLog): { tokenPriceUsd: number | null; tokenPriceAt: string | null; solUsd: number | null } {
  const ok = (n: number | null | undefined) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null);
  const tokenPriceUsd = ok(snapshot.markets[mint]?.priceUsd);
  const call = log.records.find((r) => r.source === "coingecko" && r.path === "/onchain/networks/solana/tokens/multi/{addresses}" && r.status === 200);
  return { tokenPriceUsd: tokenPriceUsd !== null && call ? tokenPriceUsd : null, tokenPriceAt: tokenPriceUsd !== null && call ? call.at : null, solUsd: ok(snapshot.solUsd) };
}

export async function submitTrade(env: AppEnv, agent: AgentStub, owner: string, body: { tradeId?: unknown; signedTransaction?: unknown }) {
  if (typeof body.tradeId !== "string" || typeof body.signedTransaction !== "string") return { status: 400, body: { error: "bad request" } };
  const raw = await agent.tradeFor(body.tradeId);
  if (!raw || raw === "{}") return { status: 409, body: { error: "this quote has expired or was already used: check your wallet's activity, then get a new quote" } };
  const t = JSON.parse(raw) as Stored;
  let tx;
  try {
    tx = inspectSigned(body.signedTransaction);
  } catch {
    return { status: 400, body: { error: "not a transaction", notSent: true } };
  }
  if (!tx.signed) return { status: 400, body: { error: "the transaction is not signed", notSent: true } };
  const refused = (why: string) => {
    console.warn(JSON.stringify({ event: "trade_refused", trade: body.tradeId, side: t.action.side, why }));
    return { status: 403, body: { error: why, notSent: true } };
  };
  const check = checkTradeTransaction(body.signedTransaction, owner, t.action, t.context);
  if (!check.ok) return refused(`our final safety check stopped it: ${check.reasons.join(" ")}`);
  const mismatch = matchesBuilt(t.wire, body.signedTransaction, t.context.lookupTables);
  if (mismatch) return refused(`your wallet changed the transaction (${mismatch}), so we didn't send it`);

  // Used once: from here this quote can't be sent again, by a second tap or a retry while this one is on its way.
  const claimed = await agent.claimTrade(body.tradeId);
  if (!claimed) return { status: 409, body: { error: "this trade was already sent; check your wallet's activity before trading again" } };
  const signature = tx.signature!;
  const solscan = `https://solscan.io/tx/${signature}`;
  const record = (status: TradeRecord["status"]): TradeRecord => ({ id: body.tradeId as string, at: new Date().toISOString(), side: t.action.side, mint: t.action.mint, symbol: t.symbol, quote: t.action.quote, inUi: t.inUi, outUi: t.outUi, minOutUi: t.minOutUi, signature, status });
  const rpc = createSolanaRpc(heliusRpcUrl(env));
  const outcome = await sendAndWatch(rpc, tx.wire, signature);
  if (outcome.kind === "refused") {
    console.warn(JSON.stringify({ event: "trade_refused", trade: body.tradeId, side: t.action.side, why: `Solana refused it: ${outcome.why}` }));
    return { status: 422, body: { error: `Solana refused it before sending (${outcome.why}). Get a new quote to try again.`, notSent: true } };
  }
  if (outcome.kind === "landed") {
    await agent.tradeDone(record(outcome.ok ? "confirmed" : "failed"));
    return { status: 200, body: { signature, solscan, confirmed: true, ok: outcome.ok } };
  }
  // Sent, or maybe sent: either way never "nothing left your wallet". The page says to check before trading again.
  await agent.tradeDone(record("sent"));
  return { status: 202, body: { signature, solscan, confirmed: false, ...(outcome.kind === "unknown" ? { unknown: true } : {}) } };
}
