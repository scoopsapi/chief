// GET /api/plan/market?mint=<address>: the rule form's market panel (contract MarketPanel). Part of "Set your plan":
// only for a wallet plans are open to (or that has a plan). A panel made in the last MARKET_PANEL_TTL_S is reused for
// everyone and costs nothing. A new one needs the plan's current acceptance, then takes one of the wallet's
// MARKET_PANELS_PER_HOUR, one of its network's MARKET_PANELS_PER_NETWORK_HOUR (every wallet on it together), and
// MARKET_PANEL_CREDITS from the panel's own daily allowance (MARKET_PANEL_DAILY_CREDITS), so panels can never eat what
// people's own checks need; then it reserves those credits in the day's budget too, and records what it really spent.
// Every refusal is in plain words; a counter taken before a refusal or a read that found nothing is given back.
import { CallLog, noCache } from "../core/calls";
import { CoinGecko } from "../core/cg";
import { MARKET_PANEL_TTL_S, MARKET_PANELS_PER_HOUR, type MarketPanel } from "../core/follow/contract";
import { buildMarketPanel } from "../core/follow/marketPanel";
import { budgetStub, workersCache } from "./agent";
import type { AppEnv } from "./env";
import { shardName, windowOf } from "./limits";
import type { SharedCache } from "./sharedCache";

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** What a new panel reserves before reading (tokens multi, the 24-hour price, the info, the candles). */
export const MARKET_PANEL_CREDITS = 4;
/** New panels from one network an hour, every wallet on it together. */
export const MARKET_PANELS_PER_NETWORK_HOUR = 60;
/** The CoinGecko credits all new panels may use in a UTC day (about 200 panels): their own allowance. */
export const MARKET_PANEL_DAILY_CREDITS = 800;
/** Who may ask, from the plan desk: plans open to them (or a plan of their own), and whether its warning is accepted. */
export type PanelGate = { planWallet: boolean; accepted: boolean };

type Routed = { status: number; body: Record<string, unknown>; headers?: Record<string, string> };

export async function marketPanel(env: AppEnv, owner: string, mintRaw: string | null, gate: PanelGate, network: string, now = Date.now()): Promise<Routed> {
  if (!gate.planWallet) return { status: 403, body: { error: "The market panel is part of Set your plan, which isn't open to this wallet yet." } };
  const mint = (mintRaw ?? "").trim();
  if (!ADDRESS.test(mint)) return { status: 400, body: { error: "give a token address" } };
  const shared = workersCache(env);
  const key = `market-panel:${mint}`;
  const hit = await shared.get(key);
  if (hit) return { status: 200, body: { ...(hit.value as MarketPanel), saved: true } };

  // A new read costs CoinGecko credits: only with the plan's warning accepted at its current wording.
  if (!gate.accepted) return { status: 409, body: { error: "Accept your plan's warning first; tokens already looked at still show." } };
  // The wallet's hourly allowance (in its counter shard).
  const ns = env.SharedCache as unknown as DurableObjectNamespace<SharedCache>;
  const counter = ns.get(ns.idFromName(shardName(owner)));
  const { start, end } = windowOf("hour", now);
  const ck = `market-panel:${owner}:${start}`;
  const taken = await counter.countTake(ck, MARKET_PANELS_PER_HOUR, end);
  if (!taken.ok) {
    const retry = Math.max(1, Math.ceil((end - now) / 1000));
    return { status: 429, body: { error: `You've looked at ${MARKET_PANELS_PER_HOUR} new tokens this hour; tokens already looked at still show. More at the top of the hour.`, resetsAt: new Date(end).toISOString() }, headers: { "retry-after": String(retry) } };
  }
  // The network's hourly share (every wallet on it together), in the network's own counter shard.
  const netCounter = ns.get(ns.idFromName(shardName(network)));
  const nk = `market-panel-net:${network}:${start}`;
  const net = await netCounter.countTake(nk, MARKET_PANELS_PER_NETWORK_HOUR, end);
  if (!net.ok) {
    await counter.countGiveBack(ck).catch(() => {});
    const retry = Math.max(1, Math.ceil((end - now) / 1000));
    return { status: 429, body: { error: "Your network has looked at many new tokens this hour; tokens already looked at still show. More at the top of the hour.", resetsAt: new Date(end).toISOString() }, headers: { "retry-after": String(retry) } };
  }
  const giveBack = async () => {
    await Promise.all([counter.countGiveBack(ck).catch(() => {}), netCounter.countGiveBack(nk).catch(() => {})]);
  };
  // The panels' own daily allowance: never the credits people's own checks need.
  const budget = budgetStub(env);
  if (!(await budget.takeShare("market_panel", MARKET_PANEL_CREDITS, MARKET_PANEL_DAILY_CREDITS))) {
    await giveBack();
    return { status: 503, body: { error: "The market panel has used today's allowance; it comes back at 00:00 UTC. Tokens already looked at still show, and your rules and trades are not affected." } };
  }
  const r = await budget.reserve("coingecko_credits", MARKET_PANEL_CREDITS);
  if (!r.ok) {
    await netCounter.countGiveBack(nk).catch(() => {});
    await counter.countGiveBack(ck).catch(() => {});
    return { status: 503, body: { error: "CoinGecko's daily allowance is used up, so the market panel is off until 00:00 UTC. Your rules and trades are not affected." } };
  }
  const log = new CallLog(3);
  const cg = new CoinGecko(env.COINGECKO_API_KEY, log, noCache);
  try {
    const multi = await cg.tokensMulti([mint], 1);
    const m = multi.tokens.find((t) => t.mint === mint) ?? null;
    const [prices, info, candles] = await Promise.all([
      cg.tokenPrices([mint], 1).catch(() => null),
      cg.request<{ data?: { attributes?: Record<string, unknown> } }>("one token's details", `/onchain/networks/solana/tokens/${mint}/info`, "/onchain/networks/solana/tokens/{address}/info").catch(() => null),
      m?.topPool ? cg.poolOhlcv(m.topPool, "hour", 168).catch(() => null) : Promise.resolve(null),
    ]);
    if (!m && !info) {
      await giveBack();
      return { status: 404, body: { error: "CoinGecko doesn't know this token, so there's no market to show." } };
    }
    const panel = buildMarketPanel({
      mint,
      at: new Date(now).toISOString(),
      market: m ? { symbol: m.symbol, name: m.name, priceUsd: m.priceUsd } : null,
      change24hPct: prices?.prices[mint]?.change24hPct ?? null,
      infoAttributes: info?.data?.data?.attributes ?? null,
      candles: candles?.candles ?? [],
    });
    await shared.put(key, panel, MARKET_PANEL_TTL_S);
    return { status: 200, body: panel };
  } catch {
    await giveBack();
    return { status: 502, body: { error: "CoinGecko didn't answer just now. Try again in a minute." } };
  } finally {
    await budget.settle(r.ticket, log.credits("coingecko")).catch(() => {});
  }
}
