// The Trade tab on one holding: sell part of it, or buy more, against SOL or USDC, through one Jupiter swap you sign.
// The server quotes and checks the trade (caps on slippage, price impact and the gap to CoinGecko's price) and keeps
// the transaction; the page shows the quote, asks "Are you sure?", and your wallet signs.
import { useEffect, useMemo, useState } from "react";
import { USDC_MINT } from "../../core/jupiter";
import type { HoldingRow } from "../../core/types";
import { useChief } from "../live/ChiefProvider";
import type { SignResult, SignStep, TradePriceView, TradeQuoteView } from "../live/types";
import { errorText } from "../wallet";
import { ErrorWhy } from "./ErrorWhy";
import { refreshLimits } from "../limits";
import { LimitNote } from "./Limits";
import { Details } from "./kit";
import { ago, money, usd } from "./format";
import { feeLine, solPriceOf } from "./cardMoney";
import { useNow } from "./shared";

const QUOTE_LIFE_S = 60;
const KEEP_SOL = 0.012; // a buy leaves this much SOL for fees and the wrapped account's rent
const STEP_TEXT: Partial<Record<SignStep, string>> = { connect: "Connecting your wallet…", wallet: "Check your wallet to sign…", confirm: "Sending and waiting for Solana to confirm…" };

const fmt = (n: number) => (n >= 1000 ? Math.round(n).toLocaleString("en-US") : n >= 1 ? n.toLocaleString("en-US", { maximumFractionDigits: 4 }) : n.toPrecision(4));

/** What the server's quote may also say: the wrapped SOL you already hold that a SOL trade unwraps along the way. */
type Quoted = TradeQuoteView["quote"] & { alsoUnwrapsUi?: number };

/**
 * A typed token amount in raw units. Scaled Token-2022 tokens (interest-bearing or scaled-UI, e.g. tokenized stocks)
 * show raw × scale, so the typed amount is divided by the scale, rounding down: never more than was typed.
 */
function tokenRaw(text: string, decimals: number, scale: number): string | null {
  const shown = toRaw(text, decimals);
  if (!shown || scale === 1) return shown;
  const raw = BigInt(Math.floor(Number(shown) / scale));
  return raw > 0n ? raw.toString() : null;
}

const NB = "\u00a0"; // keeps a number with its unit on one line

/**
 * A dollar price for one token ("$0.2744", "$0.00000123", "$251.10"), or null when there is none: never "$0". Under
 * $0.000001, where usd() would write "$1.23e-7", plain digits with the same three significant digits: "$0.000000123".
 */
export const perToken = (n: number | null | undefined): string | null =>
  n != null && Number.isFinite(n) && n > 0 ? (n < 1e-6 ? `$${n.toLocaleString("en-US", { maximumSignificantDigits: 3, maximumFractionDigits: 20 })}` : usd(n)) : null;

/**
 * The line at the top of the Trade tab: the token's price, the very price the wallet's row is valued at (from the
 * wallet's last look, `asOf`, so it says how old it is). "NOS price $0.2744 (6 min ago)"; with no price, "No price for
 * NOS right now". What you hold of it is the sheet's own subtitle, on both tabs.
 */
export function priceLine(h: Pick<HoldingRow, "symbol" | "priceUsd">, asOf: string | null | undefined, now = Date.now()): string {
  const price = perToken(h.priceUsd);
  const when = asOf && Number.isFinite(Date.parse(asOf)) ? ` (${ago(asOf, now).replace(/ /g, NB)})` : "";
  return price ? `${h.symbol ? `${h.symbol} price` : "Price"} ${price}${when}` : `No price for ${h.symbol ?? "this token"} right now`;
}

/**
 * After a quote: the price this trade gives for one token (sell: what you get for each token sold; buy: what you pay
 * for each token you get). In dollars against USDC, or against SOL when SOL's dollar price is known; otherwise in SOL,
 * never a made-up dollar figure. Null when the quote has no amounts. No gap to CoinGecko here: the quote's gapPct has no
 * direction, and on a buy it is measured against the trade's own price (Details keeps its own row for it).
 */
export function tradePriceLine(o: { side: "sell" | "buy"; quote: "SOL" | "USDC"; inUi: number; outUi: number; symbol: string | null; solPrice: number | null }): string | null {
  const tokens = o.side === "sell" ? o.inUi : o.outUi;
  const other = o.side === "sell" ? o.outUi : o.inUi; // the USDC or SOL on the other side
  if (!(tokens > 0) || !(other > 0)) return null;
  const dollars = o.quote === "USDC" ? other : o.solPrice != null && o.solPrice > 0 ? other * o.solPrice : null;
  const price = (dollars !== null ? perToken(dollars / tokens) : null) ?? `${(other / tokens).toLocaleString("en-US", { maximumSignificantDigits: 4 })}${NB}SOL`;
  return `This trade's price: ${price} per${NB}${o.symbol ?? "token"}.`;
}

/** A price for one token and when it was read. */
export type PriceAt = { priceUsd: number | null; at: string | null };
/** A time further ahead of this device's clock than this is not believed: that price is not used. */
const AHEAD_ALLOWED_MS = 2 * 60_000;
const usable = (p: PriceAt | null | undefined): p is { priceUsd: number; at: string } =>
  !!p && p.priceUsd != null && Number.isFinite(p.priceUsd) && p.priceUsd > 0 && !!p.at && Number.isFinite(Date.parse(p.at)) && Date.parse(p.at) <= Date.now() + AHEAD_ALLOWED_MS;

/**
 * The price the Trade tab shows and counts in: the newest of the wallet's last look and a fresh one (the Trade tab's
 * price route, or the price a quote read). Without a usable fresh one, the last look's, exactly as before: a fresh
 * price that failed, was refused or has not come yet changes nothing.
 */
export function freshestPrice(look: PriceAt, fresh: PriceAt | null | undefined): PriceAt {
  if (!usable(fresh)) return look;
  if (!usable(look)) return fresh;
  return Date.parse(fresh.at) >= Date.parse(look.at) ? fresh : look;
}

/** A fresh price from the route or a quote, kept only when usable and not older than the one already kept. */
export function keepNewer(prev: PriceAt | null, next: PriceAt | null | undefined): PriceAt | null {
  if (!usable(next)) return prev;
  return usable(prev) && Date.parse(prev.at) > Date.parse(next.at) ? prev : { priceUsd: next.priceUsd, at: next.at };
}

/** A typed amount in raw units, never more precise than the token allows. */
function toRaw(text: string, decimals: number): string | null {
  const t = text.trim();
  if (!/^\d*(\.\d*)?$/.test(t) || t === "" || t === ".") return null;
  const [whole, frac = ""] = t.split(".");
  const raw = BigInt(whole || "0") * 10n ** BigInt(decimals) + BigInt((frac + "0".repeat(decimals)).slice(0, decimals) || "0");
  return raw > 0n ? raw.toString() : null;
}

export function TradePanel({ h, onClose, onBusy }: { h: HoldingRow; onClose: () => void; onBusy?: (busy: boolean) => void }) {
  const { state, actions, source } = useChief();
  const [side, setSide] = useState<"sell" | "buy">("sell");
  const [quote, setQuote] = useState<"SOL" | "USDC">("USDC");
  const [amount, setAmount] = useState("");
  const [exact, setExact] = useState<{ text: string; raw: string } | null>(null); // the 100% preset: the raw balance itself
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState<TradeQuoteView | null>(null);
  const [gotAt, setGotAt] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [step, setStep] = useState<SignStep | null>(null);
  const [result, setResult] = useState<SignResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [maybeSent, setMaybeSent] = useState(false); // the error came after the trade may have been sent
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!q) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [q]);
  // A fresh price for the top line and the dollar figures, asked for once when the tab opens (your own wallet, live
  // only: sample data never asks). Until it comes, or if it fails or is refused, the last look's price is shown.
  const [fresh, setFresh] = useState<PriceAt | null>(null);
  const askPrice = source === "live" ? actions.tradePrice : undefined;
  useEffect(() => {
    if (!askPrice) return;
    let open = true;
    askPrice(h.mint)
      .then((p: TradePriceView | null) => open && setFresh((prev) => keepNewer(prev, p)))
      .catch(() => {});
    return () => {
      open = false;
    };
  }, [askPrice, h.mint]);
  const ageNow = useNow(30_000);

  const decimals = h.decimals ?? 6;
  const sym = h.symbol ?? "tokens";
  const holdings = state?.portfolio?.holdings ?? [];
  const solHeld = holdings.find((x) => x.native)?.amount ?? 0;
  const usdcHeld = holdings.find((x) => x.mint === USDC_MINT)?.amount ?? 0; // by mint: anyone can name a token USDC
  const spendable = quote === "SOL" ? Math.max(0, solHeld - KEEP_SOL) : usdcHeld;
  const scale = h.uiScale && h.uiScale > 1 ? h.uiScale : 1; // the token's raw-to-shown multiplier
  const maxSell = h.maxSellRaw ? (Number(h.maxSellRaw) / 10 ** decimals) * scale : h.amount;
  const inDecimals = side === "sell" ? decimals : quote === "SOL" ? 9 : 6;
  const raw = useMemo(
    () => (side === "sell" ? (exact && exact.text === amount ? exact.raw : tokenRaw(amount, decimals, scale)) : toRaw(amount, inDecimals)),
    [amount, side, decimals, scale, inDecimals, exact],
  );
  const typed = raw ? (Number(raw) / 10 ** inDecimals) * (side === "sell" ? scale : 1) : 0;
  const tooMuch = side === "sell" ? typed > maxSell + 1e-12 : typed > spendable + 1e-12;
  const left = q ? Math.max(0, QUOTE_LIFE_S - Math.floor((now - gotAt) / 1000)) : 0;
  // A signature under way: the sheet around this panel must not close.
  useEffect(() => onBusy?.(step !== null), [step, onBusy]);
  const shown = freshestPrice({ priceUsd: h.priceUsd, at: state?.portfolio?.asOf ?? null }, fresh);
  // SOL's price: the one the quote read, once there is a quote; before that, the last look's.
  const quotedSol = q?.quote.solUsd;
  const solPrice = quotedSol != null && Number.isFinite(quotedSol) && quotedSol > 0 ? quotedSol : solPriceOf(holdings);
  /** Dollars for an amount of this token, of SOL or of USDC. */
  const usdOf = (n: number, what: "token" | "SOL" | "USDC") => (what === "USDC" ? n : what === "SOL" ? (solPrice ? n * solPrice : null) : shown.priceUsd != null ? n * shown.priceUsd : null);
  const paren = (v: number | null) => (v === null ? "" : ` (${money(v)})`);

  const reset = () => {
    setQ(null);
    setConfirming(false);
    setError(null);
    setResult(null);
  };
  const preset = (pct: number) => {
    reset();
    setExact(null);
    if (pct === 100 && h.maxSellRaw && scale !== 1) {
      // A scaled token: show the scaled balance, but sell exactly the raw balance (no rounding back and forth).
      const text = String(Math.floor(maxSell * 10 ** Math.min(decimals, 6)) / 10 ** Math.min(decimals, 6));
      setExact({ text, raw: h.maxSellRaw });
      setAmount(text);
    } else if (pct === 100 && h.maxSellRaw) {
      const r = BigInt(h.maxSellRaw);
      const whole = r / 10n ** BigInt(decimals);
      const frac = (r % 10n ** BigInt(decimals)).toString().padStart(decimals, "0").replace(/0+$/, "");
      setAmount(frac ? `${whole}.${frac}` : `${whole}`);
    } else {
      const places = Math.min(decimals, 6);
      const v = Math.floor(((maxSell * pct) / 100) * 10 ** places) / 10 ** places;
      setAmount(v > 0 ? String(v) : "");
    }
  };

  async function getQuote() {
    if (!raw) return;
    reset();
    setBusy(true);
    try {
      const v = await actions.quoteTrade({ mint: h.mint, side, quote, amountRaw: raw });
      setFresh((prev) => keepNewer(prev, { priceUsd: v.quote.tokenPriceUsd ?? null, at: v.quote.tokenPriceAt ?? null }));
      setQ(v);
      setGotAt(Date.now());
      setNow(Date.now());
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      void refreshLimits();
    }
  }

  async function sign() {
    if (!q) return;
    setBusy(true);
    setError(null);
    setMaybeSent(false);
    try {
      const r = await actions.signTrade(q, setStep);
      setResult(r);
      if (r.ok === false) setError("It reached Solana but failed onchain; nothing changed hands. See Solscan for the reason.");
    } catch (e) {
      setMaybeSent(Boolean((e as { maybeSent?: boolean }).maybeSent));
      setError(errorText(e));
    } finally {
      setStep(null);
      setBusy(false);
      setConfirming(false);
    }
  }

  const alsoUnwraps = (q?.quote as Quoted | undefined)?.alsoUnwrapsUi;
  const give = q ? `${fmt(q.quote.inUi)} ${side === "sell" ? sym : quote}` : "";
  const get = q ? `${fmt(q.quote.outUi)} ${side === "sell" ? quote : sym}` : "";
  const atLeast = q ? `${fmt(q.quote.minOutUi)} ${side === "sell" ? quote : sym}` : "";
  const giveUsd = q ? usdOf(q.quote.inUi, side === "sell" ? "token" : quote) : null;
  const getUsd = q ? usdOf(q.quote.outUi, side === "sell" ? quote : "token") : null;
  const leastUsd = q ? usdOf(q.quote.minOutUi, side === "sell" ? quote : "token") : null;
  const typedUsd = typed > 0 ? usdOf(typed, side === "sell" ? "token" : quote) : null;
  const maxUsd = side === "sell" ? usdOf(maxSell, "token") : usdOf(spendable, quote);
  const rateLine = q ? tradePriceLine({ side, quote, inUi: q.quote.inUi, outUi: q.quote.outUi, symbol: h.symbol ?? null, solPrice }) : null;

  if (result && result.ok !== false) {
    return (
      <div className={`trade done${result.unknown ? " unknown" : ""}`} role="status">
        <p className="trade-h">{result.unknown ? "We couldn't confirm it went out" : result.confirmed === false ? "Sent: waiting for Solana to confirm" : source === "mock" ? "Done: simulated" : "Done: confirmed on Solana"}</p>
        <p className="trade-line">
          {result.unknown ? (
            <>It may have gone through. Check it on Solscan or in your wallet's activity before trading again. </>
          ) : (
            <>
              You {side === "sell" ? "sold" : "spent"} {give}
              {paren(giveUsd)} for about {get}
              {paren(getUsd)}.{" "}
            </>
          )}
          {source === "mock" ? (
            "Sample data: signing is simulated and nothing is sent."
          ) : (
            <a href={result.solscan} target="_blank" rel="noreferrer">
              View on Solscan ↗
            </a>
          )}
        </p>
        <div className="card-actions">
          <button className="btn btn-block" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="trade" aria-label={`Trade ${sym}`}>
      <p className="trade-price">{priceLine({ symbol: h.symbol, priceUsd: shown.priceUsd }, shown.at, Math.max(ageNow, now))}</p>
      <div className="seg trade-tabs" role="tablist" aria-label="Sell or buy">
        {(["sell", "buy"] as const).map((s) => (
          <button key={s} role="tab" aria-selected={side === s} onClick={() => (setSide(s), setAmount(""), reset())}>
            {s === "sell" ? `Sell ${sym}` : `Buy more ${sym}`}
          </button>
        ))}
      </div>
      <div className="trade-for-row">
        <span className="trade-for">{side === "sell" ? "Receive as" : "Pay with"}</span>
        <div className="chips">
          {(["USDC", "SOL"] as const).map((c) => (
            <button key={c} className={`chip ${quote === c ? "chip-on" : ""}`} aria-pressed={quote === c} onClick={() => (setQuote(c), side === "buy" && setAmount(""), reset())}>
              {c}
            </button>
          ))}
        </div>
      </div>

      {!confirming && (
        <>
          <div className="trade-amount">
            {side === "sell" && (
              <div className="trade-presets">
                {[25, 50, 100].map((p) => (
                  <button key={p} className="chip" onClick={() => preset(p)}>
                    {p}%
                  </button>
                ))}
              </div>
            )}
            <label className="trade-input">
              <span className="sr-only">Amount</span>
              <input inputMode="decimal" placeholder={side === "sell" ? `Amount of ${sym}` : `Amount of ${quote} to spend`} value={amount} onChange={(e) => (setAmount(e.target.value.replace(",", ".")), reset())} />
              <span className="trade-unit">{side === "sell" ? sym : quote}</span>
            </label>
            <p className="trade-usd" aria-live="polite">{typedUsd !== null ? `≈ ${money(typedUsd)}` : "\u00a0"}</p>
            <p className="trade-avail">
              {side === "sell" ? `You can sell up to ${fmt(maxSell)} ${sym} in one go.` : `You can spend up to ${fmt(spendable)} ${quote}${quote === "SOL" ? " (keeping a little for fees)" : ""}.`}
              {maxUsd !== null ? ` That's about ${money(maxUsd)}.` : ""}
            </p>
            {tooMuch && <p className="err">That's more than you have.</p>}
          </div>
          {!q && (
            <div className="card-actions">
              <button className="btn btn-primary" disabled={!raw || tooMuch || busy} onClick={getQuote}>
                {busy ? "Getting the best price…" : "Get quote"}
              </button>
              <button className="btn btn-link" onClick={onClose}>
                Cancel
              </button>
            </div>
          )}
          {!q && <LimitNote k="trade_quote" />}
        </>
      )}

      {q && !confirming && (
        <div className="trade-quote">
          <p className="trade-line">
            You {side === "sell" ? "sell" : "spend"} <strong>{give}</strong>
            {paren(giveUsd)} · you get about <strong>{getUsd !== null ? money(getUsd) : get}</strong> · {feeLine(solPrice).replace(/^Network fee at most/, "fee at most")}
          </p>
          {rateLine && <p className="trade-rate">{rateLine}</p>}
          <dl className="facts trade-facts">
            <div>
              <dt>You get about</dt>
              <dd>
                {get}
                {getUsd !== null && <small>{money(getUsd)}</small>}
              </dd>
            </div>
            <div>
              <dt>At the very least</dt>
              <dd>
                {atLeast}
                {leastUsd !== null && <small>{money(leastUsd)}</small>}
              </dd>
            </div>
            <div>
              <dt>Network fee</dt>
              <dd>
                {feeLine(solPrice).replace(/^Network fee /, "")}
                <small>Chief takes no fee</small>
              </dd>
            </div>
          </dl>
          <Details summary="Details" sum="route, price impact" className="trade-meta">
            <dl className="facts">
              <div>
                <dt>Price impact</dt>
                <dd>{(q.quote.priceImpactPct * 100).toFixed(2)}%</dd>
              </div>
              {q.quote.gapPct !== null && (
                <div>
                  <dt>Against CoinGecko's price</dt>
                  <dd>{q.quote.gapPct.toFixed(1)}%</dd>
                </div>
              )}
              <div>
                <dt>Route</dt>
                <dd>{q.quote.route.join(" → ")}, via Jupiter</dd>
              </div>
              <div>
                <dt>Chief's safety caps</dt>
                <dd className="up">Passed</dd>
              </div>
            </dl>
          </Details>
          <div className="card-actions">
            {left > 0 ? (
              <button className="btn btn-primary" onClick={() => setConfirming(true)}>
                Review {side === "sell" ? "sale" : "buy"} · price held {left}s
              </button>
            ) : (
              <button className="btn btn-primary" onClick={getQuote} disabled={busy}>
                Quote expired: get a new one
              </button>
            )}
            <button className="btn btn-link" onClick={onClose}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {q && confirming && (
        <div className="pick confirm" role="alertdialog" aria-label="Are you sure?">
          <p className="pick-q">Are you sure?</p>
          <p className="trade-line">
            You {side === "sell" ? "sell" : "spend"} <strong>{give}</strong>
            {paren(giveUsd)} and get at least <strong>{atLeast}</strong>
            {paren(leastUsd)}. A trade can't be undone once it lands. Your wallet shows the transaction before anything is sent.
          </p>
          {quote === "SOL" && alsoUnwraps !== undefined && alsoUnwraps > 0 && <p className="trade-line trade-unwrap">This also unwraps the {alsoUnwraps.toLocaleString("en-US", { maximumSignificantDigits: 4 })} wrapped SOL you hold into SOL.</p>}
          {step && <p className="sign-step" role="status">{STEP_TEXT[step] ?? "Working…"}</p>}
          <div className="card-actions">
            <button className="btn btn-primary" disabled={busy || left === 0} onClick={sign}>
              {left === 0 ? "Quote expired" : side === "sell" ? `Yes, sell ${sym}` : `Yes, buy ${sym}`}
            </button>
            <button className="btn" disabled={busy} onClick={() => setConfirming(false)}>
              Go back
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="notsent" role="alert">
          <p className="notsent-h">{/onchain/i.test(error) ? "It reached Solana but failed" : maybeSent ? "Not confirmed: check your wallet's activity" : "Not traded: nothing left your wallet"}</p>
          <ErrorWhy raw={error} />
        </div>
      )}
    </div>
  );
}
