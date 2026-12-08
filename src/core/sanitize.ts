// Token names, symbols and news titles are written by strangers. Before any of them reaches Claude or the page, they
// are reduced to short plain text: no control or invisible characters, no markup, no braces (which our placeholders
// use), no quotes or angle brackets that could close the data block they are quoted in.

const CONTROL = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\u2028\u2029]/gu; // control, format (zero-width, bidi), private use, unassigned
const TAGS = /<[^>]{0,200}>/g;
const MARKUP = /[<>{}[\]`"\\|*_#~^$]/g;
const MARKUP_BUT_DOLLAR = /[<>{}[\]`"\\|*_#~^]/g;
/** A dollar sign that does not start a figure ("$WIF", "$$", "$&"): dropped even from quotes. */
const DOLLAR_NOT_A_FIGURE = /\$(?![0-9])/g;

/** Plain, single-line, length-capped text. Returns "" for anything that is not a string or number. */
export function cleanText(input: unknown, max = 40): string {
  return clean(input, max, false);
}

/**
 * Prose others wrote that Chief quotes as it is (news headlines, CoinGecko insights, Bumpwise Traders' notes): cleaned
 * like cleanText, except that a dollar sign right before a figure stays, so "falls below $800" is not quoted as "falls
 * below 800". Why that is safe: the dollar sign was only ever stripped as one more markup character. It never guarded
 * the rule that Claude writes no number (that is checked on what Claude writes: digits outside a placeholder are
 * refused, and a quote's digits were never removed), nor the placeholders (braces are still removed). Quoted text
 * reaches a person through fill(), whose replacement is a function (a "$1" in a value stays "$1"), or through React,
 * which shows it as plain text. Every other "$" (a ticker like "$WIF", "$$", "$&") is still removed.
 */
export function cleanQuote(input: unknown, max = 120): string {
  return clean(input, max, true);
}

function clean(input: unknown, max: number, keepDollarFigures: boolean): string {
  if (typeof input !== "string" && typeof input !== "number") return "";
  let s = String(input).normalize("NFKC");
  s = s.replace(CONTROL, " ").replace(TAGS, " ");
  s = keepDollarFigures ? s.replace(MARKUP_BUT_DOLLAR, " ").replace(DOLLAR_NOT_A_FIGURE, " ") : s.replace(MARKUP, " ");
  s = s.replace(/\s+/g, " ").trim();
  if (s.length > max) s = s.slice(0, Math.max(1, max - 1)).trimEnd() + "…";
  return s;
}

export const cleanSymbol = (s: unknown) => cleanText(s, 16);
export const cleanName = (s: unknown) => cleanText(s, 40);
