// Holdings first: the portfolio the page leads with, the "since you last looked" brief, the hourly check-in line, and
// what makes a card "the same" (so SOL's price drifting never asks Claude again, and "Got it" sticks).
import { describe, expect, it } from "vitest";
import { CallLog } from "../src/core/calls";
import { BRIEF_PROMPT, BRIEF_PROMPT_OTHER, briefFacts, FINISHED, finishedLineReasons, movers, templateLines, wholeWalletReasons, writeBrief, type BriefInput } from "../src/core/brief";
import { checkInLine, isInformation, materialKey, needsOwner, needsYouCount } from "../src/core/checkin";
import { parseTokenPrices24h } from "../src/core/cg";
import { buildPortfolio, holdingRows, toStored, WSOL, type StoredSnapshot } from "../src/core/portfolio";
import { checkText, type AnthropicLike } from "../src/core/decide";
import { WHY_VERSION, whyFits } from "../src/core/whyFresh";
import { basisAt } from "./support/basis";
import type { HoldingWhy, Portfolio } from "../src/core/types";
import { JUP, WIF, snapshot } from "./support/wallet";

const NOW = "2026-12-03T14:00:00.000Z";
const YESTERDAY = "2026-12-02T20:00:00.000Z";

function wallet() {
  const s = snapshot(
    [
      { label: "wif", mint: WIF.mint, amount: 200_000_000n, decimals: 6 }, // 200 WIF
      { label: "jup", mint: JUP.mint, amount: 1_000_000_000n, decimals: 6 }, // 1,000 JUP
      { label: "wsol", mint: WSOL, native: true, amount: 500_000_000n, decimals: 9 }, // 0.5 wrapped SOL
      { label: "dead", mint: "Dead1111111111111111111111111111111111111111", amount: 0n, decimals: 6 },
    ],
    { markets: [{ ...WIF, priceUsd: 1 }, { ...JUP, priceUsd: 0.5 }], solUsd: 100 },
  );
  s.asOf = NOW;
  // SOL's 24-hour change comes from CoinGecko's main market data (look.ts); the onchain call's figure for wrapped SOL
  // (some pool's, here +0.47%) is never used for it.
  s.solChange24hPct = -10;
  s.prices = {
    [WSOL]: { priceUsd: 100, change24hPct: 0.47, marketCapUsd: null, volume24hUsd: null },
    [WIF.mint]: { priceUsd: 1, change24hPct: 25, marketCapUsd: null, volume24hUsd: null },
    [JUP.mint]: { priceUsd: 0.5, change24hPct: 0, marketCapUsd: null, volume24hUsd: null },
  };
  s.priceCallIds = ["cg-9"];
  s.pnl = { [WIF.mint]: { mint: WIF.mint, realizedUsd: 0, unrealizedUsd: 0, avgBuyUsd: 2, avgSellUsd: null, buys: 1, sells: 0, boughtUsd: 400, soldUsd: 0 } as never };
  return s;
}

describe("the portfolio the page leads with", () => {
  it("lists SOL (native plus wrapped) and each priced holding, largest first, with 24h moves and against your buy price", () => {
    const s = wallet();
    const p = buildPortfolio(s);
    // SOL: 1.5 native + 0.5 wrapped = 2 SOL at $100 = $200; WIF 200 x $1; JUP 1,000 x $0.50.
    expect(p.holdings.map((h) => [h.symbol, h.valueUsd])).toEqual([
      ["JUP", 500],
      ["SOL", 200],
      ["WIF", 200], // "$WIF" cleaned like every stranger-written symbol
    ]);
    expect(p.valueUsd).toBe(900);
    const sol = p.holdings.find((h) => h.native)!;
    expect(sol).toMatchObject({ mint: WSOL, amount: 2, change24hPct: -10 });
    const wif = p.holdings.find((h) => h.mint === WIF.mint)!;
    expect(wif).toMatchObject({ change24hPct: 25, avgBuyUsd: 2, vsBuyPct: -50 });
    // 24h ago: SOL 200/0.9, WIF 200/1.25, JUP 500/1 = 222.22 + 160 + 500 = 882.22 → +2.01%
    expect(p.change24hPct).toBeCloseTo(2.01, 1);
    expect(p.callIds).toContain("cg-9");
  });

  it("reads CoinGecko's batched price answer with its 24h change", () => {
    const parsed = parseTokenPrices24h({
      data: { attributes: { token_prices: { A: "1.5", B: null }, h24_price_change_percentage: { A: "-4.8" }, market_cap_usd: { A: "1000" }, h24_volume_usd: {} } },
    });
    expect(parsed.A).toEqual({ priceUsd: 1.5, change24hPct: -4.8, marketCapUsd: 1000, volume24hUsd: null });
    expect(parsed.B.priceUsd).toBeNull();
  });
});

function input(over: Partial<BriefInput> = {}): BriefInput {
  const s = wallet();
  const now = buildPortfolio(s);
  return { now, rows: holdingRows(s), then: null, since: null, ordersTripped: [], cleanup: null, at: NOW, ...over };
}

/** A current look at WIF that names a cause (the brief quotes only such a why, whyHasCause). */
const causeWhy = (verdict = "One wallet bought 41% of the day's volume.", over: Partial<HoldingWhy> = {}): HoldingWhy => ({ v: WHY_VERSION, mint: WIF.mint, at: NOW, windowMinutes: 1440, changePct: 25, verdict, also: [], checked: [], callIds: ["cg-30"], ...over });
const WIF_LINE = "WIF rose 25% over the last day, adding $40.00 to your wallet. One wallet bought 41% of the day's volume.";
const withWhy = (over: Partial<BriefInput> = {}) => input({ whys: { [WIF.mint]: causeWhy() }, ...over });

const thenSnap = (now: Portfolio, prices: Record<string, number>, value?: number): StoredSnapshot => {
  const stored = toStored(now, now.holdings);
  const rows = stored.rows.map((r) => ({ ...r, priceUsd: prices[r.mint] ?? r.priceUsd, valueUsd: r.amount * (prices[r.mint] ?? r.priceUsd ?? 0) }));
  return { at: YESTERDAY, valueUsd: value ?? rows.reduce((n, r) => n + (r.valueUsd ?? 0), 0), rows };
};

describe("since you last looked", () => {
  it("finds the biggest moves since the last visit, by what they did to your money", () => {
    const i = input();
    const then = thenSnap(i.now, { [WIF.mint]: 0.5, [WSOL]: 110 }); // WIF doubled, SOL fell 9%
    const m = movers({ ...i, then });
    expect(m.map((x) => x.symbol)).toEqual(["WIF", "SOL"]); // "$WIF" cleaned to plain characters
    expect(m[0]).toMatchObject({ basis: "since", usd: 100 });
    expect(m[0].pct).toBeCloseTo(100);
    expect(m[1].usd).toBeCloseTo(-20);
  });

  it("uses the 24-hour change on a first visit", () => {
    const m = movers(input());
    expect(m.map((x) => [x.symbol, x.basis])).toEqual([
      ["WIF", "24h"],
      ["SOL", "24h"],
    ]);
  });

  it("gives facts with code-formatted figures, and new and gone holdings", () => {
    const i = input({ since: YESTERDAY, ordersTripped: ["keep 1 SOL for fees"] });
    const then = thenSnap(i.now, { [WIF.mint]: 0.5 }, 800);
    then.rows.push({ mint: "Gone111111111111111111111111111111111111111", symbol: "GONE", amount: 10, priceUsd: 5, valueUsd: 50 });
    const b = briefFacts({ ...i, then });
    const byLabel = (re: RegExp) => b.facts.find((f) => re.test(f.label));
    // Dec 12: no fact for the wallet's total or its change (the page shows both right above the brief).
    expect(byLabel(/worth|in dollars|in percent|holdings' value/)).toBeUndefined();
    expect(b.facts.map((f) => f.display)).not.toContain("$900.00");
    expect(b.changePct).toBeCloseTo(12.5); // still worked out: it decides whether little changed
    expect(byLabel(/no longer have/)?.display).toBe("GONE");
    expect(byLabel(/standing orders that tripped/)?.display).toContain("keep 1 SOL for fees");
    // Cards waiting are not the brief's to say: the page's status line counts them live (a brief is kept for hours).
    expect(byLabel(/card|decision/)).toBeUndefined();
    expect(b.facts.map((f) => f.id)).toEqual(b.facts.map((_, n) => `b${n + 1}`));
    expect(b.quiet).toBe(false);
  });

  it("is quiet when you looked under an hour ago, or nothing much changed", () => {
    expect(briefFacts(input({ since: "2026-12-03T13:30:00.000Z" })).quiet).toBe(true);
    const i = input({ since: YESTERDAY });
    const flat = thenSnap(i.now, {}, 899);
    const b = briefFacts({ ...i, then: flat });
    expect(b.quiet).toBe(true);
    // Dec 12: nothing real to say, so no lines at all (the page says "Nothing else stands out").
    expect(templateLines({ ...i, then: flat }, b)).toEqual([]);
  });

  it("never talks about cleanup as something done, and only mentions it when due", () => {
    const lines = templateLines(input({ cleanup: { lamports: 8_200_000, usd: 0.82 } })).join(" ");
    expect(lines).toMatch(/Housekeeping: 0\.0082 SOL is sitting in empty token accounts/);
    expect(lines).not.toMatch(/tidied|cleaned|returned|recovered/i);
    expect(templateLines(input()).join(" ")).not.toMatch(/Housekeeping/);
  });
});

function fakeClaude(answers: string[]): AnthropicLike & { calls: number } {
  const f = {
    calls: 0,
    messages: {
      create: async () => {
        const text = answers[Math.min(f.calls, answers.length - 1)];
        f.calls++;
        return { content: [{ type: "text", text }], usage: { input_tokens: 500, output_tokens: 80, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } as never;
      },
    },
  };
  return f;
}
const budget = { reserve: async () => "t", settle: async () => {} };

describe("Claude writes the brief, code fills the numbers", () => {
  it("fills placeholders with code's figures", async () => {
    const then = thenSnap(input().now, { [WIF.mint]: 0.5 }, 800);
    then.rows.push({ mint: "Gone111111111111111111111111111111111111111", symbol: "GONE", amount: 10, priceUsd: 5, valueUsd: 50 });
    const i = withWhy({ since: YESTERDAY, then, whys: { [WIF.mint]: causeWhy("One wallet bought 41% of the day's volume.", { changePct: 25 }) } });
    const ids = Object.fromEntries(briefFacts(i).facts.map((f) => [f.label.split(" ")[0] + (f.label.includes("no longer") ? "-gone" : ""), f.id]));
    const claude = fakeClaude([JSON.stringify({ lines: [`{${ids.what}}`, `It no longer holds {${ids["holdings-gone"]}}.`] })]);
    const r = await writeBrief(i, { anthropic: claude, budget, log: new CallLog(1) });
    expect(r.brief.wording).toBe("claude");
    expect(r.brief.lines[0]).toBe("WIF rose 100% since you last looked, adding $100.00 to your wallet. Over the last day it rose 25%. One wallet bought 41% of the day's volume.");
    expect(r.brief.lines[1]).toBe("It no longer holds GONE.");
    expect(r.call?.label).toBe("Claude writes your brief");
  });

  it("sends back an answer with digits outside placeholders, then falls back to the template", async () => {
    const claude = fakeClaude([JSON.stringify({ lines: ["Your wallet is worth $900 today.", "Up 2%."] })]);
    const r = await writeBrief(withWhy(), { anthropic: claude, budget, log: new CallLog(1) });
    expect(claude.calls).toBe(2);
    expect(r.brief.wording).toBe("template");
    expect(r.brief.lines).toEqual([WIF_LINE]);
  });

  it("is told to name a span of time without digits, though the facts' labels say \"24 hours\"", () => {
    expect(BRIEF_PROMPT).toContain(`- Name a span of time without digits, even where a fact's label has them: "over 24 hours" or a "24-hour" change becomes "over the last day" or "over the past day". Never write "24".`);
    // Why the rule is needed: a finished line Claude is shown can say "24 hours" (here a reason in the case file's words).
    const i = withWhy({ whys: { [WIF.mint]: causeWhy("Big buys outweighed big sells: $9,000.00 bought against $1,000.00 sold in 24 hours.") } });
    expect(briefFacts(i).facts.some((f) => /24 hours|24-hour/.test(`${f.label} ${f.display}`))).toBe(true);
  });

  it("still refuses \"24 hours\" in a line and takes \"the last day\": the digit check is unchanged", async () => {
    const allowed = new Set(["b3"]);
    expect(checkText("Its value moved {b3} over the last 24 hours.", allowed, "line 1", 200)).toEqual(['line 1: digits outside a placeholder ("Its value moved {b3} over the last 24 hours.")']);
    expect(checkText("Its value moved {b3} over the last day.", allowed, "line 1", 200)).toEqual([]);
    expect(checkText("Its value moved {b3} over the past day.", allowed, "line 1", 200)).toEqual([]);
    // In writeBrief: "24 hours" is sent back once; "the last day" is taken on the first answer.
    const echoed = fakeClaude([JSON.stringify({ lines: ["{b1}", "That was over the last 24 hours."] }), JSON.stringify({ lines: ["{b1}", "That was over the last day."] })]);
    const r1 = await writeBrief(withWhy(), { anthropic: echoed, budget, log: new CallLog(1) });
    expect(echoed.calls).toBe(2);
    expect(r1.brief.wording).toBe("claude");
    const plain = fakeClaude([JSON.stringify({ lines: ["{b1}", "That was over the last day."] })]);
    const r2 = await writeBrief(withWhy(), { anthropic: plain, budget, log: new CallLog(1) });
    expect(plain.calls).toBe(1);
    expect(r2.brief.lines).toEqual([WIF_LINE, "That was over the last day."]);
  });

  it("doesn't ask Claude at all when nothing real is left: no lines, which the page can tell", async () => {
    // A first look where neither mover has a reason found: the total and the day's change are on the page already.
    const claude = fakeClaude(["{}"]);
    const r = await writeBrief(input(), { anthropic: claude, budget, log: new CallLog(1) });
    expect(claude.calls).toBe(0);
    expect(r.brief.lines).toEqual([]);
    expect(r.brief.facts).toEqual([]);
    expect(Object.keys(r.brief).sort()).toEqual(["at", "facts", "lines", "quiet", "since", "wording"]); // the same fields as before
  });

  it("refuses a line of Claude's own about the whole wallet's worth or change, then the template", async () => {
    const finished = new Set(["b1"]);
    for (const l of ["Your wallet rose over the last day.", "This wallet is worth more than before.", "Overall, a calm day.", "Your holdings are down a little.", "In total it gained.", "Your wallet is {b1}.", "This wallet now holds {b1}."])
      expect(wholeWalletReasons([l], finished), l).toHaveLength(1);
    for (const l of ["{b1}", "{b1}.", "It no longer holds {b2}.", "New in your wallet: {b2}.", "WIF led the moves."]) expect(wholeWalletReasons([l], finished), l).toEqual([]);
    const claude = fakeClaude([JSON.stringify({ lines: ["{b1}", "Your wallet rose with it."] })]);
    const r = await writeBrief(withWhy(), { anthropic: claude, budget, log: new CallLog(1) });
    expect(claude.calls).toBe(2);
    expect(r.brief.wording).toBe("template");
    expect(r.brief.lines).toEqual([WIF_LINE]);
  });

  it("doesn't ask Claude at all when little changed", async () => {
    const claude = fakeClaude(["{}"]);
    const r = await writeBrief(input({ since: "2026-12-03T13:30:00.000Z" }), { anthropic: claude, budget, log: new CallLog(1) });
    expect(claude.calls).toBe(0);
    expect(r.brief.quiet).toBe(true);
  });
});

describe("no brief line restates the wallet's total or its change (Dec 12)", () => {
  it("in any mix of viewer, last look, movers with and without reasons, new and gone holdings and orders", () => {
    const base = input();
    const totals = ["$900.00", "+2.0%", "2.0%"]; // the total and the day's change the page shows above the brief
    const sinceFigures = ["$800.00", "+$100.00", "+13%"]; // and the change since a last look worth $800
    let checked = 0;
    for (const viewer of ["owner", "other"] as const)
      for (const since of [null, YESTERDAY])
        for (const whys of [undefined, { [WIF.mint]: causeWhy() }, { [WIF.mint]: causeWhy("It moved with the market: SOL itself moved −5.0% over the day, and nothing token-specific stands out.") }])
          for (const ordersTripped of [[], ["keep 1 SOL for fees"]]) {
            const then = since ? thenSnap(base.now, { [WIF.mint]: 0.5 }, 800) : null;
            if (then) then.rows.push({ mint: "Gone111111111111111111111111111111111111111", symbol: "GONE", amount: 10, priceUsd: 5, valueUsd: 50 });
            const i = input({ viewer, since, then, whys, ordersTripped });
            const b = briefFacts(i);
            for (const text of [...templateLines(i, b), ...b.facts.map((f) => `${f.label} ${f.display}`)]) {
              checked++;
              for (const t of [...totals, ...(then ? sinceFigures : [])]) expect(text.includes(t) && !/^WIF /.test(text) ? `${text} has ${t}` : "").toBe("");
              expect(text).not.toMatch(/^(Your|This) wallet is|Little has changed|worth now|when (you|it was) last looked/);
            }
          }
    expect(checked).toBeGreaterThan(20);
  });
});

describe("someone else's wallet (a read-only look, an example): \"this wallet\", never \"your\"", () => {
  const noYou = /\b(you|your|yours)\b/i;
  it("says \"This wallet\" in the template lines and every fact label, and the owner's own words don't change", () => {
    const i = withWhy({ viewer: "other" });
    const b = briefFacts(i);
    expect(templateLines(i, b)).toEqual([WIF_LINE.replace("your wallet", "this wallet")]);
    for (const l of templateLines(i, b)) expect(l).not.toMatch(noYou);
    for (const f of b.facts) expect(f.label, f.label).not.toMatch(noYou);
    expect(b.facts[0].label).toBe(`what WIF did, what that did to this wallet's holding, and why (our rules, from CoinGecko's trades, holders, news and sector data): ${FINISHED}`);
    // With a snapshot to compare, and new and gone holdings: still never "you".
    const then = thenSnap(i.now, { [WIF.mint]: 0.5 }, 800);
    then.rows.push({ mint: "Gone111111111111111111111111111111111111111", symbol: "GONE", amount: 10, priceUsd: 5, valueUsd: 50 });
    const j = input({ viewer: "other", since: YESTERDAY, then });
    const bj = briefFacts(j);
    for (const f of bj.facts) expect(f.label, f.label).not.toMatch(noYou);
    const lines = templateLines(j, bj);
    expect(lines).toEqual(["No longer in this wallet: GONE."]); // the movers have no reason found: not lines
    expect(lines.filter((l) => /card|decision/.test(l))).toEqual([]);
    for (const l of lines) expect(l).not.toMatch(noYou);
    expect(templateLines({ ...i, now: { ...i.now, valueUsd: null } })).toEqual(["I couldn't price this wallet's holdings this time; I'll try again at the next check."]);
    // The owner's own brief, as before (no viewer, or "owner").
    expect(templateLines(withWhy())).toEqual([WIF_LINE]);
    expect(templateLines(withWhy({ viewer: "owner" }))).toEqual([WIF_LINE]);
    expect(briefFacts(withWhy()).facts[0].label).toBe(`what WIF did, what that did to your holding, and why (our rules, from CoinGecko's trades, holders, news and sector data): ${FINISHED}`);
  });
  it("asks Claude with the other prompt, which differs only in its first sentence (so a look costs the same)", async () => {
    expect(BRIEF_PROMPT_OTHER).not.toBe(BRIEF_PROMPT);
    expect(BRIEF_PROMPT_OTHER.startsWith("You write a short brief about one Solana wallet for someone looking at it who doesn't own it")).toBe(true);
    expect(BRIEF_PROMPT_OTHER).toContain(`Call it "this wallet" and say what it holds; never "your wallet" or "you hold".`);
    expect(BRIEF_PROMPT_OTHER.slice(BRIEF_PROMPT_OTHER.indexOf(" The data lists facts"))).toBe(BRIEF_PROMPT.slice(BRIEF_PROMPT.indexOf(" The data lists facts")));
    expect(BRIEF_PROMPT_OTHER.length - BRIEF_PROMPT.length).toBeLessThan(120); // about 25 tokens more, once per brief
    const systems: string[] = [];
    const capture = (lines: string[]) => ({
      messages: {
        create: async (body: { system: string }) => {
          systems.push(body.system);
          return { content: [{ type: "text", text: JSON.stringify({ lines }) }], usage: { input_tokens: 500, output_tokens: 80, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } as never;
        },
      },
    });
    const other = await writeBrief(withWhy({ viewer: "other" }), { anthropic: capture(["{b1}"]) as unknown as AnthropicLike, budget, log: new CallLog(1) });
    expect(other.brief.lines[0]).toBe(WIF_LINE.replace("your wallet", "this wallet"));
    await writeBrief(withWhy(), { anthropic: capture(["{b1}"]) as unknown as AnthropicLike, budget, log: new CallLog(1) });
    expect(systems).toEqual([BRIEF_PROMPT_OTHER, BRIEF_PROMPT]);
  });
});

describe("the hourly check-in line", () => {
  const p = buildPortfolio(wallet());
  it("leads with the holdings and never claims to have cleaned or returned anything", () => {
    const line = checkInLine({ portfolio: p, previousValueUsd: 904, needsYou: 0 });
    expect(line).toBe("Watched 3 holdings · $900.00, −0.4% since the last check · nothing needs you");
    expect(line).not.toMatch(/tidy|clean|return|recover/i);
  });
  it("names a move that woke it, a tripped order, and what needs you", () => {
    const line = checkInLine({ portfolio: p, previousValueUsd: null, needsYou: 1, event: { mint: WIF.mint, symbol: "WIF", changePct: -18, windowMinutes: 15 }, ordersTripped: ["keep 1 SOL"] });
    expect(line).toBe("WIF −18.0% in 15 min, so I looked into why · Watched 3 holdings · $900.00 · your order “keep 1 SOL” tripped · 1 thing needs you");
  });
  it("never counts housekeeping or stock notes as needing you", () => {
    const close = { type: "close_accounts" as const, accounts: [] };
    const none = { type: "none" as const };
    const sell = { type: "swap_to_usdc" as const, mint: "m", amountRaw: "1", decimals: 6, maxSlippageBps: 300 };
    const revoke = { type: "revoke" as const, accounts: [] };
    expect(needsYouCount([{ kind: "reclaim", status: "open", action: close }, { kind: "rwa", status: "open", action: none }, { kind: "exit", status: "open", action: sell }, { kind: "revoke", status: "signed", action: revoke }])).toBe(1);
  });
  it("never counts a card with nothing to sign: why it moved, or an alert that only reports (Dec 12, live: \"1 thing needs this wallet's owner\" over a why-it-moved card)", () => {
    const none = { type: "none" as const };
    const sell = { type: "swap_to_usdc" as const, mint: "m", amountRaw: "1", decimals: 6, maxSlippageBps: 300 };
    expect(needsYouCount([{ kind: "insight", status: "open", action: none }])).toBe(0);
    expect(needsYouCount([{ kind: "order", status: "open", action: none }, { kind: "order", status: "open", action: sell }])).toBe(1);
    for (const kind of ["insight", "rwa", "order", "exit"] as const) {
      expect(needsOwner({ kind, action: none })).toBe(false);
      expect(isInformation({ kind, action: none })).toBe(true);
    }
    expect(needsOwner({ kind: "trim", action: sell })).toBe(true);
    expect(isInformation({ kind: "trim", action: sell })).toBe(false);
    expect(isInformation({ kind: "reclaim", action: { type: "close_accounts", accounts: [] } })).toBe(false);
  });
});

describe("what makes a card the same", () => {
  it("ignores dollar figures and small percentage drift, so SOL's price never asks Claude again", () => {
    const a = materialKey("reclaim:x", [{ unit: "sol", value: 0.00818 }, { unit: "usd", value: 0.51 }, { unit: "count", value: 4 }]);
    const b = materialKey("reclaim:x", [{ unit: "sol", value: 0.00818 }, { unit: "usd", value: 0.47 }, { unit: "count", value: 4 }]);
    expect(a).toBe(b);
    expect(materialKey("exit:y", [{ unit: "pct", value: 41 }])).toBe(materialKey("exit:y", [{ unit: "pct", value: 39 }]));
    expect(materialKey("exit:y", [{ unit: "pct", value: 41 }])).not.toBe(materialKey("exit:y", [{ unit: "pct", value: 55 }]));
    expect(materialKey("reclaim:x", [{ unit: "count", value: 4 }])).not.toBe(materialKey("reclaim:x", [{ unit: "count", value: 5 }]));
  });
});

describe("the whys", () => {
  const why = (mint: string, verdict: string) => ({ v: WHY_VERSION, mint, at: NOW, windowMinutes: 1440, changePct: 25, verdict, also: ["Its sector rose 4% too."], checked: [], callIds: ["cg-30"] });
  it("each mover is one finished line, written by code: what it did, what that did to the wallet, and why", () => {
    const i = input({ whys: { [WIF.mint]: why(WIF.mint, "One wallet bought 41% of the day's volume.") } });
    const b = briefFacts(i);
    const w = b.facts.find((f) => /^what WIF did/.test(f.label))!;
    const line = "WIF rose 25% over the last day, adding $40.00 to your wallet. One wallet bought 41% of the day's volume.";
    expect(w).toMatchObject({ unit: "text", display: line, ours: true, mint: WIF.mint }); // the page drops it when the headline tells it
    expect(w.label.endsWith(FINISHED)).toBe(true);
    expect(w.callIds).toEqual(expect.arrayContaining(["cg-9", "cg-30"]));
    expect(b.facts.some((f) => /^more on WIF/.test(f.label))).toBe(false); // no loose "more on" text to paste around
    expect(b.facts.some((f) => f.label === "a token that moved (its symbol, quoted data)")).toBe(false);
    expect(templateLines(i, b)).toContain(line);
    // A why that no longer fits the holding's move (it flipped since) is left out, and with it the mover (Dec 12: a
    // move with no reason is on the holdings list, not a line).
    const flipped = input({ whys: { [WIF.mint]: { ...why(WIF.mint, "Big sells outweighed big buys."), changePct: -20 } } });
    expect(templateLines(flipped)).toEqual([]);
    expect(briefFacts(flipped).facts).toEqual([]);
  });

  // The Dec 8 sentences, before: "ZEC moved −8.6%, costing this wallet −$352.98. No trades, holders or sector data explain
  // it, though the news shows: Nothing in its trades, holders or sector explains it, but it is in the news: ..." and
  // "SOL is also in the news: It is in the news: ...". The whys below are what the code now writes (investigate tests).
  const ZEC_WHY = "ZEC here is Zcash on Solana, so it follows Zcash's price: Zcash itself fell 8.4% over the day.";
  const NEWS = 'In the news: "Solana Perps Faced $306M in Weekly Liquidations" (SolanaFloor)';
  it("one clean sentence per holding on someone else's wallet, a headline after the answer, no doubled words", () => {
    const i = input({
      viewer: "other",
      whys: {
        [WIF.mint]: { ...why(WIF.mint, ZEC_WHY), also: ['In the news: "Zcash price falls below $800" (Crypto.news)'] },
        [WSOL]: { ...why(WSOL, "It moved with the wider market; nothing in its own trades stands out."), changePct: -10, also: [NEWS] },
      },
    });
    const lines = templateLines(i);
    expect(lines).toContain(`WIF rose 25% over the last day, adding $40.00 to this wallet. ${ZEC_WHY} In the news: "Zcash price falls below $800" (Crypto.news).`);
    // Dec 12: "moved with the market" names nothing, so SOL is not a line (its headline goes with it).
    expect(lines.join(" ")).not.toMatch(/^SOL|wider market|Solana Perps/m);
    for (const l of lines) {
      expect(l).not.toMatch(/in the news:.*in the news:/i);
      expect(l).not.toMatch(/\b(you|your)\b/i);
    }
    // A headline is never the reason: a look whose answer was only a headline gives no line (Dec 12).
    const quoted = 'Nothing in its trades, holders or sector explains it, but it is in the news: "Zcash price falls below $800" (Crypto.news)';
    const j = input({ whys: { [WIF.mint]: { ...why(WIF.mint, quoted), also: ['In the news: "Zcash price falls below $800" (Crypto.news)'] } } });
    expect(templateLines(j)).toEqual([]);
  });

  it("a move since the last look: the day's why only when it went the same way, and said as the day's", () => {
    // The review's case: WIF −50% since the last look, a why about a day when it rose (Zcash +22%): no why on the line.
    const i = input({ since: YESTERDAY });
    const down = thenSnap(i.now, { [WIF.mint]: 2 });
    const rose = { ...why(WIF.mint, "ZEC here is Zcash on Solana, so it follows Zcash's price: Zcash itself rose 22% over the day."), changePct: 22 };
    expect(templateLines({ ...i, then: down, whys: { [WIF.mint]: rose } }).join(" ")).not.toMatch(/WIF|Zcash/); // no reason: no line
    // The same way: the day's move now (the row's +25%, as the page shows it) is named first, so the reason is plainly
    // about that day.
    const up = thenSnap(i.now, { [WIF.mint]: 0.5 });
    expect(templateLines({ ...i, then: up, whys: { [WIF.mint]: rose } })).toContain(
      "WIF rose 100% since you last looked, adding $100.00 to your wallet. Over the last day it rose 25%. ZEC here is Zcash on Solana, so it follows Zcash's price: Zcash itself rose 22% over the day.",
    );
    // "+12% since", a look that called the day a small move: never both in one line.
    const small = { ...why(WIF.mint, "A small move for one day: nothing in its trades, holders, news or sector stands out."), changePct: 2 };
    const rows = i.rows.map((r) => (r.mint === WIF.mint ? { ...r, change24hPct: 2 } : r));
    const lines = templateLines({ ...i, rows, then: thenSnap(i.now, { [WIF.mint]: 1 / 1.12 }), whys: { [WIF.mint]: small } });
    expect(lines.join(" ")).not.toMatch(/WIF|small move/);
  });

  it("the day's figure is today's, not the look's: a look made 10 hours ago at −8%, the day now −5.2%", () => {
    const i = input({ since: YESTERDAY, at: NOW });
    const rows = i.rows.map((r) => (r.mint === WIF.mint ? { ...r, change24hPct: -5.2 } : r));
    const look = { ...why(WIF.mint, "Big sells outweighed big buys: $9,000.00 sold against $1,000.00 bought in 24 hours."), changePct: -8, at: new Date(Date.parse(NOW) - 10 * 3600_000).toISOString() };
    const lines = templateLines({ ...i, rows, then: thenSnap(i.now, { [WIF.mint]: 1.3 }), whys: { [WIF.mint]: look } });
    expect(lines).toContain("WIF fell 23% since you last looked, costing you $60.00. Over the last day it fell 5.2%. Big sells outweighed big buys: $9,000.00 sold against $1,000.00 bought in 24 hours.");
  });

  it("the 3% floor and the direction are judged on the day's move now; the look must still have gone the same way", () => {
    const i = input();
    const found = "One wallet (9xQe…VFin) bought $5,000.00 net, 40% of the pool's trading in 24 hours.";
    const rowsAt = (c: number) => i.rows.map((r) => (r.mint === WIF.mint ? { ...r, change24hPct: c } : r));
    // The look saw +2.8% and found a cause; the day is now +4.0%: the reason stays on the line.
    const small = { ...why(WIF.mint, found), changePct: 2.8 };
    const m4 = movers({ ...i, rows: rowsAt(4) });
    expect(m4.map((m) => m.symbol)).toContain("WIF");
    expect(templateLines({ ...i, rows: rowsAt(4), whys: { [WIF.mint]: small } }).join(" ")).toContain(`WIF rose 4.0% over the last day, adding $7.69 to your wallet. ${found}`);
    // A look that did not see a rise (0%) under a day now +3.0%: whyFits lets it through (3 points of drift), the
    // look's direction check leaves it out.
    const flat = { ...why(WIF.mint, "Big sells outweighed big buys."), changePct: 0 };
    expect(whyFits(flat, 3, Date.parse(NOW))).toBe(true);
    expect(templateLines({ ...i, rows: rowsAt(3), whys: { [WIF.mint]: flat } }).join(" ")).not.toMatch(/WIF|Big sells/);
    // A look that found only "a small move for one day", once the day has moved 4%: left out.
    const quiet = { ...why(WIF.mint, "A small move for one day: nothing in its trades, holders, news or sector stands out."), changePct: 2.8, basis: basisAt(2.8) };
    expect(quiet.basis.answer).toBe("small"); // by the rule, not by its words: at +4.0% the same rule says something else
    expect(templateLines({ ...i, rows: rowsAt(4), whys: { [WIF.mint]: quiet } }).join(" ")).not.toMatch(/small move/);
  });

  it("one day figure per line: an own-market why names none of its own (review 2)", () => {
    // The review's case: ZEC +6.0% since the last look, +4.1% over the day now, a look written at +8.0%.
    const i = input({ since: YESTERDAY });
    const rows = i.rows.map((r) => (r.mint === WIF.mint ? { ...r, change24hPct: 4.1 } : r));
    const look = { ...why(WIF.mint, "Not Zcash's price: ZEC here is Zcash on Solana, but Zcash itself moved only +1.2% over the day, so this move is this token's own market."), changePct: 8 };
    const line = templateLines({ ...i, rows, then: thenSnap(i.now, { [WIF.mint]: 1 / 1.06 }), whys: { [WIF.mint]: look } }).find((l) => l.startsWith("WIF"))!;
    expect(line).toBe("WIF rose 6.0% since you last looked, adding $11.32 to your wallet. Over the last day it rose 4.1%. Not Zcash's price: ZEC here is Zcash on Solana, but Zcash itself moved only +1.2% over the day, so this move is this token's own market.");
    expect(line).not.toMatch(/8\.0%/);
  });

  it("a comparison answer is quoted only while today's figure gives the same answer (second review, item 1)", () => {
    const rowsAt = (c: number) => input().rows.map((r) => (r.mint === WIF.mint ? { ...r, change24hPct: c } : r));
    const at = (c: number, w: HoldingWhy) => templateLines({ ...input(), rows: rowsAt(c), whys: { [WIF.mint]: w } }).find((l) => l.startsWith("WIF"))!;
    // The reviewer's input: at the look +8.0% and Zcash +3.5% ("apart"); now +4.1%, where +3.5% is the same move.
    const apart = { ...why(WIF.mint, "Not Zcash's price: ZEC here is Zcash on Solana, but Zcash itself moved only +3.5% over the day, so this move is this token's own market."), changePct: 8, basis: basisAt(8, { other: { kind: "coin", pct: 3.5 } }) };
    expect(at(4.1, apart)).toBeUndefined(); // no longer the same answer: no reason, so no line
    // Still quoted: −8.6 against Zcash −8.4 ("same"), now −8.1; −12 against Zcash +20 ("apart"), now −10.
    const same = { ...why(WIF.mint, "ZEC here is Zcash on Solana, so it follows Zcash's price: Zcash itself fell 8.4% over the day."), changePct: -8.6, basis: basisAt(-8.6, { other: { kind: "coin", pct: -8.4 } }) };
    expect(at(-8.1, same)).toMatch(/fell 8\.1% over the last day, .*\. ZEC here is Zcash on Solana, so it follows Zcash's price: Zcash itself fell 8\.4% over the day\.$/);
    const opposite = { ...why(WIF.mint, "Not Zcash's price: ZEC here is Zcash on Solana, but Zcash itself went the other way (+20% over the day), so this move is this token's own market."), changePct: -12, basis: basisAt(-12, { other: { kind: "coin", pct: 20 } }) };
    expect(at(-10, opposite)).toMatch(/fell 10% over the last day, .*\. Not Zcash's price: .*went the other way \(\+20% over the day\), so this move is this token's own market\.$/);
  });

  it("a why made with older rules is never quoted: the review's doubled SOL line", () => {
    const old = { ...why(WSOL, "SOL fell with the wider market (−10% over the day); nothing in its own trades stands out."), v: WHY_VERSION - 1, changePct: -10 };
    const lines = templateLines(input({ whys: { [WSOL]: old } }));
    expect(lines).toEqual([]);
    const unversioned = { ...old } as { v?: number };
    delete unversioned.v;
    expect(templateLines(input({ whys: { [WSOL]: unversioned as never } })).join(" ")).not.toMatch(/wider market/);
  });

  it("the coin's longer view stays on the holdings list: the brief's line quotes the answer and a headline, and is no longer than before", () => {
    const head = 'In the news: "Zcash price falls below $800 after 50% rally against Bitcoin despite $42.8M in ETF inflows" (Crypto.news)';
    const before = { ...why(WIF.mint, "This token stands for Zcash on Solana, and Zcash itself fell 8.4% over the day, so this is Zcash's price, not this token's own market."), also: [head] };
    const after = { ...why(WIF.mint, "ZEC here is Zcash on Solana, so it follows Zcash's price: Zcash itself fell 8.4% over the day."), also: ["Zcash is still up 41% over the past 30 days, though down 12% over the past week.", head] };
    const line = (w: typeof before) => templateLines(input({ whys: { [WIF.mint]: w } })).find((l) => l.startsWith("WIF"))!;
    expect(line(after)).toContain(head);
    expect(line(after)).not.toMatch(/30 days|past week/);
    expect(line(after).length).toBeLessThanOrEqual(line(before).length);
  });

  it("code refuses any wording of Claude's around a finished line, so a reason is never pasted into its own sentence", async () => {
    const i = input({ viewer: "other", whys: { [WSOL]: { ...why(WSOL, "Big sells outweighed big buys."), changePct: -10, also: [NEWS] } } });
    const b = briefFacts(i);
    const sol = b.facts.find((f) => /^what SOL did/.test(f.label))!.id;
    const finished = new Set(b.facts.filter((f) => f.label.endsWith(FINISHED)).map((f) => f.id));
    expect(finishedLineReasons([`SOL is also in the news: {${sol}}`], finished)).toEqual([`line 1: {${sol}} is a finished line: write it alone as its own line, with no words before or after it`]);
    expect(finishedLineReasons([`{${sol}}`, `{${sol}}.`], finished)).toEqual([`line 2: {${sol}} is used twice`]);
    expect(finishedLineReasons([`{${sol}}.`, "WIF led the day."], finished)).toEqual([]);
    // Wrapped twice: sent back, then the template; alone: taken as it is, with one full stop.
    const wraps = fakeClaude([JSON.stringify({ lines: [`The news around it: {${sol}}`] }), JSON.stringify({ lines: [`SOL dropped: {${sol}}`] })]);
    const r1 = await writeBrief(i, { anthropic: wraps, budget, log: new CallLog(1) });
    expect(wraps.calls).toBe(2);
    expect(r1.brief.wording).toBe("template");
    const alone = fakeClaude([JSON.stringify({ lines: ["SOL led the day.", `{${sol}}.`] })]);
    const r2 = await writeBrief(i, { anthropic: alone, budget, log: new CallLog(1) });
    expect(r2.brief.wording).toBe("claude");
    expect(r2.brief.lines[1]).toBe(`SOL fell 10% over the last day, costing this wallet $22.22. Big sells outweighed big buys. ${NEWS}.`);
  });
  it("keeps the newest looks only", async () => {
    const { keepWhys, WHYS_KEEP } = await import("../src/core/why");
    let all = {};
    for (let n = 0; n < WHYS_KEEP + 4; n++) all = keepWhys(all, [{ ...why(`m${n}`, "x"), at: new Date(Date.parse(NOW) + n * 1000).toISOString() }]);
    expect(Object.keys(all)).toHaveLength(WHYS_KEEP);
    expect(Object.keys(all)).toContain(`m${WHYS_KEEP + 3}`);
    expect(Object.keys(all)).not.toContain("m0");
  });
});

describe("the market backdrop from Bumpwise Traders' desk", () => {
  const market = { at: NOW, label: "bear", fearGreed: 13, fearGreedLabel: "Extreme Fear", why: "SOL below its 50-day average; a broad sell-off", callId: "bw-1" };
  it("is not in the summary at all: the strip right under it shows the desk's read, once", () => {
    const i = input({ market });
    const b = briefFacts(i);
    expect(b.facts.some((f) => /market today|Bumpwise Traders' public desk/.test(f.label))).toBe(false);
    for (const l of templateLines(i, b)) expect(l).not.toMatch(/The market|Extreme Fear|50-day/);
    expect(BRIEF_PROMPT).not.toMatch(/market's line/);
  });
  it("adds a trader's note on a mover they traded", () => {
    const note = { mint: WIF.mint, symbol: "WIF", trader: "Breakout", at: NOW, outcome: "Hit its stop", pnlPct: -7.7, note: "Volume faded and the spike reversed." };
    const b = briefFacts(input({ market, deskNotes: { [WIF.mint]: note } }));
    expect(b.facts.find((f) => /Breakout trader noted about WIF/.test(f.label))?.display).toBe(`Bumpwise Traders' Breakout trader on WIF (Hit its stop): "Volume faded and the spike reversed."`);
  });
});

// The desk's read of the market shows once on the page, in the strip under the summary: never in the summary's lines,
// and never inside a holding's why.
describe("the summary never says the market's mood (the strip under it does), whatever the desk's text", () => {
  it("a mover's line never carries the desk's read, and there is no market line", () => {
    const market = { at: NOW, label: "bear", fearGreed: 7, fearGreedLabel: "Extreme Fear", why: "SOL below its 50-day average, -18.0% over 7 days", callId: "bw-1" };
    const sol = { v: WHY_VERSION, mint: WSOL, at: NOW, windowMinutes: 1440, changePct: -10, verdict: "It moved with the wider market; nothing in its own trades stands out.", also: [], checked: [], callIds: ["cg-2"] };
    const i = input({ viewer: "other", market, whys: { [WSOL]: sol } });
    const all = templateLines(i).join("\n");
    expect(all).not.toMatch(/Extreme Fear|The market/);
    // The desk's reason (its "why") is nowhere in the summary: not in a line, a fact Claude gets, or a label.
    expect(all).not.toMatch(/50-day/);
    for (const f of briefFacts(i).facts) expect(`${f.label} ${f.display}`).not.toMatch(/50-day|over 7 days/);
    // What the summary reads for a wallet that simply moved with the market (other voice):
    // Dec 12: no total line, no WIF (no look), no SOL ("moved with the market" names nothing): no lines at all.
    expect(templateLines(i)).toEqual([]);
  });
});

describe("a quiet wallet's summary: one plain line, no market", () => {
  it("little changed since the last look", () => {
    const market = { at: NOW, label: "bear", fearGreed: 7, fearGreedLabel: "Extreme Fear", why: "SOL below its 50-day average", callId: "bw-1" };
    const i = input({ since: YESTERDAY, market, viewer: "other" });
    const flat = thenSnap(i.now, {}, 899);
    expect(templateLines({ ...i, then: flat })).toEqual([]); // Dec 12: the page shows the total; nothing else to say
  });
});
