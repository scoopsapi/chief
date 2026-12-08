// A why's saved basis for tests: the numbers its answer is decided on (whyFresh.ts answerAt), with nothing measured
// unless given, and the answer the rule gives at the look's move.
import type { Evidence } from "../../src/core/verdict";
import type { WhyBasis } from "../../src/core/types";
import { answerAt } from "../../src/core/whyFresh";

export const quietEvidence = (over: Partial<Evidence> = {}): Evidence => ({
  movePct: null,
  windowMinutes: 1440,
  moveCallIds: [],
  topSeller: null,
  topBuyer: null,
  bigSellsUsd: null,
  bigBuysUsd: null,
  windowVolumeUsd: null,
  tradeCallIds: [],
  sector: null,
  liquidityRemovedPct: null,
  liquidityCallIds: [],
  news48h: 0,
  newsCallIds: [],
  holdersChange24hPct: null,
  holderCallIds: [],
  ...over,
});

export function basisAt(own: number, o: { evidence?: Partial<Evidence>; other?: WhyBasis["other"]; sol?: number | null; isSol?: boolean } = {}): WhyBasis {
  const b = { evidence: quietEvidence(o.evidence), ...(o.other ? { other: o.other } : {}), sol: o.sol ?? null, isSol: o.isSol ?? false };
  return { ...b, answer: answerAt(own, b) };
}
