// Spam tokens on the page (rules in core/spam.ts): their names never show. Holdings list them only as short mints in a
// "hidden tokens" fold, and any text that names one (a card, the brief) says "a hidden token" instead.
import { isSpam } from "../../core/spam";
import type { ChiefState } from "../../core/types";

/** The symbols of every spam token this wallet holds or a card is about. */
export function spamSymbols(state: ChiefState | null | undefined): Set<string> {
  const out = new Set<string>();
  const add = (mint: string, symbol: string | null | undefined) => {
    if (symbol && symbol.trim().length >= 2 && isSpam({ mint, symbol })) out.add(symbol.trim());
  };
  for (const h of state?.portfolio?.holdings ?? []) add(h.mint, h.symbol);
  for (const c of state?.cards ?? []) {
    const a = c.action;
    if (a.type === "close_accounts" || a.type === "revoke") for (const r of a.accounts) add(r.mint, r.symbol);
    if (c.sale) add(c.sale.mint, c.sale.symbol);
    if (c.caseFile?.subject.mint) add(c.caseFile.subject.mint, c.caseFile.subject.symbol);
  }
  return out;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The text with each spam symbol replaced by "a hidden token". */
export function maskSpam(text: string, symbols: Set<string>): string {
  let t = text;
  for (const s of symbols) t = t.replace(new RegExp(esc(s), "gi"), "a hidden token");
  return t;
}
