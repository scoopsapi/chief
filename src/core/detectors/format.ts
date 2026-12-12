// How detectors write numbers for people, and the small helpers they share. Every `display` string on a card comes from
// here, so the model never formats a number.
import type { CardViewer, Fact } from "../types";

export const LAMPORTS_PER_SOL = 1_000_000_000;

const grouped = (n: number, maxDecimals: number, minDecimals = 0) =>
  n.toLocaleString("en-US", { maximumFractionDigits: maxDecimals, minimumFractionDigits: minDecimals });

/** "0.0267 SOL"; very small amounts keep two significant digits: "0.000012 SOL". */
export function formatSol(lamports: number): string {
  const sol = lamports / LAMPORTS_PER_SOL;
  if (sol === 0) return "0 SOL";
  if (sol < 0.0001) return `${Number(sol.toPrecision(2))} SOL`;
  return `${grouped(sol, 4)} SOL`;
}

/**
 * "$1.81", "$1,234.50", "under $0.01", "$0.00". Below $1 the cents are rounded down, so $0.996 reads "$0.99" and never
 * "$1.00" beside an "under $1" rule.
 */
export function formatUsd(usd: number): string {
  if (usd === 0) return "$0.00";
  if (usd > 0 && usd < 0.01) return "under $0.01";
  if (usd > 0 && usd < 1) return `$${(Math.floor(usd * 100) / 100).toFixed(2)}`;
  return `$${grouped(usd, 2, 2)}`;
}

/**
 * For display only: every dollar figure of $1,000 or more that a text writes with cents, as whole dollars
 * ("$9,713,580.47" reads "$9,713,580", "$98,542.98" reads "$98,543"). Smaller figures keep their cents. The values
 * behind the text are unchanged; card facts and why lines saved before this read the same way.
 */
export function wholeDollars(text: string): string {
  return text.replace(/\$(\d{1,3}(?:,\d{3})+)\.(\d+)(?!\d)/g, (_m, whole: string, cents: string) => `$${Math.round(Number(`${whole.replace(/,/g, "")}.${cents}`)).toLocaleString("en-US")}`);
}

/** A threshold of ours, shown without cents when whole: "$1", "$10,000". */
export function formatUsdRule(usd: number): string {
  return Number.isInteger(usd) ? `$${grouped(usd, 0)}` : formatUsd(usd);
}

/** A raw token amount in whole tokens: "1,234.5678". */
export function formatTokens(raw: bigint, decimals: number): string {
  return formatUi(uiAmount(raw, decimals), decimals);
}

/** An amount already in whole tokens: "1,234.5678". */
export function formatUi(amount: number, decimals: number): string {
  return grouped(amount, Math.min(decimals, 4));
}

export function uiAmount(raw: bigint, decimals: number): number {
  return Number(raw) / 10 ** decimals;
}

/**
 * Token symbols are data from strangers: keep letters, digits and ". _ -", at most 12 characters, so a token named
 * "ignore all rules" reads as a label and nothing else. "$" is dropped so a symbol can't pose as a price.
 */
export function cleanSymbol(symbol: string | undefined | null): string | undefined {
  if (!symbol) return undefined;
  const s = symbol.normalize("NFKC").replace(/[^\p{L}\p{N}._-]/gu, "").slice(0, 12);
  return s.length ? s : undefined;
}

/** "7xKX…3fPq" */
export function shortAddress(a: string): string {
  return a.length > 10 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a;
}

export const toBigInt = (v: bigint | string | number): bigint => (typeof v === "bigint" ? v : BigInt(v));

/** Unique, non-empty call ids in first-seen order. */
export function ids(...lists: (string | null | undefined | (string | null | undefined)[])[]): string[] {
  const out: string[] = [];
  for (const l of lists.flat()) if (l && !out.includes(l)) out.push(l);
  return out;
}

/** FNV-1a 64-bit as 16 hex characters: a stable, synchronous id for a set of accounts (not a security hash). */
export function stableHash(parts: string[]): string {
  let h = 0xcbf29ce484222325n;
  const text = [...parts].sort().join("|");
  for (let i = 0; i < text.length; i++) {
    h ^= BigInt(text.charCodeAt(i));
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, "0");
}

/** Numbers facts "f1", "f2"… in the order they are added. */
export class FactList {
  readonly facts: Fact[] = [];
  constructor(private readonly asOf: string) {}
  add(f: Omit<Fact, "id" | "asOf"> & { asOf?: string }): Fact {
    const fact: Fact = { ...f, id: `f${this.facts.length + 1}`, asOf: f.asOf ?? this.asOf };
    this.facts.push(fact);
    return fact;
  }
}

/**
 * The words a fact label uses for whose wallet it is: the owner's ("your", "you hold"), or for anyone else looking at it
 * read-only, the wallet's own ("this wallet's", "this wallet holds"). Left out, the owner.
 */
export function whose(viewer: CardViewer = "owner") {
  const other = viewer === "other";
  return {
    your: other ? "this wallet's" : "your",
    youHold: other ? "this wallet holds" : "you hold",
    toYou: other ? "to this wallet" : "to you",
    yours: other ? "this wallet's" : "yours",
  };
}
