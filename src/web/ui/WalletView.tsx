// A wallet's page: yours when signed in (home), or a looked-up or example wallet, read-only. In a fixed order: what it
// is worth and today's change, the quick actions, what needs you, what changed since you last looked, what you hold,
// then "Chief works for you" (alerts, your trading, SOL to get back, activity). Trade, alerts and clean-up open as
// sheets over the page. Owner-only controls are hidden (not greyed) on someone else's wallet. The trading habits fold
// shows its first finding while closed; on a narrow screen (one column) it sits under the brief, not below the holdings.
import { useEffect, useState, type ReactNode } from "react";
import { useChief } from "../live/ChiefProvider";
import type { ViewKind } from "../live/types";
import { CardView } from "./CardView";
import { Console } from "./Console";
import { Counter, Memory, Timeline, WatchStatus } from "./Panels";
import { Holdings } from "./Holdings";
import { BriefPanel } from "./BriefPanel";
import { isInformation, needsOwner } from "../../core/checkin";
import { AlertForm, AlertList, ORDER_EXAMPLES } from "./Orders";
import { TRADING_WORDS, TradingPanel } from "./TradingPanel";
import { TradePanel } from "./TradePanel";
import { INSIDE, useNow } from "./shared";
import { ago, clockDated, eventText, money, movePct, shortAddr, solUsd, toneOf } from "./format";
import { demoTitle, isDemoWallet, sampleFor, solscanAccount } from "../config";
import { localTime, madeAt, refreshLimits, useLimits } from "../limits";
import { errorText, plainError } from "../wallet";
import { LimitNote } from "./Limits";
import { Change, Details, Sheet, SheetBusy, Skeleton, TokenLogo } from "./kit";
import { Icon } from "./icons";
import { cleanupLamportsOf, solPriceOf } from "./cardMoney";
import { isSpam } from "../../core/spam";
import { hiddenName, leftOutLine, splitHoldings } from "./spam";
import { tradingIsCurrent } from "../../core/tradingFresh";
import { caughtOf, checkedOf, headlineOf } from "../findings";
import { CaughtStrip, HeadlineFindings } from "./Headline";

/** "at 7:00 PM" or "tomorrow at 7:00 PM", in the reader's own time. */
const startsPhrase = (iso: string, now: number) => {
  const t = localTime(iso, now);
  return t.startsWith("tomorrow") ? t : `at ${t}`;
};

function kindLabel(kind: ViewKind, wallet: string): string {
  if (kind === "demo" || isDemoWallet(wallet)) return `Example: ${demoTitle().toLowerCase()}`;
  if (kind === "sample") return `Example: ${sampleFor(wallet)?.title.toLowerCase() ?? "a sample wallet"}`;
  if (kind === "pasted") return "Looked up";
  return "Your wallet";
}

/** Shown instead of any data when the agent cannot be reached: nothing is invented to fill the page. */
function Offline({ onRetry, kind }: { onRetry: () => void; kind: ViewKind }) {
  return (
    <section className="c-card offline" role="alert" aria-labelledby="offline-h">
      <p className="kicker">Agent unreachable</p>
      <h2 id="offline-h" className="offline-h">
        Chief can't reach {kind === "own" ? "your" : "this"} wallet right now.
      </h2>
      <p className="offline-p">Rather than show something that might not be true, it shows nothing.{kind === "own" ? " Your regular checks keep running on their own." : ""}</p>
      <div className="card-actions">
        <button className="btn btn-primary" onClick={onRetry}>
          Try again
        </button>
        <a className="btn btn-link" href="/">
          Back to the start
        </a>
      </div>
    </section>
  );
}

/** Check now: a fresh look at this wallet (Run now), with its limit beside it. */
function CheckNow({ kind }: { kind: ViewKind }) {
  const { state, actions, source, wallet } = useChief();
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const running = !!state?.currentRun;
  if (source !== "live" && source !== "mock") return null;
  async function run() {
    setAsking(true);
    setNote(null);
    try {
      const r = await actions.runNow();
      if (!r.started) setNote(r.reason ? `Not started: ${r.reason}.` : "Not started.");
    } catch (e) {
      setNote(`Check now failed: ${plainError(errorText(e))}`);
    } finally {
      setAsking(false);
      void refreshLimits();
    }
  }
  return (
    <div className="check-now">
      <button className="btn btn-small" onClick={run} disabled={running || asking}>
        <Icon name="refresh" />
        {running ? "Checking…" : asking ? "Starting…" : "Check now"}
      </button>
      {source === "live" && <LimitNote k={kind === "own" ? "run_now" : "looks"} />}
      {note && (
        <p className="check-note" role="status">
          {note}
        </p>
      )}
    </div>
  );
}

function QuickAction({ icon, label, sub, onClick }: { icon: "trade" | "bell" | "broom"; label: string; sub?: string; onClick: () => void }) {
  return (
    <button type="button" className="qa" onClick={onClick}>
      <Icon name={icon} />
      <span className="qa-t">{label}</span>
      {sub && <span className="qa-s">{sub}</span>}
    </button>
  );
}

/** Two columns (the side column beside the page) from this width up: the same breakpoint as .wallet-cols in styles.css. */
const TWO_COLUMNS = "(min-width: 960px)";
function useTwoColumns(): boolean {
  const [two, setTwo] = useState(() => typeof matchMedia === "function" && matchMedia(TWO_COLUMNS).matches);
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const m = matchMedia(TWO_COLUMNS);
    const on = () => setTwo(m.matches);
    on();
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return two;
}

/** This page's address with ?mock=1 added: the same wallet, on sample data. */
function withMock(): string {
  const u = new URL(location.href);
  u.searchParams.set("mock", "1");
  return `${u.pathname}${u.search}`;
}

type SheetKind = { kind: "trade"; mint: string | null } | { kind: "alerts" } | { kind: "cleanup" } | null;

export function WalletView({ me, onConnect, onMine }: { me: string | null; onConnect: () => void; onMine: () => void }) {
  const { state, source, retry, wallet, kind } = useChief();
  const now = useNow(15_000);
  const [sheet, setSheet] = useState<SheetKind>(null);
  const [busy, setBusy] = useState(false);
  const canAct = source === "mock" || (me !== null && me === wallet);
  const own = kind === "own";
  // One of the example wallets (the demo or a sample), seen by anyone but its owner.
  const example = !own && (kind === "demo" || kind === "sample");
  const open = state?.cards.filter((c) => c.status === "open") ?? [];
  // What needs its owner: cards with something to sign. Information only (why it moved, a stock note) never "needs" anyone.
  const needs = open.filter(needsOwner);
  const recentDone = (state?.cards ?? []).filter((c) => c.status !== "open" && needsOwner(c) && now - Date.parse(c.updatedAt) < 48 * 3600_000).slice(0, 4);
  const notes = open.filter(isInformation);
  const notesHeading = own ? "For your information" : "For information";
  const chores = (state?.cards ?? []).filter((c) => c.kind === "reclaim").slice(0, 6);
  const openChores = chores.filter((c) => c.status === "open");
  const p = state?.portfolio;
  const solPrice = solPriceOf(p?.holdings);
  const cleanupLamports = cleanupLamportsOf(openChores);
  const cleanupUsd = solPrice ? (cleanupLamports / 1e9) * solPrice : null;
  const fresh = state && !state.lastRun && !state.currentRun;
  const liveEvent = state?.currentRun?.trigger === "event" ? state.currentRun.event : undefined;
  // Hidden tokens never count toward the total: a fake (spam by name) or a token priced by a market with almost no money
  // in it would only mislead. The total and today's change both leave them out, so a pumped fake moves neither.
  const split = p ? splitHoldings(p) : null;
  const spamRows = split?.hidden ?? [];
  const totalUsd = split?.totalUsd ?? null;
  const changePct = split?.changePct ?? null;
  // Each counted holding's own change in dollars, summed (a holding without a 24-hour change adds nothing: spam.ts today).
  const todayUsd = split?.todayUsd ?? null;
  const leftOut = changePct !== null ? leftOutLine(split?.leftOut ?? 0) : null;
  // A hidden token can be traded too (after "Show anyway"), under its short mint, never its own name (spam or not, as the
  // hidden list shows it).
  const tradeRow = sheet?.kind === "trade" && sheet.mint ? [...(p?.holdings ?? []), ...spamRows].find((h) => h.mint === sheet.mint) : undefined;
  const tradeH = tradeRow && (isSpam(tradeRow) || spamRows.some((h) => h.mint === tradeRow.mint)) ? { ...tradeRow, symbol: hiddenName(tradeRow.mint), imageUrl: undefined } : tradeRow;
  const tradable = (p?.holdings ?? []).filter((h) => !h.native && h.symbol !== "USDC" && h.priceUsd != null && !isSpam(h));
  const close = () => {
    setSheet(null);
    setBusy(false);
  };
  const twoColumns = useTwoColumns();
  // A fresh local copy with no CoinGecko or Helius key (the server says so, GET /api/limits): say why nothing loads.
  const limitsView = useLimits();
  const noDataKeys = source === "live" && limitsView?.noDataKeys === true;
  // The owner's own trading, or (read-only) an example wallet's; under ?mock=1 only when the sample carries one.
  const showTrading = !!state && (own || ((kind === "demo" || kind === "sample") && (source !== "mock" || !!state.trading)));
  // The first thing read under the total: the wallet's strongest findings (findings.ts), never during a first look.
  // A quiet headline ("Nothing stands out ...") never sits above cards that need the owner: the status line leads then.
  const headline = ((h) => (h && h.quiet && needs.length > 0 ? null : h))(p ? headlineOf(state) : null);
  const caught = p ? caughtOf(state, own) : [];
  const reading = state?.trading?.status === "ok" && tradingIsCurrent(state.trading) ? state.trading : null;
  const firstFinding = reading?.findings[0]?.line ?? null;
  // Habits the headline doesn't show: "See trading habits" opens the habits fold, where they are.
  // A habit is "in the headline" when a headline finding is of its kind (the engine words it its own way), or says it
  // in the same words (the trading reading's own line, as the stand-in headline shows it).
  const inHeadline = (f: { id: string; line: string }) => !!headline && !headline.quiet && headline.items.some((i) => i.kind === f.id || i.line === f.line);
  const habitsBeyond = !!headline && !headline.quiet && !!reading && reading.findings.some((f) => !inHeadline(f));
  const openHabits = () => {
    const d = document.querySelector<HTMLDetailsElement>("details.works-trading");
    if (!d) return;
    d.open = true;
    d.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  };
  // Closed from the start, with its count and its first line (when the headline doesn't already say it): open, it would
  // list the headline's own habit again. "See trading habits" opens it.
  // A reading with nothing in it: no fold on someone else's wallet (never "0 found"); the owner's says so in a plain line.
  const noHabits = !!reading && reading.findings.length === 0;
  const tradingFold = showTrading && !(noHabits && !own) && (
    <Details
      card
      className="works-trading"
      summary={<SumLine icon="activity" t={own ? "Your trading habits" : "This wallet's trading habits"} />}
      sum={reading && !noHabits ? `${reading.findings.length} found` : undefined}
      peek={
        noHabits ? (
          TRADING_WORDS.own.none
        ) : // Not when the headline under the total already says it.
        firstFinding && reading && !inHeadline(reading.findings[0]!) ? (
          <>
            {firstFinding} <span className="fold-peek-more">{reading.findings.length > 1 ? `See all ${reading.findings.length}` : "See more"}</span>
          </>
        ) : undefined
      }
    >
      <TradingPanel canAct={canAct && own} />
    </Details>
  );

  const status: ReactNode =
    source === "offline" ? (
      "Chief can't reach this wallet right now."
    ) : !state ? (
      "Connecting…"
    ) : liveEvent ? (
      <>
        {isSpam(liveEvent) ? "A hidden token" : (liveEvent.symbol ?? shortAddr(liveEvent.mint))} just moved {movePct(liveEvent.changePct)}. Chief is looking into it now.
      </>
    ) : state.currentRun && !p ? (
      <>Chief is looking at this wallet now. About 25 seconds.</>
    ) : fresh ? (
      <>Chief hasn't looked at this wallet yet.</>
    ) : needs.length > 0 ? (
      <>
        {needs.length} thing{needs.length > 1 ? "s" : ""} need{needs.length > 1 ? "" : "s"} {own ? "you" : "its owner"}
      </>
    ) : (
      <>Nothing needs {own ? "you" : "its owner"} right now</>
    );

  return (
    <main id="main" className="wallet-view">
      {source === "mock" && (
        <p className="banner mock-banner" role="note">
          <strong>Sample data.</strong> Mock mode is on (?mock=1). Signing here is simulated; nothing is sent.{" "}
          <a href="/" className="banner-leave">
            Leave sample data
          </a>
        </p>
      )}
      {noDataKeys && (
        <p className="banner mock-banner nokeys-banner" role="note">
          No CoinGecko or Helius key is set here, so Chief can't read real wallets. Add ?mock=1 to the address to{" "}
          <a href={withMock()} className="banner-leave">
            see sample data
          </a>
          .
        </p>
      )}
      {example && (
        // An example: one slim line, so the total and its findings fit a phone's first screen.
        <p className="look-slim" role="note">
          <Icon name="eye" />
          <span>An example wallet, read-only.</span>
          {me ? (
            <button type="button" className="linklike" onClick={onMine}>
              Back to your wallet
            </button>
          ) : (
            <button type="button" className="linklike look-slim-go" onClick={onConnect}>
              Connect yours
            </button>
          )}
        </p>
      )}
      {!own && !example && (
        <div className="look-banner" role="note">
          <span className="ico ico-cobalt">
            <Icon name="eye" />
          </span>
          <div className="look-banner-text">
            <p className="look-banner-t">You're looking at someone else's wallet, read-only.</p>
            <p className="look-banner-s">{me ? "Only its owner can act on it." : "Connect yours to get this for your own wallet. Signing in is free and moves no funds."}</p>
          </div>
          {me ? (
            <button type="button" className="btn btn-small" onClick={onMine}>
              Back to your wallet
            </button>
          ) : (
            <button type="button" className="btn btn-small btn-primary" onClick={onConnect}>
              Connect yours
            </button>
          )}
        </div>
      )}

      <div className="wallet-cols">
        <div className="wallet-main">
          <section className="hero" aria-labelledby="hero-h">
            <p className="kicker brief-kicker">
              <span>{kindLabel(kind, wallet)}</span>
              {own || example ? " · " : <> · read-only · </>}
              <a href={solscanAccount(wallet)} target="_blank" rel="noreferrer" className="mono" aria-label={`${shortAddr(wallet)} on Solscan`}>
                {shortAddr(wallet)}
              </a>
            </p>
            <h1 id="hero-h" className="sr-only">
              {own ? "Your wallet" : "This wallet"}
            </h1>
            {p && totalUsd !== null ? (
              <p className="big-num holdings-total" aria-label={`Worth ${money(totalUsd)}`}>
                {money(totalUsd)}
              </p>
            ) : p ? (
              <p className="big-num holdings-total muted">—</p>
            ) : (
              <div className="hero-sk">
                <Skeleton kind="num" label="Loading the total" />
              </div>
            )}
            <p className="hero-chg">{p && changePct !== null ? <Change usd={todayUsd} pct={changePct} suffix="today" /> : <span className="muted">{p ? "No change to show today" : " "}</span>}</p>
            {p && leftOut && <p className="hero-note hero-left-out">{leftOut}</p>}
            {spamRows.length > 0 && (
              <p className="hero-note">
                Not counting {spamRows.length} hidden token{spamRows.length === 1 ? "" : "s"} (likely spam, or with almost no market to sell into)
              </p>
            )}
            {headline && <HeadlineFindings headline={headline} onAll={habitsBeyond ? openHabits : undefined} />}
            {caught.length > 0 && <CaughtStrip caught={caught} checked={checkedOf(state)} now={now} />}
            <p className={`hero-status brief-h ${needs.length ? "has-needs" : headline ? "hero-status-quiet" : ""}`}>{status}</p>
            {state && (
              <p className="brief-sub">
                {state.lastRun && !own && <span className="saved-look">Chief's look from {madeAt(state.lastRun.startedAt, now)}</span>}
                {state.lastRun && own && <span>Updated {ago(state.lastRun.finishedAt ?? state.lastRun.startedAt, now)}</span>}
                {state.lastRun && state.lastRun.trigger === "event" && state.lastRun.event && !liveEvent && caught.length === 0 && <span> · Woke on {isSpam(state.lastRun.event) ? `a hidden token ${movePct(state.lastRun.event.changePct)}` : eventText(state.lastRun.event)}</span>}
                {state.status === "sleeping" && <span> Chief was resting while you were away; it looks again when you sign in and open this page.</span>}
                {own && state.hourlyFrom && Date.parse(state.hourlyFrom) > now && (
                  <span className="hourly-later">
                    {" "}
                    Chief has started all the new agents it can today, so your regular checks (every 4 hours) start {startsPhrase(state.hourlyFrom, now)}. Until then Chief looks when you open this page or tap Check now.
                  </span>
                )}
              </p>
            )}
            {/* On an example: no Check now (its agent checks on its own) and, when the strip above shows what it caught,
                no second line about watching. */}
            {state && !(example && caught.length > 0) && (
              <div className="hero-tools">
                {!example && <CheckNow kind={kind} />}
                <WatchStatus />
              </div>
            )}
            {canAct && own && p && (
              <div className="actions">
                <QuickAction icon="trade" label="Trade" onClick={() => setSheet({ kind: "trade", mint: null })} />
                <QuickAction icon="bell" label="Add alert" onClick={() => setSheet({ kind: "alerts" })} />
                <QuickAction icon="broom" label="Clean up" sub={openChores.length ? (cleanupUsd !== null ? `+${money(cleanupUsd)}` : `+${solUsd(cleanupLamports, null)}`) : "Nothing to do"} onClick={() => setSheet({ kind: "cleanup" })} />
              </div>
            )}
          </section>

          {source === "offline" && !state ? (
            <Offline onRetry={retry} kind={kind} />
          ) : (
            <>
              {(!state || needs.length > 0 || recentDone.length > 0 || (state.currentRun && !state.lastRun)) && (
                <section className="inbox" aria-labelledby="inbox-h" id="needs">
                  <div className="sec-h">
                    <h2 id="inbox-h">
                      {own ? "Needs you" : "Needs its owner"}
                      {needs.length > 0 && (
                        <>
                          {" "}
                          <span className="count">{needs.length}</span>
                        </>
                      )}
                    </h2>
                  </div>
                  {!state && <Skeleton kind="rows" count={2} label={own ? "Loading what needs you" : "Loading what needs its owner"} />}
                  {state && needs.length === 0 && recentDone.length === 0 && <p className="empty">Anything that needs a decision will land here when this look finishes.</p>}
                  <div className="cards">
                    {needs.map((c, i) => (
                      <CardView key={c.id} card={c} canAct={canAct} index={i} />
                    ))}
                    {recentDone.map((c, i) => (
                      <CardView key={c.id} card={c} canAct={canAct} index={needs.length + i} />
                    ))}
                  </div>
                </section>
              )}
              {notes.length > 0 && (
                <section className="inbox notes" aria-labelledby="notes-h">
                  <div className="sec-h">
                    <h2 id="notes-h">{notesHeading}</h2>
                  </div>
                  <div className="cards">
                    {notes.map((c, i) => (
                      <CardView key={c.id} card={c} canAct={canAct} index={i} heading={notesHeading} />
                    ))}
                  </div>
                </section>
              )}
              <BriefPanel />
              {!twoColumns && tradingFold}
              <Holdings canAct={canAct} onTrade={(mint) => setSheet({ kind: "trade", mint })} />
            </>
          )}
        </div>

        {!(source === "offline" && !state) && (
          <aside className="wallet-side" aria-labelledby="works-h">
            <h2 id="works-h" className="works-h">
              Chief works for you
            </h2>
            {/* An example has no alerts of its own (only its owner could set one), so it never says "None yet": it says
                what alerts are, in the alert sheet's own examples, and how to set one. */}
            {example && !(state?.orders ?? []).some((o) => o.active) ? (
              <Details card summary={<SumLine icon="bell" t="Alerts" />} sum="On your own wallet" className="works-alerts works-alerts-example">
                <p className="works-p">On your own wallet you tell Chief what to watch for, in your own words. It checks every 4 hours, and right away on a sharp move.</p>
                <ul className="works-examples">
                  {ORDER_EXAMPLES.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
                {!me && (
                  <button type="button" className="btn btn-small btn-primary" onClick={onConnect}>
                    Connect yours
                  </button>
                )}
              </Details>
            ) : (
            <Details card summary={<SumLine icon="bell" t="Alerts" />} sum={alertsSum(state)} className="works-alerts">
              {canAct && (
                <button type="button" className="btn btn-small" onClick={() => setSheet({ kind: "alerts" })}>
                  <Icon name="bell" />
                  Add an alert
                </button>
              )}
              <AlertList canAct={canAct} />
              {/* "From the cards you set aside": only the owner set any aside. */}
              {own && <Memory />}
            </Details>
            )}
            {twoColumns && tradingFold}
            <Details card summary={<SumLine icon="coins" t="Get SOL back" />} sum={openChores.length ? (solPrice ? solUsd(cleanupLamports, solPrice) : solUsd(cleanupLamports, null)) : "Nothing to tidy"} className="works-cleanup">
              {/* What the owner got back: only on the owner's own wallet (no one else has got anything back here). */}
              {own && <Counter />}
              {openChores.length > 0 ? (
                <>
                  <p className="works-p">
                    {solUsd(cleanupLamports, solPrice)} is sitting in empty or dust accounts. {canAct ? "Closing them returns it to you." : "Closing them would return it to this wallet."}
                  </p>
                  {canAct ? (
                    <button type="button" className="btn btn-primary btn-small" onClick={() => setSheet({ kind: "cleanup" })}>
                      Review and get it back
                    </button>
                  ) : (
                    <p className="ro-note">Only this wallet's owner can do this.</p>
                  )}
                </>
              ) : (
                <p className="works-p muted">Nothing to clean up right now. Chief checks again on every look.</p>
              )}
            </Details>
            {example ? (
              // On an example: one plain line of proof that Chief keeps checking, the check-ins behind a small fold.
              <ActivityProof />
            ) : (
              <Details card summary={<SumLine icon="pulse" t="Activity" />} sum={state?.timeline?.length ? `${state.timeline.length} check-in${state.timeline.length === 1 ? "" : "s"}` : undefined}>
                <Timeline mine={canAct} />
              </Details>
            )}
            {INSIDE && (
              <Details card summary={<SumLine icon="spark" t="Inside Chief: the run console" />} defaultOpen>
                <Console />
              </Details>
            )}
          </aside>
        )}
      </div>

      <SheetBusy.Provider value={setBusy}>
        <Sheet
          open={sheet?.kind === "trade"}
          onClose={close}
          busy={busy}
          hash={tradeH ? `trade-${(tradeH.symbol ?? "token").replace(/[^A-Za-z0-9-]/g, "")}` : "trade"}
          lead={tradeH ? <TokenLogo symbol={tradeH.symbol} mint={tradeH.mint} src={tradeH.imageUrl} /> : undefined}
          title={tradeH ? `Trade ${tradeH.symbol ?? shortAddr(tradeH.mint)}` : "Trade"}
          sub={tradeH ? `You have ${tradeH.amount.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${tradeH.symbol ?? ""} (${money(tradeH.valueUsd)})` : "Pick what to sell or buy more of."}
        >
          {tradeH ? (
            <TradePanel key={tradeH.mint} h={tradeH} onClose={close} onBusy={setBusy} />
          ) : tradable.length ? (
            <ul className="pick-holding">
              {tradable.map((h) => (
                <li key={h.mint}>
                  <button type="button" className="pick-holding-btn" onClick={() => setSheet({ kind: "trade", mint: h.mint })}>
                    <TokenLogo symbol={h.symbol} mint={h.mint} src={h.imageUrl} size="sm" />
                    <span className="pick-holding-n">{h.symbol ?? shortAddr(h.mint)}</span>
                    <span className="pick-holding-v">{money(h.valueUsd)}</span>
                    <span className={`chg ${toneOf(h.change24hPct)}`}>{h.change24hPct !== null ? movePct(h.change24hPct) : ""}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="empty">Nothing here can be traded yet: Chief trades tokens with a price, other than SOL and USDC.</p>
          )}
        </Sheet>
        <Sheet open={sheet?.kind === "alerts"} onClose={close} hash="alerts" title="Add an alert" sub="Tell Chief what to watch for, in your own words. It checks every 4 hours, and right away on a sharp move.">
          <AlertForm canAct={canAct} onDone={close} />
          <AlertList canAct={canAct} compact />
        </Sheet>
        <Sheet open={sheet?.kind === "cleanup"} onClose={close} busy={busy} hash="clean-up" title="Clean up" sub="Close empty accounts and get their SOL back. You pick exactly what goes.">
          {own && <Counter />}
          {chores.length === 0 ? (
            <p className="empty">Nothing to clean up right now.</p>
          ) : (
            <div className="cards">
              {chores.map((c, i) => (
                <CardView key={c.id} card={c} canAct={canAct} index={i} />
              ))}
            </div>
          )}
        </Sheet>
      </SheetBusy.Provider>
    </main>
  );
}

function SumLine({ icon, t }: { icon: "bell" | "activity" | "coins" | "pulse" | "spark"; t: string }) {
  return (
    <span className="sum-line">
      <span className="ico ico-cobalt">
        <Icon name={icon} />
      </span>
      {t}
    </span>
  );
}

/** An example's activity in one plain line: how many times Chief checked it since when, and how often it woke on a
 * sharp move, with the check-ins themselves (no chart) behind a fold. */
function ActivityProof() {
  const { state } = useChief();
  const now = useNow(60_000);
  const runs = state?.timeline ?? [];
  if (!runs.length) return null;
  const checked = checkedOf(state)!;
  const woke = checked.woke;
  return (
    <section className="c-card activity-proof" aria-label="Activity">
      <p className="activity-line">
        <span className="ico ico-cobalt">
          <Icon name="pulse" />
        </span>
        <span>
          {checked.count === 1 ? `Chief first checked this wallet at ${clockDated(checked.since, now)}` : `Chief checked this wallet ${checked.count} times since ${clockDated(checked.since, now)}`}
          {woke > 0 ? `, and woke ${woke === 1 ? "once" : `${woke} times`} on a sharp move` : ""}.
        </span>
      </p>
      <Details summary="See each check">
        <Timeline mine={false} chart={false} />
      </Details>
    </section>
  );
}

function alertsSum(state: ReturnType<typeof useChief>["state"]): string | undefined {
  const n = (state?.orders ?? []).filter((o) => o.active).length;
  return n ? `${n} on` : "None yet";
}
