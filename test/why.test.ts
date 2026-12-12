// "Why it moved" for a tokenized stock: did the asset itself move, or only this version of it?
import { describe, expect, it } from "vitest";
import { assetMove } from "../src/core/why";
import type { CoinGecko } from "../src/core/cg";
import type { RwaDetail } from "../src/core/rwa";

const rwa = { mint: "M", rwaId: "micron-technology", name: "Micron Technology", issuer: "xStocks", otherIssuers: ["a", "b", "c"].map((x) => ({ issuer: x, network: "solana", priceUsd: 740, coinId: `micron-${x}` })), priceUsd: 700, referenceUsd: 740, callIds: [] } as unknown as RwaDetail;
const cg = (changes: Record<string, number | null>) => ({ request: async () => ({ data: Object.entries(changes).map(([id, v]) => ({ id, price_change_percentage_24h_in_currency: v })), call: { id: "cg-40" } }) }) as unknown as CoinGecko;

describe("the asset behind a tokenized stock", () => {
  it("takes the middle of the other versions' 24-hour moves", async () => {
    expect(await assetMove(rwa, cg({ "micron-a": -1.5, "micron-b": -1.9, "micron-c": 0.7 }))).toEqual({ medianPct: -1.5, versions: 3, weekPct: null, monthPct: null, callId: "cg-40" });
  });
  it("needs at least two versions with a change", async () => {
    expect(await assetMove(rwa, cg({ "micron-a": -1.5, "micron-b": null }))).toBeNull();
  });
});

// The longer view under a coin's (or asset's) own-price answer: every case, as the code prints it.
import { longerView } from "../src/core/why";
describe("the longer view: the past month, and the week only when it says something the month does not", () => {
  const v = (today: number, week: number | null, month: number | null) => longerView("Zcash", "is", today, week, month);
  it("today down, month up: \"still up\"; the week only when it went the other way", () => {
    expect(v(-8.4, 3, 41)).toBe("Zcash is still up 41% over the past 30 days.");
    expect(v(-8.4, -12, 41)).toBe("Zcash is still up 41% over the past 30 days, though down 12% over the past week.");
  });
  it("today down, month down: down, never \"still\"", () => {
    expect(v(-4.2, -8.3, -39)).toBe("Zcash is down 39% over the past 30 days.");
    expect(v(-4.2, 6, -39)).toBe("Zcash is down 39% over the past 30 days, though up 6.0% over the past week.");
  });
  it("today up, month up: up, never \"still\"", () => {
    expect(v(5, 9, 22)).toBe("Zcash is up 22% over the past 30 days.");
    expect(v(5, -3, 22)).toBe("Zcash is up 22% over the past 30 days, though down 3.0% over the past week.");
  });
  it("today up, month down: \"still down\"", () => {
    expect(v(5, -9, -22)).toBe("Zcash is still down 22% over the past 30 days.");
    expect(v(5, 4, -22)).toBe("Zcash is still down 22% over the past 30 days, though up 4.0% over the past week.");
  });
  it("a flat month (inside 1%) is \"about where it was\"; a week that moved is still worth saying", () => {
    expect(v(-8.4, 0.5, 0.4)).toBe("Zcash is about where it was 30 days ago (+0.4%).");
    expect(v(-8.4, -12, -0.6)).toBe("Zcash is about where it was 30 days ago (−0.6%), though down 12% over the past week.");
  });
  it("flat or moved is decided on the figure as printed (review 7)", () => {
    // The review's case: month −0.99, week −1: once "about where it was (−1.0%)" and "down 1.0%" at once.
    expect(v(-8.4, -1, -0.99)).toBe("Zcash is down 1.0% over the past 30 days.");
    expect(v(-8.4, null, -0.04)).toBe("Zcash is about where it was 30 days ago."); // prints as zero: no "(−0.0%)"
    expect(v(-8.4, -12, 0.04)).toBe("Zcash is about where it was 30 days ago, though down 12% over the past week.");
    expect(v(-8.4, 0.949, null)).toBe("Zcash is about where it was a week ago (+0.9%).");
    expect(v(-8.4, 0.951, null)).toBe("Zcash is still up 1.0% over the past week.");
  });
  it("no month (a young listing): the week alone; nothing at all without either", () => {
    expect(v(-8.4, 12, null)).toBe("Zcash is still up 12% over the past week.");
    expect(v(-8.4, -12, null)).toBe("Zcash is down 12% over the past week.");
    expect(v(-8.4, 0.3, null)).toBe("Zcash is about where it was a week ago (+0.3%).");
    expect(v(-8.4, null, null)).toBeNull();
  });
  it("for a tokenized stock: its versions, plural (the answer above says the figures are the middle of them)", () => {
    expect(longerView("Its tokenized versions", "are", -10.3, -10.4, 3.2)).toBe("Its tokenized versions are still up 3.2% over the past 30 days, though down 10% over the past week.");
    expect(longerView("Its tokenized versions", "are", -10.3, -10.4, 0.2)).toBe("Its tokenized versions are about where they were 30 days ago (+0.2%), though down 10% over the past week.");
  });
  it("never says \"still up\" or \"still down\" unless the longer move went against today's", () => {
    for (const today of [-9, -2, 2, 9])
      for (const month of [-30, -0.5, 0.5, 30]) {
        const t = v(today, null, month)!;
        if (/still up/.test(t)) expect(month > 0 && today < 0).toBe(true);
        if (/still down/.test(t)) expect(month < 0 && today > 0).toBe(true);
        if (/\bup\b/.test(t)) expect(month).toBeGreaterThan(0);
        if (/\bdown\b/.test(t)) expect(month).toBeLessThan(0);
      }
  });
});

import { whyWarning, WHY_WARNING, WHY_VERSION as V } from "../src/core/whyFresh";
describe("a warning under the answer: one shared test, and the short form a closed holdings row shows first", () => {
  const w = (verdict: string, also: string[]) => ({ v: V, mint: "M", at: "2026-12-08T04:00:00Z", windowMinutes: 1440, changePct: -6, verdict, also, checked: [], callIds: [] });
  it("the first warning line, cut to its short form; none when the answer is itself the warning or there is none", () => {
    expect(whyWarning(w("ZEC here is Zcash on Solana, so it follows Zcash's price: Zcash itself fell 6.0% over the day.", ["Liquidity was pulled: about 60% of its main pool removed in 24 hours", "Zcash is down 38% over the past 30 days."]))).toBe("Liquidity was pulled");
    expect(whyWarning(w("Tesla itself moved: …", ["Its tokenized versions are down 3.0% over the past 30 days.", "Holders are leaving: -10% holders in 24 hours"]))).toBe("Holders are leaving");
    expect(whyWarning(w("Liquidity was pulled: about 60% of its main pool removed in 24 hours", ["Holders are leaving: -10% holders in 24 hours"]))).toBeNull();
    expect(whyWarning(w("It moved with the market: …", ["Zcash is down 38% over the past 30 days."]))).toBeNull();
    expect(whyWarning(undefined)).toBeNull();
    // Today's words (Dec 12) and the older ones above, both: a why saved before the change keeps its warning.
    expect(whyWarning(w("ZEC here is Zcash on Solana …", ["Money was pulled out of its market: about 60% of the money in its main trading pool was removed in 24 hours"]))).toBe("Money was pulled out of its market");
    expect(whyWarning(w("Tesla itself moved: …", ["Holders are leaving: 10% fewer wallets hold it than 24 hours ago"]))).toBe("Holders are leaving");
    expect(whyWarning(w("Money was pulled out of its market: about 60% of the money in its main trading pool was removed in 24 hours", ["Holders are leaving: 10% fewer wallets hold it than 24 hours ago"]))).toBeNull();
    expect(WHY_WARNING.test("holders are leaving: x")).toBe(true);
  });
});

import { judgeAgainst, movedWithMarket, whyHoldsNow, WHY_VERSION as V7, ASSET_MIN_PCT as MIN } from "../src/core/whyFresh";
import { basisAt } from "./support/basis";
describe("one comparison rule, and a saved answer shown only while today's figure gives it again (second review, item 1)", () => {
  it("judgeAgainst holds why.ts's rule: same way, at least 3% and half as far; or apart by at least 3% and half the move", () => {
    expect(MIN).toBe(3);
    expect(judgeAgainst(-8.6, -8.4)).toBe("same");
    expect(judgeAgainst(8, 3.5)).toBe("apart"); // 3.5 is under half of 8
    expect(judgeAgainst(4.1, 3.5)).toBe("same"); // ...but most of 4.1
    expect(judgeAgainst(-12, 20)).toBe("apart");
    expect(judgeAgainst(-10, 20)).toBe("apart");
    expect(judgeAgainst(2, 1)).toBeNull();
  });
  it("\"same\" only up to twice the token's move; the same way and further is \"beyond\" (from 3%), never \"apart\"", () => {
    // Fourth review: the same way and more than twice as far is "beyond" from 3%, and no answer under it: never "apart".
    expect(judgeAgainst(-3.1, -40)).toBe("beyond");
    expect(judgeAgainst(-5, -40)).toBe("beyond");
    expect(judgeAgainst(-1, -2.5)).toBeNull();
    expect(judgeAgainst(-9, -8.4)).toBe("same");
    expect(judgeAgainst(-4.1, -8.4)).toBe("beyond"); // 8.4 is more than twice 4.1
    for (const own of [-30, -9, -3.1, -1, 1, 3.1, 9, 30]) for (const other of [-60, -40, -9, -3, -2.9, 2.9, 3, 9, 40, 60])
      if (Math.sign(own) === Math.sign(other) && Math.abs(other) > 2 * Math.abs(own)) expect(judgeAgainst(own, other), `${own} ${other}`).toBe(Math.abs(other) >= 3 ? "beyond" : null);
  });
  it("fifth review: complete. Every pair with the other price at 3% or more gets exactly one answer, and its sentence is true", () => {
    // What each answer's sentence claims, as a property of the pair (own = the token, o = the bigger price):
    const claims: Record<string, (own: number, o: number) => boolean> = {
      same: (own, o) => Math.sign(own) === Math.sign(o) && Math.abs(o) >= Math.abs(own) / 2 && Math.abs(o) <= 2 * Math.abs(own), // "it follows its price"
      beyond: (own, o) => Math.sign(own) === Math.sign(o) && own !== 0 && Math.abs(o) > Math.abs(own), // "further than this token"
      apart: (own, o) => Math.abs(own) >= 3 && (Math.sign(own) !== Math.sign(o) || Math.abs(o) < Math.abs(own)), // "went the other way" / "moved only"
      unmoved: (own, o) => own === 0 || Math.sign(own) !== Math.sign(o), // "fell/rose ... while this token did not"
    };
    let pairs = 0;
    for (let own = -60; own <= 60; own += 0.1) {
      for (let o = -80; o <= 80; o += 0.1) {
        const [a, b] = [Math.round(own * 10) / 10, Math.round(o * 10) / 10];
        const k = judgeAgainst(a, b);
        if (Math.abs(b) >= 3) {
          pairs++;
          if (!k) throw new Error(`no answer for ${a} against ${b}`);
          if (!claims[k](a, b)) throw new Error(`"${k}" is false for ${a} against ${b}`);
        } else if (k && k !== "apart") throw new Error(`"${k}" for ${a} against a small ${b}`);
      }
    }
    expect(pairs).toBeGreaterThan(1_000_000);
    expect(judgeAgainst(-4.5, -8.4)).toBe("same");
    expect(judgeAgainst(8, 3.5)).toBe("apart");
    expect(judgeAgainst(-12, 20)).toBe("apart");
    expect(V7).toBe(12);
  });
  it("third review: \"it moved with the market\" is shown only while today's figure still moves with SOL's move at the look", () => {
    expect(movedWithMarket(-2.6, -5)).toBe(true);
    expect(movedWithMarket(-2.6, -2.9)).toBe(false); // SOL under 3%
    const mkt = { v: V, mint: "M", at: new Date(Date.parse("2026-12-08T12:00:00Z") - 3600_000).toISOString(), windowMinutes: 1440, changePct: -2.6, verdict: "It moved with the market: SOL itself moved −5.0% over the day, and nothing token-specific stands out.", also: [], checked: [], callIds: [], basis: basisAt(-2.6, { sol: -5 }) };
    expect(mkt.basis.answer).toBe("market");
    const at = Date.parse("2026-12-08T12:00:00Z");
    expect(whyHoldsNow(mkt, -2.6, at)).toBe(true);
    expect(whyHoldsNow(mkt, -4.0, at)).toBe(true);
    for (const now of [-0.9, 0.4, -11]) expect(whyHoldsNow(mkt, now, at), String(now)).toBe(false);
  });
  const look = (changePct: number, coin?: number) => ({ v: V, mint: "M", at: new Date(Date.parse("2026-12-08T12:00:00Z") - 3600_000).toISOString(), windowMinutes: 1440, changePct, verdict: "x", also: [], checked: [], callIds: [], ...(coin !== undefined ? { basis: basisAt(changePct, { other: { kind: "coin", pct: coin } }) } : {}) });
  const NOWMS = Date.parse("2026-12-08T12:00:00Z");
  it("the reviewer's input: +8.0 against Zcash +3.5, now +4.1: no peek, not quoted; the two that must still show do", () => {
    expect(look(8, 3.5).basis!.answer).toBe("apart");
    expect(whyHoldsNow(look(8, 3.5), 4.1, NOWMS)).toBe(false);
    expect(whyHoldsNow(look(-8.6, -8.4), -8.1, NOWMS)).toBe(true);
    expect(whyHoldsNow(look(-12, 20), -10, NOWMS)).toBe(true);
    expect(whyHoldsNow(look(-12, 20), null, NOWMS)).toBe(false);
    expect(whyHoldsNow(look(-8.6), -8.1, NOWMS)).toBe(true); // no comparison: whyFits alone, as before
  });
});
