// Live check: does each example wallet (the demo and the three samples) have enough trades in the last 30 days for
// "This wallet's trading habits" to say something? Runs only with LIVE=1; reads the CoinGecko key from
// ~/.config/longtail and never prints it. Claude is not called (the lines come out in code's own wording), so a run
// costs only CoinGecko calls: per wallet one profit and loss, one to five pages of trades and at most one price call.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { describe, expect, it } from "vitest";
import { CallLog, noCache } from "../src/core/calls";
import { CoinGecko } from "../src/core/cg";
import type { AnthropicLike } from "../src/core/decide";
import { readYourTrading } from "../src/core/yourTrading";
import { DEMO_WALLET, SAMPLE_WALLETS } from "../src/web/config";

const key = (n: string) => readFileSync(`${homedir()}/.config/longtail/${n}.key`, "utf8").trim();
const noClaude = { messages: { create: async () => Promise.reject(new Error("not called in this check")) } } as unknown as AnthropicLike;
const noBudget = { reserve: async () => null, settle: async () => {} };

describe.runIf(process.env.LIVE === "1")("live: the example wallets' trading", () => {
  it("reads each example once and says what it found", { timeout: 180_000 }, async () => {
    const wallets = [{ name: "demo", address: DEMO_WALLET }, ...SAMPLE_WALLETS.map((s) => ({ name: s.title, address: s.address }))];
    for (const w of wallets) {
      const log = new CallLog(3);
      const cg = new CoinGecko(key("coingecko"), log, noCache);
      const { analysis: t } = await readYourTrading(w.address, { cg, anthropic: noClaude, budget: noBudget, log, viewer: "other" });
      console.log(
        JSON.stringify({
          wallet: w.name,
          status: t.status,
          reason: t.reason ?? null,
          trades: t.trades,
          tradesPerDay: t.tradesPerDay,
          windowDays: t.window?.days ?? null,
          complete: t.window?.complete ?? null,
          pnlPartial: t.pnlPartial ?? false,
          findings: t.findings.map((f) => f.id),
          lines: t.findings.map((f) => f.line),
          coingeckoCalls: log.records.filter((r) => r.source === "coingecko").length,
          failedCalls: log.records.filter((r) => r.source === "coingecko" && r.status !== 200).length,
        }),
      );
      // A reading CoinGecko didn't answer is a failed check, not a result about the wallet.
      expect(t.status, `${w.name}: ${t.reason ?? ""}`).not.toBe("unavailable");
      expect(["ok", "too_few", "bot"]).toContain(t.status);
    }
  });
});
