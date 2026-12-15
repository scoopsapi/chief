// The mock agent: holds one LiveState per wallet and plays a run call by call, with the same rules the real agent
// will apply (memory raises bars and mutes tokens; a signed reclaim adds to the counter). Used for ?mock=1 and as the
// fallback whenever the agent connection is not available, so the page never shows nothing.
import { useSyncExternalStore } from "react";
import type { Card, MemoryRule, RunSummary } from "../../core/types";
import { DEFAULT_THRESHOLDS } from "../../core/types";
import type { ChiefActions, LiveState, RejectReason, SignStep } from "../live/types";
import { blocksFor, cardsFor, emptyState, finishedCalls, initialState, runFor, scenarioFor, scriptFor } from "./data";
import { understandOrder } from "./features";

const states = new Map<string, LiveState>();
const listeners = new Map<string, Set<() => void>>();
const timers = new Map<string, number[]>();

const iso = (t: number) => new Date(t).toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function get(wallet: string): LiveState {
  let s = states.get(wallet);
  if (!s) {
    // Demo and sample wallets already have a recent run; any other wallet starts empty and gets its first run live.
    s = scenarioFor(wallet) === "pasted" ? emptyState(wallet) : initialState(wallet);
    states.set(wallet, s);
  }
  return s;
}

function set(wallet: string, next: LiveState) {
  states.set(wallet, next);
  listeners.get(wallet)?.forEach((l) => l());
}
const patch = (wallet: string, f: (s: LiveState) => Partial<LiveState>) => set(wallet, { ...get(wallet), ...f(get(wallet)) });

/** The sample state for one wallet, read outside React (the tests use it). */
export const mockStateOf = (wallet: string): LiveState => get(wallet);

export function useMockState(wallet: string): LiveState {
  return useSyncExternalStore(
    (cb) => {
      if (!listeners.has(wallet)) listeners.set(wallet, new Set());
      listeners.get(wallet)!.add(cb);
      return () => listeners.get(wallet)!.delete(cb);
    },
    () => get(wallet),
  );
}

/** A pasted wallet: start from nothing and play its first run live (the real peek takes about 25 seconds). */
export function startPeek(wallet: string) {
  if (states.get(wallet)?.lastRun || states.get(wallet)?.currentRun) return;
  set(wallet, emptyState(wallet));
  playRun(wallet, "peek");
}

const muted = (memory: MemoryRule[], c: Card, now: number) =>
  memory.find((r) => {
    if (r.until && Date.parse(r.until) < now) return false;
    if (r.key.startsWith("mute:") && r.kind === c.kind && (r.mint === subjectOf(c) || r.key.endsWith(`:${subjectOf(c)}`))) return true;
    if (r.key === `snooze:${c.candidateId}`) return true;
    if (r.key === `bar:${c.kind}` && r.value !== undefined) {
      const v = barValue(c);
      return v !== null && v < r.value;
    }
    return false;
  });

/** The number a card's bar is compared with: SOL back for reclaims, the position's dollars for exits. */
function barValue(c: Card): number | null {
  const f = c.kind === "reclaim" ? c.facts.find((x) => x.unit === "sol") : c.kind === "exit" ? c.facts.find((x) => x.unit === "usd" && /position/.test(x.label)) : null;
  return typeof f?.value === "number" ? f.value : null;
}

/** The token a card is about: its swap mint, or the symbol in its title for revokes. */
function subjectOf(c: Card): string {
  if (c.action.type === "swap_to_usdc") return c.action.mint;
  return c.title.match(/on (\w+)$/)?.[1] ?? c.candidateId;
}

/** Plays one run: calls start and answer on the script's clock, blocks appear after detect, cards land at remember. */
function playRun(wallet: string, trigger: RunSummary["trigger"]) {
  const s = scenarioFor(wallet);
  const script = scriptFor(s);
  const start = Date.now();
  const id = `run-${Math.floor(start / 1000) % 1_000_000}`;
  const run: RunSummary = { id, wallet, trigger, startedAt: iso(start), stage: "look", calls: [], blocks: [], cardIds: [], skipped: [], costUsd: 0, credits: { coingecko: 0, helius: 0 } };
  patch(wallet, () => ({ status: "running", currentRun: run, inFlight: [] }));
  const at = (ms: number, f: () => void) => {
    const t = window.setTimeout(f, ms);
    timers.set(wallet, [...(timers.get(wallet) ?? []), t]);
  };
  const cur = () => get(wallet).currentRun!;
  const final = finishedCalls(script, start);
  script.calls.forEach((c, i) => {
    at(c.start, () =>
      patch(wallet, (st) => ({ inFlight: [...(st.inFlight ?? []), { id: c.id, source: c.source, label: c.label, path: c.path, startedAt: iso(Date.now()), note: c.note }] })),
    );
    at(c.start + Math.max(c.ms, 120), () =>
      patch(wallet, (st) => ({
        inFlight: (st.inFlight ?? []).filter((f) => f.id !== c.id),
        currentRun: { ...cur(), calls: [...cur().calls, { ...final[i]!, at: c.cached ? final[i]!.at : iso(Date.now()) }] },
      })),
    );
  });
  script.stages.forEach(({ stage, at: t }) => {
    if (stage === "done") return;
    at(t, () => patch(wallet, () => ({ currentRun: { ...cur(), stage } })));
  });
  at(script.blocksAt, () => patch(wallet, () => ({ currentRun: { ...cur(), blocks: blocksFor(s) } })));
  at(script.end, () => {
    const st = get(wallet);
    const now = Date.now();
    const fresh = cardsFor(s, wallet, now);
    // Memory decides what the next run leaves out, and the run says why.
    const left: { reason: string; count: number }[] = [];
    const keep: Card[] = [];
    for (const c of fresh) {
      const prior = st.cards.find((p) => p.id === c.id);
      if (prior && prior.status === "signed") continue; // done already
      const rule = muted(st.memory, c, now);
      if (rule) left.push({ reason: `Left out "${c.title}": ${rule.why.charAt(0).toLowerCase()}${rule.why.slice(1)}`, count: 1 });
      else keep.push(prior && prior.status === "open" ? prior : c);
    }
    const template = runFor(s, wallet, start, trigger, id);
    const headline =
      keep.length === 0
        ? `Nothing new worth your time${left.length ? `; ${left.length} left out by your memory` : ""}`
        : `${keep.length} thing${keep.length > 1 ? "s" : ""} worth your time${left.length ? `; ${left.length} left out by your memory` : ""}`;
    const done: RunSummary = { ...template, calls: cur().calls, blocks: cur().blocks, stage: "done", finishedAt: iso(now), headline, cardIds: keep.map((c) => c.id), skipped: [...left, ...template.skipped] };
    set(wallet, {
      ...st,
      status: "idle",
      inFlight: [],
      currentRun: null,
      lastRun: done,
      // A failed or empty run never wipes signed history: keep signed and rejected cards below the new ones.
      cards: [...keep, ...st.cards.filter((c) => c.status !== "open" && !keep.some((k) => k.id === c.id))],
      timeline: [...st.timeline, { runId: id, at: iso(now), headline, cards: keep.length, trigger }],
      nextRunAt: st.nextRunAt ? iso(now + 3600_000) : null,
    });
  });
}

const THRESHOLD_FOR: Partial<Record<Card["kind"], { def: number; unit: string; text: (v: number) => string }>> = {
  reclaim: { def: DEFAULT_THRESHOLDS.reclaimMinSol, unit: "SOL", text: (v) => `Reclaim cards only when at least ${v.toFixed(4)} SOL comes back` },
  exit: { def: DEFAULT_THRESHOLDS.exitMinPositionUsd, unit: "USD", text: (v) => `Exit cards only for positions worth at least $${v.toFixed(2)}` },
  trim: { def: DEFAULT_THRESHOLDS.trimMinMultiple, unit: "x", text: (v) => `Trim cards only for winners up at least ${v.toFixed(1)}×` },
};

function ruleFor(card: Card, reason: RejectReason, text: string | undefined, memory: MemoryRule[], now: number): MemoryRule | null {
  const subject = subjectOf(card);
  const symbol = card.title.match(/\b([A-Z]{2,10})\b/)?.[1] ?? subject;
  const said = text ? `; you wrote "${text.slice(0, 80)}"` : "";
  if (reason === "not_now")
    return { key: `snooze:${card.candidateId}`, kind: card.kind, text: `Holding back "${card.title}" for a day`, why: `You said not now${said}`, until: iso(now + 86400_000), createdAt: iso(now) };
  if (reason === "holding")
    return { key: `mute:${card.kind}:${subject}`, kind: card.kind, mint: subject, text: `No ${card.kind} suggestions for ${symbol}`, why: `You said you're holding it long term${said}`, until: iso(now + 30 * 86400_000), createdAt: iso(now) };
  const t = THRESHOLD_FOR[card.kind];
  if (!t) return { key: `snooze:${card.candidateId}`, kind: card.kind, text: `Holding back "${card.title}" for a day`, why: `You said it was ${reason === "wrong" ? "wrong" : "too small"}${said}`, until: iso(now + 86400_000), createdAt: iso(now) };
  const before = memory.find((r) => r.key === `bar:${card.kind}`)?.value ?? t.def;
  const value = before * 1.5;
  return { key: `bar:${card.kind}`, kind: card.kind, text: t.text(value), why: `You turned down "${card.title}" as ${reason === "wrong" ? "wrong" : "too small"}${said}`, value, createdAt: iso(now) };
}

export function mockActions(wallet: string): ChiefActions {
  return {
    async quoteTrade(t) {
      await sleep(900);
      const inUi = Number(t.amountRaw) / 10 ** (t.side === "sell" ? 6 : t.quote === "SOL" ? 9 : 6);
      // Sample prices from the sample holdings, so the quote agrees with the dollars the page shows (0.4% impact).
      const rows = get(wallet).portfolio?.holdings ?? [];
      const px = rows.find((h) => h.mint === t.mint)?.priceUsd ?? 1;
      const sol = rows.find((h) => h.native)?.priceUsd ?? 150;
      const quoteUsd = t.quote === "SOL" ? sol : 1;
      const outUi = (t.side === "sell" ? (inUi * px) / quoteUsd : (inUi * quoteUsd) / px) * 0.996;
      return { tradeId: `mock-${Date.now()}`, transaction: "", quote: { inUi, outUi, minOutUi: outUi * 0.99, priceImpactPct: 0.004, gapPct: 0.6, route: ["Whirlpool", "Raydium"], symbol: null } };
    },
    async signTrade(_q, onStep) {
      onStep("wallet");
      await sleep(1400);
      onStep("confirm");
      await sleep(1100);
      return { signature: `5mock${Math.random().toString(36).slice(2, 10)}Trade`, solscan: "#", confirmed: true, ok: true };
    },
    async signCard(cardId: string, onStep: (s: SignStep) => void, accounts?: string[]) {
      onStep("build");
      await sleep(700);
      onStep("wallet");
      await sleep(1600);
      onStep("send");
      await sleep(900);
      onStep("confirm");
      await sleep(1100);
      const signature = `5mock${Math.random().toString(36).slice(2, 10)}Sig${Date.now().toString(36)}`;
      // A cleanup gives back only the accounts that were picked: the same sum the picker showed before the click.
      const card = get(wallet).cards.find((c) => c.id === cardId);
      const closing = card?.action.type === "close_accounts" ? card.action.accounts.filter((a) => !accounts || accounts.includes(a.account)) : [];
      const gain = card?.kind === "reclaim" ? closing.reduce((n, a) => n + a.lamports, 0) : 0;
      patch(wallet, (st) => ({
        // The signed card keeps the picked sum too, so it reads the same once the page draws it again.
        cards: st.cards.map((c) => (c.id === cardId ? { ...c, status: "signed", signature, updatedAt: iso(Date.now()), ...(c.kind === "reclaim" && c.simulation ? { simulation: { ...c.simulation, solChangeLamports: gain } } : {}) } : c)),
        reclaimedLamports: st.reclaimedLamports + gain,
      }));
      // A made-up signature is on no block explorer, so there is no link to give (as for a sample trade).
      return { signature, solscan: "#", ...(card?.kind === "reclaim" ? { lamports: gain } : {}) };
    },
    async rejectCard(cardId, reason, text) {
      await sleep(350);
      const now = Date.now();
      patch(wallet, (st) => {
        const card = st.cards.find((c) => c.id === cardId);
        if (!card) return {};
        const rule = ruleFor(card, reason, text, st.memory, now);
        return {
          cards: st.cards.map((c) => (c.id === cardId ? { ...c, status: "rejected", updatedAt: iso(now) } : c)),
          memory: rule ? [rule, ...st.memory.filter((r) => r.key !== rule.key)] : st.memory,
        };
      });
    },
    async dismissCard(cardId) {
      await sleep(300);
      // Done without a lesson: memory is untouched. The live agent picks the status; the page reads any non-open
      // status on an information-only card as seen.
      patch(wallet, (st) => ({ cards: st.cards.map((c) => (c.id === cardId ? { ...c, status: "expired", updatedAt: iso(Date.now()) } : c)) }));
    },
    async previewOrder(text) {
      await sleep(650);
      return understandOrder(text);
    },
    async createOrder(text, rule) {
      await sleep(400);
      const read = understandOrder(text);
      const order = { id: `ord-${Date.now().toString(36)}`, text: text.trim(), understood: read.ok ? read.understood : text.trim(), rule, active: true, createdAt: iso(Date.now()) };
      patch(wallet, (st) => ({ orders: [...(st.orders ?? []), order] }));
      return order;
    },
    async deleteOrder(id) {
      await sleep(300);
      patch(wallet, (st) => ({ orders: (st.orders ?? []).filter((o) => o.id !== id) }));
    },
    async turnOnSuggestion(id) {
      await sleep(400);
      const s = (get(wallet).trading?.findings ?? []).map((f) => f.suggestion).find((x) => x?.id === id);
      if (!s) throw new Error("That suggestion isn't in today's reading of your trading.");
      const order = { id: `ord-${Date.now().toString(36)}`, text: s.text, understood: s.understood, rule: s.rule, active: true, createdAt: iso(Date.now()), suggestionId: s.id };
      patch(wallet, (st) => ({ orders: [...(st.orders ?? []), order] }));
      return order;
    },
    async forgetRule(key) {
      await sleep(250);
      patch(wallet, (st) => ({ memory: st.memory.filter((r) => r.key !== key) }));
    },
    async runNow() {
      if (get(wallet).status === "running") return { started: false, reason: "a run is already under way" };
      playRun(wallet, "run_now");
      return { started: true };
    },
  };
}
