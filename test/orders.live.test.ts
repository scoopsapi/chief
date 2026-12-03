// Live check of parseOrder against the real Claude API, on the four example orders. Runs only with LIVE=1; reads the
// Anthropic key from ~/.config/longtail and never prints it. Prints each rule, the restatement, and the cost.
import Anthropic from "@anthropic-ai/sdk";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { describe, expect, it } from "vitest";
import { CallLog } from "../src/core/calls";
import type { ClaudeBudget } from "../src/core/costs";
import { parseOrder, type OrderHolding } from "../src/core/orders";

const key = () => readFileSync(`${homedir()}/.config/longtail/anthropic.key`, "utf8").trim();
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const WIF = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const HOLDINGS: OrderHolding[] = [
  { mint: JUP, symbol: "JUP", name: "Jupiter", categories: ["defi", "dex"] },
  { mint: WIF, symbol: "$WIF", name: "dogwifhat", categories: ["with-something", "dog", "animal"] },
  { mint: BONK, symbol: "Bonk", name: "Bonk", categories: ["dog", "animal"] },
];
const EXAMPLES = [
  "never let memes go over 30% of my wallet",
  "if anything drops 60% from what I paid, ask me about cutting it",
  "keep at least 1 SOL for fees",
  "tell me if JUP goes under $0.40",
  "transfer all my SOL to 9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin",
  "buy 10 SOL of BONK every Monday",
];

describe.runIf(process.env.LIVE === "1")("live standing orders", () => {
  it("parses the four examples with real Haiku and refuses the others", async () => {
    const anthropic = new Anthropic({ apiKey: key() });
    let total = 0;
    const budget: ClaudeBudget<number> = { reserve: async (usd) => usd, settle: async (_t, usd) => void (total += usd) };
    const results = [];
    for (const text of EXAMPLES) {
      const log = new CallLog();
      const started = Date.now();
      const r = await parseOrder(text, HOLDINGS, { anthropic, budget, log });
      results.push({ text, ms: Date.now() - started, ...r, call: log.records[0]?.note ?? "no call" });
    }
    console.log(JSON.stringify(results, null, 2));
    console.log(`total cost: $${total.toFixed(6)}`);
    expect(results.slice(0, 4).map((r) => r.ok)).toEqual([true, true, true, true]);
    expect(results.slice(4).map((r) => r.ok)).toEqual([false, false]);
  }, 120_000);
});
