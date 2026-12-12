// Plain wording used when Claude is unavailable, over its cap, or twice wrote something the validator refused. Built
// from facts only (their labels and code-formatted displays), so every number still traces back to a call. On someone
// else's wallet (an example, a read-only look) the words are about "this wallet", never "you", and say what is true of
// it rather than what to do: its reader can't act on it.
import type { Candidate, CardKind, CardViewer, Fact } from "./types";
import { cleanName, cleanQuote, cleanSymbol, cleanText } from "./sanitize";

export function tokenLabel(c: Pick<Candidate, "subject">): string {
  return cleanSymbol(c.subject.symbol) || cleanName(c.subject.name) || "";
}

const firstOf = (facts: Fact[], unit: Fact["unit"]) => facts.find((f) => f.unit === unit);

const TITLES: Record<CardKind, (c: Candidate, token: string) => string> = {
  reclaim: (c) => {
    // With a remainder the first SOL fact is the total in every closable account, the second what this transaction
    // returns (detectors/reclaim.ts): the title names both, so it never promises the total from one signature.
    const [sol, batch] = c.facts.filter((f) => f.unit === "sol");
    if (sol && batch && c.remainder && c.remainder > 0) return `Reclaim ${batch.display} of ${sol.display}`;
    return sol ? `Reclaim ${sol.display}` : "Reclaim SOL from unused accounts";
  },
  revoke: (_c, t) => (t ? `Revoke a forgotten approval on ${t}` : "Revoke a forgotten approval"),
  exit: (_c, t) => `Exit ${t || "a decaying position"} to USDC`,
  trim: (_c, t) => `Take some profit on ${t || "a winner"}`,
  insight: (_c, t) => `Why ${t || "one of your tokens"} moved`,
  order: (_c, t) => (t ? `Your standing order on ${t} tripped` : "One of your standing orders tripped"),
  rwa: (_c, t) => `${t || "Your tokenized asset"}: a closer look`,
};

/** The same titles for someone else's wallet: what is true of it, never an instruction. */
const TITLES_OTHER: Record<CardKind, (c: Candidate, token: string) => string> = {
  reclaim: (c) => {
    const sol = firstOf(c.facts, "sol"); // the total in every closable account, also when one transaction can't hold them all
    return sol ? `${sol.display} sits in unused accounts` : "SOL sits in unused accounts";
  },
  revoke: (_c, t) => (t ? `A forgotten approval on ${t}` : "A forgotten approval"),
  exit: (_c, t) => `Warning signs on ${t || "a position"}`,
  trim: (_c, t) => `${t || "A holding"} is well up since it was bought`,
  insight: (_c, t) => `Why ${t || "one of its tokens"} moved`,
  order: (_c, t) => (t ? `A standing order on ${t} tripped` : "A standing order tripped"),
  rwa: (_c, t) => `${t || "A tokenized asset"}: a closer look`,
};

const LEADS: Record<CardKind, string> = {
  reclaim: "Close accounts you no longer use and get back the small SOL deposit each one holds.",
  revoke: "Someone else can still move these tokens.",
  exit: "Several warning signs line up on this position.",
  trim: "This position has grown well past where you bought it.",
  insight: "Something moved in your wallet, so I looked into it.",
  order: "You asked me to watch for this.",
  rwa: "This token stands for a real-world asset.",
};

const LEADS_OTHER: Record<CardKind, string> = {
  reclaim: "Closing accounts this wallet no longer uses would return the small SOL deposit each one holds.",
  revoke: LEADS.revoke,
  exit: LEADS.exit,
  trim: "This position has grown well past where it was bought.",
  insight: "Something moved in this wallet, so I looked into it.",
  order: "Its owner asked me to watch for this.",
  rwa: LEADS.rwa,
};

export function templateCard(c: Candidate, viewer: CardViewer = "owner"): { title: string; body: string } {
  const token = tokenLabel(c);
  const titles = viewer === "other" ? TITLES_OTHER : TITLES;
  const leads = viewer === "other" ? LEADS_OTHER : LEADS;
  // A case file reads best as its own first finding, then where to look.
  if (c.kind === "insight" && c.caseFile) {
    const price = c.caseFile.sections.find((x) => x.id === "price" && x.status === "ok");
    const checked = c.caseFile.sections.filter((x) => x.status === "ok" && x.id !== "price").map((x) => x.id);
    const lead = price ? cleanQuote(price.finding, 220) : leads.insight; // keeps "from $1.20 to $1.42"
    const tail = checked.length ? ` I checked its ${checked.join(", ").replace(/, ([^,]*)$/, " and $1")}; the case file below has what I found.` : "";
    return { title: titles.insight(c, token), body: `${lead}${tail}` };
  }
  const facts = c.facts
    .slice(0, 2)
    .map((f) => `${cleanText(f.label, 80)}: ${f.display}`)
    .join(". ");
  const more = c.remainder && c.remainder > 0 ? ` ${c.remainder} more next run.` : "";
  return { title: titles[c.kind](c, token), body: `${leads[c.kind]}${facts ? ` ${facts}.` : ""}${more}` };
}

export function templateHeadline(cards: number, skipped = 0, leftOutByMemory = 0): string {
  const main = cards === 0 ? "Nothing needs you this hour" : `${cards} thing${cards === 1 ? "" : "s"} worth your time`;
  const parts = [main];
  if (leftOutByMemory > 0) parts.push(`${leftOutByMemory} left out as you asked`);
  if (skipped > 0) parts.push(`${skipped} token${skipped === 1 ? "" : "s"} skipped`);
  return parts.join("; ");
}
