// What Claude costs, and how a run keeps within its cap. Every call is reserved at its worst case before it is sent
// (estimated input billed as a cache write, plus max_tokens of output) and settled with the real usage afterwards.
// The run cap lives here; per-wallet and global caps sit behind the Budget interface the caller passes in.
import type Anthropic from "@anthropic-ai/sdk";

export const DECIDE_MODEL = "claude-sonnet-5-5";
export const TAG_MODEL = "claude-haiku-5-5";
export type PricedModel = typeof DECIDE_MODEL | typeof TAG_MODEL;

/** Dollars per million tokens. Cache writes (5-minute TTL) are 1.25x input. */
export const PRICES: Record<PricedModel, { input: number; output: number; cacheWrite: number; cacheRead: number }> = {
  "claude-sonnet-5-5": { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01 },
};

export const RUN_CAP_USD = 0.15;

/** The caller's ledger (per-wallet and global caps). reserve returns null when a cap would be crossed. */
export interface ClaudeBudget<T = unknown> {
  reserve(usd: number): Promise<T | null>;
  settle(ticket: T, usd: number): Promise<void>;
}

/** A rough, deliberately high token estimate: about 3 characters per token. Thinking signatures are not counted. */
export function estimateTokens(payload: unknown): number {
  const json = JSON.stringify(payload, (k, v) => (k === "signature" ? undefined : v)) ?? "";
  return Math.ceil(json.length / 3);
}

export function worstCaseUsd(model: PricedModel, inputTokens: number, maxTokens: number): number {
  const p = PRICES[model];
  return (inputTokens * p.cacheWrite + maxTokens * p.output) / 1e6;
}

export function usageUsd(model: PricedModel, u: Pick<Anthropic.Usage, "input_tokens" | "output_tokens" | "cache_creation_input_tokens" | "cache_read_input_tokens">): number {
  const p = PRICES[model];
  return (u.input_tokens * p.input + (u.cache_creation_input_tokens ?? 0) * p.cacheWrite + (u.cache_read_input_tokens ?? 0) * p.cacheRead + u.output_tokens * p.output) / 1e6;
}

export type Reservation<T> = { ticket: T; usd: number };

/** One run's spend: refuses a reservation that would take the run past its cap, then asks the caller's budget. */
export class RunSpend<T = unknown> {
  spentUsd = 0;
  private heldUsd = 0;
  constructor(
    private readonly budget: ClaudeBudget<T>,
    readonly capUsd = RUN_CAP_USD,
  ) {}

  get heldNow() {
    return this.heldUsd;
  }

  async reserve(usd: number): Promise<Reservation<T> | null> {
    if (this.spentUsd + this.heldUsd + usd > this.capUsd + 1e-12) return null;
    let ticket: T | null;
    try {
      ticket = await this.budget.reserve(usd);
    } catch {
      ticket = null; // an unreachable ledger counts as a refusal: never spend without a reservation
    }
    if (ticket === null || ticket === undefined) return null;
    this.heldUsd += usd;
    return { ticket, usd };
  }

  async settle(r: Reservation<T>, actualUsd: number): Promise<void> {
    this.heldUsd = Math.max(0, this.heldUsd - r.usd);
    this.spentUsd += Math.max(0, actualUsd);
    try {
      await this.budget.settle(r.ticket, Math.max(0, actualUsd));
    } catch {
      // the ledger keeps the worst case until its own cleanup; the run goes on
    }
  }
}

export const formatUsd = (usd: number) => `$${usd.toFixed(4)}`;
