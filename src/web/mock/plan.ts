// "Set your plan" sample data for ?mock=1 (plan=<sample>, see followScenario.ts): a plan account of its own, apart from
// the Breakout one, with made-up addresses, signatures and tokens (ORBIT, LUMEN, FERN and PEBL are invented). Signing is
// simulated and nothing is sent. The rules and their checks are in followRules.ts. A token change takes two transactions
// here (remove the old list, then the new list), as on chain when both don't fit one; `tokfail=2` makes the second
// fail to build (once) after the first landed, and `tokfail=pending` leaves the first unconfirmed. `planfail=onchain` or
// `planfail=pending` makes an owner action land and fail, or stay unconfirmed; `planfail=inuse` makes setup step 1 fail
// because an address it creates is already in use.
import { FOLLOW_DEFAULTS, PLAN_ACCEPT_PHRASE, PLAN_ACCEPT_VERSION, PLAN_GAS_LAMPORTS, PLAN_MAX_BUY_MINTS, PLAN_MAX_DEPOSIT_USD, SETUP_STEPS, type FollowAccount, type FollowPosition, type FollowSetupProgress, type JournalEntry, type PlanState } from "../../core/follow/contract";
import { USDC_MINT } from "../../core/jupiter";
import type { FollowFail, FollowSent, FollowStep, PlanActions, TokenCheck } from "../live/types";
import { fakeB58, MOCK_OWNER, revokedAtOn } from "./follow";
import { lastWeekday, previewMock, sampleRules, takePreview } from "./followRules";
import { planScenario, type PlanScenario } from "./followScenario";

const H = 3600_000;
const D = 24 * H;
const iso = (t: number) => new Date(t).toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sig = (seed: string) => fakeB58(`plan-sig:${seed}`, 88);
const mint = (sym: string) => fakeB58(`mint:${sym}`);

/** The sample tokens, by symbol, and one that fails the token checks: what the tests paste into the setup. */
export const PLAN_TOKENS = { ORBIT: mint("ORBIT"), LUMEN: mint("LUMEN"), FERN: mint("FERN"), PEBL: mint("PEBL"), FAILS: mint("RUGGD"), NAMELESS: mint("NONAME"), SCALED: mint("YLDX") };
const KNOWN: Record<string, { symbol: string; name: string }> = {
  [PLAN_TOKENS.ORBIT]: { symbol: "ORBIT", name: "Orbit Protocol" },
  [PLAN_TOKENS.LUMEN]: { symbol: "LUMEN", name: "Lumen Network" },
  [PLAN_TOKENS.FERN]: { symbol: "FERN", name: "Fern Finance" },
  [PLAN_TOKENS.PEBL]: { symbol: "PEBL", name: "Pebble" },
  [PLAN_TOKENS.FAILS]: { symbol: "RUGGD", name: "Rugged Coin" },
  [PLAN_TOKENS.SCALED]: { symbol: "YLDX", name: "Yield Share (tokenized)" },
};
/** Plans refuse Token-2022 tokens whose shown amount drifts from what is held: the server's words (src/core/follow/rules.ts
 * PLAN_REFUSED_EXTENSIONS, as the token check joins them). */
const SCALED_WHY = "not for plans: Token-2022 scaled display amount (the amount shown is scaled by the issuer, so sizes and values would be wrong)";
const FAILS_WHY = "Fails the token checks: its biggest pool holds under $20,000, and one wallet holds 61% of the supply.";

function account(now: number, buyMints: string[], caps = { usdcDailyCapUsd: 10, perSwapMaxUsd: 5 }): FollowAccount {
  return {
    feature: "plan",
    owner: MOCK_OWNER,
    settings: fakeB58("plan-settings"),
    vault: fakeB58("plan-vault"),
    chiefKey: fakeB58("plan-trader"),
    buyMints,
    buyPolicy: fakeB58("plan-buy-policy"),
    sellPolicy: fakeB58("plan-sell-policy"),
    guardProgram: fakeB58("guard-program"),
    stopFlag: fakeB58("plan-stop-flag"),
    lookupTable: fakeB58("plan-lut"),
    ...caps,
    createdAt: iso(now - 12 * D),
    createdSignatures: ["1", "2", "3", "4"].map((n) => sig(`setup-${n}`)),
  };
}

const position = (sym: string, heldRaw: string, costUsd: number, openedAt: number, signatures: string[]): FollowPosition => ({
  tradeSeq: 0,
  mint: mint(sym),
  symbol: sym,
  decimals: 6,
  heldRaw,
  costUsd,
  openedAt: iso(openedAt),
  traderEntryUsd: null,
  plan: null,
  status: "open",
  realizedUsd: null,
  signatures,
});

function journal(now: number): JournalEntry[] {
  const monday = lastWeekday(now, 1, 14);
  const j = (ruleId: string, action: JournalEntry["action"], side: JournalEntry["side"], state: JournalEntry["state"], at: number, sym: string, usd: number | null, why: string | null, signature: string | null): JournalEntry => ({
    ticketId: `rule:${ruleId}:${Math.round(at / 1000)}`,
    tradeSeq: 0,
    action,
    side,
    state,
    at: iso(at),
    mint: mint(sym),
    symbol: sym,
    usd,
    signature,
    why,
    source: "rule",
    ruleId,
  });
  return [
    j("rule-3", "BUY", "buy", "landed", monday + 20_000, "ORBIT", 3, null, sig("orbit-2")),
    j("rule-1", "SELL_ALL", "sell", "landed", now - 3.2 * D, "PEBL", 3.9, "PEBL was down 22% from what the account paid for it.", sig("pebl-sell")),
    j("rule-2", "BUY", "buy", "landed", now - 7.5 * D, "FERN", 5, "FERN traded under $1.10 for two checks in a row. The rule switched itself off, as asked.", sig("fern-buy")),
    j("rule-3", "BUY", "buy", "landed", monday - 7 * D + 20_000, "ORBIT", 3, null, sig("orbit-1")),
    j("rule-4", "BUY", "buy", "skipped", now - 5.5 * D, "LUMEN", null, "LUMEN's quote was 14% from CoinGecko's price, more than the 10% allowed, so nothing was bought.", null),
    j("rule-4", "BUY", "buy", "landed", now - 6 * D, "LUMEN", 5, null, sig("lumen-buy")),
    j("rule-0", "BUY", "buy", "landed", now - 10 * D, "PEBL", 5, null, sig("pebl-buy")),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

function vaultValue(now: number): PlanState["vaultValue"] {
  const pts = [80, 79.6, 79.9, 80.4, 79.2, 78.5, 78.8, 78.1, 78.6, 78.41];
  return pts.map((usd, i) => ({ at: iso(now - 12 * D + (i * 12 * D) / (pts.length - 1)), usd }));
}

/** The sample plan for one scenario. */
export function samplePlanState(s: PlanScenario, now = Date.now()): PlanState {
  const base: PlanState = {
    open: !s.startsWith("closed"),
    accepted: s === "gate" || s === "closed" ? null : { at: iso(now - 12 * D), version: PLAN_ACCEPT_VERSION },
    status: "not_set_up",
    problem: null,
    account: null,
    settings: { ...FOLLOW_DEFAULTS, perTradeUsd: 5, perDayUsd: 10, maxOpenUsd: 50 },
    setup: null,
    rules: [],
    positions: [],
    journal: [],
    vaultValue: [],
    vaultBalances: [],
    trader: null,
  };
  if (s === "gate" || s === "setup" || s === "closed") return base;
  const running: PlanState = {
    ...base,
    status: "running",
    account: account(now, [PLAN_TOKENS.ORBIT, PLAN_TOKENS.LUMEN, PLAN_TOKENS.FERN]),
    rules: sampleRules(now, mint),
    positions: [
      position("ORBIT", "5720000000", 6, lastWeekday(now, 1, 14) - 7 * D, [sig("orbit-1"), sig("orbit-2")]),
      position("LUMEN", "11904000", 5, now - 6 * D, [sig("lumen-buy")]),
      position("FERN", "4710000", 5, now - 7.5 * D, [sig("fern-buy")]),
    ],
    journal: journal(now),
    vaultValue: vaultValue(now),
    vaultBalances: [
      { mint: USDC_MINT, symbol: "USDC", decimals: 6, amountRaw: "61400000", usd: 61.4 },
      { mint: mint("ORBIT"), symbol: "ORBIT", decimals: 6, amountRaw: "5720000000", usd: 6.02 },
      { mint: mint("LUMEN"), symbol: "LUMEN", decimals: 6, amountRaw: "11904000", usd: 5.61 },
      { mint: mint("FERN"), symbol: "FERN", decimals: 6, amountRaw: "4710000", usd: 5.38 },
    ],
    trader: { address: fakeB58("plan-trader"), solLamports: "14200000" },
  };
  if (s === "paused") return { ...running, status: "paused", settings: { ...running.settings, paused: true } };
  if (s === "stopped") return { ...running, status: "stopped" };
  if (s === "reaccept") return { ...running, accepted: { at: iso(now - 12 * D), version: PLAN_ACCEPT_VERSION - 1 } };
  if (s === "flag-missing") return { ...running, status: "problem", problem: "the stop flag is missing" };
  if (s === "problem") {
    const note: JournalEntry = { ticketId: "note:gas", tradeSeq: 0, action: "BUY", side: null, state: "note", at: iso(now - 25 * 60_000), mint: mint("ORBIT"), symbol: "ORBIT", usd: null, signature: null, why: "The plan's trading key has 0.0011 SOL left, too little for the next swap's fees. Top it up from your wallet." };
    return {
      ...running,
      status: "problem",
      problem: "The plan's trading key is out of SOL for fees, so no rule can trade until you top it up. Nothing is lost; your rules wait.",
      trader: { address: fakeB58("plan-trader"), solLamports: "1100000" },
      journal: [note, ...running.journal],
    };
  }
  return running; // running, closed-running, rule-preview, rule-refused
}

// ---------------------------------------------------------------------------------------------- the actions

let current: { scenario: PlanScenario; state: PlanState } | null = null;
let tokFailedOnce = false;
let setup: FollowSetupProgress | null = null;

function read(): PlanState {
  const s = planScenario() ?? "gate";
  if (!current || current.scenario !== s) current = { scenario: s, state: samplePlanState(s) };
  return current.state;
}
const patch = (f: (s: PlanState) => PlanState) => {
  const s = read();
  if (current) current.state = f(s);
};
const buildFail = (msg: string) => Object.assign(new Error(msg), { stage: "build" }) as FollowFail;

function check(m: string): TokenCheck {
  const k = KNOWN[m];
  if (m === PLAN_TOKENS.FAILS) return { mint: m, ok: false, symbol: k!.symbol, name: k!.name, why: FAILS_WHY };
  if (m === PLAN_TOKENS.SCALED) return { mint: m, ok: false, symbol: k!.symbol, name: k!.name, why: SCALED_WHY };
  return { mint: m, ok: true, symbol: k?.symbol ?? null, name: k?.name ?? null, why: null };
}

async function signOne(onStep: (s: FollowStep) => void, seed: string): Promise<FollowSent> {
  onStep({ kind: "build" });
  await sleep(200);
  onStep({ kind: "wallet", n: 1, of: 1 });
  await sleep(250);
  onStep({ kind: "send" });
  await sleep(300);
  const mode = new URLSearchParams(location.search).get("planfail");
  return { signatures: [sig(`${seed}-${Date.now()}`)], ...(mode === "onchain" ? { failed: true } : mode === "pending" ? { pending: true } : {}) };
}

export function mockPlanActions(): PlanActions {
  return {
    async state() {
      await sleep(120);
      return read();
    },
    async accept(version, typed) {
      await sleep(200);
      if (typed !== PLAN_ACCEPT_PHRASE) throw new Error("The sentence wasn't typed exactly.");
      if (version !== PLAN_ACCEPT_VERSION) throw new Error("The wording changed; reload the page.");
      patch((s) => ({ ...s, accepted: { at: iso(Date.now()), version } }));
    },
    async saveSettings(settings) {
      await sleep(250);
      const kept = { ...settings, perTradeUsd: Math.min(settings.perTradeUsd, read().account?.perSwapMaxUsd ?? Infinity) };
      patch((s) => ({ ...s, settings: kept, status: s.status === "running" || s.status === "paused" ? (kept.paused ? "paused" : "running") : s.status }));
      return kept;
    },
    async startSetup(o) {
      await sleep(300);
      const s = read();
      if (o) {
        if (!s.open) throw buildFail("New plans are closed during the beta. Nothing was signed.");
        if (o.depositUsd > PLAN_MAX_DEPOSIT_USD) throw buildFail(`During the beta a plan takes at most $${PLAN_MAX_DEPOSIT_USD}. Nothing was signed.`);
        const mints = o.buyMints ?? [];
        if (mints.length < 1 || mints.length > PLAN_MAX_BUY_MINTS) throw buildFail(`List 1 to ${PLAN_MAX_BUY_MINTS} tokens the plan may buy.`);
        const bad = mints.map(check).find((c) => !c.ok);
        if (bad) throw buildFail(`${bad.symbol ?? bad.mint}: ${bad.why} Nothing was signed.`);
        setup = { setupId: `plan-setup-${Date.now().toString(36)}`, steps: SETUP_STEPS, done: [], account: { ...account(Date.now(), mints, { usdcDailyCapUsd: o.usdcDailyCapUsd, perSwapMaxUsd: o.perSwapMaxUsd }), createdAt: iso(Date.now()), createdSignatures: [] }, amounts: { depositUsd: o.depositUsd, usdcDailyCapUsd: o.usdcDailyCapUsd, perSwapMaxUsd: o.perSwapMaxUsd }, next: null };
      }
      if (!setup) throw buildFail("No setup is under way.");
      const n = Array.from({ length: SETUP_STEPS }, (_, i) => i + 1).find((i) => !setup!.done.includes(i)) ?? null;
      setup = { ...setup, next: n ? { index: n, transaction: btoa(`sample plan step ${n}`) } : null };
      return setup;
    },
    async setupStep(progress, onStep) {
      const n = progress.next!.index;
      onStep({ kind: "wallet", n, of: progress.steps });
      await sleep(250);
      if (n === 1 && new URLSearchParams(location.search).get("planfail") === "inuse") throw Object.assign(new Error("Transaction simulation failed: Allocate: account Address { address: 7aXyK3dPq9, base: None } already in use (sample data)"), { stage: "wallet", setupStep: 1 }) as FollowFail;
      onStep({ kind: "send" });
      await sleep(300);
      const signature = sig(`plan-step-${n}-${Date.now()}`);
      const done = [...progress.done, n];
      const following = Array.from({ length: SETUP_STEPS }, (_, i) => i + 1).find((i) => !done.includes(i)) ?? null;
      setup = { ...progress, done, next: following ? { index: following, transaction: btoa(`sample plan step ${following}`) } : null };
      if (!following) {
        const a = { ...progress.account!, createdSignatures: [signature] };
        const deposit = progress.amounts.depositUsd;
        patch((s) => ({
          ...s,
          status: "running",
          account: a,
          vaultValue: [{ at: iso(Date.now()), usd: deposit }],
          vaultBalances: [{ mint: USDC_MINT, symbol: "USDC", decimals: 6, amountRaw: String(Math.round(deposit * 1e6)), usd: deposit }],
          trader: { address: a.chiefKey, solLamports: PLAN_GAS_LAMPORTS.toString() },
        }));
      }
      return { ...setup, signature };
    },
    async owner(o, onStep) {
      const sent = await signOne(onStep, o.kind);
      if (sent.failed || sent.pending) return sent; // nothing changed (yet)
      patch((s) => {
        if (o.kind === "stop") return { ...s, status: "stopped" };
        if (o.kind === "flag") return { ...s, status: s.settings.paused ? "paused" : "running", problem: null };
        if (o.kind === "resume") return { ...s, status: s.settings.paused ? "paused" : "running" };
        // As the server shows it: both permissions gone is a problem the chain reports (and, once the desk exposes it, revokedAt).
        if (o.kind === "revoke") return { ...s, status: "problem", problem: "buy permission: not in place sell permission: not in place", ...(revokedAtOn() ? { revokedAt: new Date().toISOString() } : {}) };
        if (o.kind === "gas" && s.trader && o.amountRaw) return { ...s, trader: { ...s.trader, solLamports: (BigInt(s.trader.solLamports) + BigInt(o.amountRaw)).toString() }, status: s.status === "problem" ? "running" : s.status, problem: s.status === "problem" ? null : s.problem };
        if (o.kind === "withdraw" && o.mint && o.amountRaw) {
          const less = (raw: string) => (BigInt(raw) > BigInt(o.amountRaw!) ? BigInt(raw) - BigInt(o.amountRaw!) : 0n).toString();
          return { ...s, vaultBalances: s.vaultBalances.map((b) => (b.mint === o.mint ? { ...b, amountRaw: less(b.amountRaw), usd: b.usd === null ? null : (b.usd * Number(less(b.amountRaw))) / Number(b.amountRaw) } : b)) };
        }
        return s;
      });
      return sent;
    },
    async previewRule(input) {
      await sleep(450);
      return previewMock(input, read());
    },
    async saveRule(previewId) {
      await sleep(300);
      const r = takePreview(previewId);
      patch((s) => ({ ...s, rules: [r, ...s.rules] }));
      return r;
    },
    async ruleAction(id, kind) {
      await sleep(250);
      patch((s) => ({ ...s, rules: kind === "delete" ? s.rules.filter((r) => r.id !== id) : s.rules.map((r) => (r.id === id ? { ...r, active: kind === "resume" } : r)) }));
    },
    async changeTokens(buyMints, onStep) {
      const mode = new URLSearchParams(location.search).get("tokfail");
      const parts: FollowSent[] = [];
      // As the server does: with the old list already removed, only the new list is left to sign (one transaction).
      if ((read().account?.buyMints ?? []).length === 0) {
        onStep({ part: 1, of: 1, step: { kind: "build" } });
        await sleep(200);
        onStep({ part: 1, of: 1, step: { kind: "wallet", n: 1, of: 1 } });
        await sleep(250);
        onStep({ part: 1, of: 1, step: { kind: "send" } });
        await sleep(300);
        patch((s) => (s.account ? { ...s, account: { ...s.account, buyMints } } : s));
        return { parts: [{ signatures: [sig(`tokens-only-${Date.now()}`)] }], of: 1 };
      }
      for (let part = 1; part <= 2; part++) {
        onStep({ part, of: 2, step: { kind: "build" } });
        await sleep(200);
        if (part === 2 && mode === "2" && !tokFailedOnce) {
          tokFailedOnce = true;
          return { parts, of: 2 }; // the removal landed; the new list wasn't built
        }
        onStep({ part, of: 2, step: { kind: "wallet", n: 1, of: 1 } });
        await sleep(250);
        onStep({ part, of: 2, step: { kind: "send" } });
        await sleep(300);
        const sent: FollowSent = { signatures: [sig(`tokens-${part}-${Date.now()}`)], ...(part === 1 && mode === "pending" ? { pending: true } : {}) };
        parts.push(sent);
        if (sent.pending) break;
        // Part 1 removes the old list (the plan can't buy until part 2 lands); part 2 grants the new one.
        patch((s) => (s.account ? { ...s, account: { ...s.account, buyMints: part === 1 ? [] : buyMints } } : s));
      }
      return { parts, of: 2 };
    },
    async gasBack() {
      await sleep(400);
      // gasfail=refused: the desk refused before sending (as api.ts reads it: not sent); gasfail=lost: no answer.
      const mode = new URLSearchParams(location.search).get("gasfail");
      if (mode === "refused") throw Object.assign(new Error("refused to sign: the transfer didn't check out (sample data)"), { stage: "send", notSent: true }) as FollowFail;
      if (mode === "lost") return { signatures: [], unknown: true };
      const s = read();
      const held = BigInt(s.trader?.solLamports ?? "0");
      const back = held > 5_000n ? held - 5_000n : 0n;
      if (back === 0n) throw new Error("The trading key has no SOL to return.");
      patch((x) => (x.trader ? { ...x, trader: { ...x.trader, solLamports: "0" } } : x));
      return { signatures: [sig(`gas-back-${Date.now()}`)], lamports: back.toString() };
    },
    async checkTokens(mints) {
      await sleep(350);
      return mints.map(check);
    },
  };
}
