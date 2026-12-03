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
