// The Danger Zone's sample data for ?mock=1: every state the page can be in (see followScenario.ts), with made-up
// addresses, signatures and tokens (GLINT, ZAPR, KELPY, PIXL, MOSSY and TUNDR are invented). Breakout only: plans have
// their own mock (plan.ts), and rules live only on plans. dzfail=inuse makes setup step 1 fail because an address it
// creates is already in use. Signing is simulated and
// nothing is sent. `dzfail=cancel|notsent|unknown` makes the next sign-and-send fail that way, for the outcome wording.
import { ACCEPT_PHRASE, ACCEPT_VERSION, FOLLOW_DEFAULTS, SETUP_STEPS, type BreakoutBuilder, type BreakoutPublic, type FollowAccount, type FollowSetupProgress, type FollowPosition, type FollowResultRow, type FollowState, type JournalEntry } from "../../core/follow/contract";
import { USDC_MINT } from "../../core/jupiter";
import type { FollowActions, FollowFail, FollowSent, FollowStep } from "../live/types";
import { followScenario, type FollowScenario } from "./followScenario";
import { mockChangeLimits } from "./limits";
import { moneyOf, withTransfer } from "./money";

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** A made-up base58 string (an address at 44, a signature at 88), the same for the same seed. */
export function fakeB58(seed: string, len = 44): string {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619) >>> 0; // the whole seed first
  let out = "";
  while (out.length < len) {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    h >>>= 0;
    out += B58[h % 58];
  }
  return out;
}
const sig = (seed: string) => fakeB58(`sig:${seed}`, 88);
const mint = (sym: string) => fakeB58(`mint:${sym}`);

const H = 3600_000;
const D = 24 * H;
const iso = (t: number) => new Date(t).toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const MOCK_OWNER = fakeB58("owner");

function account(now: number, deposit = 50): FollowAccount {
  return {
    owner: MOCK_OWNER,
    settings: fakeB58("settings"),
    vault: fakeB58("vault"),
    chiefKey: fakeB58("chief-key"),
    buyPolicy: fakeB58("buy-policy"),
    sellPolicy: fakeB58("sell-policy"),
    guardProgram: fakeB58("guard-program"),
    stopFlag: fakeB58("stop-flag"),
    lookupTable: fakeB58("lookup-table"),
    usdcDailyCapUsd: 15,
    perSwapMaxUsd: 5,
    createdAt: iso(now - 7 * D),
    createdSignatures: ["create", "permissions", "guard", "flag", `deposit-${deposit}`].map(sig),
  };
}

/** A copy: what went in, the USDC that came back from its sales so far (proceeds, not profit), and whether it is closed. */
type Copy = { cost: number; back: number | null; closed: boolean; sells: string[] };
type Trade = { seq: number; sym: string; opened: number; closed: number | null; bIn: number; bPnl: number | null; mine: Copy | { missed: string } };

/** Breakout's trades over the last week (its P&L in dollars) and the copies (MOSSY half sold so far). */
function trades(now: number): Trade[] {
  return [
    { seq: 412, sym: "GLINT", opened: now - 6.6 * D, closed: now - 5.9 * D, bIn: 250, bPnl: 41, mine: { cost: 5, back: 5.71, closed: true, sells: ["sell-412"] } },
    { seq: 415, sym: "ZAPR", opened: now - 5.2 * D, closed: now - 4.6 * D, bIn: 300, bPnl: -63, mine: { cost: 5, back: 3.82, closed: true, sells: ["sell-415"] } },
    { seq: 418, sym: "KELPY", opened: now - 3.9 * D, closed: now - 3.1 * D, bIn: 200, bPnl: 12, mine: { missed: "Skipped: the $15 daily limit was already used by the two buys before it." } },
    { seq: 421, sym: "PIXL", opened: now - 2.8 * D, closed: now - 1.7 * D, bIn: 250, bPnl: -30, mine: { cost: 5, back: 4.26, closed: true, sells: ["sell-421"] } },
    { seq: 424, sym: "MOSSY", opened: now - 20 * H, closed: null, bIn: 250, bPnl: null, mine: { cost: 5, back: 2.4, closed: false, sells: ["sell-part-424"] } },
    { seq: 426, sym: "TUNDR", opened: now - 3 * H, closed: null, bIn: 210, bPnl: null, mine: { cost: 4.2, back: null, closed: false, sells: [] } },
  ];
}

function results(now: number): FollowResultRow[] {
  return trades(now).map((t) => ({
    tradeSeq: t.seq,
    mint: mint(t.sym),
    symbol: t.sym,
    openedAt: iso(t.opened),
    closedAt: t.closed === null ? null : iso(t.closed),
    breakout: { inUsd: t.bIn, pnlUsd: t.bPnl, pnlPct: t.bPnl === null ? null : (t.bPnl / t.bIn) * 100 },
    mine:
      "missed" in t.mine
        ? { costUsd: 0, realizedUsd: null, pnlPct: null, missed: true, why: t.mine.missed, signatures: [] }
        : {
            costUsd: t.mine.cost,
            realizedUsd: t.mine.back,
            pnlPct: t.mine.closed && t.mine.back !== null ? ((t.mine.back - t.mine.cost) / t.mine.cost) * 100 : null,
            missed: false,
            why: null,
            signatures: [sig(`buy-${t.seq}`), ...t.mine.sells.map(sig)],
          },
  }));
}

function positions(now: number): FollowPosition[] {
  return [
    {
      tradeSeq: 426,
      mint: mint("TUNDR"),
      symbol: "TUNDR",
      decimals: 6,
      heldRaw: "1873420113",
      costUsd: 4.2,
      openedAt: iso(now - 3 * H),
      traderEntryUsd: 0.002231,
      plan: { stopUsd: 0.00191, targetUsd: 0.00305, exitBy: iso(now + 45 * H), trailBps: null },
      status: "open",
      realizedUsd: null,
      signatures: [sig("buy-426")],
    },
    {
      tradeSeq: 424,
      mint: mint("MOSSY"),
      symbol: "MOSSY",
      decimals: 6,
      heldRaw: "600886002",
      costUsd: 5,
      openedAt: iso(now - 20 * H),
      traderEntryUsd: 0.00412,
      plan: { stopUsd: 0.0036, targetUsd: 0.0055, exitBy: iso(now + 28 * H), trailBps: 800 },
      status: "open",
      realizedUsd: 2.4,
      signatures: [sig("buy-424"), sig("sell-part-424")],
    },
  ];
}

function journal(now: number): JournalEntry[] {
  const j = (seq: number, action: JournalEntry["action"], side: JournalEntry["side"], state: JournalEntry["state"], at: number, sym: string, usd: number | null, why: string | null = null, signature: string | null = null, ruleId?: string): JournalEntry => ({
    ...(ruleId ? { source: "rule" as const, ruleId } : { source: "breakout" as const }),
    ticketId: ruleId ? `rule:${ruleId}:${Math.round(at / 1000)}` : `site:${seq}:${action}:${Math.round(at / 1000)}`,
    tradeSeq: seq,
    action,
    side,
    state,
    at: iso(at),
    mint: mint(sym),
    symbol: sym,
    usd,
    signature,
    why,
  });
  return [
    j(426, "BUY", null, "note", now - 3 * H + 41_000, "TUNDR", null, "Today's $15 of buys is used up; Breakout's next buys today will be skipped."),
    j(426, "BUY", "buy", "landed", now - 3 * H + 40_000, "TUNDR", 4.2, "$5 asked; $4.20 was what was left of today's $15 limit.", sig("buy-426")),
    j(424, "SELL_PART", "sell", "landed", now - 6 * H + 30_000, "MOSSY", 2.4, "Breakout sold half; so did the copy.", sig("sell-part-424")),
    j(424, "BUY", "buy", "landed", now - 20 * H + 35_000, "MOSSY", 5, null, sig("buy-424")),
    j(421, "SELL_ALL", "sell", "landed", now - 1.7 * D + 50_000, "PIXL", 4.26, null, sig("sell-421")),
    j(421, "SELL_ALL", "sell", "failed", now - 1.7 * D + 20_000, "PIXL", null, "Solana refused the first try: the price moved further than the limit allows, so nothing changed hands. Tried again 30 s later.", sig("sell-421-try1")),
    j(421, "BUY", "buy", "landed", now - 2.8 * D + 30_000, "PIXL", 5, null, sig("buy-421")),
    j(418, "BUY", "buy", "skipped", now - 3.9 * D + 10_000, "KELPY", null, "Skipped: the $15 daily limit was already used by the two buys before it."),
    j(415, "SELL_ALL", "sell", "landed", now - 4.6 * D + 45_000, "ZAPR", 3.82, null, sig("sell-415")),
    j(415, "BUY", "buy", "landed", now - 5.2 * D + 30_000, "ZAPR", 5, null, sig("buy-415")),
    j(412, "SELL_ALL", "sell", "landed", now - 5.9 * D + 40_000, "GLINT", 5.71, null, sig("sell-412")),
    j(412, "BUY", "buy", "landed", now - 6.6 * D + 30_000, "GLINT", 5, null, sig("buy-412")),
  ];
}

/** The problem sample's latest entry: a sale whose answer was lost after sending. */
const j0 = (now: number): JournalEntry => ({
  ticketId: "site:426:SELL_PART:lost",
  tradeSeq: 426,
  action: "SELL_PART",
  side: "sell",
  state: "unknown",
  at: iso(now - 38 * 60_000),
  mint: mint("TUNDR"),
  symbol: "TUNDR",
  usd: null,
  signature: sig("sell-part-426-lost"),
  why: "Sent, then Solana's answer was lost.",
});

function vaultValue(now: number): FollowState["vaultValue"] {
  const pts = [50, 50, 50.3, 50.71, 50.62, 49.4, 49.53, 49.53, 49.1, 48.79, 48.84, 49.05, 48.96, 49.12];
  return pts.map((usd, i) => ({ at: iso(now - 7 * D + (i * 7 * D) / (pts.length - 1)), usd }));
}

/** The words the desk uses (src/core/follow/desk.ts REVOKED_WORDS, HELIUS_OUT_WORDS), copied so the page bundle stays small. */
export const MOCK_REVOKED_WORDS = "You revoked both permissions: nothing can trade from this account again. Withdraw what is left whenever you like.";
export const MOCK_HELIUS_OUT_WORDS = "The desks' daily Solana allowance is used up: no new buys, and the account is read only for sales, until 00:00 UTC. Sales, stop-losses and your controls (withdraw, stop, revoke) go on.";

/** The builder's own account as the sample shows it: 30 days of value, $100 put in. ?builder=none: no account named;
 * ?builder=paused: the account paused. */
export function sampleBuilder(now = Date.now(), kind: "live" | "paused" = "live"): BreakoutBuilder {
  const since = now - 30 * D;
  const series = Array.from({ length: 121 }, (_, i) => {
    const at = since + (i * 30 * D) / 120;
    const usd = 100 + i * 0.07 + Math.sin(i / 6) * 2.2 - (i > 70 && i < 88 ? (i - 70) * 0.35 : i >= 88 ? 6.3 - (i - 88) * 0.12 : 0);
    return { at: iso(at), usd: Math.round(usd * 100) / 100 };
  });
  const last = series[series.length - 1]!;
  return { vault: fakeB58("vault"), smartAccount: fakeB58("settings"), status: kind === "paused" ? "paused" : "watching", since: iso(since), putInUsd: 100, takenOutUsd: 0, nowUsd: last.usd, series, openCopies: 2 };
}

/** Breakout's public record (GET /api/public/breakout) as the sample shows it: its own trades, on paper. */
export function samplePublicRecord(now = Date.now(), builder: "live" | "paused" | "none" = "live"): BreakoutPublic {
  const list = [...trades(now)].reverse();
  const closed = list.filter((t) => t.closed !== null);
  const wins = closed.filter((t) => (t.bPnl ?? 0) > 0).length;
  return {
    updatedAt: iso(now - 4 * 60_000),
    readAt: iso(now - 60_000),
    trades: list.map((t) => ({ seq: t.seq, mint: mint(t.sym), symbol: t.sym, open: t.closed === null, openedAt: iso(t.opened), closedAt: t.closed === null ? null : iso(t.closed), inUsd: t.bIn, pnlUsd: t.bPnl, pnlPct: t.bPnl === null ? null : Math.round((t.bPnl / t.bIn) * 1000) / 10, exitReason: t.closed === null ? null : (t.bPnl ?? 0) > 0 ? "take_profit" : "stop", plan: { stopUsd: 0.0036, targetUsd: 0.0055, exitBy: null, trailBps: null } })),
    totals: { closed: closed.length, open: list.length - closed.length, wins, winRatePct: closed.length ? Math.round((wins / closed.length) * 1000) / 10 : null, pnlUsd: closed.reduce((n, t) => n + (t.bPnl ?? 0), 0), inUsd: closed.reduce((n, t) => n + t.bIn, 0) },
    ...(builder === "none" ? {} : { builder: sampleBuilder(now, builder) }),
  };
}

/** The sample state for one scenario; null for "denied" (the page shows Breakout's public record, following locked). */
export function sampleFollowState(s: FollowScenario, now = Date.now()): FollowState | null {
  if (s === "denied") return null;
  const base: FollowState = {
    allowed: true,
    accepted: s === "gate" ? null : { at: iso(now - 8 * D), version: ACCEPT_VERSION },
    status: "not_set_up",
    problem: null,
    account: null,
    settings: { ...FOLLOW_DEFAULTS },
    feed: { source: "site", lastEventAt: iso(now - 3 * H), lastCheckedAt: iso(now - 2 * 60_000) },
    positions: [],
    journal: [],
    results: [],
    vaultValue: [],
    vaultBalances: [],
    setup: null,
    rules: [],
  };
  if (s === "gate" || s === "setup") return base;
  const running: FollowState = {
    ...base,
    status: "watching",
    account: account(now),
    positions: positions(now),
    journal: journal(now),
    results: results(now),
    vaultValue: vaultValue(now),
    vaultBalances: [
      { mint: USDC_MINT, symbol: "USDC", decimals: 6, amountRaw: "40310000", usd: 40.31 },
      { mint: mint("TUNDR"), symbol: "TUNDR", decimals: 6, amountRaw: "1873420113", usd: 4.61 },
      { mint: mint("MOSSY"), symbol: "MOSSY", decimals: 6, amountRaw: "600886002", usd: 4.2 },
    ],
    money: moneyOf(50, 0, vaultValue(now)),
    transfers: [{ at: iso(now - 7 * D), kind: "deposit", usd: 50, mint: USDC_MINT, amountRaw: "50000000", signature: sig("create"), state: "landed" }],
  };
  // A new wording since the owner last accepted: setup and following wait, the money controls don't.
  if (s === "reaccept") return { ...running, accepted: { at: iso(now - 8 * D), version: ACCEPT_VERSION - 1 } };
  if (s === "paused") return { ...running, status: "paused", settings: { ...running.settings, paused: true } };
  if (s === "stopped") return { ...running, status: "stopped" };
  if (s === "flag-missing") return { ...running, status: "problem", problem: "the stop flag is missing" };
  if (s === "revoked") return { ...running, status: "problem", problem: MOCK_REVOKED_WORDS, revokedAt: iso(now - 2 * H), revoked: true, positions: [] };
  if (s === "helius-out") return { ...running, problem: MOCK_HELIUS_OUT_WORDS };
  if (s === "problem")
    return {
      ...running,
      status: "problem",
      problem: "Chief couldn't read the account from Solana for the last 40 minutes, so it makes no new buys until it can. Open copies are still watched for their exits.",
      feed: { ...running.feed, lastCheckedAt: iso(now - 41 * 60_000) },
      journal: [j0(now), ...running.journal],
    };
  return running;
}

// ---------------------------------------------------------------------------------------------- the actions

let lastDeposit = 0;
let mockSetup: FollowSetupProgress | null = null;
let current: { scenario: FollowScenario; state: FollowState | null } | null = null;

function read(): FollowState | null {
  const s = followScenario();
  if (!current || current.scenario !== s) current = { scenario: s, state: sampleFollowState(s) };
  return current.state;
}
const patch = (f: (s: FollowState) => FollowState) => {
  const s = read();
  if (s && current) current.state = f(s);
};

/** dzfail=cancel|notsent|unknown: the next sign-and-send fails that way (the wording is what is being shown). */
/** revokedat=1: the state carries the desk's revokedAt after a revoke; revokedat=null: it carries revokedAt null (the
 * desk didn't record the revoke) while the chain shows both permissions gone; without it, no revokedAt at all. */
/** What the server shows after a revoke landed: revoked (a read confirmed every permission gone), or with revokeleft=1 a
 * permission still in place (a problem, not revoked, Remove the key still offered). */
export const MOCK_REVOKE_LEFT_WORDS = "A permission is still in place on this account after your revoke: press Remove the key again to remove it. Nothing is bought meanwhile.";
export const afterRevoke = (): { status: "problem"; problem: string; revoked: boolean; revoking: boolean; revokedAt?: string | null } => {
  const left = new URLSearchParams(location.search).get("revokeleft");
  // revokeleft=2: the chain's words name both recorded permissions gone, yet another is live (the server: not revoked).
  if (left === "1" || left === "2") return { status: "problem", problem: left === "2" ? `${MOCK_REVOKE_LEFT_WORDS} buy permission: not in place sell permission: not in place another permission is in place on this account (number 3, ${fakeB58("extra")}): Remove the key removes every permission` : MOCK_REVOKE_LEFT_WORDS, revoked: false, revoking: true, revokedAt: null };
  return { status: "problem", problem: MOCK_REVOKED_WORDS, revoked: true, revoking: false, ...revokedAtField() };
};
export const revokedAtField = (): { revokedAt?: string | null } => {
  const v = new URLSearchParams(location.search).get("revokedat");
  return v === "1" ? { revokedAt: new Date().toISOString() } : v === "null" ? { revokedAt: null } : {};
};
const failMode = () => new URLSearchParams(location.search).get("dzfail");

async function simulate(transactions: number, onStep: (s: FollowStep) => void, seed: string): Promise<FollowSent> {
  const mode = failMode();
  for (let i = 1; i <= transactions; i++) {
    onStep({ kind: "wallet", n: i, of: transactions });
    await sleep(250);
    if (mode === "cancel" && i === transactions) throw Object.assign(new Error("User rejected the request."), { stage: "wallet" }) as FollowFail;
  }
  onStep({ kind: "send" });
  await sleep(350);
  const signatures = Array.from({ length: transactions }, (_, i) => sig(`${seed}-${Date.now()}-${i}`));
  if (mode === "notsent") throw Object.assign(new Error("Solana refused the transaction in simulation (sample data)."), { stage: "send", notSent: true }) as FollowFail;
  if (mode === "unknown") return { signatures, unknown: true };
  return { signatures };
}

export function mockFollowActions(): FollowActions {
  return {
    async state() {
      // slow=1: the answer takes a minute, to see the page while it loads.
      await sleep(new URLSearchParams(location.search).get("slow") === "1" ? 60_000 : 120);
      return read();
    },
    async accept(version, typed) {
      await sleep(200);
      // As the server does: the exact phrase, for the current wording.
      if (typed !== ACCEPT_PHRASE) throw new Error("The sentence wasn't typed exactly.");
      if (version !== ACCEPT_VERSION) throw new Error("The wording changed; reload the page.");
      patch((s) => ({ ...s, accepted: { at: iso(Date.now()), version } }));
    },
    async saveSettings(settings) {
      await sleep(250);
      // The server clamps: a buy never above the account's own per-swap cap.
      const cap = read()?.account?.perSwapMaxUsd ?? Infinity;
      const kept = { ...settings, perTradeUsd: Math.min(settings.perTradeUsd, cap) };
      patch((s) => ({ ...s, settings: kept, status: s.status === "watching" || s.status === "paused" ? (kept.paused ? "paused" : "watching") : s.status }));
      return kept;
    },
    async startSetup(o) {
      await sleep(300);
      if (o) {
        lastDeposit = o.depositUsd;
        const a = { ...account(Date.now(), o.depositUsd), usdcDailyCapUsd: o.usdcDailyCapUsd, perSwapMaxUsd: o.perSwapMaxUsd, createdAt: iso(Date.now()), createdSignatures: [] };
        mockSetup = { setupId: `setup-${Date.now().toString(36)}`, steps: SETUP_STEPS, done: [], account: a, amounts: o, next: null };
      }
      if (!mockSetup) throw Object.assign(new Error("No setup is under way."), { stage: "build" }) as FollowFail;
      const n = Array.from({ length: SETUP_STEPS }, (_, i) => i + 1).find((i) => !mockSetup!.done.includes(i)) ?? null;
      mockSetup = { ...mockSetup, next: n ? { index: n, transaction: btoa(`sample step ${n}`) } : null };
      return mockSetup;
    },
    async setupStep(progress, onStep) {
      const n = progress.next!.index;
      const mode = failMode();
      const at = Number(new URLSearchParams(location.search).get("dzstep") ?? "1");
      onStep({ kind: "wallet", n, of: progress.steps });
      await sleep(250);
      if (mode === "cancel" && n === at) throw Object.assign(new Error("User rejected the request."), { stage: "wallet", setupStep: n }) as FollowFail;
      if (mode === "inuse" && n === 1) throw Object.assign(new Error("Transaction simulation failed: Allocate: account Address { address: 7aXyK3dPq9, base: None } already in use (sample data)"), { stage: "wallet", setupStep: 1 }) as FollowFail;
      if (mode === "simfail" && n === at) {
        // As Phantom answers when its simulation fails: an Error whose message lost the wallet's object.
        throw Object.assign(new Error("[object Object]"), { stage: "wallet", setupStep: n, error: { code: -32603, message: "Transaction simulation failed: AccountNotInitialized (sample data)" } }) as FollowFail;
      }
      onStep({ kind: "send" });
      await sleep(350);
      const signature = sig(`setup-${n}-${Date.now()}`);
      if (mode === "notsent" && n === at) throw Object.assign(new Error(`Solana refused step ${n} before sending (sample data).`), { stage: "send", notSent: true, setupStep: n, progress }) as FollowFail;
      if (mode === "unknown" && n === at) return { ...progress, next: null, signature, unknown: true };
      const done = [...progress.done, n];
      const next = done.length < SETUP_STEPS ? { index: n + 1, transaction: btoa(`sample step ${n + 1}`) } : null;
      mockSetup = { ...progress, done, next };
      if (!next) {
        const now = Date.now();
        patch((s) => ({
          ...s,
          status: "watching",
          setup: null,
          account: { ...progress.account!, createdAt: iso(now), createdSignatures: [signature] },
          vaultValue: [{ at: iso(now), usd: lastDeposit }],
          money: moneyOf(lastDeposit, 0, [{ usd: lastDeposit }]),
          transfers: [{ at: iso(now), kind: "deposit", usd: lastDeposit, mint: USDC_MINT, amountRaw: String(Math.round(lastDeposit * 1e6)), signature, state: "landed" }],
          vaultBalances: [{ mint: USDC_MINT, symbol: "USDC", decimals: 6, amountRaw: String(Math.round(lastDeposit * 1e6)), usd: lastDeposit }],
        }));
        mockSetup = null;
      }
      return { ...progress, done, next, signature };
    },
    async owner(o, onStep) {
      onStep({ kind: "build" });
      await sleep(250);
      const sent = await simulate(1, onStep, o.kind);
      if (!sent.unknown)
        patch((s) => {
          if (o.kind === "stop") return { ...s, status: "stopped" };
          if (o.kind === "flag") return { ...s, status: s.settings.paused ? "paused" : "watching", problem: null };
          if (o.kind === "resume") return { ...s, status: s.settings.paused ? "paused" : "watching" };
          // As the server shows it once a read confirmed it (or, revokeleft=1, found a permission still live). A change half
          // done can't be finished after a revoke: the server no longer offers it.
          if (o.kind === "revoke") return { ...s, ...afterRevoke(), limitsChange: null };
          if (o.kind === "deposit" && o.amountRaw) {
            const usd = Number(o.amountRaw) / 1e6;
            const usdc = s.vaultBalances.find((b) => b.mint === USDC_MINT);
            const balances = usdc ? s.vaultBalances.map((b) => (b.mint === USDC_MINT ? { ...b, amountRaw: (BigInt(b.amountRaw) + BigInt(o.amountRaw!)).toString(), usd: (b.usd ?? 0) + usd } : b)) : [{ mint: USDC_MINT, symbol: "USDC", decimals: 6, amountRaw: o.amountRaw, usd }, ...s.vaultBalances];
            return withTransfer({ ...s, vaultBalances: balances }, { kind: "deposit", usd, mint: USDC_MINT, amountRaw: o.amountRaw, signature: sent.signatures[0]!, symbol: "USDC" }, usd);
          }
          if (o.kind === "withdraw" && o.mint && o.amountRaw) {
            const less = (raw: string) => (BigInt(raw) > BigInt(o.amountRaw!) ? BigInt(raw) - BigInt(o.amountRaw!) : 0n).toString();
            const b0 = s.vaultBalances.find((b) => b.mint === o.mint);
            const usd = b0 && b0.usd !== null ? Math.round(((b0.usd * Number(o.amountRaw)) / Number(b0.amountRaw)) * 100) / 100 : null;
            return withTransfer({
              ...s,
              vaultBalances: s.vaultBalances.map((b) => (b.mint === o.mint ? { ...b, amountRaw: less(b.amountRaw), usd: b.usd === null ? null : (b.usd * Number(less(b.amountRaw))) / Number(b.amountRaw) } : b)),
              positions: s.positions.map((p) => (p.mint === o.mint ? { ...p, heldRaw: less(p.heldRaw) } : p)),
            }, { kind: "withdrawal", usd, mint: o.mint, amountRaw: o.amountRaw, signature: sent.signatures[0]!, symbol: b0?.symbol ?? null }, -(usd ?? 0));
          }
          return s;
        });
      return sent;
    },
    async changeLimits(limits, onStep) {
      return mockChangeLimits(read, patch, limits, onStep);
    },
  };
}
