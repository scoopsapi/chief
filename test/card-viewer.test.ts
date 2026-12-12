// Cards on someone else's wallet (an example, a read-only look) speak about "this wallet", never "you", and never tell
// their reader what to do: the detectors' fact labels, the plain template wording, the decide prompt and its check, the
// card's dollar line. The owner's own cards keep today's words exactly, and their decide fingerprint is what it was, so
// no owner's cards are decided again because of this. Seen live on Dec 12 on the tokenized-stocks example: "Your SPYx is
// priced 1.0% above CoinGecko's price while the US market is closed... consider whether to switch."
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { CallLog } from "../src/core/calls";
import { materialKey } from "../src/core/checkin";
import type { ClaudeBudget } from "../src/core/costs";
import { buildCtx, CARD_WORDS_OTHER, decide, decideFingerprintText, otherVoice, SYSTEM_PROMPT, SYSTEM_PROMPT_OTHER, validateInbox, YOU, type AnthropicLike, type CgLike, type DecideInput } from "../src/core/decide";
import { runDetectors } from "../src/core/detectors";
import { rwa } from "../src/core/detectors/rwa";
import type { RwaDetail } from "../src/core/rwa";
import { templateCard } from "../src/core/templates";
import { DEFAULT_THRESHOLDS as T, type Candidate, type CardKind, type WalletSnapshot } from "../src/core/types";
import { cardMoney } from "../src/web/ui/cardMoney";
import { addr, info, JUP, market, poolOf, snapshot, WIF } from "./support/wallet";

const AS_OF = "2026-12-05T17:00:00.000Z"; // a Saturday: the US market is closed
const delegate = addr("drainer");

/** One wallet that raises a reclaim (empty accounts), a revoke (approvals) and an exit (JUP, two warning signs). */
const wallet = () =>
  snapshot(
    [
      ...Array.from({ length: 3 }, (_, i) => ({ label: `empty-${i}`, mint: addr(`empty-mint-${i}`) })),
      { label: "wif-approved", mint: WIF.mint, amount: 100_000_000n, delegate, delegatedAmount: 50_000_000n },
      { label: "jup", mint: JUP.mint, amount: 100_000_000n },
    ],
    { markets: [JUP, WIF], pools: [poolOf(JUP), poolOf(WIF)], info: [info(JUP.mint, { mintAuthority: "yes", top10Pct: 75 })] },
  );

const TSLAX = "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB";
/** A tokenized stock held while the US market is closed, 1.5% above CoinGecko's price, with a cheaper version elsewhere. */
const stockWallet = (): WalletSnapshot => {
  const detail: RwaDetail = {
    mint: TSLAX,
    rwaId: "tesla",
    name: "Tesla",
    kind: "stock",
    issuer: "xStocks",
    otherIssuers: [{ issuer: "Ondo Finance", network: "solana", mint: addr("ondo-tsla"), priceUsd: 99.5, volume24hUsd: 4_000_000 }],
    priceUsd: 101.5,
    referenceUsd: 100,
    callIds: ["cg-10", "cg-20", "cg-21", "cg-2"],
    issuerId: "xstocks-ecosystem",
    rwaSymbol: "tsla",
    listing: "us",
    referenceAt: AS_OF,
    calls: { issuer: ["cg-10"], asset: "cg-20", others: "cg-21", market: "cg-2" },
  };
  const s = snapshot([{ label: "tslax", mint: TSLAX, amount: 1_000_000n, decimals: 6 }], { markets: [{ ...market(TSLAX, "TSLAx", 101.5, 300_000, "TopPoo1"), name: "Tesla xStock" }] });
  return { ...s, asOf: AS_OF, rwa: { [TSLAX]: detail } };
};

const allCandidates = (viewer?: "owner" | "other") => {
  const s = wallet();
  const st = stockWallet();
  return [...(viewer ? runDetectors(s, T, viewer) : runDetectors(s, T)).candidates, ...(viewer ? rwa(st, T, viewer) : rwa(st, T)).candidates];
};
/** Everything about a candidate but its fact labels. */
const withoutLabels = (c: Candidate) => ({ ...c, facts: c.facts.map(({ label: _l, ...f }) => f) });

describe("the detectors' fact labels follow whose wallet it is", () => {
  it("the owner's labels are exactly as before (viewer left out or \"owner\"), and some of them say \"your\"", () => {
    const before = allCandidates();
    expect(allCandidates("owner")).toEqual(before);
    expect(before.map((c) => c.kind).sort()).toEqual(["exit", "reclaim", "revoke", "rwa"]);
    const labels = before.flatMap((c) => c.facts.map((f) => f.label));
    const has = (re: RegExp) => expect(labels.some((l) => re.test(l)), String(re)).toBe(true);
    has(/^what your JUP\b.* is worth now, at CoinGecko's price$/);
    has(/^amount of JUP\b.* you hold$/);
    has(/^what your TSLAx\b.* is worth now, at CoinGecko's price$/);
    expect(labels).toContain("a lower-priced token for Tesla from another company, among those that traded at least $10,000 in 24 hours");
    expect(labels.some((l) => /^SOL returned to you by closing 3 token accounts$/.test(l))).toBe(true);
    expect(labels.some((l) => /can move this much of your WIF\b/.test(l))).toBe(true);
  });

  it("someone else's: the same cards, facts and figures, every label about this wallet and none says you", () => {
    const owner = allCandidates("owner");
    const other = allCandidates("other");
    expect(other.map(withoutLabels)).toEqual(owner.map(withoutLabels));
    const labels = other.flatMap((c) => c.facts.map((f) => f.label));
    for (const l of labels) expect(l, l).not.toMatch(YOU);
    const has = (re: RegExp) => expect(labels.some((l) => re.test(l)), String(re)).toBe(true);
    has(/^what this wallet's JUP\b.* is worth now, at CoinGecko's price$/);
    has(/^amount of JUP\b.* this wallet holds$/);
    has(/^what this wallet's TSLAx\b.* is worth now, at CoinGecko's price$/);
    expect(labels).toContain("a lower-priced token for Tesla from another company, among those that traded at least $10,000 in 24 hours");
    expect(labels).toContain("SOL returned to this wallet by closing 3 token accounts");
    expect(labels.some((l) => /can move this much of this wallet's WIF\b/.test(l))).toBe(true);
    // The material key (what decides a new card or a re-decide) never reads a label: the same for both.
    expect(other.map((c) => materialKey(c.id, c.facts))).toEqual(owner.map((c) => materialKey(c.id, c.facts)));
  });
});

describe("the plain template wording", () => {
  const kinds: CardKind[] = ["reclaim", "revoke", "exit", "trim", "insight", "order", "rwa"];
  const sample = (kind: CardKind): Candidate => {
    const real = allCandidates("other").find((c) => c.kind === kind);
    return real ?? { id: `${kind}:x`, kind, subject: { mint: WIF.mint, symbol: "WIF" }, severity: "low", facts: [], action: { type: "none" }, reasonCodes: [] };
  };

  it("on someone else's wallet: no you or your, and nothing that reads as advice or an order, for every kind", () => {
    for (const k of kinds) {
      const t = templateCard(sample(k), "other");
      for (const [where, text] of [
        ["title", t.title],
        ["body", t.body],
      ] as const) {
        expect(text, `${k} ${where}: ${text}`).not.toMatch(YOU);
        expect(otherVoice(text, { viewer: "other" }, `${k} ${where}`)).toEqual([]);
      }
    }
    expect(templateCard(sample("exit"), "other").title).toBe("Warning signs on JUP");
    expect(templateCard(sample("revoke"), "other").title).toBe("A forgotten approval on WIF");
    expect(templateCard(sample("reclaim"), "other").title).toMatch(/^[\d.]+ SOL sits in unused accounts$/);
    expect(templateCard(sample("rwa"), "other").title).toBe("TSLAx: a closer look");
  });

  it("the owner's wording is unchanged", () => {
    const owner = allCandidates("owner");
    const t = (k: CardKind) => templateCard(owner.find((c) => c.kind === k)!);
    expect(t("exit").title).toBe("Exit JUP to USDC");
    expect(t("revoke").title).toBe("Revoke a forgotten approval on WIF");
    expect(t("exit").body).toMatch(/^Several warning signs line up on this position\. what your JUP\b.* is worth now/);
    for (const k of ["exit", "revoke", "reclaim", "rwa"] as CardKind[]) expect(templateCard(owner.find((c) => c.kind === k)!, "owner")).toEqual(t(k));
  });
});

describe("the decide step for someone else's wallet", () => {
  it("its prompt differs from the owner's only in the first paragraph", () => {
    expect(SYSTEM_PROMPT_OTHER).not.toBe(SYSTEM_PROMPT);
    expect(SYSTEM_PROMPT_OTHER.split("\n").slice(1)).toEqual(SYSTEM_PROMPT.split("\n").slice(1));
    expect(SYSTEM_PROMPT_OTHER).toMatch(/^You write the cards for one Solana wallet that the reader does not own/);
    expect(SYSTEM_PROMPT_OTHER.split("\n")[0]).toContain(`never write "you", "your" or "yours"`);
  });

  const stock = () => rwa(stockWallet(), T, "other").candidates[0]!;
  const ctxFor = (viewer?: "owner" | "other") =>
    buildCtx({ candidates: [stock()], memory: [], portfolio: { valueUsd: 101.5, tokens: 1, skipped: 0, callIds: [], asOf: AS_OF }, viewer, deps: {} as DecideInput["deps"] }, new Date(AS_OF));
  const gapFact = () => stock().facts.find((f) => /^this token's price against /.test(f.label))!.id;

  it("refuses the live SPYx wording on someone else's wallet (you, and advice), and takes it on the owner's", () => {
    const live = { headline: "One card", cards: [{ candidate_id: "c1", title: "{token} is priced above CoinGecko", body: `Your {token} is priced {${gapFact()}} CoinGecko's price while the US market is closed; consider whether to switch.` }], left_out: [] };
    const r = validateInbox(live, ctxFor("other"));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reasons).toEqual([`c1 body: say "this wallet" or "it", never "you" or "your"`, "c1 body: advice; say what is true of this wallet, never what to do"]);
    expect(validateInbox(live, ctxFor("owner")).ok).toBe(true);
    expect(validateInbox(live, ctxFor()).ok).toBe(true);
    // A title that opens with an order is refused there too; a plain statement passes.
    expect(validateInbox({ ...live, cards: [{ candidate_id: "c1", title: "Exit {token} to USDC", body: "It is in a thin market." }] }, ctxFor("other"))).toMatchObject({ ok: false, reasons: ["c1 title: advice; say what is true of this wallet, never what to do"] });
    const fine = { ...live, cards: [{ candidate_id: "c1", title: "{token} trades above CoinGecko's price", body: `This wallet's {token} is priced {${gapFact()}} CoinGecko's price while the US market is closed.` }] };
    expect(validateInbox(fine, ctxFor("other")).ok).toBe(true);
  });

  /** decide() with Claude's replies given in turn. */
  async function run(replies: unknown[], viewer?: "owner" | "other") {
    const bodies: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const anthropic: AnthropicLike = {
      messages: {
        create: vi.fn(async (body: Anthropic.MessageCreateParamsNonStreaming) => {
          bodies.push(structuredClone(body));
          const input = replies.shift();
          return { id: "m", type: "message", role: "assistant", model: "x", content: [{ type: "tool_use", id: `tu${bodies.length}`, name: "submit_inbox", input }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 100, output_tokens: 50 } } as unknown as Anthropic.Message;
        }),
      },
    };
    const budget: ClaudeBudget<string> = { reserve: vi.fn(async () => "t"), settle: vi.fn(async () => {}) };
    const r = await decide({ candidates: [stock()], memory: [], portfolio: { valueUsd: 101.5, tokens: 1, skipped: 0, callIds: [], asOf: AS_OF }, viewer, deps: { anthropic, cg: {} as CgLike, budget, log: new CallLog(), now: () => new Date(AS_OF) } });
    return { r, bodies };
  }
  const bad = () => ({ headline: "One card", cards: [{ candidate_id: "c1", title: "Your {token}", body: "Consider whether to switch." }], left_out: [] });
  const good = () => ({ headline: "One card", cards: [{ candidate_id: "c1", title: "{token} while the market is shut", body: `This wallet's {token} is priced {${gapFact()}} CoinGecko's price while the US market is closed.` }], left_out: [] });

  it("asks with the other prompt; a draft that says you goes back once, then Claude's fixed wording is used", async () => {
    const { r, bodies } = await run([bad(), good()], "other");
    expect(bodies.map((b) => b.system)).toEqual([SYSTEM_PROMPT_OTHER, SYSTEM_PROMPT_OTHER]);
    expect(r.wording).toBe("claude");
    expect(r.rejections).toHaveLength(1);
    expect(r.cards[0].body).toMatch(/^This wallet's TSLAx is priced [\d.]+% above CoinGecko's price while the US market is closed\.$/);
  });

  it("refused twice: the plain wording, about this wallet", async () => {
    const { r } = await run([bad(), bad()], "other");
    expect(r).toMatchObject({ wording: "template", fallbackReason: "invalid_twice" });
    for (const c of r.cards) {
      expect(c.title, c.title).not.toMatch(YOU);
      expect(c.body, c.body).not.toMatch(YOU);
    }
  });

  it("the owner's decide is as before: the owner's prompt, and the same draft accepted", async () => {
    const { r, bodies } = await run([bad()]);
    expect(bodies[0].system).toBe(SYSTEM_PROMPT);
    expect(r.wording).toBe("claude");
    expect(r.cards[0].title).toBe("Your TSLAx");
  });
});

describe("the decide fingerprint", () => {
  it("an owner's is exactly the text it was before viewers; someone else's adds the version of the cards' words", () => {
    const cands = allCandidates("owner");
    const memory = [{ key: "bar:reclaim", value: 0.0075 }, { key: "mute:trim:x" }];
    const before = JSON.stringify({ c: cands.map((c) => materialKey(c.id, c.facts)), m: memory.map((r) => [r.key, r.value ?? null]) });
    expect(decideFingerprintText(cands, memory)).toBe(before);
    expect(decideFingerprintText(cands, memory, "owner")).toBe(before);
    const other = decideFingerprintText(allCandidates("other"), memory, "other");
    expect(other).not.toBe(before);
    expect(JSON.parse(other)).toEqual({ ...JSON.parse(before), w: CARD_WORDS_OTHER });
  });
});

describe("the card's dollar line", () => {
  const card = (action: Candidate["action"]) => ({ id: "x", candidateId: "x", kind: "exit", title: "t", body: "b", facts: [], action, severity: "medium", status: "open", wording: "template", createdAt: AS_OF, updatedAt: AS_OF }) as never;
  const jup = { mint: JUP.mint, symbol: "JUP", amount: 100, priceUsd: 0.2232, valueUsd: 22.32, change24hPct: 0, native: false } as never;

  it("on someone else's wallet says what a sale would bring this wallet, never \"you\"; the owner's is unchanged", () => {
    const sale = card({ type: "swap_to_usdc", mint: JUP.mint, amountRaw: "100000000", decimals: 6, maxSlippageBps: 100 });
    expect(cardMoney(sale, [jup], 140)).toMatchObject({ k: "Sell 100 JUP ($22.32)", v: "You get about $22.32 in USDC" });
    expect(cardMoney(sale, [jup], 140, "other")).toMatchObject({ k: "A sale of 100 JUP ($22.32)", v: "About $22.32 in USDC to this wallet" });
    const rv = card({ type: "revoke", accounts: [{ account: "a", mint: JUP.mint, program: "token", amountRaw: "100000000", decimals: 6, symbol: "JUP" }] } as never);
    expect(cardMoney(rv, [jup], 140)!.note).toMatch(/^Your tokens don't move · /);
    expect(cardMoney(rv, [jup], 140, "other")!.note).toMatch(/^Its tokens don't move · /);
    for (const m of [cardMoney(sale, [jup], 140, "other")!, cardMoney(rv, [jup], 140, "other")!]) expect(JSON.stringify(m)).not.toMatch(YOU);
  });
});
