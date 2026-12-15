// A card kept from an earlier look shows this look's figures (core/cardRefresh.ts). Seen live on Dec 15 on an example
// wallet: "This wallet's DODO is worth $101.98" above "A sale of 31M DODO ($94.85)", because the sale line was worked
// out again each look and the sentence was not. The words are kept; the figures and the facts behind them move. The
// card's action, simulation, id and status never change.
import { describe, expect, it } from "vitest";
import { canRefresh, refreshCards, wordsOfDisplay } from "../src/core/cardRefresh";
import { cardSale } from "../src/core/cardSale";
import { materialKey } from "../src/core/checkin";
import { buildCtx, validateInbox, type DecideInput } from "../src/core/decide";
import { exit } from "../src/core/detectors/exit";
import { holdingRows } from "../src/core/portfolio";
import { templateCard } from "../src/core/templates";
import { DEFAULT_THRESHOLDS as T, type Candidate, type Card, type CardViewer } from "../src/core/types";
import { info, JUP, poolOf, snapshot } from "./support/wallet";

const THEN = "2026-12-14T12:00:00.000Z";
const NOW = "2026-12-15T21:00:00.000Z";

/** A wallet whose JUP shows two warning signs, at a given JUP price and time. */
const look = (priceUsd: number, asOf: string, viewer: CardViewer = "other") => {
  const s = { ...snapshot([{ label: "jup", mint: JUP.mint, amount: 500_000_000n }], { markets: [{ ...JUP, priceUsd }], pools: [poolOf(JUP)], info: [info(JUP.mint, { mintAuthority: "yes", top10Pct: 75 })] }), asOf };
  const candidate = exit(s, T, viewer).candidates[0];
  return { s, candidate };
};
const worthId = (c: Candidate) => c.facts.find((f) => /is worth now, at CoinGecko's price$/.test(f.label))!.id;
const top10Id = (c: Candidate) => c.facts.find((f) => f.unit === "pct" && f.value === 75)!.id;

/** The card Claude's wording makes for a candidate, as decide makes it (validateInbox, then the card). */
const claudeCard = (c: Candidate, viewer: CardViewer = "other"): Card => {
  const ctx = buildCtx({ candidates: [c], memory: [], portfolio: { valueUsd: 100, tokens: 1, skipped: 0, callIds: [], asOf: THEN }, viewer, deps: {} as DecideInput["deps"] }, new Date(THEN));
  const whose = viewer === "other" ? "This wallet's" : "Your";
  const r = validateInbox({ headline: "{cards} worth a look", cards: [{ candidate_id: "c1", title: "{token} shows warning signs", body: `${whose} {token} is worth {${worthId(c)}}. The biggest ten holders own {${top10Id(c)}} of it.` }], left_out: [] }, ctx);
  if (!r.ok) throw new Error(r.reasons.join("; "));
  const w = r.value.cards[0];
  return { id: "card-1", candidateId: c.id, kind: c.kind, title: w.title, body: w.body, facts: c.facts, action: c.action, severity: c.severity, status: "open", wording: "claude", fill: w.fill, createdAt: THEN, updatedAt: THEN, simulation: { ok: true, unitsConsumed: 1, at: THEN } };
};
const dollarsIn = (text: string) => text.match(/\$[\d,]+(?:\.\d+)?/g) ?? [];

describe("a kept card shows this look's figures", () => {
  it("the test wallet raises the same exit card at both prices, and only its dollar facts differ", () => {
    const a = look(0.22, THEN).candidate;
    const b = look(0.2, NOW).candidate;
    expect(a.kind).toBe("exit");
    expect(b.id).toBe(a.id);
    expect(materialKey(b.id, b.facts)).toBe(materialKey(a.id, a.facts)); // so Claude is not asked again
    expect(a.facts.find((f) => f.id === worthId(a))!.display).toBe("$110.00");
    expect(b.facts.find((f) => f.id === worthId(b))!.display).toBe("$100.00");
  });

  it("Claude's wording is kept with its blanks, and the kept card's sentence follows the new price", () => {
    const then = look(0.22, THEN);
    const card = claudeCard(then.candidate);
    expect(card.body).toBe("This wallet's JUP is worth $110.00. The biggest ten holders own 75% of it.");
    expect(card.fill).toEqual({ title: "{token} shows warning signs", body: `This wallet's {token} is worth {${worthId(then.candidate)}}. The biggest ten holders own {${top10Id(then.candidate)}} of it.`, fixed: { token: "JUP" } });

    const now = look(0.2, NOW);
    const [kept] = refreshCards([card], [now.candidate], "other");
    expect(kept.body).toBe("This wallet's JUP is worth $100.00. The biggest ten holders own 75% of it.");
    expect(kept.title).toBe("JUP shows warning signs");
    expect(kept.facts).toEqual(now.candidate.facts);
    expect(kept.facts.every((f) => f.asOf === NOW)).toBe(true);
    // Only the words' figures and the facts moved.
    const { title: _t, body: _b, facts: _f, ...rest } = kept;
    const { title: _t2, body: _b2, facts: _f2, ...before } = card;
    expect(rest).toEqual(before);
  });

  it("the sentence and the sale line under it say the same dollars after the same look (the Dec 15 mismatch)", () => {
    const card = claudeCard(look(0.22, THEN).candidate);
    const now = look(0.2, NOW);
    const rows = holdingRows(now.s);
    // Before: the sentence from the first look, the sale line from this one.
    expect(dollarsIn(card.body)).toEqual(["$110.00"]);
    expect(cardSale(card, now.s, rows)!.usd).toBeCloseTo(100, 6);
    // After: both from this look.
    const [kept] = refreshCards([card], [now.candidate], "other");
    expect(dollarsIn(kept.body)).toEqual(["$100.00"]);
    expect(cardSale(kept, now.s, rows)!.usd).toBeCloseTo(100, 6);
  });

  it("plain (template) wording is written again by the same template", () => {
    for (const viewer of ["owner", "other"] as const) {
      const then = look(0.22, THEN, viewer).candidate;
      const t = templateCard(then, viewer);
      const card: Card = { id: "card-2", candidateId: then.id, kind: "exit", title: t.title, body: t.body, facts: then.facts, action: then.action, severity: then.severity, status: "open", wording: "template", createdAt: THEN, updatedAt: THEN };
      const now = look(0.2, NOW, viewer).candidate;
      const [kept] = refreshCards([card], [now], viewer);
      expect({ title: kept.title, body: kept.body }).toEqual(templateCard(now, viewer));
      expect(kept.facts).toEqual(now.facts);
      expect(kept.id).toBe("card-2");
    }
  });

  it("the owner's card keeps its own words (you, your)", () => {
    const card = claudeCard(look(0.22, THEN, "owner").candidate, "owner");
    const [kept] = refreshCards([card], [look(0.2, NOW, "owner").candidate], "owner");
    expect(kept.body).toBe("Your JUP is worth $100.00. The biggest ten holders own 75% of it.");
  });
});

describe("a card is left exactly as it is when it can't be filled safely", () => {
  const then = look(0.22, THEN).candidate;
  const now = look(0.2, NOW).candidate;
  const card = claudeCard(then);

  it("no candidate for it at this look", () => {
    expect(refreshCards([card], [], "other")[0]).toBe(card);
    expect(refreshCards([card], [{ ...now, id: "exit:another" }], "other")[0]).toBe(card);
  });

  it("the candidate's facts are not the same list (a fact added, a label or a unit changed, an id moved)", () => {
    const extra = { ...now, facts: [...now.facts, { ...now.facts[0], id: `f${now.facts.length + 1}` }] };
    const relabelled = { ...now, facts: now.facts.map((f, i) => (i === 0 ? { ...f, label: "something else" } : f)) };
    const reunit = { ...now, facts: now.facts.map((f, i) => (i === 0 ? { ...f, unit: "pct" as const } : f)) };
    const swapped = { ...now, facts: [now.facts[1], now.facts[0], ...now.facts.slice(2)] };
    for (const c of [extra, relabelled, reunit, swapped]) expect(refreshCards([card], [c], "other")[0]).toBe(card);
  });

  it("a fact whose words changed, not only its figures: \"2.4% above\" must never be filled with \"2.4% below\"", () => {
    expect(wordsOfDisplay("$101.98")).toBe(wordsOfDisplay("$94.85"));
    expect(wordsOfDisplay("$1,101.98")).toBe(wordsOfDisplay("$94.85"));
    expect(wordsOfDisplay("31M JUP")).toBe(wordsOfDisplay("950.5K JUP"));
    expect(wordsOfDisplay("0.0267 SOL")).toBe(wordsOfDisplay("1.2 SOL"));
    expect(wordsOfDisplay("75%")).toBe(wordsOfDisplay("73.4%"));
    expect(wordsOfDisplay("2.4% above")).not.toBe(wordsOfDisplay("2.4% below"));
    expect(wordsOfDisplay("2.4% above")).not.toBe(wordsOfDisplay("the same, within 0.1%"));
    expect(wordsOfDisplay("31M JUP")).not.toBe(wordsOfDisplay("31M WIF"));
    expect(wordsOfDisplay("$5.00")).not.toBe(wordsOfDisplay("\u2212$5.00"));

    const id = top10Id(then);
    const above = { ...card, facts: card.facts.map((f) => (f.id === id ? { ...f, display: "2.4% above" } : f)) };
    const below = { ...now, facts: now.facts.map((f) => (f.id === id ? { ...f, value: -2.4, display: "2.4% below" } : f)) };
    expect(refreshCards([above], [below], "other")[0]).toBe(above);
    // The same words with another figure are filled.
    const stillAbove = { ...now, facts: now.facts.map((f) => (f.id === id ? { ...f, value: 1.1, display: "1.1% above" } : f)) };
    expect(refreshCards([above], [stillAbove], "other")[0].body).toBe("This wallet's JUP is worth $100.00. The biggest ten holders own 1.1% above of it.");
    // Plain wording too.
    const plain = { ...above, wording: "template" as const, fill: undefined };
    expect(refreshCards([plain], [below], "other")[0]).toBe(plain);
  });

  it("a card Claude worded before blanks were kept, and a blank this look can't fill", () => {
    const { fill: _f, ...old } = card;
    expect(refreshCards([old], [now], "other")[0]).toBe(old);
    const stray = { ...card, fill: { ...card.fill!, body: `${card.fill!.body} {m1}` } };
    expect(refreshCards([stray], [now], "other")[0]).toBe(stray);
    const empty = { ...now, facts: now.facts.map((f) => (f.id === worthId(now) ? { ...f, display: "" } : f)) };
    expect(refreshCards([card], [empty], "other")[0]).toBe(card);
  });

  it("a card that is not open, an insight with its case file, an order, another kind for the same id", () => {
    for (const status of ["signed", "rejected", "expired", "failed"] as const) {
      const c = { ...card, status };
      expect(refreshCards([c], [now], "other")[0]).toBe(c);
    }
    const insight = { ...card, kind: "insight" as const };
    expect(refreshCards([insight], [{ ...now, kind: "insight" }], "other")[0]).toBe(insight);
    const order = { ...card, orderId: "o1" };
    expect(refreshCards([order], [now], "other")[0]).toBe(order);
    expect(refreshCards([card], [{ ...now, kind: "trim" }], "other")[0]).toBe(card);
  });

  it("never touches the action, the simulation or the card's id, whatever the candidate says", () => {
    const odd = { ...now, action: { ...now.action, amountRaw: "1" } as Candidate["action"], severity: "low" as const };
    const [kept] = refreshCards([card], [odd], "other");
    expect(kept.action).toBe(card.action);
    expect(kept.simulation).toBe(card.simulation);
    expect(kept.severity).toBe(card.severity);
    expect(kept.id).toBe(card.id);
  });
});

describe("what is kept with the card", () => {
  it("only the fixed values its wording uses: a memory rule's words stay out of a card that doesn't cite them", () => {
    const c = look(0.22, THEN).candidate;
    const memory = [{ key: "note:one", value: null, why: "the person said to leave small things alone", createdAt: THEN }] as unknown as Parameters<typeof buildCtx>[0]["memory"];
    const ctx = buildCtx({ candidates: [c], memory, portfolio: { valueUsd: 100, tokens: 1, skipped: 0, callIds: [], asOf: THEN }, viewer: "other", deps: {} as DecideInput["deps"] }, new Date(THEN));
    const r = validateInbox({ headline: "{cards} worth a look", cards: [{ candidate_id: "c1", title: "Warning signs", body: `It is worth {${worthId(c)}}.` }], left_out: [] }, ctx);
    if (!r.ok) throw new Error(r.reasons.join("; "));
    expect(r.value.cards[0].fill).toEqual({ title: "Warning signs", body: `It is worth {${worthId(c)}}.`, fixed: {} });
  });
});

describe("cards saved before blanks were kept are decided once more", () => {
  const card = claudeCard(look(0.22, THEN).candidate);
  const { fill: _f, ...old } = card;
  it("canRefresh is false only for an open card Claude worded, of a kind that follows the look, with no blanks kept", () => {
    expect(canRefresh([])).toBe(true);
    expect(canRefresh([card])).toBe(true);
    expect(canRefresh([old])).toBe(false);
    expect(canRefresh([card, old])).toBe(false);
    expect(canRefresh([{ ...old, wording: "template" }])).toBe(true);
    expect(canRefresh([{ ...old, status: "rejected" }])).toBe(true);
    expect(canRefresh([{ ...old, kind: "insight" }])).toBe(true);
    expect(canRefresh([{ ...old, kind: "order" }])).toBe(true);
  });
});
