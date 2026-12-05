// Spam tokens on the page (rules in core/spam.ts): their names never show. Holdings list them only as short mints in a
// "hidden tokens" fold, and any text that names one (a card, the brief) says "a hidden token" instead.
import { isSpam, KNOWN_TICKERS } from "../../core/spam";
import type { ChiefState } from "../../core/types";

const ticker = (s: string) => s.replace(/^\$+/, "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();

/**
 * The names to mask in text: those of spam tokens this wallet holds or a card is about. A fake that copies a real
 * ticker is left out: its name is the real token's too, and the text means the real one.
 */
export function spamSymbols(state: ChiefState | null | undefined): Set<string> {
  const out = new Set<string>();
  const real = new Set((state?.portfolio?.holdings ?? []).filter((h) => h.symbol && !isSpam(h)).map((h) => ticker(h.symbol!)));
  const add = (mint: string, symbol: string | null | undefined) => {
    const s = symbol?.trim();
    if (!s || s.length < 2 || !isSpam({ mint, symbol: s })) return;
    if (KNOWN_TICKERS[ticker(s)] || real.has(ticker(s))) return;
    out.add(s);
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
