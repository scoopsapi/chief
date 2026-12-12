// Spam tokens on the page (rules in core/spam.ts): their names never show. Holdings list them only as short mints in a
// "hidden tokens" fold, and any text that names one (a card, the brief) says "a hidden token" instead. The fold also
// holds tokens priced by a market with almost no money in it (not counted, but their names are not masked in text).
import { isHidden, isSpam, KNOWN_TICKERS, thinMarketReason } from "../../core/spam";
import type { ChiefState, HoldingRow, Portfolio } from "../../core/types";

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
  for (const h of [...(state?.portfolio?.holdings ?? []), ...(state?.portfolio?.hidden ?? [])]) add(h.mint, h.symbol);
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

/**
 * The holdings to show and the hidden ones, and the total and today's change of the shown ones. The agent leaves
 * hidden tokens out of the total and its change (Portfolio.hidden); a look stored before it did is split here, by the
 * same rule (core/spam.ts isHidden: such a look's rows carry no reserve, so only spam by name is split off).
 */
export function splitHoldings(p: Portfolio): { shown: HoldingRow[]; hidden: HoldingRow[]; totalUsd: number | null; changePct: number | null } {
  if (p.hidden) return { shown: p.holdings, hidden: p.hidden, totalUsd: p.valueUsd, changePct: p.change24hPct };
  const hidden = p.holdings.filter((h) => isHidden(h));
  if (!hidden.length) return { shown: p.holdings, hidden, totalUsd: p.valueUsd, changePct: p.change24hPct };
  const shown = p.holdings.filter((h) => !isHidden(h));
  const spamUsd = hidden.reduce((n, h) => n + (h.valueUsd ?? 0), 0);
  let now = 0;
  let then = 0;
  for (const h of shown) {
    if (h.valueUsd == null || h.change24hPct == null || h.change24hPct <= -100) continue;
    now += h.valueUsd;
    then += h.valueUsd / (1 + h.change24hPct / 100);
  }
  return { shown, hidden, totalUsd: p.valueUsd != null ? Math.max(0, p.valueUsd - spamUsd) : null, changePct: then > 0 ? (now / then - 1) * 100 : null };
}

/** A hidden token as the page may name it: its short mint, never its own symbol. */
export const hiddenName = (mint: string) => `${mint.slice(0, 4)}…${mint.slice(-4)}`;

/**
 * Why a hidden token is not counted, as its line in the hidden list says it: never the spam reason itself, which can
 * name the ticker it copies ("it copies the USDC ticker on another mint"), only that its name looks like spam.
 */
export const hiddenLine = (h: HoldingRow): string | null => (isSpam(h) ? "its name looks like spam" : thinMarketReason(h));
