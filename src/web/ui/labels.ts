// Chief's server names a token with its short mint ("JUP (JUPy…DvCN)") so a look-alike ticker can never pass as the
// real one. On the page the mint is noise when the symbol is unique in the wallet: "what your JUP is worth now". It
// stays when two holdings share the symbol, and for anything that looks like spam.
import { isSpam } from "../../core/spam";
import type { HoldingRow } from "../../core/types";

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
