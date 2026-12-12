export const LAMPORTS = 1_000_000_000;

export const shortAddr = (a: string, n = 4) => (a.length > n * 2 + 1 ? `${a.slice(0, n)}…${a.slice(-n)}` : a);

export const isAddress = (s: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s.trim());

export function sol(lamports: number, digits = 4) {
  return (lamports / LAMPORTS).toFixed(digits);
}

/** "just now", "42 s", "6 min", "3 h", "2 d": how old an answer is. */
export function age(iso: string | null | undefined, now = Date.now()) {
  if (!iso) return "unknown";
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h`;
  return `${Math.round(h / 24)} d`;
}

/** "just now" or "6 min ago". */
export const ago = (iso: string | null | undefined, now = Date.now()) => {
  const a = age(iso, now);
  return a === "just now" ? a : `${a} ago`;
};

export function until(iso: string | null | undefined, now = Date.now()) {
  if (!iso) return "";
  const s = Math.round((Date.parse(iso) - now) / 1000);
  if (s <= 0) return "now";
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h`;
  return `${Math.round(h / 24)} days`;
}

export const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
/** A time, with its date when it is not today ("1:20 AM", "Dec 9, 1:20 AM"; the year too when not this year). */
export function clockDated(iso: string, now = Date.now()): string {
  const d = new Date(iso);
  const n = new Date(now);
  if (d.toDateString() === n.toDateString()) return clock(iso);
  const day = d.toLocaleDateString([], { month: "short", day: "numeric", ...(d.getFullYear() !== n.getFullYear() ? { year: "numeric" as const } : {}) });
  return `${day}, ${clock(iso)}`;
}
export const ms = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n)} ms`);

export const SOURCE_TAG: Record<string, string> = { coingecko: "CG", helius: "HEL", jupiter: "JUP", claude: "AI", bumpwise: "BW" };
export const SOURCE_NAME: Record<string, string> = { coingecko: "CoinGecko", helius: "Helius", jupiter: "Jupiter", claude: "Claude", bumpwise: "Bumpwise Traders" };

/** "+23%", "−8.4%": a move, signed, one decimal under 10%. */
export function movePct(n: number) {
  const a = Math.abs(n);
  if (a < 0.05) return "0%";
  const v = a < 10 ? a.toFixed(1).replace(/\.0$/, "") : Math.round(a).toString();
  return `${n < 0 ? "−" : "+"}${v}%`;
}

/** "15 min", "2 h", "3 days": the window a move happened in. */
export function windowText(minutes: number) {
  if (minutes < 60) return `${Math.round(minutes)} min`;
  const h = minutes / 60;
  if (h < 48) return `${Number.isInteger(h) ? h : h.toFixed(1)} h`;
  return `${Math.round(h / 24)} days`;
}

/** "$0.0041", "$1.81", "$251.10": a USD price, with enough digits for small tokens. */
export function usd(n: number) {
  if (n >= 1) return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (n >= 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toPrecision(3)}`;
}

/** What woke an event run, in a few words: "MOSSY +23% in 15 min". */
export const eventText = (e: { symbol?: string; mint: string; changePct: number; windowMinutes: number }) =>
  `${e.symbol ?? shortAddr(e.mint)} ${movePct(e.changePct)} in ${windowText(e.windowMinutes)}`;

// ---------------------------------------------------------------------------------------------- money, in dollars
// One way to write every amount: dollars next to every token amount, a real minus sign, "<$0.01" under a cent, no
// cents from $10,000 up, one decimal on percents. Tickers are set in monospace by the components that show them.

const MINUS = "−";
const has = (n: number | null | undefined): n is number => n !== null && n !== undefined && Number.isFinite(n);

/** "$1,234.56", "$12,345", "<$0.01", "−$118.20"; "—" when there is no number. */
export function money(n: number | null | undefined): string {
  if (!has(n)) return "—";
  const a = Math.abs(n);
  const sign = n < 0 ? MINUS : "";
  if (a === 0) return "$0.00";
  if (a < 0.01) return `${sign}<$0.01`;
  if (a >= 10_000) return `${sign}$${Math.round(a).toLocaleString("en-US")}`;
  return `${sign}$${a.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** A change in dollars, always signed: "+$6.00", "−$118.20", "$0.00". */
export function signedMoney(n: number | null | undefined): string {
  if (!has(n)) return "—";
  const m = money(n);
  return n > 0 && m !== "$0.00" ? `+${m}` : m;
}

/** A percent change, signed, one decimal: "+3.8%", "−12.0%", "0.0%". */
export function pct(n: number | null | undefined, digits = 1): string {
  if (!has(n)) return "—";
  const r = Math.abs(n).toFixed(digits);
  if (Number(r) === 0) return `${(0).toFixed(digits)}%`;
  return `${n < 0 ? MINUS : "+"}${r}%`;
}

/** A token amount as people read it: "6.2M", "1,840", "21.4", "0.0412", "0.000012". */
export function tokenAmount(n: number | null | undefined): string {
  if (!has(n)) return "—";
  const a = Math.abs(n);
  const sign = n < 0 ? MINUS : "";
  if (a === 0) return "0";
  if (a >= 1e9) return `${sign}${(a / 1e9).toFixed(a >= 1e10 ? 0 : 1).replace(/\.0$/, "")}B`;
  if (a >= 1e6) return `${sign}${(a / 1e6).toFixed(a >= 1e7 ? 0 : 1).replace(/\.0$/, "")}M`;
  if (a >= 1000) return `${sign}${Math.round(a).toLocaleString("en-US")}`;
  if (a >= 1) return `${sign}${a.toLocaleString("en-US", { maximumFractionDigits: 4 })}`;
  return `${sign}${a.toLocaleString("en-US", { maximumSignificantDigits: 3 })}`;
}

/** "300 JUP ($102.30)"; just "300 JUP" when there is no price. */
export function tokenUsd(amount: number, symbol: string, usd: number | null | undefined): string {
  const t = `${tokenAmount(amount)} ${symbol}`;
  return has(usd) ? `${t} (${money(usd)})` : t;
}

/** "0.041 SOL ($2.36)" from lamports and SOL's price; the dollars are left out when the price is unknown. */
export function solUsd(lamports: number, solPriceUsd: number | null | undefined): string {
  const s = lamports / LAMPORTS;
  const t = `${s.toLocaleString("en-US", s >= 1 ? { maximumFractionDigits: 3 } : { maximumSignificantDigits: 3 })} SOL`;
  return has(solPriceUsd) && solPriceUsd > 0 ? `${t} (${money(s * solPriceUsd)})` : t;
}

/** "up", "down" or "flat", for colouring a change. */
export const toneOf = (n: number | null | undefined) => (!has(n) ? "flat" : n > 0.05 ? "up" : n < -0.05 ? "down" : "flat");

/** A line that only restates the wallet's total ("Your wallet is $283.52."): the page already leads with it. */
const justTheTotal = (l: string) => /^your wallet is \$[\d,]+(\.\d+)?\.?$/i.test(l.trim());

/** The brief's lines, at most three, without repeats or a bare restatement of the total. */
export function briefLines(lines: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const l of lines) {
    const k = l.trim().toLowerCase();
    if (!k || seen.has(k) || justTheTotal(l)) continue;
    seen.add(k);
    out.push(l.trim());
    if (out.length === 3) break;
  }
  return out;
}

