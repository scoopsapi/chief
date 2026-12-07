// The rule form's market panel: the chosen token's name and logo, today's price, its 24-hour and 7-day change, a
// 7-day chart with the rule's trigger drawn across it, and how far the trigger is from today's price, in words. Read
// from GET /api/plan/market (saved for everyone for 10 minutes; a new token counts against the hour's allowance).
import { useEffect, useState } from "react";
import type { MarketPanel as Panel } from "../../../core/follow/contract";
import { TokenLogo } from "../kit";
import { Icon } from "../icons";
import { pct, shortAddr } from "../format";
import { money } from "./parts";
import type { TokenNames } from "./tokenNames";

const price = (n: number) => (n >= 1 ? `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : n >= 0.01 ? `$${n.toFixed(4)}` : `$${n.toPrecision(3)}`);

export function MarketPanel({
  mint,
  symbol,
  triggerUsd,
  side,
  load,
  heldUsd,
  paidUsd,
}: {
  mint: string;
  symbol: string | null;
  triggerUsd: number | null;
  side: "buy" | "sell";
  load: (mint: string) => Promise<Panel>;
  heldUsd?: number | null;
  paidUsd?: number | null;
}) {
  const [panel, setPanel] = useState<Panel | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setPanel(null);
    setError(null);
    load(mint).then(
      (p) => live && setPanel(p),
      (e) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [mint, load]);

  if (error)
    return (
      <div className="notice notice-rest dz-market dz-market-off" role="status">
        <Icon name="clock" />
        <div>
          <p className="notice-t">The market panel isn't available just now</p>
          <p className="notice-s">{error}</p>
        </div>
      </div>
    );
  if (!panel)
    return (
      <div className="c-card dz-market" role="status" aria-label={`Loading ${symbol ?? "the token"}'s market`} aria-busy="true">
        <div className="sk sk-row" />
        <div className="sk sk-line" style={{ width: "70%" }} />
        <div className="sk sk-num" />
      </div>
    );

  const sym = panel.symbol ?? symbol ?? "the token";
  const now = panel.priceUsd;
  const pts = panel.chart;
  const lows = pts.map((p) => p.usd);
  const lo = Math.min(...lows, ...(triggerUsd ? [triggerUsd] : []), ...(now ? [now] : []));
  const hi = Math.max(...lows, ...(triggerUsd ? [triggerUsd] : []), ...(now ? [now] : []));
  const W = 460;
  const H = 150;
  const pad = { t: 14, b: 22 };
  const y = (v: number) => pad.t + (hi === lo ? 0.5 : 1 - (v - lo) / (hi - lo)) * (H - pad.t - pad.b);
  const x = (i: number) => (pts.length > 1 ? (i / (pts.length - 1)) * W : W / 2);
  const line = pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.usd).toFixed(1)}`).join(" ");
  // How far the trigger is, and whether the last 7 days already moved that much.
  const gap = now && triggerUsd ? ((triggerUsd - now) / now) * 100 : null;
  const range = lows.length ? ((Math.max(...lows) - Math.min(...lows)) / (now ?? lows[lows.length - 1]!)) * 100 : null;
  const gapText =
    gap === null
      ? null
      : Math.abs(gap) < 0.5
        ? `Your trigger is at today's price: the rule could ${side === "buy" ? "buy" : "sell"} at the next checks.`
        : `Your trigger is ${Math.abs(gap).toFixed(0)}% ${gap < 0 ? "below" : "above"} today's price.${range !== null && range >= Math.abs(gap) ? ` ${sym} moved more than that in the last 7 days.` : ""}`;
  const changeCls = (n: number | null) => (n === null ? "muted" : n > 0 ? "up" : n < 0 ? "down" : "");
  return (
    <section className="c-card dz-market" aria-label={`${sym} market today`}>
      <div className="dz-market-top">
        <TokenLogo symbol={panel.symbol ?? symbol} mint={mint} src={panel.logoUrl} size="lg" />
        <div className="dz-market-name">
          <p className="b">{panel.name ?? sym}</p>
          <p className="dz-small muted">
            <span className="mono">{sym}</span>
            {heldUsd !== null && heldUsd !== undefined ? ` · the plan holds ${money(heldUsd)}` : ""}
          </p>
        </div>
        <p className="dz-market-px">{now === null ? "—" : price(now)}</p>
      </div>
      <dl className="dz-market-stats">
        <div>
          <dt>24 hours</dt>
          <dd className={changeCls(panel.change24hPct)}>{panel.change24hPct === null ? "—" : pct(panel.change24hPct)}</dd>
        </div>
        <div>
          <dt>7 days</dt>
          <dd className={changeCls(panel.change7dPct)}>{panel.change7dPct === null ? "—" : pct(panel.change7dPct)}</dd>
        </div>
        <div>
          <dt>{paidUsd ? "Plan paid" : "7-day range"}</dt>
          <dd>{paidUsd ? price(paidUsd) : pts.length ? `${price(Math.min(...lows))} to ${price(Math.max(...lows))}` : "—"}</dd>
        </div>
      </dl>
      {pts.length > 1 && (
        <svg
          className="dz-market-chart"
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`${sym} over 7 days, from ${price(pts[0]!.usd)} to ${price(pts[pts.length - 1]!.usd)}${triggerUsd ? `, with your trigger at ${price(triggerUsd)}` : ""}.`}
        >
          <path className="dz-market-line" d={line} fill="none" />
          <circle cx={x(pts.length - 1)} cy={y(pts[pts.length - 1]!.usd)} r={4} className="dz-pt" />
          {triggerUsd && (
            <g className="dz-market-trig">
              <line x1={0} x2={W} y1={y(triggerUsd)} y2={y(triggerUsd)} />
              <text x={4} y={Math.max(12, y(triggerUsd) - 5)}>
                Your trigger {price(triggerUsd)}
              </text>
            </g>
          )}
          <text x={0} y={H - 4} className="dz-axis">
            7 days ago {price(pts[0]!.usd)}
          </text>
          <text x={W} y={H - 4} textAnchor="end" className="dz-axis">
            now
          </text>
        </svg>
      )}
      {gapText && (
        <p className="dz-market-gap">
          <Icon name="info" /> <span>{gapText}</span>
        </p>
      )}
      <p className="dz-small muted dz-market-src">
        CoinGecko, {panel.saved ? "saved " : ""}at{" "}
        {new Date(panel.at).toLocaleTimeString([], {
          hour: "numeric",
          minute: "2-digit",
        })}
      </p>
    </section>
  );
}

/**
 * While a rule is being written and no single token is picked yet (in your own words, or "every token" in the form):
 * each of the plan's tokens with today's price and 24-hour change, from the same reads as the market panel
 * (GET /api/plan/market: saved for everyone for 10 minutes, so a repeat within that time costs nothing; a token not read
 * in that time takes one of the hour's new tokens). A price that can't be read says so, in the server's words.
 */
export function PricesNow({ mints, names, load }: { mints: string[]; names: TokenNames; load: (mint: string) => Promise<Panel> }) {
  const [rows, setRows] = useState<Record<string, Panel | string>>({});
  const key = mints.join(",");
  useEffect(() => {
    let live = true;
    setRows({});
    for (const m of mints)
      load(m).then(
        (p) => live && setRows((r) => ({ ...r, [m]: p })),
        (e) => live && setRows((r) => ({ ...r, [m]: e instanceof Error ? e.message : String(e) })),
      );
    return () => {
      live = false;
    };
  }, [key, load]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!mints.length) return null;
  return (
    <div className="c-card dz-prices" aria-label="Prices now">
      <p className="section-h">Prices now</p>
      <ul className="dz-prices-list">
        {mints.map((m) => {
          const r = rows[m];
          const sym = (typeof r === "object" ? r.symbol : null) ?? names(m)?.symbol ?? shortAddr(m);
          return (
            <li key={m} className="dz-price-row" data-mint={m}>
              <strong>{sym}</strong>
              {r === undefined ? (
                <span className="muted">reading…</span>
              ) : typeof r === "string" ? (
                <span className="muted dz-price-off">No price right now: {r}</span>
              ) : r.priceUsd === null ? (
                <span className="muted dz-price-off">No price: CoinGecko has none for it right now.</span>
              ) : (
                <span className="dz-price-now">
                  {price(r.priceUsd)}
                  {r.change24hPct !== null && <span className={`chg ${r.change24hPct > 0 ? "up" : r.change24hPct < 0 ? "down" : ""}`}> {pct(r.change24hPct)} 24h</span>}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
