// Chief's server names a token with its short mint ("JUP (JUPy…DvCN)") so a look-alike ticker can never pass as the
// real one. On the page the mint is noise when the symbol is unique in the wallet: "what your JUP is worth now". It
// stays when two holdings share the symbol, and for anything that looks like spam.
import { wholeDollars } from "../../core/detectors/format";
import { isSpam } from "../../core/spam";
import type { Card, Fact, HoldingRow } from "../../core/types";
import { money } from "./format";

const MINT_AFTER_SYMBOL = /([A-Za-z0-9$][\w$.-]{0,15}) \(([1-9A-HJ-NP-Za-km-z]{3,6})(?:\.\.\.|…)([1-9A-HJ-NP-Za-km-z]{3,6})\)/g;

/** The text with "SYM (abcd…wxyz)" shortened to "SYM" wherever SYM is the only holding with that symbol. */
export function tidyMints(text: string, holdings: HoldingRow[]): string {
  if (!text.includes("(")) return text;
  return text.replace(MINT_AFTER_SYMBOL, (whole, sym: string, head: string, tail: string) => {
    const same = holdings.filter((h) => (h.symbol ?? "").toUpperCase() === sym.toUpperCase());
    if (same.length !== 1) return whole;
    const h = same[0]!;
    if (!h.mint.startsWith(head) || !h.mint.endsWith(tail) || isSpam(h)) return whole;
    return sym;
  });
}

/**
 * A card as the page shows it: dollar figures of $1,000 or more in its words and facts as whole dollars (wholeDollars).
 * Its id, action and the facts' values are untouched; only the text read on the page changes.
 */
export function cardForDisplay(card: Card): Card {
  const fact = (f: Fact): Fact => ({ ...f, display: wholeDollars(f.display) });
  const cf = card.caseFile;
  return {
    ...card,
    title: wholeDollars(card.title),
    body: wholeDollars(card.body),
    facts: card.facts.map(fact),
    caseFile: cf && {
      ...cf,
      sections: cf.sections.map((x) => ({ ...x, finding: wholeDollars(x.finding), facts: x.facts.map(fact) })),
      summary: cf.summary === undefined ? undefined : wholeDollars(cf.summary),
    },
  };
}

/** Priced holdings past the list are called small only when they are: worth under this together. */
export const SMALL_MORE_USD = 10;

/**
 * The line for the priced holdings past the list (Portfolio.more): "64 more holdings worth $2,503,801 together", or
 * "3 small holdings worth $0.42 together" when they are worth under SMALL_MORE_USD in all. Dec 12, live: "64 small
 * holdings worth $2,503,801 together" on the tokenized-stocks example. One holding is not "together".
 */
export function moreHoldingsLine(count: number, valueUsd: number): string {
  const kind = valueUsd < SMALL_MORE_USD ? "small" : "more";
  return count === 1 ? `1 ${kind} holding worth ${money(valueUsd)}` : `${count} ${kind} holdings worth ${money(valueUsd)} together`;
}
