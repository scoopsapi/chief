// Plain wording used when Claude is unavailable, over its cap, or twice wrote something the validator refused. Built
// from facts only (their labels and code-formatted displays), so every number still traces back to a call.
import type { Candidate, CardKind, Fact } from "./types";
import { cleanName, cleanQuote, cleanSymbol, cleanText } from "./sanitize";

export function tokenLabel(c: Pick<Candidate, "subject">): string {
  return cleanSymbol(c.subject.symbol) || cleanName(c.subject.name) || "";
}

const firstOf = (facts: Fact[], unit: Fact["unit"]) => facts.find((f) => f.unit === unit);

const TITLES: Record<CardKind, (c: Candidate, token: string) => string> = {
  reclaim: (c) => {
    const sol = firstOf(c.facts, "sol");
    return sol ? `Reclaim ${sol.display}` : "Reclaim SOL from unused accounts";
  },
  revoke: (_c, t) => (t ? `Revoke a forgotten approval on ${t}` : "Revoke a forgotten approval"),
  exit: (_c, t) => `Exit ${t || "a decaying position"} to USDC`,
  trim: (_c, t) => `Take some profit on ${t || "a winner"}`,
  insight: (_c, t) => `Why ${t || "one of your tokens"} moved`,
  order: (_c, t) => (t ? `Your standing order on ${t} tripped` : "One of your standing orders tripped"),
  rwa: (_c, t) => `${t || "Your tokenized asset"}: a closer look`,
};

const LEADS: Record<CardKind, string> = {
  reclaim: "Close accounts you no longer use and get their rent back.",
  revoke: "Someone else can still move these tokens.",
  exit: "Several warning signs line up on this position.",
  trim: "This position has grown well past where you bought it.",
  insight: "Something moved in your wallet, so I looked into it.",
  order: "You asked me to watch for this.",
  rwa: "This token stands for a real-world asset.",
};

export function templateCard(c: Candidate): { title: string; body: string } {
  const token = tokenLabel(c);
  // A case file reads best as its own first finding, then where to look.
  if (c.kind === "insight" && c.caseFile) {
    const price = c.caseFile.sections.find((x) => x.id === "price" && x.status === "ok");
    const checked = c.caseFile.sections.filter((x) => x.status === "ok" && x.id !== "price").map((x) => x.id);
    const lead = price ? cleanQuote(price.finding, 220) : LEADS.insight; // keeps "from $1.20 to $1.42"
    const tail = checked.length ? ` I checked its ${checked.join(", ").replace(/, ([^,]*)$/, " and $1")}; the case file below has what I found.` : "";
    return { title: TITLES.insight(c, token), body: `${lead}${tail}` };
  }
  const facts = c.facts
    .slice(0, 2)
    .map((f) => `${cleanText(f.label, 80)}: ${f.display}`)
    .join(". ");
  const more = c.remainder && c.remainder > 0 ? ` ${c.remainder} more next run.` : "";
  return { title: TITLES[c.kind](c, token), body: `${LEADS[c.kind]}${facts ? ` ${facts}.` : ""}${more}` };
}

export function templateHeadline(cards: number, skipped = 0, leftOutByMemory = 0): string {
  const main = cards === 0 ? "Nothing needs you this hour" : `${cards} thing${cards === 1 ? "" : "s"} worth your time`;
  const parts = [main];
  if (leftOutByMemory > 0) parts.push(`${leftOutByMemory} left out as you asked`);
  if (skipped > 0) parts.push(`${skipped} token${skipped === 1 ? "" : "s"} skipped`);
  return parts.join("; ");
}
