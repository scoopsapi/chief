// What the agent learns from the person's answers. Rules live in code: a rejection raises a bar, snoozes a kind of card
// or mutes a token, with the reason kept beside it. Claude may cite these rules but never changes them.
import type { CardKind, MemoryRule, Thresholds } from "./types";
import { DEFAULT_THRESHOLDS } from "./types";

export type RejectReason = "not_now" | "too_small" | "holding" | "wrong";

const DAY = 24 * 60 * 60 * 1000;
const BAR_STEP = 1.5;

/** Which threshold a "too small" answer raises, per card kind. Revoke has no size bar: it is snoozed instead. */
const BARS: Partial<Record<CardKind, { field: keyof Thresholds; unit: (v: number) => string; noun: string }>> = {
  reclaim: { field: "reclaimMinSol", unit: (v) => `${round(v)} SOL`, noun: "Reclaim cards only when at least" },
  exit: { field: "exitMinPositionUsd", unit: (v) => `$${round(v)}`, noun: "Exit cards only for positions of at least" },
  trim: { field: "trimMinMultiple", unit: (v) => `${round(v)}×`, noun: "Trim cards only for gains of at least" },
};

const round = (v: number) => (v >= 10 ? v.toFixed(1) : v >= 1 ? v.toFixed(2) : v.toPrecision(2));

export function thresholdsFor(memory: MemoryRule[], now = new Date()): Thresholds {
  const t: Thresholds = { ...DEFAULT_THRESHOLDS };
  for (const r of memory) {
    if (r.until && Date.parse(r.until) <= now.getTime()) continue;
    if (!r.key.startsWith("bar:") || typeof r.value !== "number") continue;
    const kind = r.key.slice(4) as CardKind;
    const bar = BARS[kind];
    if (bar) t[bar.field] = Math.max(DEFAULT_THRESHOLDS[bar.field], r.value);
  }
  return t;
}

/** The memory after the person rejects a card. Returns the new list and the rule that changed (for the page). */
export function applyRejection(
  memory: MemoryRule[],
  card: { kind: CardKind; subjectMint?: string; symbol?: string },
  reason: RejectReason,
  now = new Date(),
): { memory: MemoryRule[]; changed: MemoryRule } {
  const at = now.toISOString();
  const keep = memory.filter((r) => !r.until || Date.parse(r.until) > now.getTime());
  const put = (rule: MemoryRule) => ({ memory: [rule, ...keep.filter((r) => r.key !== rule.key)], changed: rule });
  const what = card.symbol ? `${card.kind} cards for ${card.symbol}` : `${card.kind} cards`;

  if (reason === "too_small" && BARS[card.kind]) {
    const bar = BARS[card.kind]!;
    const key = `bar:${card.kind}`;
    const current = keep.find((r) => r.key === key)?.value ?? (DEFAULT_THRESHOLDS[bar.field] as number);
    const value = current * BAR_STEP;
    const times = (keep.find((r) => r.key === key)?.why.match(/(\d+)/)?.[1] ?? "0");
    const count = Number(times) + 1;
    return put({ key, kind: card.kind, value, text: `${bar.noun} ${bar.unit(value)}`, why: `you said ${count} ${card.kind} card${count > 1 ? "s were" : " was"} too small`, createdAt: at });
  }
  if (reason === "holding" && card.subjectMint && (card.kind === "exit" || card.kind === "trim")) {
    return put({ key: `mute:${card.kind}:${card.subjectMint}`, kind: card.kind, mint: card.subjectMint, text: `No ${what} for 30 days`, why: "you are holding it long term", until: new Date(now.getTime() + 30 * DAY).toISOString(), createdAt: at });
  }
  const days = reason === "not_now" ? 1 : 7;
  const why = reason === "not_now" ? "you said not now" : reason === "wrong" ? "you said the card was wrong" : reason === "holding" ? "you are holding those tokens" : "you said it was too small";
  return put({ key: `snooze:${card.kind}`, kind: card.kind, text: `No ${card.kind} cards for ${days === 1 ? "a day" : "a week"}`, why, until: new Date(now.getTime() + days * DAY).toISOString(), createdAt: at });
}

/** An approval nudges a raised bar back down by 10%, never below the default. */
export function applyApproval(memory: MemoryRule[], kind: CardKind): MemoryRule[] {
  const bar = BARS[kind];
  if (!bar) return memory;
  return memory.flatMap((r) => {
    if (r.key !== `bar:${kind}` || typeof r.value !== "number") return [r];
    const value = r.value * 0.9;
    const floor = DEFAULT_THRESHOLDS[bar.field] as number;
    return value <= floor * 1.001 ? [] : [{ ...r, value, text: `${bar.noun} ${bar.unit(value)}` }];
  });
}

export const forgetRule = (memory: MemoryRule[], key: string) => memory.filter((r) => r.key !== key);
