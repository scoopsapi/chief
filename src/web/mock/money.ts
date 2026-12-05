// The Danger Zone samples' money record (?mock=1): put in, taken out, now worth, and the deposits and withdrawals the
// chart marks, kept the way the desk keeps them (src/core/follow/desk.ts): money moved never counts as a gain.
import type { AccountMoney, JournalEntry, Transfer } from "../../core/follow/contract";
import { USDC_MINT } from "../../core/jupiter";

type WithMoney = { money?: AccountMoney | null; transfers?: Transfer[]; vaultValue: { at: string; usd: number }[]; journal: JournalEntry[] };

export function moneyOf(putInUsd: number, takenOutUsd: number, series: { usd: number }[], estimated = false): AccountMoney {
  const nowUsd = series.length ? series[series.length - 1].usd : null;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return { putInUsd, takenOutUsd, nowUsd, gainUsd: nowUsd === null ? null : r2(nowUsd - putInUsd + takenOutUsd), estimated, unpricedOut: false };
}

/** A landed deposit or withdrawal: the money record, the chart's mark, a journal row, and a value point at once. */
export function withTransfer<S extends WithMoney>(s: S, t: { kind: "deposit" | "withdrawal"; usd: number | null; mint: string; amountRaw: string; signature: string; symbol: string | null }, valueDelta: number): S {
  const at = new Date().toISOString();
  const m = s.money ?? moneyOf(0, 0, s.vaultValue);
  const putIn = m.putInUsd + (t.kind === "deposit" ? (t.usd ?? 0) : 0);
  const out = m.takenOutUsd + (t.kind === "withdrawal" ? (t.usd ?? 0) : 0);
  const last = s.vaultValue.length ? s.vaultValue[s.vaultValue.length - 1].usd : 0;
  const series = [...s.vaultValue, { at, usd: Math.round((last + valueDelta) * 100) / 100 }];
  const what = t.mint === USDC_MINT ? `$${(t.usd ?? 0).toFixed(2)} of USDC` : `${t.symbol ?? "tokens"}${t.usd === null ? "" : ` (about $${t.usd.toFixed(2)})`}`;
  const row: JournalEntry = { ticketId: `money:${t.kind}:${t.signature}`, tradeSeq: 0, action: "STORE", side: null, state: "landed", at, mint: t.mint, symbol: t.symbol, usd: t.usd, signature: t.signature, why: t.kind === "deposit" ? `You added ${what}.` : `You withdrew ${what} to your wallet.`, transfer: t.kind };
  return { ...s, vaultValue: series, money: moneyOf(putIn, out, series, m.estimated), transfers: [...(s.transfers ?? []), { at, kind: t.kind, usd: t.usd, mint: t.mint, amountRaw: t.amountRaw, signature: t.signature, state: "landed" }], journal: [row, ...s.journal] };
}
