import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CallError, CallLog, fetchJson, noCache, type JsonCache } from "../src/core/calls";
import { logoUrl, parseBalances, parseOhlcv, parsePnl, parsePoolsMulti, parseTokenInfo, parseTokensMulti, WSOL_MINT } from "../src/core/cg";
import { parseTokenAccounts } from "../src/core/helius";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

describe("CoinGecko parsers on recorded answers (Dec 2 live checks)", () => {
  it("wallet balances: priced holdings, native SOL mapped to the wrapped mint, unvalued tokens kept as null", () => {
    const b = parseBalances(fixture("wallet-balances.json"));
    expect(b.holdings.length).toBeGreaterThan(10);
    expect(b.totalHoldings).toBe(632);
    const sol = b.holdings.find((h) => h.native);
    expect(sol?.mint).toBe(WSOL_MINT);
    for (const h of b.holdings) {
      expect(h.mint.length).toBeGreaterThan(30);
      expect(h.valueUsd === null || Number.isFinite(h.valueUsd)).toBe(true);
    }
  });

  it("wallet PnL: per-token realized and unrealized figures", () => {
    const p = parsePnl(fixture("wallet-pnl.json"));
    expect(p.tokens.length).toBe(100); // the recorded call used the default page size; the client asks for 300
    expect(p.realizedUsd).not.toBeNull();
    const t = p.tokens[0];
    expect(typeof t.buys).toBe("number");
    // CoinGecko's own count of every token, against the page read: 375 tokens exist, 100 came back, best first.
    expect(p.totalTokens).toBe(375);
    expect(p.partial).toBe(true);
    const realized = p.tokens.map((x) => x.realizedUsd ?? 0);
    expect(realized.every((x, i) => i === 0 || realized[i - 1]! >= x)).toBe(true);
  });

  it("wallet PnL: complete when the count matches what came back; with no count, a full page is taken as partial", () => {
    const body = fixture("wallet-pnl.json") as { data: { attributes: Record<string, unknown> } };
    const at = (total: unknown, n: number) => ({ data: { ...body.data, attributes: { ...body.data.attributes, total_tokens: total, token_stats: (body.data.attributes.token_stats as unknown[]).slice(0, n) } } });
    expect(parsePnl(at(40, 40) as never)).toMatchObject({ totalTokens: 40, partial: false });
    expect(parsePnl(at(41, 40) as never)).toMatchObject({ totalTokens: 41, partial: true });
    expect(parsePnl(at(undefined, 40) as never)).toMatchObject({ totalTokens: null, partial: false });
    const full = { data: { ...body.data, attributes: { ...body.data.attributes, total_tokens: undefined, token_stats: Array.from({ length: 300 }, () => (body.data.attributes.token_stats as unknown[])[0]) } } };
    expect(parsePnl(full as never).partial).toBe(true);
  });

  it("tokens/multi: price, liquidity and the top pool without the network prefix", () => {
    const t = parseTokensMulti(fixture("tokens-multi.json"));
    expect(t).toHaveLength(3);
    const wif = t.find((x) => x.symbol.includes("WIF"));
    expect(wif?.topPool).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    expect(wif?.priceUsd).toBeGreaterThan(0);
    // The logo, for the page: only on CoinGecko's or GeckoTerminal's own hosts.
    expect(wif?.imageUrl).toMatch(/^https:\/\/coin-images\.coingecko\.com\//);
  });

  it("a token's logo is used only from CoinGecko's or GeckoTerminal's hosts, over https", () => {
    expect(logoUrl("https://assets.geckoterminal.com/abc")).toBe("https://assets.geckoterminal.com/abc");
    expect(logoUrl("http://coin-images.coingecko.com/x.png")).toBeNull();
    expect(logoUrl("https://evil.example/coingecko.com.png")).toBeNull();
    expect(logoUrl("https://coingecko.com.evil.example/x.png")).toBeNull();
    expect(logoUrl(null)).toBeNull();
  });

  it("token info: safety fields", () => {
    const i = parseTokenInfo(fixture("token-info-wif.json"));
    expect(i.mintAuthority).toBe("no");
    expect(i.freezeAuthority).toBe("no");
    expect(i.gtScore).toBeGreaterThan(50);
    expect(i.top10Pct).toBeGreaterThan(0);
  });

  it("pools/multi and candles", () => {
    const p = parsePoolsMulti(fixture("pools-multi.json"));
    expect(p[0].reserveUsd).toBeGreaterThan(0);
    const c = parseOhlcv(fixture("pool-ohlcv.json"));
    expect(c.length).toBeGreaterThan(10);
    expect(c[0]).toHaveLength(6);
  });
});

describe("Helius token accounts", () => {
  it("reads empty, delegated, frozen and Token-2022 accounts with fees withheld", () => {
    const accounts = parseTokenAccounts(
      [
        { pubkey: "A1", account: { lamports: 2039280, data: { program: "spl-token", parsed: { type: "account", info: { mint: "M1", owner: "W", state: "initialized", tokenAmount: { amount: "0", decimals: 6, uiAmount: 0 } } } } } },
        { pubkey: "A2", account: { lamports: 2039280, data: { program: "spl-token", parsed: { type: "account", info: { mint: "M2", owner: "W", state: "frozen", delegate: "D", delegatedAmount: { amount: "500" }, tokenAmount: { amount: "1000", decimals: 2, uiAmount: 10 } } } } } },
        { pubkey: "A3", account: { lamports: 2074080, data: { program: "spl-token-2022", parsed: { type: "account", info: { mint: "M3", owner: "W", state: "initialized", tokenAmount: { amount: "0", decimals: 9, uiAmount: 0 }, extensions: [{ extension: "transferFeeAmount", state: { withheldAmount: 42 } }, { extension: "immutableOwner" }] } } } } },
      ],
      "token",
    );
    expect(accounts[0].amountRaw).toBe(0n);
    expect(accounts[0].lamports).toBe(2039280);
    expect(accounts[1].delegate).toBe("D");
    expect(accounts[1].delegatedAmountRaw).toBe(500n);
    expect(accounts[1].state).toBe("frozen");
    expect(accounts[2].withheldFeeRaw).toBe(42n);
    expect(accounts[2].extensions).toContain("transferFeeAmount");
  });
});

describe("the fetch layer", () => {
  const spec = { source: "coingecko" as const, label: "test", path: "/x", url: "https://example.invalid/x?key=SECRET", retries: 2 };

  it("retries a 429 and records one call with the credits of every attempt, and never the key", async () => {
    let n = 0;
    const fake = (async () => (++n < 2 ? new Response("slow down", { status: 429 }) : Response.json({ ok: 1 }))) as typeof fetch;
    const log = new CallLog();
    const r = await fetchJson<{ ok: number }>(log, noCache, spec, fake);
    expect(r.data.ok).toBe(1);
    expect(log.records).toHaveLength(1);
    expect(log.records[0].credits).toBe(2);
    expect(JSON.stringify(log.records)).not.toContain("SECRET");
  }, 10_000);

  it("does not retry a 404 and throws a CallError carrying the record", async () => {
    let n = 0;
    const fake = (async () => {
      n++;
      return new Response("nope", { status: 404 });
    }) as typeof fetch;
    const log = new CallLog();
    await expect(fetchJson(log, noCache, spec, fake)).rejects.toBeInstanceOf(CallError);
    expect(n).toBe(1);
    expect(log.records[0].status).toBe(404);
  });

  it("serves from cache with zero credits", async () => {
    const store = new Map<string, unknown>();
    const cache: JsonCache = { get: async (k) => (store.has(k) ? { value: store.get(k), at: "2026-12-03T00:00:00Z" } : null), put: async (k, v) => void store.set(k, v) };
    const fake = (async () => Response.json({ v: 7 })) as typeof fetch;
    const log = new CallLog();
    await fetchJson(log, cache, { ...spec, cacheKey: "k", cacheTtl: 60 }, fake);
    const second = await fetchJson<{ v: number }>(log, cache, { ...spec, cacheKey: "k", cacheTtl: 60 }, fake);
    expect(second.data.v).toBe(7);
    expect(second.call.cached).toBe(true);
    expect(second.call.credits).toBe(0);
    expect(log.credits("coingecko")).toBe(1);
  });

  it("never runs more than the concurrency limit at once", async () => {
    let active = 0;
    let peak = 0;
    const fake = (async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 20));
      active--;
      return Response.json({});
    }) as typeof fetch;
    const log = new CallLog(3);
    await Promise.all(Array.from({ length: 10 }, () => fetchJson(log, noCache, { ...spec, retries: 0 }, fake)));
    expect(peak).toBeLessThanOrEqual(3);
  });
});
