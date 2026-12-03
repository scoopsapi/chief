// Token names, symbols and news titles are written by strangers. Before any of them reaches Claude or the page, they
// are reduced to short plain text: no control or invisible characters, no markup, no braces (which our placeholders
// use), no quotes or angle brackets that could close the data block they are quoted in.

const CONTROL = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\u2028\u2029]/gu; // control, format (zero-width, bidi), private use, unassigned
const TAGS = /<[^>]{0,200}>/g;
const MARKUP = /[<>{}[\]`"\\|*_#~^$]/g;

/** Plain, single-line, length-capped text. Returns "" for anything that is not a string or number. */
export function cleanText(input: unknown, max = 40): string {
  if (typeof input !== "string" && typeof input !== "number") return "";
  let s = String(input).normalize("NFKC");
  s = s.replace(CONTROL, " ").replace(TAGS, " ").replace(MARKUP, " ");
  s = s.replace(/\s+/g, " ").trim();
  if (s.length > max) s = s.slice(0, Math.max(1, max - 1)).trimEnd() + "…";
  return s;
}

export const cleanSymbol = (s: unknown) => cleanText(s, 16);
export const cleanName = (s: unknown) => cleanText(s, 40);
