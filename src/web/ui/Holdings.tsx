// The top of the page: what the wallet holds and what it is worth, with each holding's 24-hour move and how it stands
// against what you paid (CoinGecko's profit and loss). A holding the agent has a card about is marked.
import { useState } from "react";
import type { Card, HoldingRow, HoldingWhy } from "../../core/types";
import { askWhy } from "../api";
import { whyIsSaved } from "../../core/whyFresh";
import { TradePanel } from "./TradePanel";
import { HOLDING_NOTES, NEEDS_YOU } from "../../core/checkin";
import { useChief } from "../live/ChiefProvider";
import { ago, movePct, shortAddr } from "./format";
import { useNow } from "./shared";
import { madeAt, refreshLimits } from "../limits";
import { LimitNote } from "./Limits";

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

/** What the agent found about why one holding moved, with every question it asked behind a fold. */
function WhyText({ why }: { why: HoldingWhy }) {
  return (
    <div className="h-why">
      <p className="h-why-made">Chief's look from {madeAt(why.at)}</p>
      <p className="h-why-main">
        <span className="h-why-k">Why</span> {why.verdict}
      </p>
      {why.also.map((a, i) => (
        <p key={i} className="h-why-also">
          {a}
        </p>
      ))}
      {why.desk && (
        <p className="h-why-desk">
          <span className="h-why-k">Bumpwise note</span> {why.desk.trader} trader, {new Date(why.desk.at).toLocaleDateString([], { day: "numeric", month: "short" })} ({why.desk.outcome}
          {why.desk.pnlPct !== null ? `, ${why.desk.pnlPct > 0 ? "+" : ""}${why.desk.pnlPct.toFixed(1)}%` : ""}): {why.desk.note}{" "}
          <a href="https://bumpwise.dev" target="_blank" rel="noreferrer">
            bumpwise.dev
          </a>
        </p>
      )}
      {why.checked.length > 0 && (
        <details className="h-why-checked">
          <summary>What I checked</summary>
          <ul>
            {why.checked.map((c, i) => (
              <li key={i} className={c.status !== "ok" ? "muted" : ""}>
                <strong>{c.title}:</strong> {c.finding}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

export function Holdings({ canAct = false }: { canAct?: boolean }) {
  const { state, wallet, source } = useChief();
  const now = useNow(30_000);
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [asking, setAsking] = useState<Record<string, string>>({});
  const [trading, setTrading] = useState<string | null>(null);
  async function why(mint: string) {
    setOpen((o) => ({ ...o, [mint]: !o[mint] }));
    // Today's saved answer is shown again without asking (free, and not counted).
    if (whyIsSaved(state?.whys?.[mint]) || source === "mock") return;
    setAsking((a) => ({ ...a, [mint]: "Looking into it: trades, holders, news, its sector and liquidity…" }));
    const r = await askWhy(wallet, mint);
    void refreshLimits();
    setAsking((a) => ({ ...a, [mint]: r.ok ? "" : `Couldn't look right now: ${r.reason ?? "no answer"}.` }));
  }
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
  // Two different tokens can share a symbol: show their addresses so they can be told apart.
  const seen = new Map<string, number>();
  for (const x of p.holdings) if (x.symbol) seen.set(x.symbol, (seen.get(x.symbol) ?? 0) + 1);
  const dupes = new Set([...seen].filter(([, n]) => n > 1).map(([sym]) => sym));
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
          {source === "live" && <LimitNote k="why" className="limit-why" />}
        </div>
      </div>
      <ul className="holdings-list">
        {rows.map((h: HoldingRow) => (
          <li key={h.mint} className="holding">
            <span className="h-name">
              <strong>{h.symbol ?? shortAddr(h.mint)}</strong>
              {h.symbol && dupes.has(h.symbol) && <span className="h-mint mono">{shortAddr(h.mint)}</span>}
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
              {h.vsBuyPct !== null ? `${movePct(h.vsBuyPct)} vs buy · ` : ""}
              <button className="linklike h-why-btn" onClick={() => void why(h.mint)} aria-expanded={!!open[h.mint]}>
                {state.whys?.[h.mint] && !open[h.mint] ? "Why it moved" : open[h.mint] ? "Hide" : "Why?"}
              </button>
              {canAct && !h.native && h.symbol !== "USDC" && h.priceUsd != null && (
                <>
                  {" · "}
                  <button className="linklike h-trade-btn" onClick={() => setTrading((t) => (t === h.mint ? null : h.mint))} aria-expanded={trading === h.mint}>
                    {trading === h.mint ? "Close trade" : "Trade"}
                  </button>
                </>
              )}
            </span>
            {state.whys?.[h.mint] && !open[h.mint] && Date.now() - Date.parse(state.whys[h.mint]!.at) < 12 * 3600_000 && (
              <p className="h-why-peek">{state.whys[h.mint]!.verdict}</p>
            )}
            {open[h.mint] && (state.whys?.[h.mint] ? <WhyText why={state.whys[h.mint]!} /> : <p className="h-why-wait">{asking[h.mint] || "Looking into it…"}</p>)}
            {trading === h.mint && (
              <div className="h-trade">
                <TradePanel h={h} onClose={() => setTrading(null)} />
              </div>
            )}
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
