// The follow account once it is set up: its status, the vault to track on Solscan, the feed, Chief's own limits, the
// owner's controls (each with an "Are you sure?" step), open copies and the journal of everything the desk did.
import { useEffect, useState, type ReactNode } from "react";
import type { FollowAccount, FollowSettings, FollowState, JournalEntry } from "../../../core/follow/contract";
import { USDC_MINT } from "../../../core/jupiter";
import type { FollowActions, FollowOwnerKind, FollowSent, FollowStep } from "../../live/types";
import { ago, shortAddr } from "../format";
import { useNow } from "../shared";
import { errorText } from "../../wallet";
import { sourceOf } from "./ruleText";
import { Addr, AreYouSure, Failure, money, rawToText, Sent, toRaw, Tx, uiAmount, when } from "./parts";

const STATUS: Record<Exclude<FollowState["status"], "not_set_up">, { label: string; text: string }> = {
  watching: { label: "Watching Breakout", text: "Chief copies Breakout's new trades from this account, within your limits, without asking each time." },
  paused: { label: "Paused", text: "You paused following: no new buys. Sells and the backstops for open copies still run." },
  stopped: { label: "Stopped", text: "The Chief key can't swap from the account. If you raised the stop flag, nothing is bought or sold, open copies included, until you lower it." },
  problem: { label: "Problem", text: "Something needs a look." },
};

export function StatusPanel({ state, waiting = false }: { state: FollowState; waiting?: boolean }) {
  const now = useNow(30_000);
  const s = state.status === "not_set_up" ? null : STATUS[state.status];
  if (!s) return null;
  return (
    <section className={`panel dz-status dz-status-${state.status}`} aria-labelledby="dz-status-h">
      <p className="section-h">Status</p>
      <h2 id="dz-status-h" className="panel-h">
        <span className="dz-dot" aria-hidden="true" /> {s.label}
      </h2>
      <p className="dz-text">{state.status === "problem" && state.problem ? state.problem : s.text}</p>
      {waiting && <p className="dz-again">No new copies until you accept the new wording above.</p>}
      <dl className="dz-facts">
        <div>
          <dt>Feed</dt>
          <dd>{state.feed.source === "push" ? "Signed pushes from Bumpwise Traders" : "Bumpwise Traders' public site"}</dd>
        </div>
        <div>
          <dt>Breakout's last event</dt>
          <dd>{state.feed.lastEventAt ? ago(state.feed.lastEventAt, now) : "none yet"}</dd>
        </div>
        <div>
          <dt>Last check</dt>
          <dd>{state.feed.lastCheckedAt ? ago(state.feed.lastCheckedAt, now) : "not yet"}</dd>
        </div>
      </dl>
    </section>
  );
}

export function VaultPanel({ account }: { account: FollowAccount }) {
  return (
    <section className="panel dz-vault" aria-labelledby="dz-vault-h">
      <p className="section-h">The account</p>
      <h2 id="dz-vault-h" className="panel-h">
        Vault <Addr a={account.vault} n={6} />
      </h2>
      <p className="dz-text">
        Track it yourself: this address holds the funds. Every swap Chief makes shows up there on Solscan, whether or not this page is up. On-chain limits: {money(account.usdcDailyCapUsd)} of buys a day,{" "}
        {money(account.perSwapMaxUsd)} per swap.
      </p>
      <details className="dz-more">
        <summary>Every address</summary>
        <dl className="dz-facts dz-addrs">
          {(
            [
              ["Owner (your wallet)", account.owner],
              ["Smart account", account.settings],
              ["Chief key", account.chiefKey],
              ["Buy permission", account.buyPolicy],
              ["Sell permission", account.sellPolicy],
              ["Swap guard", account.guardProgram],
              ["Stop flag", account.stopFlag],
            ] as const
          ).map(([k, a]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>
                <Addr a={a} n={6} />
              </dd>
            </div>
          ))}
          <div>
            <dt>Set up</dt>
            <dd>
              {when(account.createdAt)}
              {account.createdSignatures.map((s, i) => (
                <span key={s}>
                  {" "}
                  <Tx sig={s}>{`tx ${i + 1} ↗`}</Tx>
                </span>
              ))}
            </dd>
          </div>
        </dl>
      </details>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------- settings

const n2s = (n: number) => String(n);

export function SettingsPanel({ state, actions, onSaved }: { state: FollowState; actions: FollowActions; onSaved: () => void }) {
  const s = state.settings;
  const [perTrade, setPerTrade] = useState(n2s(s.perTradeUsd));
  const [byShare, setByShare] = useState(s.sharePct !== null);
  const [share, setShare] = useState(n2s(s.sharePct ?? 1));
  const [min, setMin] = useState(n2s(s.minUsd));
  const [maxOpen, setMaxOpen] = useState(n2s(s.maxOpenUsd));
  const [perDay, setPerDay] = useState(n2s(s.perDayUsd));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const vals = [perTrade, min, maxOpen, perDay, ...(byShare ? [share] : [])].map((v) => (v.trim() === "" ? NaN : Number(v.trim())));
  const bad = vals.some((v) => !Number.isFinite(v) || v < 0) || (byShare && !(Number(share) > 0 && Number(share) <= 100));

  async function save() {
    const want: FollowSettings = { perTradeUsd: Number(perTrade), sharePct: byShare ? Number(share) : null, minUsd: Number(min), maxOpenUsd: Number(maxOpen), perDayUsd: Number(perDay), paused: s.paused };
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const kept = await actions.saveSettings(want);
      const changed = (Object.keys(want) as (keyof FollowSettings)[]).filter((k) => want[k] !== kept[k]);
      setPerTrade(n2s(kept.perTradeUsd));
      setMin(n2s(kept.minUsd));
      setMaxOpen(n2s(kept.maxOpenUsd));
      setPerDay(n2s(kept.perDayUsd));
      setByShare(kept.sharePct !== null);
      if (kept.sharePct !== null) setShare(n2s(kept.sharePct));
      setNote(changed.length ? `Saved, but the server adjusted ${changed.join(", ")} to stay inside the account's limits.` : "Saved.");
      onSaved();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const field = (label: string, value: string, set: (v: string) => void, hint?: string) => (
    <label className="dz-field">
      <span>{label}</span>
      <input inputMode="decimal" value={value} onChange={(e) => (set(e.target.value.replace(",", ".")), setNote(null))} aria-label={label} />
      {hint && <small>{hint}</small>}
    </label>
  );

  return (
    <section className="panel dz-settings" aria-labelledby="dz-settings-h">
      <p className="section-h">Chief's limits</p>
      <h2 id="dz-settings-h" className="panel-h">
        Sizing and limits
      </h2>
      <p className="panel-sub">
        Chief's own rules, in dollars. The account's on-chain caps{state.account ? ` (${money(state.account.usdcDailyCapUsd)} a day, ${money(state.account.perSwapMaxUsd)} per swap)` : ""} bound them
        whatever is saved here.
      </p>
      <div className="dz-modes" role="radiogroup" aria-label="How each buy is sized">
        <button className={`chip ${!byShare ? "chip-on" : ""}`} role="radio" aria-checked={!byShare} onClick={() => setByShare(false)}>
          A fixed amount
        </button>
        <button className={`chip ${byShare ? "chip-on" : ""}`} role="radio" aria-checked={byShare} onClick={() => setByShare(true)}>
          A share of Breakout's buy
        </button>
      </div>
      <div className="dz-form">
        {field(byShare ? "Most per copied buy ($)" : "Each copied buy ($)", perTrade, setPerTrade)}
        {byShare && field("Share of what Breakout paid (%)", share, setShare, "Capped by the amount above.")}
        {field("Skip buys smaller than ($)", min, setMin, "Never rounded up.")}
        {field("Most held across open copies ($)", maxOpen, setMaxOpen)}
        {field("Most bought in any 24 hours ($)", perDay, setPerDay)}
      </div>
      {bad && <p className="err">Every limit must be a number of dollars, and the share between 0 and 100.</p>}
      {error && <p className="err">{error}</p>}
      {note && (
        <p className="dz-note" role="status">
          {note}
        </p>
      )}
      <div className="card-actions">
        <button className="btn btn-primary" disabled={bad || busy} onClick={save}>
          {busy ? "Saving…" : "Save limits"}
        </button>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------- controls

type Open = { id: "pause" | "stop" | "withdraw" | "revoke" } | null;

export function Controls({ state, actions, onChanged }: { state: FollowState; actions: FollowActions; onChanged: () => void }) {
  const [open, setOpen] = useState<Open>(null);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<FollowStep | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [sent, setSent] = useState<{ sent: FollowSent; what: string } | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [token, setToken] = useState<string>(USDC_MINT);
  const [amount, setAmount] = useState("");
  const [exactRaw, setExactRaw] = useState<string | null>(null);
  const [withdrawReady, setWithdrawReady] = useState(false);

  const paused = state.settings.paused;
  const stopped = state.status === "stopped";
  // What the vault holds now, from the chain (USDC first): the only tokens offered, and the most that can be asked for.
  const tokens = (state.vaultBalances ?? []).filter((b) => b.amountRaw !== "0").map((b) => ({ ...b, symbol: b.symbol ?? shortAddr(b.mint) }));
  const tok = tokens.find((t) => t.mint === token) ?? tokens[0];
  const raw = tok ? (exactRaw ?? toRaw(amount, tok.decimals)) : null;
  const over = tok !== undefined && raw !== null && BigInt(raw) > BigInt(tok.amountRaw);
  const inCopy = tok !== undefined && tok.mint !== USDC_MINT && state.positions.some((p) => p.mint === tok.mint && p.status !== "closed");

  const reset = () => {
    setOpen(null);
    setError(null);
    setStep(null);
    setWithdrawReady(false);
  };
  const begin = (id: NonNullable<Open>["id"]) => {
    setSent(null);
    setSaved(null);
    setError(null);
    setWithdrawReady(false);
    setOpen({ id });
  };

  async function runOwner(kind: FollowOwnerKind, what: string, extra?: { mint: string; amountRaw: string }) {
    setBusy(true);
    setError(null);
    try {
      const r = await actions.owner({ kind, ...extra }, setStep);
      setSent({ sent: r, what });
      setOpen(null);
      onChanged();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
      setStep(null);
    }
  }

  async function togglePause() {
    setBusy(true);
    setError(null);
    try {
      await actions.saveSettings({ ...state.settings, paused: !paused });
      setSaved(paused ? "Following resumed: Chief copies Breakout's new trades again." : "Following paused: no new buys. Sells and backstops still run.");
      setOpen(null);
      onChanged();
    } catch (e) {
      setError(new Error(errorText(e)));
    } finally {
      setBusy(false);
    }
  }

  const confirmBox = (label: string, yes: string, onYes: () => void, body: ReactNode, disabled = false) => (
    <AreYouSure label={label} yes={yes} onYes={onYes} onBack={reset} busy={busy} step={step} disabled={disabled}>
      {body}
    </AreYouSure>
  );

  return (
    <section className="panel dz-controls" aria-labelledby="dz-controls-h">
      <p className="section-h">Your controls</p>
      <h2 id="dz-controls-h" className="panel-h">
        Stop, pause or take your money out
      </h2>
      <p className="panel-sub">Signed by the wallet that owns the account. Pausing is Chief's own switch; the stop flag, withdrawing and revoking are on chain.</p>
      {!open && (
        <div className="dz-buttons">
          <button className="btn" onClick={() => begin("pause")}>
            {paused ? "Resume following" : "Pause following"}
          </button>
          <button className="btn" onClick={() => begin("stop")}>
            {stopped ? "Lower the stop flag" : "Raise the stop flag"}
          </button>
          <button className="btn" onClick={() => begin("withdraw")}>
            Withdraw
          </button>
          <button className="btn dz-btn-danger" onClick={() => begin("revoke")}>
            Revoke Chief's key
          </button>
        </div>
      )}

      {open?.id === "pause" &&
        confirmBox(
          paused ? "Resume following" : "Pause following",
          paused ? "Yes, resume following" : "Yes, pause following",
          togglePause,
          <p className="confirm-sum">
            {paused
              ? "Chief starts copying Breakout's new trades again, automatically, within your limits. Trades Breakout opened while you were paused are not bought late."
              : "Chief stops buying. Open copies are still sold when Breakout sells or a backstop is hit. This is Chief's own switch, not on chain: to freeze the key on chain, raise the stop flag."}
          </p>,
        )}

      {open?.id === "stop" &&
        confirmBox(
          stopped ? "Lower the stop flag" : "Raise the stop flag",
          stopped ? "Yes, lower it and sign" : "Yes, raise it and sign",
          () => runOwner(stopped ? "resume" : "stop", stopped ? "the stop flag is lowered" : "the stop flag is raised"),
          <p className="confirm-sum">
            {stopped
              ? "Both permissions work again on chain: Chief can buy within your limits and sell open copies. Your wallet signs one transaction."
              : "Both permissions freeze on chain: the Chief key can't buy or sell anything, including selling the copies it holds, until you lower the flag. Your wallet signs one transaction."}
          </p>,
        )}

      {open?.id === "withdraw" && !withdrawReady && !tok && (
        <div className="pick dz-withdraw" aria-label="Withdraw">
          <p className="pick-q">The vault holds nothing to withdraw.</p>
          <div className="card-actions">
            <button className="btn btn-ghost" onClick={reset}>
              Close
            </button>
          </div>
        </div>
      )}
      {open?.id === "withdraw" && !withdrawReady && tok && (
        <div className="pick dz-withdraw" aria-label="Withdraw">
          <p className="pick-q">Withdraw to your wallet</p>
          <div className="chips" role="radiogroup" aria-label="Token to withdraw">
            {tokens.map((t) => (
              <button key={t.mint} className={`chip ${t.mint === tok.mint ? "chip-on" : ""}`} role="radio" aria-checked={t.mint === tok.mint} onClick={() => (setToken(t.mint), setAmount(""), setExactRaw(null))}>
                {t.symbol}
              </button>
            ))}
          </div>
          <label className="trade-input">
            <span className="sr-only">Amount</span>
            <input inputMode="decimal" placeholder={`Amount of ${tok.symbol}`} value={amount} onChange={(e) => (setAmount(e.target.value.replace(",", ".")), setExactRaw(null))} />
            <span>{tok.symbol}</span>
          </label>
          <p className="trade-avail">
            The vault holds {uiAmount(tok.amountRaw, tok.decimals)} {tok.symbol}
            {tok.usd !== null ? ` (about ${money(tok.usd)})` : ""}
            {inCopy ? " for an open copy" : ""}.{" "}
            <button className="btn-link linklike" onClick={() => (setAmount(rawToText(tok.amountRaw, tok.decimals)), setExactRaw(tok.amountRaw))}>
              Max
            </button>
          </p>
          {over && <p className="err">That's more than the vault holds.</p>}
          <div className="card-actions">
            <button className="btn btn-primary" disabled={!raw || over} onClick={() => setWithdrawReady(true)}>
              Review
            </button>
            <button className="btn btn-ghost" onClick={reset}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {open?.id === "withdraw" &&
        withdrawReady &&
        tok &&
        raw &&
        confirmBox(
          "Withdraw",
          `Yes, withdraw ${amount} ${tok.symbol}`,
          () => runOwner("withdraw", `${amount} ${tok.symbol} withdrawn to your wallet`, { mint: tok.mint, amountRaw: raw }),
          <p className="confirm-sum">
            <strong>
              {amount} {tok.symbol}
            </strong>{" "}
            moves from the vault to your wallet.
            {inCopy ? " Chief can't sell what you withdraw: that copy becomes yours to sell or keep." : tok.mint === USDC_MINT ? " Less USDC in the vault means smaller or skipped copies." : ""} Your wallet signs one
            transaction.
          </p>,
        )}

      {open?.id === "revoke" &&
        confirmBox(
          "Revoke Chief's key",
          "Yes, revoke and sign",
          () => runOwner("revoke", "Chief's key no longer has any permission on the account"),
          <p className="confirm-sum">
            The Chief key loses both permissions for good: following stops, and Chief can't sell the copies it holds, so sell or withdraw them yourself. Your money stays in the account until you withdraw
            it. To follow again you would set up new permissions. Your wallet signs one transaction.
          </p>,
        )}

      {saved && (
        <p className="dz-note" role="status">
          {saved}
        </p>
      )}
      {sent && <Sent sent={sent.sent} what={sent.what} onClose={() => setSent(null)} />}
      {error !== null && <Failure error={error} />}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------- positions and journal

const planText = (p: NonNullable<FollowState["positions"][number]["plan"]>) =>
  [p.stopUsd !== null && `stop $${p.stopUsd}`, p.targetUsd !== null && `target $${p.targetUsd}`, p.trailBps !== null && `trailing ${p.trailBps / 100}%`, p.exitBy && `out by ${when(p.exitBy)}`].filter(Boolean).join(" · ");

export function Positions({ state }: { state: FollowState }) {
  const open = state.positions.filter((p) => p.status !== "closed");
  return (
    <section className="panel dz-positions" aria-labelledby="dz-pos-h">
      <p className="section-h">Open copies</p>
      <h2 id="dz-pos-h" className="panel-h">
        What the vault holds for Breakout's open trades
      </h2>
      {open.length === 0 ? (
        <p className="empty">No open copies.</p>
      ) : (
        <div className="dz-scroll">
          <table className="dz-table">
            <thead>
              <tr>
                <th scope="col">Token</th>
                <th scope="col">Held</th>
                <th scope="col">Cost</th>
                <th scope="col">Breakout's entry</th>
                <th scope="col">Breakout's plan</th>
                <th scope="col">On Solscan</th>
              </tr>
            </thead>
            <tbody>
              {open.map((p) => (
                <tr key={p.tradeSeq}>
                  <td>
                    <strong>{p.symbol ?? shortAddr(p.mint)}</strong>
                    {p.status === "exiting" && <span className="pill dz-pill-exiting"> selling</span>}
                    <div className="muted dz-small">
                      <Addr a={p.mint} />
                    </div>
                    <div className="muted dz-small">since {when(p.openedAt)}</div>
                  </td>
                  <td>{uiAmount(p.heldRaw, p.decimals)}</td>
                  <td>
                    {money(p.costUsd)}
                    {p.realizedUsd !== null && <div className="muted dz-small">{money(p.realizedUsd)} back so far</div>}
                  </td>
                  <td>{p.traderEntryUsd !== null ? `$${p.traderEntryUsd}` : "—"}</td>
                  <td className="dz-small">{p.plan ? planText(p.plan) || "—" : "—"}</td>
                  <td>
                    {p.signatures.map((s) => (
                      <div key={s}>
                        <Tx sig={s} />
                      </div>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

const ACTION: Record<JournalEntry["action"], string> = {
  BUY: "Buy",
  BUY_MORE: "Buy more",
  STORE: "Plan change noted",
  SELL_ALL: "Sell all",
  SELL_PART: "Sell part",
  PAUSE: "Breakout paused",
  RESUME: "Breakout resumed",
};
const STATE: Record<JournalEntry["state"], string> = {
  claimed: "claimed",
  sent: "sent",
  landed: "landed",
  failed: "failed",
  unknown: "we couldn't confirm it went out, check Solscan",
  missed: "missed",
  refused: "refused",
  skipped: "skipped",
  note: "note",
};

export function Journal({ state }: { state: FollowState }) {
  const rows = [...state.journal].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const [all, setAll] = useState(false);
  useEffect(() => setAll(false), [state.journal.length]);
  const shown = all ? rows : rows.slice(0, 20);
  const rules = state.rules ?? [];
  /** Whose the entry is: Breakout's trade or one of your rules (with that rule's restatement). */
  const whose = (j: JournalEntry) => {
    const s = sourceOf(j, rules);
    return s.kind === "breakout" ? (
      <span className="dz-src dz-src-breakout">Breakout</span>
    ) : (
      <span className="dz-src dz-src-rule">Your rule</span>
    );
  };
  const ruleLine = (j: JournalEntry) => {
    const s = sourceOf(j, rules);
    if (s.kind !== "rule") return null;
    return <span className="dz-log-rule">Rule: {s.rule ? s.rule.understood : "a rule you've since deleted"}</span>;
  };
  return (
    <section className="panel dz-journal" aria-labelledby="dz-journal-h">
      <p className="section-h">Journal</p>
      <h2 id="dz-journal-h" className="panel-h">
        Everything Chief did or chose not to do, newest first
      </h2>
      {rows.length === 0 ? (
        <p className="empty">Nothing yet. The first entry appears when Breakout trades or one of your rules fires.</p>
      ) : (
        <ol className="dz-log">
          {shown.map((j) =>
            j.state === "note" ? (
              // The desk telling the owner something: never shown as a transaction outcome.
              <li key={`${j.ticketId}-${j.at}-note`} className="dz-log-row dz-log-note">
                <span className="dz-log-when">{when(j.at)}</span>
                <span className="dz-log-what">
                  <span className="dz-note-k">{j.source === "rule" ? "Note from your rule" : "Note"}</span> {j.why ?? `About ${j.symbol ?? shortAddr(j.mint)}.`}
                  {ruleLine(j)}
                </span>
                <span className="dz-log-tx" />
              </li>
            ) : (
            <li key={`${j.ticketId}-${j.at}-${j.state}`} className={`dz-log-row dz-state-${j.state}`}>
              <span className="dz-log-when">{when(j.at)}</span>
              <span className="dz-log-what">
                {whose(j)}{" "}
                <strong>
                  {ACTION[j.action]} {j.symbol ?? shortAddr(j.mint)}
                </strong>
                {j.usd !== null && <> · {money(j.usd)}{j.side === "sell" ? " back" : ""}</>} <span className={`pill dz-pill dz-pill-${j.state}`}>{STATE[j.state]}</span>
                {ruleLine(j)}
                {j.why && <span className="dz-log-why">{j.why}</span>}
              </span>
              <span className="dz-log-tx">{j.signature ? <Tx sig={j.signature} /> : <span className="muted">no transaction</span>}</span>
            </li>
            ),
          )}
        </ol>
      )}
      {rows.length > shown.length && (
        <button className="btn btn-link" onClick={() => setAll(true)}>
          Show all {rows.length}
        </button>
      )}
    </section>
  );
}
