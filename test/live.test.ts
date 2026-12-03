// Live check against real services. Runs only with LIVE=1; reads keys from ~/.config/longtail and never prints them.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { describe, expect, it } from "vitest";
import { CallLog, noCache } from "../src/core/calls";
import { CoinGecko } from "../src/core/cg";
import { Helius } from "../src/core/helius";

const key = (n: string) => readFileSync(`${homedir()}/.config/longtail/${n}.key`, "utf8").trim();
const WALLET = process.env.LIVE_WALLET ?? "HYe4vSaEGqQKnDrxWDrk3o5H2gznv7qtij5G6NNG8WHd";

describe.runIf(process.env.LIVE === "1")("live readers", () => {
  it("reads a real wallet through Helius and CoinGecko", async () => {
    const log = new CallLog(5);
    const hel = new Helius(key("helius"), log);
    const cg = new CoinGecko(key("coingecko"), log, noCache);
    const { accounts } = await hel.tokenAccounts(WALLET);
    const empty = accounts.filter((a) => a.amountRaw === 0n);
    const delegated = accounts.filter((a) => a.delegate);
    const mints = accounts.filter((a) => a.amountRaw > 0n).map((a) => a.mint);
    const [markets, pnl, sol] = await Promise.all([cg.tokensMulti(mints), cg.walletPnl(WALLET), cg.solPriceUsd()]);
    const rentLamports = empty.reduce((s, a) => s + a.lamports, 0);
    console.log({
      accounts: accounts.length,
      token2022: accounts.filter((a) => a.program === "token-2022").length,
      empty: empty.length,
      rentInEmptySol: rentLamports / 1e9,
      delegated: delegated.length,
      priced: markets.tokens.length,
      leftOut: markets.leftOut.length,
      pnlTokens: pnl.tokens.length,
      solUsd: sol.priceUsd,
      calls: log.records.map((r) => `${r.id} ${r.path} ${r.status} ${r.ms}ms ${r.credits}cr`),
    });
    expect(accounts.length).toBeGreaterThan(0);
    expect(JSON.stringify(log.records)).not.toMatch(/api-key|x-cg-pro/);
  }, 90_000);
});
