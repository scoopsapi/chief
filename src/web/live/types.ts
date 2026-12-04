// Page-side types. ChiefState is the agent's contract (src/core/types.ts); the page reads it as-is, plus one optional
// extra the agent may add later: calls still waiting for an answer, so a slow call visibly waits in the console.
import type { ChiefState, Card, OrderRule, StandingOrder } from "../../core/types";
import type { CallRecord, Source } from "../../core/calls";

export type { ChiefState, Card, CallRecord, Source, OrderRule, StandingOrder };

/** A call that has started but not answered yet. Not in ChiefState today; the lead may add it (see the report). */
export type InFlightCall = { id: string; source: Source; label: string; path: string; startedAt: string; note?: string };

export type LiveState = ChiefState & { inFlight?: InFlightCall[] };

export type SignStep = "connect" | "build" | "wallet" | "send" | "confirm";
/** confirmed: false means sent but not confirmed yet (HTTP 202); ok: false means it landed with an error; unknown: we
 * couldn't tell whether it went out (check Solscan before trying again). */
export type SignResult = { signature: string; solscan: string; confirmed?: boolean; ok?: boolean; runId?: string; lamports?: number; unknown?: boolean };
export type RunNowResult = { started: boolean; reason?: string };
export type TradeRequest = { mint: string; side: "sell" | "buy"; quote: "SOL" | "USDC"; amountRaw: string };
export type TradeQuoteView = { tradeId: string; transaction: string; quote: { inUi: number; outUi: number; minOutUi: number; priceImpactPct: number; gapPct: number | null; route: string[]; symbol: string | null } };
export type RejectReason = "not_now" | "too_small" | "holding" | "wrong";

export const REJECT_REASONS: { id: RejectReason; label: string }[] = [
  { id: "not_now", label: "Not now" },
  { id: "too_small", label: "Too small" },
  { id: "holding", label: "Holding long term" },
  { id: "wrong", label: "Wrong" },
];

/** What the agent understood from a standing order typed in the person's own words, before they confirm it. */
export type OrderPreview = { ok: true; understood: string; rule: OrderRule } | { ok: false; why: string };

/** What the inbox can ask of the agent. One implementation talks to the Worker, the other drives the mock. */
export interface ChiefActions {
  /** accounts: for a cleanup card, the accounts the person picked (a subset of the card's own). */
  signCard(cardId: string, onStep: (s: SignStep) => void, accounts?: string[]): Promise<SignResult>;
  rejectCard(cardId: string, reason: RejectReason, text?: string): Promise<void>;
  /** "Got it" on an information-only card: marks it done without teaching memory anything. */
  dismissCard(cardId: string): Promise<void>;
  forgetRule(key: string): Promise<void>;
  runNow(): Promise<RunNowResult>;
  previewOrder(text: string): Promise<OrderPreview>;
  createOrder(text: string, rule: OrderRule): Promise<StandingOrder>;
  deleteOrder(id: string): Promise<void>;
  /** "Your trading": turn on one suggested standing order. Only its id is sent; the server keeps the rule. */
  turnOnSuggestion(id: string): Promise<StandingOrder>;
  /** The Trade tab: a checked quote (the transaction stays server-side under its id), then sign and send it. */
  quoteTrade(t: TradeRequest): Promise<TradeQuoteView>;
  signTrade(q: TradeQuoteView, onStep: (s: SignStep) => void): Promise<SignResult>;
}

/** How the wallet on screen was reached; decides the agent instance name and whether actions are allowed. */
export type ViewKind = "demo" | "sample" | "pasted" | "own";

/** Claude's own investigation calls (e.g. "Claude asked CoinGecko…"): the decide step notes them "asked by Claude". */
export const isInvestigation = (c: { source: Source; note?: string }) => c.source !== "claude" && /^claude:|asked by claude/i.test(c.note ?? "");
