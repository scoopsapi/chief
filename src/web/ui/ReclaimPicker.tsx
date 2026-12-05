// Before a cleanup card is signed: pick exactly which accounts to close, and which tokens (if any) to burn first, then
// confirm. Burns start unticked, so nothing is destroyed unless the person ticks it; the confirmation names every token
// that will be burned and says plainly that it can't be undone. The server builds only what was picked.
import { useMemo, useState } from "react";
import type { AccountRef, Card } from "../../core/types";
import { useChief } from "../live/ChiefProvider";
import { sol, money as usd } from "./format";
import { isSpam } from "../../core/spam";

const WSOL = "So11111111111111111111111111111111111111112";

type Line = { ref: AccountRef; kind: "empty" | "unwrap" | "burn"; amount: number; label: string; valueUsd: number | null };

function amountOf(r: AccountRef): number {
  try {
    return Number(BigInt(r.amountRaw)) / 10 ** r.decimals;
  } catch {
    return 0;
  }
}

const amountText = (n: number) => (n >= 1000 ? Math.round(n).toLocaleString("en-US") : n >= 1 ? n.toLocaleString("en-US", { maximumFractionDigits: 2 }) : n.toPrecision(3));
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const money = (n: number) => (n < 0.01 ? "under $0.01" : `$${n.toFixed(2)}`);

export function ReclaimPicker({ card, onCancel, onConfirm }: { card: Card; onCancel: () => void; onConfirm: (accounts: string[]) => void }) {
  const { state } = useChief();
  const prices = useMemo(() => new Map((state?.portfolio?.holdings ?? []).map((h) => [h.mint, h.priceUsd])), [state?.portfolio]);
  const lines: Line[] = useMemo(() => {
    if (card.action.type !== "close_accounts") return [];
    return card.action.accounts.map((ref) => {
      const amount = amountOf(ref);
      const label = ref.symbol && !isSpam({ mint: ref.mint, symbol: ref.symbol }) ? ref.symbol : short(ref.mint);
      const kind: Line["kind"] = ref.amountRaw === "0" ? "empty" : ref.mint === WSOL ? "unwrap" : "burn";
      const price = ref.mint === WSOL ? prices.get(WSOL) : prices.get(ref.mint);
      return { ref, kind, amount, label, valueUsd: price != null && kind !== "empty" ? amount * price : null };
    });
  }, [card.action, prices]);

  // Closing an empty account or unwrapping SOL loses nothing, so those start ticked; a burn starts unticked.
  const [picked, setPicked] = useState<Set<string>>(() => new Set(lines.filter((l) => l.kind !== "burn").map((l) => l.ref.account)));
  const [confirming, setConfirming] = useState(false);
  const chosen = lines.filter((l) => picked.has(l.ref.account));
  const burns = chosen.filter((l) => l.kind === "burn");
  // An account's lamports are everything that comes back when it closes (rent, and the SOL itself when it is wrapped).
  const lamports = chosen.reduce((n, l) => n + l.ref.lamports, 0);
  const solPrice = prices.get(WSOL) ?? null;
  const solDollars = (lam: number) => (solPrice ? ` (${usd((lam / 1e9) * solPrice)})` : "");
  const toggle = (a: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(a)) n.delete(a);
      else n.add(a);
      return n;
    });

  const groups: { title: string; note: string; kind: Line["kind"] }[] = [
    { title: "Close empty accounts", note: "Nothing is in them; closing returns their rent to you.", kind: "empty" },
    { title: "Unwrap SOL", note: "Wrapped SOL turns back into plain SOL.", kind: "unwrap" },
    { title: "Burn, then close", note: "These tokens are destroyed for good. Only tick the ones you're sure you don't want.", kind: "burn" },
  ];

  if (confirming) {
    return (
      <div className="pick confirm" role="alertdialog" aria-labelledby={`pick-q-${card.id}`}>
        <p className="pick-q" id={`pick-q-${card.id}`}>
          Are you sure?
        </p>
        <ul className="confirm-list">
          {chosen.filter((l) => l.kind === "empty").length > 0 && <li>Close {chosen.filter((l) => l.kind === "empty").length} empty account{chosen.filter((l) => l.kind === "empty").length === 1 ? "" : "s"}.</li>}
          {chosen.filter((l) => l.kind === "unwrap").map((l) => (
            <li key={l.ref.account}>Unwrap {amountText(l.amount)} SOL.</li>
          ))}
          {burns.map((l) => (
            <li key={l.ref.account} className="confirm-burn">
              Burn {amountText(l.amount)} {l.label}
              {l.valueUsd !== null ? ` (${money(l.valueUsd)})` : ""}: gone for good.
            </li>
          ))}
        </ul>
        <p className="confirm-sum">
          You get back about <strong>{sol(lamports)} SOL</strong>
          {solDollars(lamports)}.{burns.length > 0 && <strong> Burning can't be undone.</strong>} Your wallet will show the transaction before anything is sent.
        </p>
        <div className="card-actions">
          <button className="btn btn-primary" onClick={() => onConfirm(chosen.map((l) => l.ref.account))}>
            {burns.length ? `Yes, burn ${burns.length} and close` : "Yes, close them"}
          </button>
          <button className="btn btn-ghost" onClick={() => setConfirming(false)}>
            Go back
          </button>
        </div>
      </div>
    );
  }

  if (!lines.length) {
    return (
      <div className="pick">
        <p className="pick-q">Nothing to pick on this card.</p>
        <div className="card-actions">
          <button className="btn btn-ghost" onClick={onCancel}>
            Back
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="pick" aria-labelledby={`pick-h-${card.id}`}>
      <p className="pick-q" id={`pick-h-${card.id}`}>
        Pick what to clean up
      </p>
      {groups.map((g) => {
        const rows = lines.filter((l) => l.kind === g.kind);
        if (!rows.length) return null;
        return (
          <fieldset key={g.kind} className={`pick-group pick-${g.kind}`}>
            <legend>{g.title}</legend>
            <p className="pick-note">{g.note}</p>
            {rows.map((l) => (
              <label key={l.ref.account} className="pick-row">
                <input type="checkbox" checked={picked.has(l.ref.account)} onChange={() => toggle(l.ref.account)} />
                <span className="pick-what">
                  {l.kind === "empty" ? `${l.label} account` : `${amountText(l.amount)} ${l.label}`}
                  {l.valueUsd !== null && <span className="pick-val"> · {money(l.valueUsd)}</span>}
                </span>
                <span className="pick-rent">
                  +{sol(l.ref.lamports)} SOL{solDollars(l.ref.lamports)}
                </span>
              </label>
            ))}
          </fieldset>
        );
      })}
      <div className="card-actions">
        <button className="btn btn-primary" disabled={!chosen.length} onClick={() => setConfirming(true)}>
          Review {chosen.length} of {lines.length}
        </button>
        <button className="btn btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
