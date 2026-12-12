// "What you hold": each holding with its logo, amount, dollar value and 24-hour move, a one-line why under the ones
// that moved, and "Why?" to ask Chief (the answer opens under the row). Owners get "Trade" on each row (the Trade
// sheet). A holding a card is about says "Needs you" (on someone else's wallet "Needs its owner"); one an alert watches,
// or a note is about, has a small dot.
import { useState } from "react";
import type { Card, HoldingRow, HoldingWhy } from "../../core/types";
import { askWhy } from "../api";
import { whyHoldsNow, whyIsCurrent, whyIsSaved, whyWarning } from "../../core/whyFresh";
import { isInformation, needsOwner } from "../../core/checkin";
import { useChief } from "../live/ChiefProvider";
import { ago, money, pct, shortAddr, tokenAmount, toneOf } from "./format";
import { madeAt, refreshLimits } from "../limits";
import { LimitNote } from "./Limits";
import { Details, Skeleton, TokenLogo } from "./kit";
import { isExampleWallet, solscanToken } from "../config";
import { wholeDollars } from "../../core/detectors/format";
import { moreHoldingsLine, tidyMints } from "./labels";
import { hiddenLine, splitHoldings } from "./spam";
import { firstSentence, headlineOf, whyHasCause } from "../findings";

const SHOW_FIRST = 8;

/** The mint a card is about, so its holding can be marked. */
function mintOf(c: Card): string | undefined {
  if (c.action.type === "swap_to_usdc") return c.action.mint;
  return c.caseFile?.subject.mint;
}

/**
 * A price paid for one token: dollars and cents from a cent up; under a cent, two significant digits ("$0.0025"), never
 * "<$0.01" (Dec 12, live: "paid <$0.01 on average · up 107.7% since"). Null when too small to read (under $0.000001).
 */
export function buyPrice(usd: number): string | null {
  if (!(usd > 0)) return null;
  if (usd >= 0.01) return money(usd);
  if (usd < 0.000001) return null;
  return `$${usd.toLocaleString("en-US", { maximumSignificantDigits: 2 })}`;
}

/**
 * What the wallet paid for a holding on average, and how far the price is from it: "You paid" only on the owner's own
 * wallet; a read-only look or an example says "This wallet paid". No line when the price is too small to read.
 */
export function paidLine(own: boolean, avgBuyUsd: number, vsBuyPct: number): string | null {
  const paid = buyPrice(avgBuyUsd);
  if (!paid) return null;
  return `${own ? "You" : "This wallet"} paid ${paid} on average · ${vsBuyPct >= 0 ? "up" : "down"} ${Math.abs(vsBuyPct).toFixed(1)}% since`;
}

/** The chip on a holding a card needs a decision about: only the owner's own wallet says "you". */
export const needsTag = (own: boolean) => (own ? "Needs you" : "Needs its owner");

/** The note under the hidden tokens, once shown: only the owner can sell one. */
export const hiddenNote = (own: boolean) =>
  own ? "If Chief got one wrong, you can still look it up or sell it. Its name stays hidden." : "If Chief got one wrong, you can still look it up. Its name stays hidden.";

/** What Chief found about why one holding moved, and every question it asked behind a fold. */
function WhyAnswer({ why, h, all, own }: { why: HoldingWhy; h: HoldingRow; all: HoldingRow[]; own: boolean }) {
  const tidy = (t: string) => wholeDollars(tidyMints(t, all));
  // A saved look whose words no longer fit the move today is shown as what it is: an earlier look, dated, with the
  // move it explained beside the move now. (A second ask the same day returns this same saved look, at no cost.)
  const stale = !whyHoldsNow(why, h.change24hPct);
  // The reason first, in one sentence; anything after it sits with the other lines.
  const { lead, rest } = firstSentence(why.verdict);
  return (
    <div className="h-why">
      {stale && (
        <p className="h-why-stale">
          From Chief's look {ago(why.at)}
          {why.changePct !== null && h.change24hPct !== null ? `, when it was ${pct(why.changePct)} over the day; it is ${pct(h.change24hPct)} now` : ""}. Prices have moved since.
        </p>
      )}
      <p className="h-why-main">{tidy(lead)}</p>
      {(rest || why.also.length > 0) && (
        <ul className="h-why-also">
          {rest && <li>{tidy(rest)}</li>}
          {why.also.map((a, i) => (
            <li key={i}>{tidy(a)}</li>
          ))}
        </ul>
      )}
      {h.avgBuyUsd !== null && h.vsBuyPct !== null && paidLine(own, h.avgBuyUsd, h.vsBuyPct) && (
        <p className="h-why-paid">
          {paidLine(own, h.avgBuyUsd, h.vsBuyPct)}
        </p>
      )}
      {why.desk && (
        <p className="h-why-desk">
          Bumpwise's {why.desk.trader} trader, {new Date(why.desk.at).toLocaleDateString([], { month: "short", day: "numeric" })} ({why.desk.outcome}
          {why.desk.pnlPct !== null ? `, ${pct(why.desk.pnlPct)}` : ""}): {why.desk.note}{" "}
          <a href="https://bumpwise.dev" target="_blank" rel="noreferrer">
            bumpwise.dev
          </a>
        </p>
      )}
      <p className="h-why-made">Chief's look from {madeAt(why.at)}</p>
      {why.checked.length > 0 && (
        <Details summary="What Chief checked" sum={`${why.checked.length}`} className="h-why-checked">
          <ul className="checked">
            {why.checked.map((c, i) => (
              <li key={i} className={c.status !== "ok" ? "muted" : ""}>
                <strong>{c.title}:</strong> {tidy(c.finding)}
              </li>
            ))}
          </ul>
        </Details>
      )}
    </div>
  );
}

export function Holdings({ canAct = false, onTrade }: { canAct?: boolean; onTrade: (mint: string) => void }) {
  const { state, wallet, source, kind } = useChief();
  // Someone else's wallet (a read-only look, an example): "What it holds".
  const heading = kind === "own" ? "What you hold" : "What it holds";
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [asking, setAsking] = useState<Record<string, string>>({});
  const [showHidden, setShowHidden] = useState(false);
  async function why(mint: string) {
    setOpen((o) => ({ ...o, [mint]: !o[mint] }));
    // Today's saved answer is shown again without asking (free, and not counted).
    if (whyIsSaved(state?.whys?.[mint]) || source === "mock") return;
    setAsking((a) => ({ ...a, [mint]: "Looking into it: its trades, holders, news, tokens like it and the money in its market…" }));
    const r = await askWhy(wallet, mint);
    void refreshLimits();
    setAsking((a) => ({ ...a, [mint]: r.ok ? "" : `Chief couldn't look right now${r.reason ? ` (${r.reason})` : ""}. Nothing changed; try again later.` }));
  }
  const p = state?.portfolio;
  // When the headline says nothing stands out, no row says otherwise: no why lines under the holdings.
  const quiet = headlineOf(state)?.quiet === true;

  if (!state)
    return (
      <section className="holdings-sec" aria-label={heading}>
        <Skeleton kind="rows" count={4} label="Loading the holdings" />
      </section>
    );
  if (!p) {
    return (
      <section className="holdings-sec" aria-labelledby="holdings-h">
        <div className="sec-h">
          <h2 id="holdings-h">{heading}</h2>
        </div>
        {state.currentRun ? <Skeleton kind="rows" count={4} label="Chief is reading this wallet's holdings" /> : <p className="empty">Chief hasn't looked at this wallet yet. Its holdings show up after the first look.</p>}
      </section>
    );
  }

  const marks = new Map<string, "needs" | "note">();
  for (const c of state.cards) {
    if (c.status !== "open") continue;
    const m = mintOf(c);
    if (!m) continue;
    if (needsOwner(c)) marks.set(m, "needs");
    else if (isInformation(c) && !marks.has(m)) marks.set(m, "note");
  }
  // Holdings an alert names, plus SOL for "keep at least N SOL".
  const watched = new Set(
    (state.orders ?? [])
      .filter((o) => o.active)
      .flatMap((o) => {
        const r = o.rule;
        if (r.type === "price_below" || r.type === "price_above") return [r.mint];
        if (r.type === "min_sol") return ["So11111111111111111111111111111111111111112"];
        if ("scope" in r && r.scope.kind === "token") return [r.scope.mint];
        return [];
      }),
  );
  // Tokens Chief does not count (a name that looks like spam, or a market with almost no money in it) are never listed by
  // name: they wait in "hidden tokens", as short mints, each with the reason it is not counted.
  const { shown: listed, hidden: spam } = splitHoldings(p);
  const rows = all ? listed : listed.slice(0, SHOW_FIRST);
  // Two different tokens can share a symbol: show their addresses so they can be told apart.
  const seen = new Map<string, number>();
  for (const x of listed) if (x.symbol) seen.set(x.symbol, (seen.get(x.symbol) ?? 0) + 1);
  const dupes = new Set([...seen].filter(([, n]) => n > 1).map(([sym]) => sym));
  const hidden = listed.length - rows.length;
  // The count is of the rows this list can show, so what is shown plus "Show N more" adds up to it; small holdings and
  // tokens without a price are their own lines under the list.
  const count = listed.length;

  return (
    <section className="holdings-sec holdings" aria-labelledby="holdings-h">
      <div className="sec-h">
        <h2 id="holdings-h">{heading}</h2>
        <span className="sec-aside">
          {count} token{count === 1 ? "" : "s"}
        </span>
      </div>
      <ul className="c-card flush holdings-list">
        {rows.map((h: HoldingRow) => {
          // A look made with older rules is not shown: "Why?" asks again (whyIsSaved is false for it too).
          const stored = state.whys?.[h.mint];
          const w = whyIsCurrent(stored) ? stored : undefined;
          // The one-line why shows only while it still fits the 24h change beside it, and always says when it was written.
          // A quiet answer ("no clear cause", a small move, only the market) shows no line: the row stays clean.
          const recent = !quiet && !open[h.mint] && whyHoldsNow(w, h.change24hPct) && whyHasCause(w);
          const sym = h.symbol ?? shortAddr(h.mint);
          return (
            <li key={h.mint} className="holding">
              <TokenLogo symbol={h.symbol} mint={h.mint} src={h.imageUrl} />
              <span className="h-name">
                <span className="h-sym">
                  <strong>{sym}</strong>
                  {h.symbol && dupes.has(h.symbol) && <span className="h-mint mono">{shortAddr(h.mint)}</span>}
                  {marks.get(h.mint) === "needs" && <span className="tag tag-amber">{needsTag(kind === "own")}</span>}
                  {marks.get(h.mint) === "note" && <span className="h-dot" role="img" aria-label="Chief has a note about this" title="Chief has a note about this" />}
                  {watched.has(h.mint) && <span className="h-dot h-dot-alert" role="img" aria-label="An alert watches this" title="An alert watches this" />}
                </span>
                <small>
                  {tokenAmount(h.amount)} {h.symbol ?? ""}
                </small>
              </span>
              <span className="h-value">
                <span className="h-usd">{money(h.valueUsd)}</span>
                <span className={`h-chg chg ${toneOf(h.change24hPct)}`} title="Change over the last 24 hours">
                  {h.change24hPct !== null ? pct(h.change24hPct) : "—"} <span className="h-win">24h</span>
                </span>
              </span>
              <p className="h-line">
                {recent && (
                  <span className="h-why-peek">
                    {/* A warning under the answer is never hidden by a closed row: its short form comes first. */}
                    {whyWarning(w) && <strong className="h-why-warn">{whyWarning(w)}. </strong>}
                    {wholeDollars(tidyMints(w!.verdict, [...listed, ...spam]))} <span className="h-why-age">· {ago(w!.at)}</span>
                  </span>
                )}
                <span className="h-links">
                  <button type="button" className="linklike h-why-btn" onClick={() => void why(h.mint)} aria-expanded={!!open[h.mint]}>
                    {open[h.mint] ? "Hide" : "Why it moved"}
                  </button>
                  {canAct && !h.native && h.symbol !== "USDC" && h.priceUsd != null && (
                    <button type="button" className="linklike h-trade-btn" onClick={() => onTrade(h.mint)}>
                      Trade
                    </button>
                  )}
                </span>
              </p>
              {open[h.mint] && (w ? <WhyAnswer why={w} h={h} all={[...listed, ...spam]} own={kind === "own"} /> : <p className="h-why-wait">{asking[h.mint] || "Looking into it…"}</p>)}
            </li>
          );
        })}
        {spam.length > 0 && (
          <li className="holdings-spam">
            <Details summary={`${spam.length} hidden token${spam.length === 1 ? "" : "s"}`} sum="not counted">
              <p className="muted spam-why">Chief leaves these out of the total, and doesn't show a name that looks like spam. Never open links from a token's name.</p>
              <ul className="spam-list">
                {spam.map((h) => (
                  <li key={h.mint}>
                    <span className="mono">{shortAddr(h.mint)}</span>
                    <span className="muted">{money(h.valueUsd)}</span>
                    {hiddenLine(h) && <small className="spam-reason">{hiddenLine(h)}</small>}
                    {showHidden && (
                      <span className="spam-acts">
                        <a href={solscanToken(h.mint)} target="_blank" rel="noreferrer noopener">
                          Solscan ↗
                        </a>
                        {canAct && h.priceUsd != null && (
                          <button type="button" className="linklike" onClick={() => onTrade(h.mint)}>
                            Trade
                          </button>
                        )}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
              {!showHidden && (
                <button type="button" className="btn btn-small spam-show" onClick={() => setShowHidden(true)}>
                  Show anyway
                </button>
              )}
              {showHidden && <p className="muted spam-why">{hiddenNote(kind === "own")}</p>}
            </Details>
          </li>
        )}
        {(hidden > 0 || p.more.count > 0 || p.unpriced > 0) && (
          <li className="holdings-more">
            {hidden > 0 && (
              <button type="button" className="linklike" onClick={() => setAll(true)}>
                Show {hidden} more
              </button>
            )}
            {p.more.count > 0 && (
              <span>{moreHoldingsLine(p.more.count, p.more.valueUsd)}</span>
            )}
            {p.unpriced > 0 && (
              <span>
                {p.unpriced} token{p.unpriced === 1 ? "" : "s"} without a price
              </span>
            )}
          </li>
        )}
      </ul>
      {/* An example wallet shows no counter (examples are free to open; a counter there confuses). The limit itself is
          unchanged: a Why? past it is refused, and the row says so. */}
      {source === "live" && !(kind !== "own" && isExampleWallet(wallet)) && <LimitNote k="why" className="limit-why" />}
    </section>
  );
}
