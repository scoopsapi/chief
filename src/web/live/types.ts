// Page-side types. ChiefState is the agent's contract (src/core/types.ts); the page reads it as-is, plus one optional
// extra the agent may add later: calls still waiting for an answer, so a slow call visibly waits in the console.
import type { ChiefState, Card } from "../../core/types";
import type { CallRecord, Source } from "../../core/calls";

export type { ChiefState, Card, CallRecord, Source };

/** A call that has started but not answered yet. Not in ChiefState today; the lead may add it (see the report). */
export type InFlightCall = { id: string; source: Source; label: string; path: string; startedAt: string; note?: string };

export type LiveState = ChiefState & { inFlight?: InFlightCall[] };

export type SignStep = "connect" | "build" | "wallet" | "send" | "confirm";
/** confirmed: false means sent but not confirmed yet (HTTP 202); ok: false means it landed with an error. */
export type SignResult = { signature: string; solscan: string; confirmed?: boolean; ok?: boolean; runId?: string };
export type RunNowResult = { started: boolean; reason?: string };
export type RejectReason = "not_now" | "too_small" | "holding" | "wrong";

export const REJECT_REASONS: { id: RejectReason; label: string }[] = [
  { id: "not_now", label: "Not now" },
  { id: "too_small", label: "Too small" },
  { id: "holding", label: "Holding long term" },
  { id: "wrong", label: "Wrong" },
];

/** What the inbox can ask of the agent. One implementation talks to the Worker, the other drives the mock. */
export interface ChiefActions {
  signCard(cardId: string, onStep: (s: SignStep) => void): Promise<SignResult>;
  rejectCard(cardId: string, reason: RejectReason, text?: string): Promise<void>;
  forgetRule(key: string): Promise<void>;
  runNow(): Promise<RunNowResult>;
}

/** How the wallet on screen was reached; decides the agent instance name and whether actions are allowed. */
export type ViewKind = "demo" | "sample" | "pasted" | "own";

/** Claude's own investigation calls (e.g. "Claude asked CoinGecko…"): the decide step notes them "asked by Claude". */
export const isInvestigation = (c: { source: Source; note?: string }) => c.source !== "claude" && /^claude:|asked by claude/i.test(c.note ?? "");
