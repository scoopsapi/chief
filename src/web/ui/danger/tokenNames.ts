// A plan's token names on the page, from what the plan state already carries: the names the desk kept from its token
// checks (PlanState.buyTokens, no new read), then what the account holds or has held (its balances, positions and
// journal). A token the plan may buy is named whether or not the plan holds it now. Null when none of these knows it:
// only then does the page say "No name found" (or show the short address).
import type { PlanState } from "../../../core/follow/contract";
import { shortAddr } from "../format";

export type Named = { symbol: string | null; name: string | null };
export type TokenNames = (mint: string) => Named | null;

type Sources = Partial<Pick<PlanState, "buyTokens" | "vaultBalances" | "positions" | "journal">>;

export function tokenNames(state: Sources | null | undefined, extra: Record<string, Named> = {}): TokenNames {
  const known = new Map<string, Named>();
  const add = (mint: string, symbol: string | null | undefined, name: string | null | undefined = null) => {
    const had = known.get(mint);
    if (!symbol && !name) return;
    known.set(mint, { symbol: had?.symbol ?? symbol ?? null, name: had?.name ?? name ?? null });
  };
  for (const [m, n] of Object.entries(extra)) add(m, n.symbol, n.name);
  for (const t of state?.buyTokens ?? []) add(t.mint, t.symbol, t.name);
  for (const b of state?.vaultBalances ?? []) add(b.mint, b.symbol);
  for (const p of state?.positions ?? []) add(p.mint, p.symbol);
  for (const j of state?.journal ?? []) add(j.mint, j.symbol);
  return (mint) => known.get(mint) ?? null;
}

/** The symbol to show for a token, or its short address when no name is known. */
export const symbolOr = (names: TokenNames, mint: string) => names(mint)?.symbol ?? shortAddr(mint);
