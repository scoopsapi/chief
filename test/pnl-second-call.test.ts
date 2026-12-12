// P2: CoinGecko's wallet profit and loss comes one page at a time, best realized first, so on a busy wallet (more tokens
// than one page) the tokens it still holds can fall off the page, and their buy prices with them. A look then makes one
// more call, held tokens first (sort=unrealized_pnl_usd_desc), and merges it by token: never a token twice.
import { describe, expect, it } from "vitest";
import { CallLog, noCache } from "../src/core/calls";
import { CoinGecko, type PnlEntry } from "../src/core/cg";
import type { Helius } from "../src/core/helius";
import { heldWithoutPnl, look, mergePnl } from "../src/core/look";
import { holdingRows } from "../src/core/portfolio";
import { accounts, addr, OWNER } from "./support/wallet";

const HELD = addr("held-token");
const HELD2 = addr("held-token-2");
const SOLD = addr("sold-token");
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

const stat = (address: string, avgBuy: string, realized = "10") => ({ address, network: "solana", symbol: "T", realized_pnl_usd: realized, unrealized_pnl_usd: "1", average_buy_price_usd: avgBuy, average_sell_price_usd: "1", total_buy_count: 1, total_sell_count: 1, total_buy_usd: "10", total_sell_usd: "20", total_buy_token_amount: "10", total_sell_token_amount: "5" });
const pnlBody = (stats: unknown[], total: number) => ({ data: { attributes: { total_tokens: total, total_realized_pnl_usd: "100", total_unrealized_pnl_usd: "5", token_stats: stats } } });

/** A CoinGecko whose profit and loss answers by sort order; remembers every URL. */
function fakeCg(o: { first: unknown; held?: unknown; heldStatus?: number }) {
  const urls: URL[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    urls.push(url);
    const p = url.pathname.replace("/api/v3", "");
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (/\/onchain\/wallets\/[^/]+\/pnl$/.test(p)) {
      if (url.searchParams.get("sort") === "unrealized_pnl_usd_desc") return reply(o.heldStatus ?? 200, o.held ?? pnlBody([], 0));
      return reply(200, o.first);
    }
    if (p === "/coins/markets") return reply(200, [{ id: "solana", current_price: 100, price_change_percentage_24h: 1 }]);
    if (p.startsWith("/onchain/networks/solana/tokens/multi/")) {
      const mints = decodeURIComponent(p.split("/").pop()!).split(",");
      return reply(200, { data: mints.map((m) => ({ attributes: { address: m, symbol: "T", name: "T", price_usd: "2", total_reserve_in_usd: "100000", coingecko_coin_id: "t" } })) });
    }
    if (p.startsWith("/onchain/simple/networks/solana/token_price/")) return reply(200, { data: { attributes: { token_prices: {} } } });
    return reply(404, {});
  }) as typeof fetch;
  const log = new CallLog(5);
  return { cg: new CoinGecko("k", log, noCache, fetchImpl), log, urls };
}

const helius = (mints: string[]) =>
  ({
    tokenAccounts: async () => ({ accounts: accounts(mints.map((mint, i) => ({ label: `acct-${i}`, mint, amount: 5_000_000n }))), calls: [] }),
    solBalance: async () => ({ lamports: 1_000_000_000, call: { id: "hel-1" } }),
  }) as unknown as Helius;

const pnlUrls = (urls: URL[]) => urls.filter((u) => u.pathname.endsWith("/pnl"));

describe("merging two pages of profit and loss", () => {
  const e = (mint: string, avgBuyUsd: number): PnlEntry => ({ mint, realizedUsd: 1, unrealizedUsd: 0, avgBuyUsd, avgSellUsd: 1, buys: 1, sells: 1, boughtUsd: 1, soldUsd: 1 });
  it("adds only tokens the first page lacked; a token on both keeps the first page's entry and call", () => {
    const m = mergePnl({ [SOLD]: e(SOLD, 1), [HELD]: e(HELD, 2) }, "cg-1", [e(HELD, 99), e(HELD2, 3)], "cg-2");
    expect(Object.keys(m.pnl).sort()).toEqual([SOLD, HELD, HELD2].sort());
    expect(m.pnl[HELD].avgBuyUsd).toBe(2);
    expect(m.byMint).toEqual({ [SOLD]: "cg-1", [HELD]: "cg-1", [HELD2]: "cg-2" });
  });
  it("held tokens without an entry: never SOL or a stablecoin", () => {
    const s = { accounts: accounts([{ label: "a", mint: HELD, amount: 1n }, { label: "b", mint: USDC, amount: 1n }, { label: "c", mint: HELD2, amount: 0n }]), pnl: {} };
    expect(heldWithoutPnl(s)).toEqual([HELD]);
  });
});

describe("a look on a busy wallet makes one more profit and loss call", () => {
  it("first page partial and missing a held token: a second call, held first, merged; the row gets its buy price", async () => {
    const { cg, log, urls } = fakeCg({ first: pnlBody([stat(SOLD, "1")], 400), held: pnlBody([stat(HELD, "1.5"), stat(SOLD, "7")], 400) });
    const { snapshot: s, problems } = await look(OWNER, { helius: helius([HELD]), cg, log });
    expect(problems).toEqual([]);
    const calls = pnlUrls(urls);
    expect(calls).toHaveLength(2);
    expect(calls[0].searchParams.get("sort")).toBeNull();
    expect(calls[1].searchParams.get("sort")).toBe("unrealized_pnl_usd_desc");
    expect(Object.keys(s.pnl).sort()).toEqual([SOLD, HELD].sort());
    expect(s.pnl[SOLD].avgBuyUsd).toBe(1); // the first page's entry, never replaced
    expect(s.callIds.pnlHeld).toBeTruthy();
    expect(s.callIds.pnlByMint?.[HELD]).toBe(s.callIds.pnlHeld);
    expect(s.callIds.pnlByMint?.[SOLD]).toBe(s.callIds.pnl);
    expect(s.pnlCoverage).toEqual({ totalTokens: 400, read: 2, partial: true });
    expect(holdingRows(s).find((r) => r.mint === HELD)?.avgBuyUsd).toBe(1.5);
    expect(log.records.filter((r) => r.path.endsWith("/pnl")).map((r) => r.credits)).toEqual([1, 1]);
  });

  it("first page complete: no second call", async () => {
    const { cg, log, urls } = fakeCg({ first: pnlBody([stat(SOLD, "1")], 1) });
    const { snapshot: s } = await look(OWNER, { helius: helius([HELD]), cg, log });
    expect(pnlUrls(urls)).toHaveLength(1);
    expect(s.callIds.pnlHeld).toBeUndefined();
    expect(s.pnlCoverage).toEqual({ totalTokens: 1, read: 1, partial: false });
  });

  it("partial, but every held token is on the first page (or is a stablecoin): no second call", async () => {
    const { cg, log, urls } = fakeCg({ first: pnlBody([stat(HELD, "1")], 400) });
    await look(OWNER, { helius: helius([HELD, USDC]), cg, log });
    expect(pnlUrls(urls)).toHaveLength(1);
  });

  it("the second call fails: the first page stands and the problem is recorded", async () => {
    const { cg, log } = fakeCg({ first: pnlBody([stat(SOLD, "1")], 400), heldStatus: 500 });
    const { snapshot: s, problems } = await look(OWNER, { helius: helius([HELD]), cg, log });
    expect(Object.keys(s.pnl)).toEqual([SOLD]);
    expect(s.callIds.pnlHeld).toBeUndefined();
    expect(problems.some((p) => p.startsWith("profit and loss, held tokens first"))).toBe(true);
  });
});
