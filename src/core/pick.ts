// Picking accounts on a cleanup card before it is signed.
import type { Card } from "./types";

/**
 * The accounts the person picked from a cleanup card. Only accounts already on the card count; the selection can only
 * narrow what the card proposed, never add to it. Returns the narrowed card, or an error message.
 */
export function narrowCard(card: Card, selected: string[] | undefined): { card: Card } | { error: string } {
  if (selected === undefined) return { card };
  if (card.action.type !== "close_accounts") return { error: "only a cleanup card lets you pick accounts" };
  const want = new Set(selected);
  const accounts = card.action.accounts.filter((a) => want.has(a.account));
  if (!accounts.length) return { error: "pick at least one account" };
  if (accounts.length !== want.size) return { error: "you picked an account that isn't on this card" };
  return { card: { ...card, action: { ...card.action, accounts } } };
}
