// Breakout's published record next to what this account really made, trade by trade, with totals for both and the
// vault's value over time. Breakout's numbers are its paper record as Bumpwise Traders publishes it; the account's are
// real, on chain, each linked to its transaction on Solscan.
import type { FollowResultRow, FollowState } from "../../../core/follow/contract";
import { shortAddr } from "../format";
import { Addr, money, signedMoney, signedPct, tone, Tx, when } from "./parts";

type Mine = NonNullable<FollowResultRow["mine"]>;
/** A copy is closed once the desk gives its percent; its profit is the USDC back (realizedUsd, proceeds) less its cost. */
const closedCopy = (m: Mine) => m.pnlPct !== null && m.realizedUsd !== null;
const profitOf = (m: Mine) => (closedCopy(m) ? m.realizedUsd! - m.costUsd : null);

export function totals(rows: FollowResultRow[]) {
  const bClosed = rows.filter((r) => r.closedAt !== null && r.breakout.pnlUsd !== null);
  const bIn = bClosed.reduce((n, r) => n + (r.breakout.inUsd ?? 0), 0);
  const bPnl = bClosed.reduce((n, r) => n + (r.breakout.pnlUsd ?? 0), 0);
  const copies = rows.filter((r) => r.mine && !r.mine.missed);
  const mClosed = copies.filter((r) => closedCopy(r.mine!));
  const mIn = mClosed.reduce((n, r) => n + r.mine!.costUsd, 0);
  const mPnl = mClosed.reduce((n, r) => n + profitOf(r.mine!)!, 0); // profit: proceeds less cost
  return {
    trades: rows.length,
    bClosed: bClosed.length,
    bPnl,
    bPct: bIn > 0 ? (bPnl / bIn) * 100 : null,
    copied: copies.length,
    missed: rows.filter((r) => r.mine?.missed).length,
    notCopied: rows.filter((r) => !r.mine).length,
    mClosed: mClosed.length,
    mPnl,
    mPct: mIn > 0 ? (mPnl / mIn) * 100 : null,
    open: copies.length - mClosed.length,
  };
}

function Result({ pnl, pct }: { pnl: number | null; pct: number | null }) {
  if (pnl === null) return <span className="muted">open</span>;
  return (
    <span className={tone(pnl)}>
      {signedMoney(pnl)}
      {pct !== null && ` (${signedPct(pct)})`}
    </span>
  );
}

export function Results({ state }: { state: FollowState }) {
  const rows = [...state.results].sort((a, b) => Date.parse(b.openedAt) - Date.parse(a.openedAt));
  const t = totals(rows);
  return (
    <section className="dz-results" aria-labelledby="dz-results-h">
      <p className="section-h">Results, side by side</p>
      <h2 id="dz-results-h" className="panel-h">
        Breakout's record and your real results
      </h2>
      <p className="panel-sub">
        <span className="dz-key dz-key-paper">Breakout</span> is its paper record as Bumpwise Traders publishes it: not on chain, no fees or slippage. <span className="dz-key dz-key-real">Yours</span> is what
        this account really paid and got back on chain, after fees and slippage; every one of those numbers links to its transaction on Solscan. A copy's result is the USDC that came back less what
        it cost, shown once it is closed.
      </p>

      <div className="dz-totals">
        <div className="dz-total dz-total-paper" aria-label="Breakout's total">
          <p className="dz-total-k">Breakout (paper)</p>
          <p className={`dz-total-v ${tone(t.bClosed ? t.bPnl : null)}`}>{t.bClosed ? signedMoney(t.bPnl) : "—"}</p>
          <p className="dz-total-s">
            {t.bPct !== null ? `${signedPct(t.bPct)} on ` : ""}
            {t.bClosed} closed trade{t.bClosed === 1 ? "" : "s"} of {t.trades}
          </p>
        </div>
        <div className="dz-total dz-total-real" aria-label="Your total">
          <p className="dz-total-k">Yours (on chain)</p>
          <p className={`dz-total-v ${tone(t.mClosed ? t.mPnl : null)}`}>{t.mClosed ? signedMoney(t.mPnl) : "—"}</p>
          <p className="dz-total-s">
            {t.mPct !== null ? `${signedPct(t.mPct)} on ` : ""}
            {t.mClosed} closed cop{t.mClosed === 1 ? "y" : "ies"} · {t.open} open · {t.missed} missed
            {t.notCopied ? ` · ${t.notCopied} from before you followed` : ""}
          </p>
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="empty">No trades from Breakout since you started following.</p>
      ) : (
        <div className="dz-scroll">
          <table className="dz-table dz-results-table">
            <thead>
              <tr>
                <th scope="col">Trade</th>
                <th scope="col" className="dz-col-paper">
                  Breakout: in
                </th>
                <th scope="col" className="dz-col-paper">
                  Breakout: result (paper)
                </th>
                <th scope="col" className="dz-col-real">
                  Yours: in
                </th>
                <th scope="col" className="dz-col-real">
                  Yours: result (on chain)
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const m = r.mine;
                const buy = m?.signatures[0];
                const sell = m && m.signatures.length > 1 ? m.signatures[m.signatures.length - 1] : undefined;
                return (
                  <tr key={r.tradeSeq} className={m?.missed ? "dz-missed" : ""}>
                    <td>
                      <strong>{r.symbol ?? shortAddr(r.mint)}</strong>
                      <div className="muted dz-small">
                        #{r.tradeSeq} · <Addr a={r.mint} />
                      </div>
                      <div className="muted dz-small">
                        {when(r.openedAt)}
                        {r.closedAt ? ` to ${when(r.closedAt)}` : " · still open"}
                      </div>
                    </td>
                    <td className="dz-col-paper" data-label="Breakout: in">{r.breakout.inUsd !== null ? money(r.breakout.inUsd) : "—"}</td>
                    <td className="dz-col-paper" data-label="Breakout: result (paper)">
                      <Result pnl={r.closedAt ? r.breakout.pnlUsd : null} pct={r.breakout.pnlPct} />
                    </td>
                    {!m ? (
                      <td className="dz-col-real muted" colSpan={2} data-label="Yours">
                        Before you followed
                      </td>
                    ) : m.missed ? (
                      <td className="dz-col-real" colSpan={2} data-label="Yours">
                        <strong className="dz-down-soft">Missed.</strong> {m.why ?? "No reason was recorded."}
                      </td>
                    ) : (
                      <>
                        <td className="dz-col-real" data-label="Yours: in">{buy ? <Tx sig={buy}>{`${money(m.costUsd)} ↗`}</Tx> : money(m.costUsd)}</td>
                        <td className="dz-col-real" data-label="Yours: result (on chain)">
                          {closedCopy(m) && sell ? (
                            <Tx sig={sell}>
                              <Result pnl={profitOf(m)} pct={m.pnlPct} /> ↗
                            </Tx>
                          ) : (
                            <Result pnl={profitOf(m)} pct={m.pnlPct} />
                          )}
                          {m.realizedUsd !== null && (
                            <div className="dz-small muted dz-back">
                              {money(m.realizedUsd)} back{closedCopy(m) ? "" : " so far"}
                              {m.signatures.length > 1 && ": "}
                              {m.signatures.slice(1).map((s, i) => (
                                <span key={s}>
                                  {i > 0 && ", "}
                                  <Tx sig={s} />
                                </span>
                              ))}
                            </div>
                          )}
                        </td>
                      </>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** The vault's value over time, as a plain line: lowest and highest marked, first and last dates under it. */
export function VaultChart({ points, marks = [] }: { points: { at: string; usd: number }[]; marks?: { at: string; kind: "deposit" | "withdrawal"; usd: number }[] }) {
  const pts = [...points].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const W = 640;
  const Hh = 180;
  const pad = { l: 64, r: 14, t: 14, b: 28 };
  const xs = pts.map((p) => Date.parse(p.at));
  const ys = pts.map((p) => p.usd);
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  let y0 = Math.min(...ys);
  let y1 = Math.max(...ys);
  if (y1 - y0 < 0.01) {
    y0 -= 1;
    y1 += 1;
  }
  const x = (t: number) => pad.l + (x1 === x0 ? (W - pad.l - pad.r) / 2 : ((t - x0) / (x1 - x0)) * (W - pad.l - pad.r));
  const y = (v: number) => pad.t + (1 - (v - y0) / (y1 - y0)) * (Hh - pad.t - pad.b);
  const line = pts.map((p, i) => `${i ? "L" : "M"}${x(xs[i]!).toFixed(1)},${y(p.usd).toFixed(1)}`).join(" ");
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  const shown = marks.length ? ` Marked: ${marks.map((m) => `${m.kind === "deposit" ? "you added" : "you took out"} ${money(m.usd)} on ${when(m.at)}`).join("; ")}.` : "";
  const label = `The vault's value: ${money(first.usd)} on ${when(first.at)}, ${money(last.usd)} on ${when(last.at)}; lowest ${money(Math.min(...ys))}, highest ${money(Math.max(...ys))}.${shown}`;
  return (
    <figure className="dz-chart">
      <figcaption className="dz-small muted">The account's value over time (on chain, in dollars){marks.length ? "; marks show money you added (+) or took out (−)" : ""}</figcaption>
      <svg viewBox={`0 0 ${W} ${Hh}`} role="img" aria-label={label} className="dz-chart-svg">
        {[y1, (y0 + y1) / 2, y0].map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} className="dz-gridline" />
            <text x={pad.l - 8} y={y(v) + 4} textAnchor="end" className="dz-axis">
              {money(v)}
            </text>
          </g>
        ))}
        <path d={line} className="dz-line" fill="none" />
        {pts.length === 1 && <circle cx={x(xs[0]!)} cy={y(first.usd)} r={4} className="dz-pt" />}
        <circle cx={x(xs[xs.length - 1]!)} cy={y(last.usd)} r={4} className="dz-pt" />
        {/* Money you added or took out: marked, never part of the result. */}
        {marks
          .filter((m) => Date.parse(m.at) >= x0 && Date.parse(m.at) <= x1 + 60_000)
          .map((m) => {
            const mx = x(Math.min(Date.parse(m.at), x1));
            return (
              <g key={`${m.at}-${m.kind}`} className={`dz-mark dz-mark-${m.kind}`}>
                <line x1={mx} x2={mx} y1={pad.t} y2={Hh - pad.b} />
                <text x={mx} y={pad.t - 2} textAnchor="middle">
                  {m.kind === "deposit" ? "+" : "−"}
                  {money(m.usd)}
                </text>
              </g>
            );
          })}
        <text x={pad.l} y={Hh - 8} className="dz-axis">
          {when(first.at)}
        </text>
        <text x={W - pad.r} y={Hh - 8} textAnchor="end" className="dz-axis">
          {when(last.at)}
        </text>
      </svg>
    </figure>
  );
}
