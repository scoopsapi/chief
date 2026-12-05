import { useChief } from "../live/ChiefProvider";
import type { ViewKind } from "../live/types";
import { CardView } from "./CardView";
import { Console } from "./Console";
import { Counter, Memory, Timeline, WatchStatus } from "./Panels";
import { Holdings } from "./Holdings";
import { BriefPanel } from "./BriefPanel";
import { HOLDING_NOTES, NEEDS_YOU } from "../../core/checkin";
import { Orders } from "./Orders";
import { TradingPanel } from "./TradingPanel";
import { useNow } from "./shared";
import { ago, movePct, shortAddr, until } from "./format";
import { solscanAccount } from "../config";
import { localTime, madeAt } from "../limits";

/** "at 7:00 PM" or "tomorrow at 7:00 PM", in the reader's own time. */
const startsPhrase = (iso: string, now: number) => {
  const t = localTime(iso, now);
  return t.startsWith("tomorrow") ? t : `at ${t}`;
};

const KIND_LABEL: Record<ViewKind, string> = { demo: "Demo wallet · read-only", sample: "Sample wallet", pasted: "Any wallet · read-only look", own: "Your wallet" };

function greeting(h: number) {
  return h < 5 ? "Late night" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

/** Shown instead of any data when the agent cannot be reached: nothing is invented to fill the page. */
function Offline({ reason, onRetry, kind }: { reason: string; onRetry: () => void; kind: ViewKind }) {
  return (
    <section className="panel offline" role="alert" aria-labelledby="offline-h">
      <p className="kicker">Agent unreachable</p>
      <h2 id="offline-h" className="offline-h">
        I can't reach {kind === "own" ? "your" : "this wallet's"} agent right now.
      </h2>
      <p className="offline-p">
        The page could not get the agent's state ({reason}). Rather than show anything that might not be true, it shows nothing.
        {kind === "own" ? " Your hourly runs are kept by the agent itself, not by this page." : ""}
      </p>
      <div className="card-actions">
        <button className="btn btn-primary" onClick={onRetry}>
          Try again
        </button>
        <a className="btn btn-ghost" href="/">
          Back to the start
        </a>
      </div>
    </section>
  );
}

export function WalletView({ me }: { me: string | null }) {
  const { state, source, offlineReason, retry, wallet, kind } = useChief();
  const now = useNow(15_000);
  const canAct = source === "mock" || (me !== null && me === wallet);
  const open = state?.cards.filter((c) => c.status === "open") ?? [];
  const needs = open.filter((c) => NEEDS_YOU.has(c.kind));
  const recentDone = (state?.cards ?? []).filter((c) => c.status !== "open" && NEEDS_YOU.has(c.kind) && now - Date.parse(c.updatedAt) < 48 * 3600_000).slice(0, 4);
  const notes = open.filter((c) => HOLDING_NOTES.has(c.kind));
  const chores = (state?.cards ?? []).filter((c) => c.kind === "reclaim").slice(0, 6);
  const openChores = chores.filter((c) => c.status === "open").length;
  const date = new Date(now).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
  const fresh = state && !state.lastRun && !state.currentRun;
  // A run woken by a move leads the hero: what moved, and that the agent looked into it.
  const liveEvent = state?.currentRun?.trigger === "event" ? state.currentRun.event : undefined;
  const lastEvent = !state?.currentRun && state?.lastRun?.trigger === "event" ? state.lastRun.event : undefined;
  const evName = (e: { symbol?: string; mint: string }) => e.symbol ?? shortAddr(e.mint);

  return (
    <main id="main" className="wallet-view">
      {source === "mock" && (
        <p className="banner" role="note">
          <strong>Sample data.</strong> Mock mode is on (?mock=1). Signing here is simulated; nothing is sent.{" "}
          <a href="/" className="banner-leave">
            Leave sample data
          </a>
        </p>
      )}

      <section className="brief" aria-labelledby="brief-h">
        <p className="kicker brief-kicker">
          {date} ·{" "}
          <a href={solscanAccount(wallet)} target="_blank" rel="noreferrer" className="mono">
            {shortAddr(wallet)}
          </a>{" "}
          · {KIND_LABEL[kind]}
        </p>
        <h1 id="brief-h" className="brief-h">
          {source === "offline" ? (
            "Your chief of staff is out of reach."
          ) : !state ? (
            "Connecting to your chief of staff…"
          ) : liveEvent ? (
            <>
              {evName(liveEvent)} just moved <em>{movePct(liveEvent.changePct)}</em>. I'm looking into it now.
            </>
          ) : lastEvent ? (
            <>
              I noticed {evName(lastEvent)} move <em>{movePct(lastEvent.changePct)}</em> and looked into it.
            </>
          ) : state.currentRun && !state.portfolio ? (
            <>Looking over this wallet now.</>
          ) : fresh ? (
            <>No run yet for this wallet.</>
          ) : kind === "own" ? (
            <>{greeting(new Date(now).getHours())}. Here's your wallet.</>
          ) : (
            <>Here's this wallet.</>
          )}
        </h1>
        {state && (
          <p className="brief-sub">
            {needs.length > 0 ? (
              <>
                <strong>
                  {needs.length} thing{needs.length > 1 ? "s" : ""} need{needs.length > 1 ? "" : "s"} you.
                </strong>{" "}
              </>
            ) : state.currentRun || fresh ? null : (
              <>Nothing needs you right now. </>
            )}
            {fresh && !state.currentRun && <>Press Run now under How I work to start the first look. </>}
            {state.lastRun && kind !== "own" && <span className="saved-look">Chief's look from {madeAt(state.lastRun.startedAt, now)}</span>}
            {state.lastRun && kind === "own" && <>Last checked {ago(state.lastRun.finishedAt ?? state.lastRun.startedAt, now)}</>}
            {state.nextRunAt && <>, next in {until(state.nextRunAt, now)}</>}
            {state.lastRun || state.nextRunAt ? "." : ""}
            {state.status === "sleeping" && <> The agent is asleep after a week without a visit; it wakes when you sign in and open this page.</>}
            {kind === "own" && state.hourlyFrom && Date.parse(state.hourlyFrom) > now && (
              <span className="hourly-later">
                {" "}
                Chief has started all the new agents it can today, so your hourly checks start {startsPhrase(state.hourlyFrom, now)}. Until then I look when you open this page or tap Run now.
              </span>
            )}
          </p>
        )}
        {state && <WatchStatus />}
      </section>

      {source === "offline" && !state ? (
        <Offline reason={offlineReason ?? "no answer"} onRetry={retry} kind={kind} />
      ) : (
        <>
          <div className="layout">
            <div className="col-main">
              <Holdings canAct={canAct} />
              <BriefPanel />
              <section className="inbox" aria-labelledby="inbox-h">
                <h2 id="inbox-h" className="section-h">
                  Needs you
                </h2>
                {!state && <div className="skeleton" aria-hidden="true" />}
                {state && needs.length === 0 && (
                  <p className="empty">
                    {state.currentRun && !state.lastRun
                      ? "Anything that needs a decision will land here when this look finishes."
                      : `Nothing needs you. I'm watching ${state.portfolio ? `your ${state.portfolio.holdings.length + state.portfolio.more.count} holdings` : "this wallet"} and check in every hour.`}
                  </p>
                )}
                {needs.map((c, i) => (
                  <CardView key={c.id} card={c} canAct={canAct} index={i} />
                ))}
                {recentDone.map((c, i) => (
                  <CardView key={c.id} card={c} canAct={canAct} index={needs.length + i} />
                ))}
              </section>
              {notes.length > 0 && (
                <section className="inbox notes" aria-labelledby="notes-h">
                  <h2 id="notes-h" className="section-h">
                    Notes on your holdings
                  </h2>
                  {notes.map((c, i) => (
                    <CardView key={c.id} card={c} canAct={canAct} index={i} />
                  ))}
                </section>
              )}
              <TradingPanel canAct={canAct} />
            </div>
            <aside className="col-side col-stack" aria-label="Your standing orders and what I've learned">
              <Orders canAct={canAct} />
              <Memory />
            </aside>
          </div>

          <div className="layout-2 folds">
            <details className="panel fold">
              <summary>
                <span className="panel-h">Housekeeping</span>
                <span className="fold-sub">{openChores ? "SOL sitting in empty token accounts, whenever you want it back" : "Nothing to tidy right now"}</span>
              </summary>
              <div className="fold-body">
                <Counter />
                {chores.map((c, i) => (
                  <CardView key={c.id} card={c} canAct={canAct} index={i} />
                ))}
              </div>
            </details>
            <details className="panel fold">
              <summary>
                <span className="panel-h">How I work</span>
                <span className="fold-sub">The last look, call by call, and every hourly check-in</span>
              </summary>
              <div className="fold-body">
                <Console />
                <Timeline />
              </div>
            </details>
          </div>
        </>
      )}
    </main>
  );
}
