// A card that is kept from an earlier look (nothing material changed, so Claude was not asked again) used to keep that
// look's figures in its sentence too: "worth $101.98" above a sale line that said $94.85, because the sale line is
// worked out again each look (core/cardSale.ts) and the sentence was not. Here the kept card's sentence and facts are
// filled again from this look's candidate: Claude's wording is reused with its blanks (Card.fill), and plain wording is
// written again by the same template. The words stay; only the figures move. Display only: the card's action, its
// simulation and its status are never touched.
//
// A card is left exactly as it is when this look has no candidate for it, when the candidate's facts are not the same
// list (same ids, labels and units, in order: so {f3} still means what it meant), when a fact's words changed and not
// only its figures ("2.4% above" to "2.4% below": the sentence around it was written for the first), when its wording
// has a blank this look can't fill, when a card worded by Claude was saved before blanks were kept, or when it is about
// one moment (an insight with its case file, an order).
import { fill, PLACEHOLDER } from "./decide";
import { templateCard } from "./templates";
import type { Candidate, Card, CardViewer, Fact } from "./types";

/** A fact's display with its figures blanked: "$101.98" and "$94.85" are both "$#"; "2.4% above" and "2.4% below" differ. */
export const wordsOfDisplay = (display: string) => display.replace(/\d[\d.,]*[KMBT]?/g, "#");

const sameList = (a: Fact[], b: Fact[]) =>
  a.length === b.length && a.every((f, i) => f.id === b[i].id && f.label === b[i].label && f.unit === b[i].unit && wordsOfDisplay(f.display) === wordsOfDisplay(b[i].display));

/** Kinds whose figures follow the wallet as it is now. An insight or an order is about one moment and keeps its own. */
const FOLLOWS_THE_LOOK: ReadonlySet<Card["kind"]> = new Set(["revoke", "exit", "rwa", "reclaim", "trim"]);

export function refreshCards(cards: Card[], candidates: Candidate[], viewer: CardViewer = "owner"): Card[] {
  const byId = new Map(candidates.map((c) => [c.id, c]));
  return cards.map((card) => {
    if (card.status !== "open" || !FOLLOWS_THE_LOOK.has(card.kind) || card.caseFile || card.orderId) return card;
    const c = byId.get(card.candidateId);
    if (!c || c.kind !== card.kind || !sameList(card.facts, c.facts)) return card;
    if (card.wording === "template") {
      const t = templateCard(c, viewer);
      return { ...card, title: t.title, body: t.body, facts: c.facts };
    }
    if (!card.fill) return card;
    const values: Record<string, string> = { ...card.fill.fixed };
    for (const f of c.facts) values[f.id] = f.display;
    for (const m of `${card.fill.title} ${card.fill.body}`.matchAll(PLACEHOLDER)) if (typeof values[m[1]] !== "string" || !values[m[1]]) return card;
    return { ...card, title: fill(card.fill.title, values), body: fill(card.fill.body, values), facts: c.facts };
  });
}

/** True when every open card Claude worded has its blanks kept, so a kept card can follow each look's figures. */
export const canRefresh = (cards: Card[]) => cards.every((c) => c.status !== "open" || c.wording !== "claude" || !FOLLOWS_THE_LOOK.has(c.kind) || !!c.fill);
