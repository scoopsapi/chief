// The top of the page: what the wallet holds and what it is worth, with each holding's 24-hour move and how it stands
// against what you paid (CoinGecko's profit and loss). A holding the agent has a card about is marked.
import { useState } from "react";
import type { Card, HoldingRow } from "../../core/types";
import { HOLDING_NOTES, NEEDS_YOU } from "../../core/checkin";
import { useChief } from "../live/ChiefProvider";
import { ago, movePct, shortAddr } from "./format";
import { useNow } from "./shared";

const SHOW_FIRST = 8;

function money(n: number) {
  if (n >= 1000) return `$${Math.round(n).toLocaleString("en-US")}`;
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function amountText(n: number) {
  if (n >= 1000) return Math.round(n).toLocaleString("en-US");
  if (n >= 1) return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
  return n.toPrecision(3);
}

const tone = (n: number | null) => (n === null ? "" : n > 0.05 ? "up" : n < -0.05 ? "down" : "flat");

/** The mint a card is about, so its holding can be marked. */
function mintOf(c: Card): string | undefined {
  if (c.action.type === "swap_to_usdc") return c.action.mint;
  return c.caseFile?.subject.mint;
}

export function Holdings() {
  const { state } = useChief();
  const now = useNow(30_000);
  const [all, setAll] = useState(false);
  const p = state?.portfolio;

  if (!state) return <div className="skeleton" aria-hidden="true" />;
  if (!p) {
    return (
      <section className="panel holdings" aria-labelledby="holdings-h">
        <h2 id="holdings-h" className="section-h">
          Your wallet
        </h2>
        <p className="empty">{state.currentRun ? "Looking at your holdings now…" : "No look yet: your holdings show up after the first run."}</p>
      </section>
    );
  }

  const marks = new Map<string, "needs" | "note">();
  for (const c of state.cards) {
    if (c.status !== "open") continue;
    const m = mintOf(c);
    if (!m) continue;
    if (NEEDS_YOU.has(c.kind)) marks.set(m, "needs");
    else if (HOLDING_NOTES.has(c.kind) && !marks.has(m)) marks.set(m, "note");
  }
  // Holdings a standing order names, plus WSOL for "keep at least N SOL".
  const ordered = new Set(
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
  const rows = all ? p.holdings : p.holdings.slice(0, SHOW_FIRST);
  const hidden = p.holdings.length - rows.length;

  return (
    <section className="panel holdings" aria-labelledby="holdings-h">
      <div className="holdings-top">
        <div>
          <h2 id="holdings-h" className="section-h">
            Your wallet
          </h2>
          <p className="holdings-total">
            {p.valueUsd !== null ? money(p.valueUsd) : "—"}
            {p.change24hPct !== null && <span className={`chg ${tone(p.change24hPct)}`}>{movePct(p.change24hPct)} today</span>}
          </p>
          <p className="panel-sub">
            {p.holdings.length + p.more.count} priced holding{p.holdings.length + p.more.count === 1 ? "" : "s"}
            {p.unpriced ? `, ${p.unpriced} CoinGecko can't price` : ""} · checked {ago(p.asOf, now)}
          </p>
        </div>
      </div>
      <ul className="holdings-list">
        {rows.map((h: HoldingRow) => (
          <li key={h.mint} className="holding">
            <span className="h-name">
              <strong>{h.symbol ?? shortAddr(h.mint)}</strong>
              {marks.get(h.mint) === "needs" && <span className="h-mark needs" title="I have a card about this">needs you</span>}
              {marks.get(h.mint) === "note" && <span className="h-mark note" title="A note about this holding">note</span>}
              {ordered.has(h.mint) && <span className="h-mark order" title="A standing order watches this">order</span>}
              <small>
                {amountText(h.amount)} {h.symbol ?? ""}
              </small>
            </span>
            <span className="h-value">{h.valueUsd !== null ? money(h.valueUsd) : "—"}</span>
            <span className={`h-chg chg ${tone(h.change24hPct)}`} title="24-hour price change">
              {h.change24hPct !== null ? movePct(h.change24hPct) : "—"}
            </span>
            <span className={`h-buy ${tone(h.vsBuyPct)}`} title="Price against your average buy price (CoinGecko PnL)">
              {h.vsBuyPct !== null ? `${movePct(h.vsBuyPct)} vs buy` : ""}
            </span>
          </li>
        ))}
      </ul>
      {(hidden > 0 || p.more.count > 0) && (
        <p className="holdings-more">
          {hidden > 0 && (
            <button className="linklike" onClick={() => setAll(true)}>
              Show {hidden} more
            </button>
          )}
          {p.more.count > 0 && (
            <span>
              {hidden > 0 ? " · " : ""}
              {p.more.count} small holding{p.more.count === 1 ? "" : "s"} worth {money(p.more.valueUsd)} together
            </span>
          )}
        </p>
      )}
    </section>
  );
}
