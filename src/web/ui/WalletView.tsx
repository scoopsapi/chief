import { useChief } from "../live/ChiefProvider";
import type { ViewKind } from "../live/types";
import { CardView } from "./CardView";
import { Console } from "./Console";
import { Counter, Memory, Timeline } from "./Panels";
import { useNow } from "./shared";
import { ago, shortAddr, until } from "./format";
import { solscanAccount } from "../config";

const KIND_LABEL: Record<ViewKind, string> = { demo: "Demo wallet · read-only", sample: "Sample wallet", pasted: "Any wallet · read-only look", own: "Your wallet" };

function greeting(h: number) {
  return h < 5 ? "Late night" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

export function WalletView({ me }: { me: string | null }) {
  const { state, source, fallbackReason, wallet, kind } = useChief();
  const now = useNow(15_000);
  const canAct = source === "mock" || kind === "own" || (me !== null && me === wallet);
  const open = state?.cards.filter((c) => c.status === "open") ?? [];
  const nightRuns = state?.timeline.filter((r) => r.trigger === "schedule" && now - Date.parse(r.at) < 14 * 3600_000).length ?? 0;
  const date = new Date(now).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });

  return (
    <main id="main" className="wallet-view">
      {source === "mock" && (
        <p className="banner" role="note">
          <strong>Sample data.</strong> {fallbackReason ? `Showing a mock agent because ${fallbackReason}.` : "Mock mode is on (?mock=1)."} Signing here is simulated; nothing is sent.
        </p>
      )}

      <section className="brief" aria-labelledby="brief-h">
        <p className="kicker brief-kicker">
          {date} · <a href={solscanAccount(wallet)} target="_blank" rel="noreferrer" className="mono">{shortAddr(wallet)}</a> · {KIND_LABEL[kind]}
        </p>
        <h1 id="brief-h" className="brief-h">
          {!state ? (
            "Connecting to your chief of staff…"
          ) : nightRuns > 1 ? (
            <>
              {greeting(new Date(now).getHours())}. While you slept, I ran <em>{nightRuns} times</em>.
            </>
          ) : state.currentRun ? (
            <>Looking over this wallet now.</>
          ) : (
            <>Here's what I found.</>
          )}
        </h1>
        {state && (
          <p className="brief-sub">
            {open.length > 0 ? (
              <>
                <strong>
                  {open.length} thing{open.length > 1 ? "s" : ""} worth your time.
                </strong>{" "}
              </>
            ) : state.currentRun ? null : (
              <>Nothing needs you right now. </>
            )}
            {state.lastRun && <>Last run {ago(state.lastRun.finishedAt ?? state.lastRun.startedAt, now)}</>}
            {state.nextRunAt && <>, next in {until(state.nextRunAt, now)}</>}
            {state.lastRun || state.nextRunAt ? "." : ""}
          </p>
        )}
      </section>

      <div className="layout">
        <div className="col-main">
          <Counter />
          <section className="inbox" aria-labelledby="inbox-h">
            <h2 id="inbox-h" className="section-h">
              Inbox
            </h2>
            {!state && <div className="skeleton" aria-hidden="true" />}
            {state && state.cards.length === 0 && (
              <p className="empty">{state.currentRun ? "The first cards will land here when this run finishes." : "All clear. I'll keep looking every hour."}</p>
            )}
            {state?.cards.map((c, i) => (
              <CardView key={c.id} card={c} canAct={canAct} index={i} />
            ))}
          </section>
        </div>
        <aside className="col-side" aria-label="How the agent got here">
          <Console />
        </aside>
      </div>

      <div className="layout-2">
        <Memory />
        <Timeline />
      </div>
    </main>
  );
}
