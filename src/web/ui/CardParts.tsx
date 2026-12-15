// The parts of a card that only some kinds carry: the case file of an insight card ("why did it move"), the person's
// own words on an order card, and the fact sheet of a real-world-asset card. Every number stays a chip tied to its call.
import type { Card, CaseFile, Fact, StandingOrder } from "../../core/types";
import { useChief } from "../live/ChiefProvider";
import { FactChip, useFactText, useNow, useView } from "./shared";
import { age, ago, clock, movePct, usd, windowText } from "./format";

type Section = CaseFile["sections"][number];

const STATUS_TEXT: Record<Section["status"], string | null> = { ok: null, no_data: "no data", error: "could not check" };

/** A link a fact carries (a news article): an explicit url field, or a value that is an http(s) address. */
export function urlOf(f: Fact): string | null {
  const u = (f as Fact & { url?: unknown }).url ?? f.value;
  return typeof u === "string" && /^https?:\/\/[^\s]+$/i.test(u) ? u : null;
}

/** The newest time among a card's facts: what its figures are as of (null when none says). One rule for the card's
 * face and its "Why?" footer, so the two never disagree. */
export function newestAsOf(facts: Fact[]): string | null {
  return facts.reduce<string | null>((t, f) => (f.asOf && (!t || f.asOf > t) ? f.asOf : t), null);
}
/** "Data from 30 h ago, from CoinGecko.": how old a card's figures are (the "Why?" footer's sentence). */
export function dataAgeLine(newest: string, now: number): string {
  const a = age(newest, now);
  return `Data from ${a === "just now" ? "just now" : `${a} ago`}, from CoinGecko.`;
}
/**
 * A card's face says how old its figures are once the newest is older than this. Wallets are looked at every 4 hours,
 * so a card from the current look never reaches it; an open card kept from an earlier look (its figures unchanged
 * while its sale line is at today's prices) does.
 */
export const CARD_OLD_MS = 6 * 3600_000;

/** Every fact a card shows: its own, then the case file's, without repeats. */
export function allFacts(card: Card): Fact[] {
  const out = [...card.facts];
  const seen = new Set(out.map((f) => `${f.id}|${f.display}`));
  for (const s of card.caseFile?.sections ?? [])
    for (const f of s.facts) {
      const k = `${f.id}|${f.display}`;
      if (!seen.has(k)) {
        seen.add(k);
        out.push(f);
      }
    }
  return out;
}

function NewsList({ facts }: { facts: Fact[] }) {
  const { focusCall } = useView();
  const now = useNow(60_000);
  return (
    <ul className="news">
      {facts.map((f) => {
        const url = urlOf(f)!;
        const meta = f.display && f.display !== url && f.display !== f.label ? f.display : null;
        const call = f.callIds[0];
        return (
          <li key={f.id} className="news-item">
            <a href={url} target="_blank" rel="noreferrer noopener" className="news-link">
              {f.label}
              <span aria-hidden="true"> ↗</span>
            </a>
            <span className="news-meta">
              {meta && <>{meta} · </>}
              {ago(f.asOf, now)}
              {call && (
                <>
                  {" · "}
                  <button type="button" className="news-call mono" onClick={() => focusCall(call)} aria-label={`Show call ${call} in the run console`}>
                    {call}
                  </button>
                </>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function CaseSection({ s, n }: { s: Section; n: number }) {
  const { parts, unplaced } = useFactText(s.finding, s.facts);
  const news = unplaced.filter((f) => urlOf(f));
  const chips = unplaced.filter((f) => !urlOf(f));
  const status = STATUS_TEXT[s.status];
  return (
    <li className={`case-sec case-${s.status}`}>
      <div className="case-sec-h">
        <span className="case-n mono" aria-hidden="true">
          {String(n).padStart(2, "0")}
        </span>
        <span className="case-sec-t">{s.title}</span>
        {status && <span className={`case-flag case-flag-${s.status}`}>{status}</span>}
      </div>
      <p className="case-finding">
        {parts.map((p, i) => (typeof p === "string" ? <span key={i}>{p}</span> : <FactChip key={i} fact={p} />))}
      </p>
      {chips.length > 0 && (
        <p className="case-facts">
          {chips.map((f) => (
            <span key={f.id} className="case-fact">
              <FactChip fact={f} /> <span className="case-fact-l">{f.label}</span>
            </span>
          ))}
        </p>
      )}
      {news.length > 0 && <NewsList facts={news} />}
    </li>
  );
}

/** What woke the agent, the sections it checked, and Claude's one line: a calm case file inside the card. */
export function CaseFileView({ card, caseFile }: { card: Card; caseFile: CaseFile }) {
  const now = useNow(30_000);
  const facts = allFacts(card);
  const summary = caseFile.summary && caseFile.summary.trim() !== card.body.trim() ? caseFile.summary : null;
  const { parts } = useFactText(summary ?? "", facts);
  const t = caseFile.trigger;
  const name = caseFile.subject.symbol ?? caseFile.subject.name ?? "this token";
  return (
    <section className="case" aria-label={`Case file: ${name}`}>
      <header className="case-head">
        <span className="case-tab">Case file</span>
        <span className="case-subject">
          {caseFile.subject.symbol && <strong>{caseFile.subject.symbol}</strong>}
          {caseFile.subject.name && caseFile.subject.name !== caseFile.subject.symbol && <span className="muted"> · {caseFile.subject.name}</span>}
        </span>
        <span className="case-count mono">
          {caseFile.sections.length} check{caseFile.sections.length === 1 ? "" : "s"}
        </span>
      </header>
      {t.kind === "move" ? (
        <p className="case-trigger">
          <span className={`case-pulse ${t.changePct < 0 ? "is-down" : "is-up"}`} aria-hidden="true" />
          <span className="case-k">What woke Chief</span>{" "}
          <span>
            {name} moved <strong className={`move ${t.changePct < 0 ? "move-down" : "move-up"}`}>{movePct(t.changePct)}</strong> in {windowText(t.windowMinutes)}
            {t.fromUsd !== null && t.toUsd !== null && (
              <span className="mono case-px">
                {" "}
                · {usd(t.fromUsd)} → {usd(t.toUsd)}
              </span>
            )}
            <span className="muted">
              {" "}
              · {clock(t.at)}, {ago(t.at, now)}
            </span>
          </span>
        </p>
      ) : (
        <p className="case-trigger case-trigger-quiet">
          <span className="case-k">Found on</span> a regular check
        </p>
      )}
      {summary && (
        <blockquote className="case-summary">
          <span className="case-k">In short</span>
          <span className="case-summary-t">{parts.map((p, i) => (typeof p === "string" ? <span key={i}>{p}</span> : <FactChip key={i} fact={p} />))}</span>
        </blockquote>
      )}
      <ol className="case-secs">
        {caseFile.sections.map((s, i) => (
          <CaseSection key={`${s.id}-${i}`} s={s} n={i + 1} />
        ))}
      </ol>
    </section>
  );
}

/** The person's own words for the order that tripped, and what the agent understood from them. */
export function OrderQuote({ card }: { card: Card }) {
  const { state } = useChief();
  const order: StandingOrder | undefined = card.orderId ? state?.orders?.find((o) => o.id === card.orderId) : undefined;
  if (!order)
    return card.orderId ? (
      <div className="order-q">
        <p className="order-said muted">From an alert that is no longer on your list.</p>
      </div>
    ) : null;
  return (
    <div className="order-q">
      <p className="order-said">
        <span className="case-k">Your alert</span> <q>{order.text}</q>
      </p>
      <p className="order-und">
        <span className="case-k">Chief read it as</span> {order.understood}
      </p>
    </div>
  );
}

// --- real-world assets ------------------------------------------------------------------------------------------------

type RwaRole = "issuer" | "represents" | "premium" | "other" | "market" | "rest";
function rwaRole(f: Fact): RwaRole {
  const l = f.label.toLowerCase();
  if (/market/.test(l) && typeof f.value === "string" && /open|closed/i.test(f.value)) return "market";
  // Other companies' tokens for the same asset, in either wording core has used: "versions of X from other issuers" and
  // "the cheapest version from another issuer" (main), "tokens for X from other companies" and "a lower-priced token for
  // X from another company" (since the rwa labels were made whole).
  if (/\bother (issuers?|companies|versions?)\b|\banother (issuer|company)\b|also issued|elsewhere/.test(l)) return "other";
  if (/premium|discount/.test(l) && f.unit === "pct") return "premium";
  if (/^issuer|issued by|issuer of/.test(l)) return "issuer";
  if (/represents|tracks|underlying|what it is/.test(l)) return "represents";
  return "rest";
}

/**
 * "Ondo" from "other issuer: Ondo" or "also issued by Ondo", so the list reads as names. A label with no name after
 * those words ("versions of SpaceX from other issuers that CoinGecko lists") is shown whole, never cut mid-word.
 */
export function otherName(f: Pick<Fact, "label">): string {
  const named = f.label.match(/(?:other issuers?|other versions?|elsewhere)\s*[:\-–]\s*(\S.*)$/i) ?? f.label.match(/also issued(?: by)?\s*[:\-–]?\s*(\S.*)$/i);
  const name = named?.[1]?.trim();
  if (name) return name;
  return f.label.charAt(0).toUpperCase() + f.label.slice(1);
}

/** One of Chief's own rules (a fact of ours whose label starts with "our "): listed under "What Chief checked", never
 * as a row of the reader's table. */
export const isOurRule = (f: Pick<Fact, "label" | "ours">) => !!f.ours && /^our\s/i.test(f.label.trim());

/**
 * A tokenized stock or fund, as a short fact sheet: issuer, what it stands for, premium or discount to the asset,
 * other issuers of the same asset, and whether its market is open. Built from the card's facts, so each is a chip.
 */
export function RwaSheet({ facts, unplaced }: { facts: Fact[]; unplaced: Fact[] }) {
  const by = (r: RwaRole) => facts.filter((f) => rwaRole(f) === r);
  const market = by("market")[0];
  const premium = by("premium")[0];
  const others = by("other");
  // Other values show here only when the card's own text did not already carry them.
  const rows = [...by("issuer"), ...by("represents"), ...by("rest").filter((f) => unplaced.includes(f) && !isOurRule(f))];
  const open = market && /open/i.test(String(market.value)) && !/closed/i.test(String(market.value));
  const prem = premium && typeof premium.value === "number" ? premium.value : null;
  return (
    <div className="rwa">
      {market && (
        <p className={`rwa-market ${open ? "is-open" : "is-closed"}`}>
          <span className="rwa-dot" aria-hidden="true" />
          <span>{market.label.replace(/,?\s*by our own rule.*$/i, "").replace(/\s*right now\s*$/i, "")}:</span> <FactChip fact={market} />
        </p>
      )}
      <dl className="rwa-grid">
        {rows.map((f) => (
          <div key={f.id} className="rwa-row">
            <dt>{f.label}</dt>
            <dd>
              <FactChip fact={f} />
            </dd>
          </div>
        ))}
        {premium && (
          <div className="rwa-row rwa-prem">
            <dt>{prem !== null && prem < 0 ? "Discount to the asset itself" : "Premium to the asset itself"}</dt>
            <dd>
              <FactChip fact={premium} />
              {prem !== null && Math.abs(prem) < 0.25 && <span className="muted"> · about the same</span>}
            </dd>
          </div>
        )}
      </dl>
      {others.length > 0 && (
        <div className="rwa-others">
          <p className="case-k">Other companies' tokens for the same asset</p>
          <ul>
            {others.map((f) => (
              <li key={f.id}>
                <span>{otherName(f)}</span> <FactChip fact={f} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
