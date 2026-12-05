// Rules in words on a plan (the live bug: a new plan holds only USDC, so "buy $1 of JUP every Monday" had no token to
// match and came back "A buy rule names one token."). The words reader now gets every token the plan lists, marked
// buyable, with its symbol and name, besides what the account holds; a buy of a token the plan doesn't list gets the
// plain refusal naming the listed ones. Claude is a fake here that does what the prompt asks: it matches the words to a
// token by symbol and answers a buy even for a token it can't buy (token "" when not in the list).
import { describe, expect, it } from "vitest";
import { PLAN_ACCEPT_PHRASE, PLAN_ACCEPT_VERSION, type FollowRule } from "../src/core/follow/contract";
import { Desk, IDLE_PASS_MS, type DeskStore } from "../src/core/follow/desk";
import { planKeyRing } from "../src/core/follow/planKey";
import { FakeDeskWorld, fakeRuleReader, setUpOneByOne, testWrapSecret, type WordsToken } from "./e2e/support/follow";
import { newKey, signWire } from "./e2e/support/keys";

const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

class MapStore implements DeskStore {
  m = new Map<string, string>();
  get(k: string) {
    return this.m.get(k) ?? null;
  }
  put(k: string, v: string) {
    this.m.set(k, v);
  }
}

/** A Claude that follows the prompt: the token whose symbol or name the words use; buys weekly on Monday 14:00 UTC. */
function claudeLike(words: string, tokens: WordsToken[]) {
  const tok = tokens.find((t) => [t.symbol, t.name].some((n) => n && new RegExp(`\\b${n}\\b`, "i").test(words)));
  const base = { decision: "rule", number: 0, at: "", weekday: -1, hour: -1, scope: "token", token: tok?.ref ?? "", once: false, refusal: "" };
  if (/^buy/i.test(words)) return { ...base, trigger: "weekly", weekday: 1, hour: 14, action: "buy", action_number: 1 };
  return { ...base, trigger: "gain_from_cost", number: 30, action: "sell", action_number: 50 };
}

async function newPlan() {
  const w = await FakeDeskWorld.create();
  w.names[JUP] = { symbol: "JUP", name: "Jupiter" };
  w.names[BONK] = { symbol: "Bonk", name: "Bonk" };
  w.prices_[JUP] = 0.5;
  w.prices_[BONK] = 0.00002;
  const reader = fakeRuleReader(claudeLike);
  w.ruleReader = reader.reader;
  const owner = await newKey();
  const store = new MapStore();
  const desk = new Desk(store, w, w.chain(), owner.address, { kind: "plan", keys: planKeyRing(store, testWrapSecret(), owner.address), planOpen: () => true });
  await desk.accept(PLAN_ACCEPT_VERSION, PLAN_ACCEPT_PHRASE);
  const out = await setUpOneByOne(desk, owner, (t) => signWire(t, owner), (t) => w.simulateNow(t), { depositUsd: 20, usdcDailyCapUsd: 10, perSwapMaxUsd: 5, buyMints: [JUP] });
  expect(out.last.status).toBe(200);
  await desk.tick();
  return { w, desk, store, asked: reader.asked };
}
const tokensAsked = (msg: string) => JSON.parse(msg.slice(msg.indexOf("<tokens>") + 8, msg.indexOf("</tokens>"))) as WordsToken[];

describe("a plan's rules in words", () => {
  it("a new plan holding only USDC: 'buy $1 of JUP every Monday at 14:00 UTC' previews to a weekly buy of JUP", async () => {
    const { desk, asked } = await newPlan();
    expect(desk.state().positions).toEqual([]);
    const p = await desk.previewRule({ text: "buy $1 of JUP every Monday at 14:00 UTC" });
    expect(p.body, JSON.stringify(p.body)).toMatchObject({ ok: true, rule: { scope: { kind: "token", mint: JUP, symbol: "JUP" }, trigger: { kind: "weekly", weekday: 1, hourUtc: 14 }, action: { kind: "buy", usd: 1 } } });
    // Claude was given the listed token, named, marked buyable and not held; never USDC.
    expect(tokensAsked(asked[0]).map((t) => [t.address, t.symbol, t.name, t.held, t.buyable])).toEqual([[JUP, "JUP", "Jupiter", false, true]]);
    expect((await desk.saveRule(p.body.previewId)).status).toBe(200);
  });

  it("'buy $1 of BONK every Monday…' is refused in plain words naming the listed tokens, never 'names one token'", async () => {
    const { desk } = await newPlan();
    const p = await desk.previewRule({ text: "buy $1 of BONK every Monday at 14:00 UTC" });
    expect(p.body).toEqual({ ok: false, why: "Your plan can only buy the tokens it lists: JUP. Add a token to the plan's list first." });
  });

  it("an unlisted token the account happens to hold can be sold in words, but not bought", async () => {
    const { w, desk, asked } = await newPlan();
    w.setBal(desk.state().account!.vault, BONK, 1_000_000_000n); // someone sent the vault some Bonk
    w.clock += IDLE_PASS_MS; // the next chain read of a plan with nothing to watch
    await desk.tick();
    const buy = await desk.previewRule({ text: "buy $1 of Bonk every Monday at 14:00 UTC" });
    expect(tokensAsked(asked.at(-1)!).map((t) => [t.address, t.symbol, t.held, t.buyable])).toEqual([
      [JUP, "JUP", false, true],
      [BONK, "Bonk", true, false],
    ]);
    expect(buy.body).toEqual({ ok: false, why: "Your plan can only buy the tokens it lists: JUP. Add a token to the plan's list first." });
    const sell = await desk.previewRule({ text: "sell half my Bonk when it's up 30%" });
    expect(sell.body, JSON.stringify(sell.body)).toMatchObject({ ok: true, rule: { scope: { kind: "token", mint: BONK }, action: { kind: "sell", sharePct: 50 } } });
  });

  it("a sell rule in words for a held token still works", async () => {
    const { w, desk } = await newPlan();
    // Buy some JUP first (a form rule), so the plan holds it.
    const p = await desk.previewRule({ rule: { scope: { kind: "token", mint: JUP, symbol: "JUP" }, trigger: { kind: "price_below", usd: 0.6 }, action: { kind: "buy", usd: 5 }, once: true } });
    await desk.saveRule(p.body.previewId);
    await desk.tick();
    await desk.tick();
    expect(desk.state().positions.find((x) => x.mint === JUP && x.status === "open")).toBeTruthy();
    const sell = await desk.previewRule({ text: "sell half my JUP when it's up 30%" });
    expect(sell.body, JSON.stringify(sell.body)).toMatchObject({ ok: true, rule: { scope: { kind: "token", mint: JUP }, trigger: { kind: "gain_from_cost", pct: 30 }, action: { kind: "sell", sharePct: 50 } } });
    void w;
  });

  it("a plan set up before names were kept: one CoinGecko lookup for its listed token, then kept", async () => {
    const { w, desk, store } = await newPlan();
    const data = JSON.parse(store.get("desk")!);
    delete data.tokenNames;
    store.put("desk", JSON.stringify(data));
    const before = w.calls.cg;
    expect((await desk.previewRule({ text: "buy $1 of JUP every Monday at 14:00 UTC" })).body.ok).toBe(true);
    expect(w.calls.cg - before).toBe(3); // one marketFacts lookup (3 credits in the fake)
    expect((await desk.previewRule({ text: "buy $2 of Jupiter every Monday at 14:00 UTC" })).body.ok).toBe(true);
    expect(w.calls.cg - before).toBe(3); // kept: no second lookup
    expect(JSON.parse(store.get("desk")!).tokenNames[JUP]).toEqual({ symbol: "JUP", name: "Jupiter" });
  });

  it("the form's buy of an unlisted token gets the same plain refusal", async () => {
    const { desk } = await newPlan();
    const p = await desk.previewRule({ rule: { scope: { kind: "token", mint: BONK, symbol: "Bonk" }, trigger: { kind: "price_below", usd: 0.01 }, action: { kind: "buy", usd: 1 }, once: false } });
    expect(p.body).toEqual({ ok: false, why: "Your plan can only buy the tokens it lists: JUP. Add a token to the plan's list first." });
    void ({} as FollowRule);
  });
});
