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

export const SOURCE_TAG: Record<string, string> = { coingecko: "CG", helius: "HEL", jupiter: "JUP", claude: "AI" };
export const SOURCE_NAME: Record<string, string> = { coingecko: "CoinGecko", helius: "Helius", jupiter: "Jupiter", claude: "Claude" };
