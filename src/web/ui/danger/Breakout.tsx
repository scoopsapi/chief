// The Breakout chapter. For an allowlisted wallet: its state, the value first (with "You, for real" next to "Breakout,
// on paper"), the open copies as cards, the latest activity, trade by trade (folded) and the account's details
// (folded). For anyone else, signed in or not: Breakout's public record, on paper, from bumpwise.dev's public data, and
// "Following is invite-only for now". The owner's own results never appear in the public view.
import { useEffect, useState } from "react";
import { ACCEPT_VERSION, type BreakoutBuilder, type BreakoutPublic, type FollowPosition, type FollowState } from "../../../core/follow/contract";
import { solscanAccount } from "../../config";
import { USDC_MINT } from "../../../core/jupiter";
import { tradesByLatest, tradeShownAt } from "../../../core/follow/publicRecord";
import type { FollowActions, PublicRecordLoader } from "../../live/types";
import { Details, Notice, TokenLogo } from "../kit";
import { Icon } from "../icons";
import { ago, shortAddr } from "../format";
import { useNow } from "../shared";
import { Activity, AccountDetails, Bars, ChapterBody, ChapterHead, StateLine, ValueBlock, type ChapterState } from "./chapter";
import { FlagMissing, flagMissing, money, signedMoney, signedPct, Tx, uiAmount, wasRevoked, when } from "./parts";
import { Results, totals } from "./Results";
import type { ManageStart } from "./Sheets";

/** How a Breakout account reads now (the pill and the state line). */
export function breakoutState(s: FollowState): ChapterState | null {
  if (s.status === "not_set_up" || !s.account) return null;
  if (wasRevoked(s))
    return {
      head: "Key removed",
      tone: "revoked",
      text: "You removed Chief's key: nothing can trade from this account again. Withdraw what is left whenever you like, under Manage.",
    };
  if (flagMissing(s.problem))
    return {
      head: "Halted",
      tone: "problem",
      text: s.problem ?? "The stop flag is missing.",
    };
  switch (s.status) {
    case "watching":
      return {
        head: "Following Breakout",
        short: "Following",
        tone: "live",
        text: "Chief copies Breakout's new trades from this account, within your limits, without asking each time.",
      };
    case "paused":
      return {
        head: "Paused",
        tone: "paused",
        text: "You paused following: no new buys. Sells and the backstops for open copies still run.",
      };
    case "stopped":
      return {
        head: "Stopped",
        tone: "stopped",
        text: "All trading is stopped on chain: nothing is bought or sold, open copies included, until you resume trading under Manage → Emergency.",
      };
    default:
      return {
        head: "Needs a look",
        tone: "problem",
        text: s.problem ?? "Something needs a look.",
      };
  }
}

const planWords = (p: NonNullable<FollowPosition["plan"]>) => {
  const fmt = (n: number) => (n >= 1 ? `$${n.toFixed(2)}` : `$${n.toPrecision(3)}`);
  const parts = [p.targetUsd !== null ? `sells at ${fmt(p.targetUsd)}` : null, p.stopUsd !== null ? `or if it falls to ${fmt(p.stopUsd)}` : null].filter(Boolean);
  const extra = [p.trailBps !== null ? `trailing ${p.trailBps / 100}% once up` : null, p.exitBy ? `out by ${when(p.exitBy)}` : null].filter(Boolean);
  return parts.length || extra.length ? `Breakout ${[parts.join(" "), ...extra].filter(Boolean).join(", ")}.` : "Breakout hasn't published its plan for this trade.";
};

/** Each open copy as a card: what it cost, what it's worth now, and Breakout's plan for it in words. */
function OpenCopies({ state }: { state: FollowState }) {
  const now = useNow(60_000);
  const open = state.positions.filter((p) => p.status !== "closed");
  const worth = (p: FollowPosition) => {
    const b = state.vaultBalances.find((x) => x.mint === p.mint);
    if (!b || b.usd === null || b.amountRaw === "0") return null;
    return (b.usd * Number(p.heldRaw)) / Number(b.amountRaw);
  };
  return (
    <section className="dz-open" aria-labelledby="dz-open-h">
      <div className="sec-h">
        <h3 id="dz-open-h">Open copies</h3>
        <span className="sec-aside">{open.length ? `${open.length} · ${money(open.reduce((n, p) => n + (worth(p) ?? 0), 0))}` : ""}</span>
      </div>
      {open.length === 0 ? (
        <p className="empty-block dz-empty">No open copies. The next one appears when Breakout buys.</p>
      ) : (
        <ul className="dz-copies">
          {open.map((p) => {
            const w = worth(p);
            const back = p.realizedUsd ?? 0;
            const change = w !== null && p.costUsd > 0 ? ((w + back - p.costUsd) / p.costUsd) * 100 : null;
            const sym = p.symbol ?? shortAddr(p.mint);
            return (
              <li key={p.tradeSeq} className="c-card dz-copy" aria-label={`Open copy ${sym}`}>
                <div className="dz-copy-top">
                  <TokenLogo symbol={p.symbol} mint={p.mint} />
                  <div className="dz-copy-t">
                    <p className="b">
                      {sym} {p.status === "exiting" && <span className="pill pill-amber">selling</span>}
                    </p>
                    <p className="dz-small muted">
                      Bought {ago(p.openedAt, now)} for {money(p.costUsd)} · {uiAmount(p.heldRaw, p.decimals)} {sym}
                    </p>
                  </div>
                  <div className="dz-copy-r">
                    <p className="b">{w === null ? "no price" : money(w)}</p>
                    {change !== null && <p className={`dz-small ${change > 0 ? "up" : change < 0 ? "down" : ""}`}>{signedPct(change)}</p>}
                  </div>
                </div>
                {p.realizedUsd !== null && <p className="dz-small muted">{money(p.realizedUsd)} came back from part sales so far.</p>}
                <p className="dz-small dz-copy-plan">{p.plan ? planWords(p.plan) : "Breakout hasn't published its plan for this trade."}</p>
                <p className="dz-small muted dz-copy-tx">
                  On Solscan:{" "}
                  {p.signatures.map((s, i) => (
                    <span key={s}>
                      {i > 0 && ", "}
                      <Tx sig={s} />
                    </span>
                  ))}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** The chapter for an allowlisted wallet (or one taken off the list that still has an account). */
export function BreakoutChapter({
  state,
  actions,
  reload,
  onSetup,
  onManage,
}: {
  state: FollowState;
  actions: FollowActions;
  reload: () => void;
  onSetup: () => void;
  onManage: (start: ManageStart) => void;
}) {
  const st = breakoutState(state);
  const set = state.status !== "not_set_up" && !!state.account;
  const accepted = state.accepted?.version === ACCEPT_VERSION;
  const revoked = wasRevoked(state);
  const t = totals(state.results);
  const mine = state.money && state.money.gainUsd !== null && state.money.putInUsd > 0 ? (state.money.gainUsd / state.money.putInUsd) * 100 : null;
  const missedBig = state.results.filter((r) => r.mine?.missed && (r.breakout.pnlUsd ?? 0) > 0).map((r) => r.symbol ?? shortAddr(r.mint));
  const quietProblem = st && st.tone === "live" && state.problem ? state.problem : null; // e.g. the Solana allowance used up
  return (
    <section id="dz-breakout" className="dz-chapter dz-chapter-breakout" aria-labelledby="dz-ch-breakout">
      <ChapterHead
        id="dz-ch-breakout"
        title="Follow Breakout"
        line="Copies Bumpwise Traders' Breakout, an AI trader, from an account your wallet owns."
        state={st}
        actions={
          set ? (
            <>
              <button className="btn btn-primary" onClick={() => onManage(null)}>
                Manage
              </button>
              <button className="btn" onClick={() => onManage("deposit")} disabled={revoked} aria-label="Add money to Breakout">
                <Icon name="coins" /> Add money
              </button>
            </>
          ) : (
            <button className="btn btn-primary" onClick={onSetup}>
              {state.setup && state.setup.done.length ? "Carry on setting up" : "Follow Breakout"}
            </button>
          )
        }
      />
      {set && !accepted && (
        <Notice
          tone="warn"
          title="The warning's wording changed"
          action={
            <button className="btn btn-small" onClick={onSetup}>
              Read it again
            </button>
          }
        >
          No new copies until you read it again and accept. Your money controls stay open under Manage.
        </Notice>
      )}
      {!set && (
        <div className="dz-intro">
          {state.setup && state.setup.done.length ? (
            <p className="dz-text">
              Your setup is under way: {state.setup.done.length} of {state.setup.steps} steps are on Solana. Carry on from the next one.
            </p>
          ) : (
            <ul className="dz-howlist">
              <li>Your wallet makes an account it owns and moves the USDC you choose into it.</li>
              <li>Chief's key copies each new Breakout trade from it, within daily and per-swap limits written on chain.</li>
              <li>You can pause, stop everything, or take your money out at any time. You can lose what you put in.</li>
            </ul>
          )}
        </div>
      )}
      {set && (
        <>
          <FlagMissing missing={flagMissing(state.problem)} owner={actions.owner} onChanged={reload} />
          {st && st.tone !== "live" && <StateLine state={st} />}
          {quietProblem && <Notice tone="rest">{quietProblem}</Notice>}
          <ChapterBody
            main={
              <>
                <ValueBlock label="Money in Breakout" money={state.money} series={state.vaultValue} transfers={state.transfers} since={state.account!.createdAt}>
                  <Bars
                    mine={mine}
                    paper={t.bClosed ? t.bPct : null}
                    note={
                      <>
                        Yours is what this account made after fees, on chain. Breakout's is its paper record on the trades since you started.
                        {missedBig.length ? ` You missed ${missedBig.join(", ")}.` : ""}
                      </>
                    }
                  />
                </ValueBlock>
                <OpenCopies state={state} />
              </>
            }
            side={
              <>
                <Activity journal={state.journal} empty="Nothing yet. The first entry appears when Breakout trades." />
                <Details summary="Trade by trade" sum={`${state.results.length} trade${state.results.length === 1 ? "" : "s"}`} card className="dz-tbt">
                  <Results state={state} />
                </Details>
                <AccountDetails
                  account={state.account!}
                  keyName="Chief key"
                  extra={
                    <>
                      <div>
                        <dt>Trade signals</dt>
                        <dd>{state.feed.source === "push" ? "Signed pushes from Bumpwise Traders" : "Bumpwise Traders' public site"}</dd>
                      </div>
                      <div>
                        <dt>Breakout's last event</dt>
                        <dd>{state.feed.lastEventAt ? ago(state.feed.lastEventAt) : "none yet"}</dd>
                      </div>
                      <div>
                        <dt>Last check</dt>
                        <dd>{state.feed.lastCheckedAt ? ago(state.feed.lastCheckedAt) : "not yet"}</dd>
                      </div>
                    </>
                  }
                />
              </>
            }
          />
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------- the public view

const EXIT: Record<string, string> = {
  take_profit: "hit its target",
  target: "hit its target",
  stop: "stopped out",
  stop_loss: "stopped out",
  trail: "trailing stop",
  trailing_stop: "trailing stop",
  time: "time limit",
  time_limit: "time limit",
};

/** Breakout's paper record, cumulative over its closed trades (oldest first), for the chart. */
function paperSeries(r: BreakoutPublic): { at: string; usd: number }[] {
  const closed = r.trades.filter((t) => !t.open && t.closedAt && t.pnlUsd !== null).sort((a, b) => Date.parse(a.closedAt!) - Date.parse(b.closedAt!));
  let sum = 0;
  return closed.map((t) => ({ at: t.closedAt!, usd: (sum += t.pnlUsd!) }));
}

function PaperChart({ points }: { points: { at: string; usd: number }[] }) {
  if (points.length < 2) return null;
  const W = 600;
  const H = 150;
  const ys = [0, ...points.map((p) => p.usd)];
  const lo = Math.min(...ys);
  const hi = Math.max(...ys);
  const y = (v: number) => 12 + (hi === lo ? 0.5 : 1 - (v - lo) / (hi - lo)) * (H - 34);
  const x = (i: number) => (i / (points.length - 1)) * W;
  const d = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.usd).toFixed(1)}`).join(" ");
  const last = points[points.length - 1]!;
  return (
    <svg
      className="dz-chart-svg dz-paper-chart"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={`Breakout's paper result over its last ${points.length} closed trades: ${signedMoney(last.usd)} in all, from ${when(points[0]!.at)} to ${when(last.at)}.`}
    >
      <line x1={0} x2={W} y1={y(0)} y2={y(0)} className="dz-gridline" />
      <path d={d} className="dz-line dz-line-ghost" fill="none" />
      <circle cx={W} cy={y(last.usd)} r={4} className="dz-pt" />
      <text x={0} y={H - 4} className="dz-axis">
        {when(points[0]!.at)}
      </text>
      <text x={W} y={H - 4} textAnchor="end" className="dz-axis">
        {when(last.at)}
      </text>
    </svg>
  );
}

/** The builder's account value as a sparkline (the owner's chart, small): no axes, the last point marked. */
function MiniValue({ points, days }: { points: { at: string; usd: number }[]; days: number }) {
  if (points.length < 2) return null;
  const W = 132;
  const H = 40;
  const ts = points.map((p) => Date.parse(p.at));
  const ys = points.map((p) => p.usd);
  const t0 = Math.min(...ts);
  const t1 = Math.max(...ts);
  let lo = Math.min(...ys);
  let hi = Math.max(...ys);
  if (hi - lo < 0.01) {
    lo -= 1;
    hi += 1;
  }
  const x = (t: number) => 3 + (t1 === t0 ? 0.5 : (t - t0) / (t1 - t0)) * (W - 6);
  const y = (v: number) => 4 + (1 - (v - lo) / (hi - lo)) * (H - 8);
  const d = points.map((p, i) => `${i ? "L" : "M"}${x(ts[i]!).toFixed(1)},${y(p.usd).toFixed(1)}`).join(" ");
  const first = points[0]!;
  const last = points[points.length - 1]!;
  return (
    <svg className="dz-builder-spark" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`The builder's account value over the last ${days} days: ${money(first.usd)} on ${when(first.at)}, ${money(last.usd)} on ${when(last.at)}.`}>
      <path d={d} className="dz-line" fill="none" />
      <circle cx={x(ts[ts.length - 1]!)} cy={y(last.usd)} r={3} className="dz-pt" />
    </svg>
  );
}

const BUILDER_NOT_LIVE: Record<Exclude<BreakoutBuilder["status"], "watching">, string> = {
  paused: "Paused right now: no new copies.",
  stopped: "Stopped on chain right now.",
  problem: "Not copying right now.",
};

/** The builder's own follow account, real money: what it put in, what it's worth, and the vault to check on chain. */
function BuilderCard({ b }: { b: BreakoutBuilder }) {
  const gain = b.nowUsd === null ? null : b.nowUsd - b.putInUsd + b.takenOutUsd;
  const pct = gain !== null && b.putInUsd > 0 ? (gain / b.putInUsd) * 100 : null;
  const days = Math.max(1, Math.round((Date.parse(b.series[b.series.length - 1]?.at ?? b.since) - Date.parse(b.series[0]?.at ?? b.since)) / 86_400_000));
  return (
    <div className="c-card dz-builder" aria-label="The builder's own account">
      <div className="dz-builder-top">
        <p className="dz-builder-line">
          {b.status === "watching" ? "The builder's own account follows Breakout live, with real money, under the same rules." : "The builder's own account follows Breakout with real money, under the same rules."}
          {b.status !== "watching" && <span className="muted"> {BUILDER_NOT_LIVE[b.status]}</span>}
        </p>
        <MiniValue points={b.series} days={days} />
      </div>
      <p className="dz-builder-money">
        Put in {money(b.putInUsd)}
        {b.nowUsd !== null && (
          <>
            {" "}
            · now worth {money(b.nowUsd)}
            {pct !== null && <span className={pct > 0 ? "up" : pct < 0 ? "down" : ""}> ({signedPct(pct)})</span>}
          </>
        )}
      </p>
      <p className="dz-small muted">
        Since {when(b.since)}
        {b.openCopies ? ` · ${b.openCopies} open cop${b.openCopies === 1 ? "y" : "ies"}` : ""} ·{" "}
        <a href={solscanAccount(b.vault)} target="_blank" rel="noreferrer" title={b.vault}>
          <span className="mono">{shortAddr(b.vault)}</span>: see every trade on chain ↗
        </a>
      </p>
    </div>
  );
}

/** Breakout for anyone: its own published trades, on paper, and following locked. */
export function PublicBreakout({ load, signedIn }: { load: PublicRecordLoader; signedIn: boolean }) {
  const now = useNow(60_000);
  const [rec, setRec] = useState<BreakoutPublic | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    load().then(
      (r) => live && setRec(r),
      (e) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [load]);
  const t = rec?.totals;
  const pct = t && t.inUsd > 0 ? (t.pnlUsd / t.inUsd) * 100 : null;
  return (
    <section id="dz-breakout" className="dz-chapter dz-chapter-breakout dz-public" aria-labelledby="dz-ch-breakout">
      <ChapterHead
        id="dz-ch-breakout"
        title="Breakout"
        line="An AI trader by Bumpwise Traders. It buys Solana tokens breaking out of a range, sets a stop and a target on each, and publishes every trade."
        state={{ head: "On paper", tone: "paused", text: "" }}
      />
      <ChapterBody
        main={
          <>
            {error && !rec ? (
              <Notice tone="rest" title="Breakout's record couldn't be read just now" role="status">
                {error}
              </Notice>
            ) : !rec ? (
              <div className="skeleton dz-skel dz-skel-said" role="status">
                Loading Breakout's record…
              </div>
            ) : (
              <>
                {rec.builder && <BuilderCard b={rec.builder} />}
                <div className="c-card dz-record">
                  <p className="dz-value-k">Breakout's record, on paper</p>
                  <p className={`dz-value-now big-num ${pct === null ? "" : pct > 0 ? "up" : pct < 0 ? "down" : ""}`}>{pct === null ? "—" : signedPct(pct)}</p>
                  {t!.closed === 0 ? (
                    <p className="dz-small muted">No closed trades published yet{t!.open ? `; ${t!.open} open` : ""}.</p>
                  ) : (
                    <p className="dz-small muted">
                      {t!.closed} closed trade{t!.closed === 1 ? "" : "s"} · {t!.wins} won, {t!.closed - t!.wins} lost
                      {t!.open ? ` · ${t!.open} open` : ""} · {signedMoney(t!.pnlUsd)} on {money(t!.inUsd)} traded
                    </p>
                  )}
                  <PaperChart points={paperSeries(rec)} />
                  <p className="dz-small muted">
                    Paper results: Breakout's own published trades before fees. A real copy lands a little later and pays fees. Read {rec.readAt ? ago(rec.readAt, now) : "just now"}.
                  </p>
                </div>
                <div className="sec-h">
                  <h3>Recent trades</h3>
                  <a className="sec-aside" href="https://bumpwise.dev" target="_blank" rel="noreferrer">
                    All on bumpwise.dev ↗
                  </a>
                </div>
                {rec.trades.length === 0 ? (
                  <p className="empty-block dz-empty">No trades published yet.</p>
                ) : (
                  <ul className="c-card flush dz-ptrades">
                    {tradesByLatest(rec.trades)
                      .slice(0, 6)
                      .map((x) => {
                      const sym = x.symbol ?? shortAddr(x.mint);
                      return (
                        <li key={x.seq} className="dz-ptrade" data-at={new Date(tradeShownAt(x)).toISOString()}>
                          <TokenLogo symbol={x.symbol} mint={x.mint} />
                          <span className="dz-latest-t">
                            <span className="dz-latest-title">{x.open ? `Bought ${sym}` : `Sold ${sym}`}</span>
                            <span className="dz-latest-sub">{x.open ? `${ago(x.openedAt, now)} · still open` : `${ago(x.closedAt ?? x.openedAt, now)} · ${EXIT[x.exitReason ?? ""] ?? "closed"}`}</span>
                          </span>
                          <span className={`dz-latest-r ${x.pnlPct === null ? "muted" : x.pnlPct > 0 ? "up" : x.pnlPct < 0 ? "down" : ""}`}>
                            {x.open || x.pnlPct === null ? "open" : signedPct(x.pnlPct)}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </>
            )}
          </>
        }
        side={
          <div className="c-card dz-follow-locked">
            <p className="b">Follow Breakout</p>
            <p className="dz-small">Chief copies each new Breakout trade into an account your wallet owns, within daily and per-swap limits written on the blockchain.</p>
            <button className="btn btn-block" disabled aria-describedby="dz-locked-why">
              <Icon name="lock" /> Following is invite-only for now
            </button>
            <p className="dz-small muted" id="dz-locked-why">
              {signedIn ? "This wallet isn't invited yet." : "Connect your wallet to see whether it's invited."} You can lose everything you put in. Not financial advice.
            </p>
          </div>
        }
      />
    </section>
  );
}

export const usdcOf = (s: Pick<FollowState, "vaultBalances">) => s.vaultBalances.find((b) => b.mint === USDC_MINT)?.usd ?? 0;
