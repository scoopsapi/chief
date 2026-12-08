// "Your trading": what your own trades over the last 30 days (and your all-time profit and loss) say about your
// habits, one line per finding with its numbers, and for some findings one standing order you can switch on (with a
// confirm step). On your own wallet; and on the example wallets (the demo and the samples), read-only, every line
// worded for "this wallet" and no standing orders offered. Plain styling from the existing classes.
import { useState } from "react";
import type { TradingAnalysis, TradingFinding, TradingSuggestion } from "../../core/types";
import { useChief } from "../live/ChiefProvider";
import { errorText } from "../wallet";
import { useView } from "./shared";
import { formatUsd } from "../../core/detectors/format";
import { tradingIsCurrent } from "../../core/tradingFresh";

const pct = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(Math.round(n))}%`;
const days = (n: number) => (n >= 2 ? `${Math.round(n)} days` : n >= 1 ? "day" : `${Math.max(1, Math.round(n * 24))} hours`);

function Sources({ f, calls }: { f: TradingFinding; calls: TradingAnalysis["calls"] }) {
  const byId = new Map(calls.map((c) => [c.id, c]));
  return (
    <ul className="trading-sources">
      {f.facts.map((x) => (
        <li key={x.id} className="fact-src">
          {x.display}: {x.label}
          {" · "}
          {x.ours ? "our math, from " : ""}
          {x.callIds.map((id) => `${id} ${byId.get(id)?.path ?? ""}`.trim()).join(", ") || "our rule"}
        </li>
      ))}
    </ul>
  );
}

function Suggestion({ s, on, canAct, onDone }: { s: TradingSuggestion; on: boolean; canAct: boolean; onDone: (id: string) => void }) {
  const { actions } = useChief();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (on) {
    return (
      <p className="order-meta trading-on">
        <span className="order-state is-on">
          <span className="order-state-dot" aria-hidden="true" />
          On
        </span>
        <span>{s.understood}</span>
      </p>
    );
  }
  if (!canAct) return null;
  return (
    <div className="trading-suggest">
      {!asking ? (
        <p className="order-meta">
          <span className="case-k">An alert for this</span> {s.text}.{" "}
          <button type="button" className="btn btn-small" onClick={() => setAsking(true)} aria-label={`Turn on: ${s.text}`}>
            Turn on
          </button>
        </p>
      ) : (
        <div className="order-preview" role="status" aria-live="polite">
          <p className="order-preview-t">
            <span className="case-k">I'll keep this alert</span> {s.understood}
          </p>
          <div className="card-actions">
            <button
              type="button"
              className="btn btn-primary btn-small"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setErr(null);
                try {
                  await actions.turnOnSuggestion(s.id);
                  onDone(s.id);
                  setAsking(false);
                } catch (e) {
                  setErr(errorText(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? "Saving…" : "Confirm"}
            </button>
            <button type="button" className="btn btn-link btn-small" disabled={busy} onClick={() => setAsking(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {err && (
        <p className="err" role="alert">
          {err}
        </p>
      )}
    </div>
  );
}

/** Every sentence of the panel's own, for the owner ("you") and for someone looking at an example wallet ("this wallet"). */
export const TRADING_WORDS = {
  own: {
    heading: "Your trading",
    waiting: "Chief reads your trades once a day; the first reading is on its way.",
    again: "Chief is reading your trades again; the new reading is on its way.",
    whose: "Your",
    none: "Nothing stands out in your trades right now.",
    source: "From CoinGecko's record of your trades and your all-time profit and loss.",
    sourcePartial: "From CoinGecko's record of your trades. Its all-time profit and loss covers only part of your tokens, so there is no all-time line.",
    by: "What counts as a habit is Chief's own rule. Never advice to buy or sell.",
  },
  other: {
    heading: "This wallet's trading",
    waiting: "Chief reads this wallet's trades once a day; the first reading is on its way.",
    again: "Chief is reading this wallet's trades again; the new reading is on its way.",
    whose: "This wallet's",
    none: "Nothing stands out in this wallet's trades right now.",
    source: "From CoinGecko's record of this wallet's trades and its all-time profit and loss.",
    sourcePartial: "From CoinGecko's record of this wallet's trades. Its all-time profit and loss covers only part of this wallet's tokens, so there is no all-time line.",
    by: "What counts as a habit is Chief's own rule. Read-only; never advice to buy or sell.",
  },
} as const;

/** The panel's first line, one sentence: the span read, how many trades, and how SOL moved meanwhile. The only place
 * the panel says the market: no finding mentions SOL's move (it says nothing about when a finding's tokens were held). */
export function tradingIntro(t: Pick<TradingAnalysis, "window" | "trades" | "sol">, own: boolean): string {
  const w = TRADING_WORDS[own ? "own" : "other"];
  const span = t.window ? days(t.window.days) : "30 days";
  const partial = t.window && !t.window.complete ? ", as far back as Chief read" : "";
  const sol = !t.sol ? "" : Math.abs(t.sol.changePct) >= 1 ? `, while SOL went from ${formatUsd(t.sol.fromUsd)} to ${formatUsd(t.sol.toUsd)} (${pct(t.sol.changePct)})` : ", while SOL was about flat";
  return `${w.whose} last ${span} of trading${partial}: ${t.trades.toLocaleString("en-US")} trade${t.trades === 1 ? "" : "s"}${sol}.`;
}

export function TradingPanel({ canAct }: { canAct: boolean }) {
  const { state, kind } = useChief();
  const { sources } = useView();
  // A suggestion just turned on shows as on at once, before the agent's next state arrives with its order.
  const [turnedOn, setTurnedOn] = useState<string[]>([]);
  // Your own wallet, or an example wallet (read-only); never a pasted or looked-up wallet.
  if (!state || (kind !== "own" && kind !== "demo" && kind !== "sample")) return null;
  const own = kind === "own";
  const w = TRADING_WORDS[own ? "own" : "other"];
  const t = state.trading;
  const onIds = new Set([...(state.orders ?? []).map((o) => o.suggestionId).filter(Boolean), ...turnedOn]);
  return (
    <section className="trading" aria-labelledby="trading-h" data-status={t?.status ?? "waiting"}>
      <h3 id="trading-h" className="sr-only">
        {w.heading}
      </h3>
      {!t ? (
        <p className="muted">{w.waiting}</p>
      ) : !tradingIsCurrent(t) ? (
        <p className="muted">{w.again}</p>
      ) : t.status !== "ok" ? (
        <p className="muted trading-empty">{t.reason}</p>
      ) : (
        <>
          <p className="panel-sub">{tradingIntro(t, own)}</p>
          {t.findings.length === 0 ? (
            <p className="muted">{w.none}</p>
          ) : (
            <ul className="rules trading-findings">
              {t.findings.map((f) => (
                <li key={f.id} className="trading-finding" data-finding={f.id}>
                  <p className="trading-line">{f.line}</p>
                  {sources && <Sources f={f} calls={t.calls} />}
                  {own && f.suggestion && <Suggestion s={f.suggestion} on={onIds.has(f.suggestion.id)} canAct={canAct} onDone={(id) => setTurnedOn((x) => [...x, id])} />}
                </li>
              ))}
            </ul>
          )}
          <p className="brief-by">
            {t.pnlPartial ? w.sourcePartial : w.source} {w.by}
          </p>
        </>
      )}
    </section>
  );
}
