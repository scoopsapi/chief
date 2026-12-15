// Page-side types. ChiefState is the agent's contract (src/core/types.ts); the page reads it as-is, plus one optional
// extra the agent may add later: calls still waiting for an answer, so a slow call visibly waits in the console.
import type { ChiefState, Card, OrderRule, StandingOrder } from "../../core/types";
import type { CallRecord, Source } from "../../core/calls";
import type { CaughtItem, Findings } from "../findings";
import type { BreakoutPublic, ChainLimits, FollowRule, FollowSettings, FollowSetupProgress, FollowState, MarketPanel, PlanState, RuleAction, RuleScope, RuleTrigger } from "../../core/follow/contract";

export type { ChiefState, Card, CallRecord, Source, OrderRule, StandingOrder };

/** A call that has started but not answered yet. Not in ChiefState today; kept for a future live view of calls. */
export type InFlightCall = { id: string; source: Source; label: string; path: string; startedAt: string; note?: string };

/** findings and caught: what the agent will save (core/topFinding.ts); read only through ../findings.ts. */
export type LiveState = ChiefState & { inFlight?: InFlightCall[]; findings?: Findings | null; caught?: CaughtItem[] };

export type SignStep = "connect" | "build" | "wallet" | "send" | "confirm";
/** confirmed: false means sent but not confirmed yet (HTTP 202); ok: false means it landed with an error; unknown: we
 * couldn't tell whether it went out (check Solscan before trying again). */
export type SignResult = { signature: string; solscan: string; confirmed?: boolean; ok?: boolean; runId?: string; lamports?: number; unknown?: boolean };
export type RunNowResult = { started: boolean; reason?: string };
export type TradeRequest = { mint: string; side: "sell" | "buy"; quote: "SOL" | "USDC"; amountRaw: string };
/**
 * tokenPriceUsd and tokenPriceAt: CoinGecko's price for the token that the quote itself read (the same price the cap
 * check used), and when CoinGecko gave it; solUsd: SOL's price it read. Display only; absent from older servers and
 * from sample data.
 */
export type TradeQuoteView = { tradeId: string; transaction: string; quote: { inUi: number; outUi: number; minOutUi: number; priceImpactPct: number; gapPct: number | null; route: string[]; symbol: string | null; tokenPriceUsd?: number | null; tokenPriceAt?: string | null; solUsd?: number | null } };
/** The Trade tab's fresh price for one of your own tokens (GET /api/trade/price): per token as the wallet shows it, and when it was read. */
export type TradePriceView = { priceUsd: number | null; at: string | null; source: "watch" | "coingecko" | null };
export type RejectReason = "not_now" | "too_small" | "holding" | "wrong";

export const REJECT_REASONS: { id: RejectReason; label: string }[] = [
  { id: "not_now", label: "Not now" },
  { id: "too_small", label: "Too small" },
  { id: "holding", label: "Holding long term" },
  { id: "wrong", label: "Wrong" },
];

/** What the agent understood from a standing order typed in the person's own words, before they confirm it. */
export type OrderPreview = { ok: true; understood: string; rule: OrderRule; at?: string } | { ok: false; why: string; at?: string };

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
  /** The Trade tab's fresh price for one of your own tokens; null when there is none. Live only: sample data has none, so it never asks. */
  tradePrice?(mint: string): Promise<TradePriceView | null>;
}

/** How the wallet on screen was reached; decides the agent instance name and whether actions are allowed. */
export type ViewKind = "demo" | "sample" | "pasted" | "own";

/** Claude's own investigation calls (e.g. "Claude asked CoinGecko…"): the decide step notes them "asked by Claude". */
export const isInvestigation = (c: { source: Source; note?: string }) => c.source !== "claude" && /^claude:|asked by claude/i.test(c.note ?? "");

// ---------------------------------------------------------------------------------------------- the Danger Zone
// What the Danger Zone page can ask for (src/core/follow/contract.ts has the shapes and routes). One implementation
// talks to the Worker (api.ts), the other drives the follow mock (mock/follow.ts) under ?mock=1.

/** Where a sign-and-send is: building, the wallet signing transaction n of `of`, or sending and confirming. */
export type FollowStep = { kind: "build" } | { kind: "wallet"; n: number; of: number } | { kind: "send" };
/** What came back from a send. unknown: the answer was lost after sending, so it may have gone out (check Solscan). */
/** What came back from a send: confirmed (the default); pending: sent, Solana hasn't confirmed it yet (202); failed: it
 * landed but failed on chain, so nothing changed; unknown: the answer was lost after sending (check Solscan). */
export type FollowSent = { signatures: string[]; unknown?: boolean; pending?: boolean; failed?: boolean };
/** Where a token change is: which of its transactions (1 of 1, or 1 and 2 of 2 when the removal of the old list and
 * the new list don't fit one transaction) and the signing step within it. */
export type TokenChangeStep = { part: number; of: number; step: FollowStep };
/** A failure, with where it happened: before anything was signed, in the wallet, or at the send (notSent from the
 * server is the only proof nothing left the wallet; maybeSent means a refusal that came after it may have gone out). */
export type FollowFail = Error & {
  stage?: "build" | "wallet" | "send";
  notSent?: boolean;
  maybeSent?: boolean;
  /** Setup: the step (1 to 4) that failed, and where the setup stands now (that step built again, fresh). */
  setupStep?: number;
  progress?: FollowSetupProgress;
};
export type FollowSetupInput = { depositUsd: number; usdcDailyCapUsd: number; perSwapMaxUsd: number; buyMints?: string[] };
/** One setup step's answer: where the setup stands now (the next step built), the step's signature; unknown when it was
 * sent but Solana's answer was lost (it may have landed: the next start reads the chain). */
export type FollowSetupStepDone = FollowSetupProgress & { signature: string; unknown?: boolean };
/** Owner-signed actions. "flag" recreates a stop flag that was closed (both features). "gas" and "tokens" are plan
 * only: SOL to the plan's trading key (amountRaw in lamports), and a new buy permission for a new list of tokens. */
/** "deposit" (Add money, both features): `amountRaw` of USDC from the owner's wallet into the account (raw, 6 decimals). */
export type FollowOwnerKind = "withdraw" | "deposit" | "revoke" | "stop" | "resume" | "gas" | "tokens" | "flag";
export type OwnerRequest = { kind: FollowOwnerKind; mint?: string; amountRaw?: string; buyMints?: string[] };

/** What a Danger Zone feature's page can ask for (Breakout: /api/follow/*, a plan: /api/plan/*). One implementation
 * talks to the Worker (api.ts), the other drives the mock under ?mock=1. */
export interface DangerActions<S> {
  /** The page's state; null when the feature is not available to this session (signed out, or not allowed). */
  state(): Promise<S | null>;
  accept(version: number, typed: string): Promise<void>;
  /** Saves Chief's own limits (and pause); the answer is what the server kept (it clamps). */
  saveSettings(settings: FollowSettings): Promise<FollowSettings>;
  /** Starts a setup with these amounts, or (null) resumes the one under way: the server reads the chain for the steps
   * already on it and builds the first one that isn't (nothing is signed yet). */
  startSetup(o: FollowSetupInput | null): Promise<FollowSetupProgress>;
  /** Signs the built step (progress.next) in the wallet; the server checks it, sends it and waits for Solana, then
   * builds the next. One step at a time: a wallet that simulates as it signs needs the earlier steps on chain. */
  setupStep(progress: FollowSetupProgress, onStep: (s: FollowStep) => void): Promise<FollowSetupStepDone>;
  /** An owner action: built by the server, signed in the wallet, sent. */
  owner(o: OwnerRequest, onStep: (s: FollowStep) => void): Promise<FollowSent>;
  /** Replaces the account's buy permission with one that has these on-chain limits (owner action "limits"), as a plan's
   * token change does: one transaction, or two when the server answers `more` (the old permission's removal first, which
   * must land before the new one is built and signed; between them nothing is bought, sales go on). Stops after a part
   * that didn't land (its outcome is the last of `parts`). */
  changeLimits(limits: ChainLimits, onStep: (s: TokenChangeStep) => void): Promise<{ parts: FollowSent[]; of: number }>;
}
export type FollowActions = DangerActions<FollowState>;

/** Your rules (plans only). */
export interface RuleActions {
  /** Chief reads a rule (the owner's words, or the form's exact shape) and restates it. Nothing is saved; a refusal
   * comes back as { ok: false, why }. */
  previewRule(input: { text: string } | { rule: RuleDraft }): Promise<RulePreview>;
  /** Saves exactly the stored preview (the server never takes a rule from the page here). */
  saveRule(previewId: string): Promise<FollowRule>;
  /** Pause and delete only stop things; resume needs the current acceptance, like adding. */
  ruleAction(id: string, kind: "pause" | "resume" | "delete"): Promise<void>;
}

/** A token the plan may buy, as the server knows it: its name and symbol, and whether it passes the token checks. */
export type TokenCheck = { mint: string; ok: boolean; symbol: string | null; name: string | null; why: string | null };

export interface PlanActions extends DangerActions<PlanState>, RuleActions {
  /** Names the pasted tokens and says whether each passes the token checks; null when the server has no such check
   * (the page then shows the addresses as typed, unconfirmed). */
  checkTokens(mints: string[]): Promise<TokenCheck[] | null>;
  /** Replaces the tokens the plan may buy. When the server answers `more`, the first transaction only removes the old
   * list: it is signed, sent and must land before the second (the new list) is built and signed. Between them the
   * plan can't buy, but can still sell. Stops after a part that didn't land (its outcome is the last of `parts`). */
  changeTokens(buyMints: string[], onStep: (s: TokenChangeStep) => void): Promise<{ parts: FollowSent[]; of: number }>;
  /** Sends the trading key's SOL (all but the fee for this transfer) back to the owner's wallet. The server signs it with
   * the plan's own trading key; the owner's wallet doesn't sign. `lamports`: what was sent, when the server says. */
  gasBack(): Promise<FollowSent & { lamports?: string }>;
  /** The rule form's market panel for one token (name, logo, price, 24 h and 7 d, a 7-day chart). Throws with the
   * server's plain words when refused (the hour's new tokens used up, CoinGecko's allowance out, an unknown token). */
  market(mint: string): Promise<MarketPanel>;
}

/** Breakout's public record (anyone, no session): GET /api/public/breakout, or the mock's sample. */
export type PublicRecordLoader = () => Promise<BreakoutPublic>;

/** A rule as the form builds it, before the server reads and validates it. */
export type RuleDraft = { scope: RuleScope; trigger: RuleTrigger; action: RuleAction; once: boolean };
export type RulePreview = { ok: true; previewId: string; rule: FollowRule; understood: string } | { ok: false; why: string };
