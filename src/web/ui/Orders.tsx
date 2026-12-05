// Alerts (standing orders): the person tells Chief, in their own words, what to watch for. Chief restates what it read
// ("Chief reads it as"), and nothing is saved until they turn it on. The list shows each alert's words, Chief's
// reading, whether it is on, and when it last tripped. Deleting one can be undone for a few seconds.
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { StandingOrder } from "../../core/types";
import type { OrderPreview } from "../live/types";
import { useChief } from "../live/ChiefProvider";
import { useNow, useView } from "./shared";
import { ago } from "./format";
import { errorText, plainError } from "../wallet";
import { madeAt, refreshLimits } from "../limits";
import { LimitNote } from "./Limits";
import { Toast } from "./kit";

export const ORDER_EXAMPLES = ["Never let memes go over 30% of my wallet", "If anything drops 60% from what I paid, ask me about cutting it", "Keep at least 1 SOL for fees"];

// An alert just turned on shows at once, before the agent's next state arrives with it (shared by the form and list),
// kept per wallet.
let added: Record<string, StandingOrder[]> = {};
const listeners = new Set<() => void>();
const addLocal = (wallet: string, o: StandingOrder) => {
  added = { ...added, [wallet]: [...(added[wallet] ?? []), o] };
  listeners.forEach((l) => l());
};
const dropLocal = (wallet: string, id: string) => {
  added = { ...added, [wallet]: (added[wallet] ?? []).filter((a) => a.id !== id) };
};

function useAlerts(): StandingOrder[] {
  const { state, wallet } = useChief();
  const [, tick] = useState(0);
  useEffect(() => {
    const l = () => tick((n) => n + 1);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
  const known = state?.orders ?? [];
  return [...known, ...(added[wallet] ?? []).filter((a) => !known.some((o) => o.id === a.id))];
}

/** Write an alert in your own words, see how Chief reads it, turn it on. */
export function AlertForm({ canAct, onDone }: { canAct: boolean; onDone?: () => void }) {
  const { actions, source, wallet } = useChief();
  const ids = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<OrderPreview | null>(null);
  const [busy, setBusy] = useState<"preview" | "confirm" | null>(null);
  const [err, setErr] = useState<string | null>(null);

  if (!canAct) return <p className="muted order-ro">Only this wallet's owner can add alerts.</p>;

  const fill = (t: string) => {
    setText(t);
    setPreview(null);
    setErr(null);
    box.current?.focus();
  };

  async function doPreview(e?: FormEvent) {
    e?.preventDefault();
    if (!text.trim() || busy) return;
    setBusy("preview");
    setErr(null);
    setPreview(null);
    try {
      setPreview(await actions.previewOrder(text.trim()));
    } catch (e) {
      setErr(plainError(errorText(e)));
    } finally {
      setBusy(null);
      void refreshLimits();
    }
  }

  async function confirm() {
    if (!preview?.ok) return;
    setBusy("confirm");
    setErr(null);
    try {
      const order = await actions.createOrder(text.trim(), preview.rule);
      addLocal(wallet, order);
      setText("");
      setPreview(null);
      onDone?.();
    } catch (e) {
      setErr(plainError(errorText(e)));
    } finally {
      setBusy(null);
    }
  }

  return (
    <form className="order-form" onSubmit={doPreview}>
      <div className="field">
        <label htmlFor={`${ids}-t`}>Your alert</label>
        <textarea
          id={`${ids}-t`}
          ref={box}
          rows={2}
          maxLength={240}
          value={text}
          placeholder="e.g. Tell me if SOL drops under $120"
          data-autofocus
          onChange={(e) => {
            setText(e.target.value);
            setPreview(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void doPreview();
            }
          }}
        />
      </div>
      <div className="chips order-examples" aria-label="Examples">
        {ORDER_EXAMPLES.map((x) => (
          <button key={x} type="button" className="chip chip-ex" onClick={() => fill(x)}>
            {x}
          </button>
        ))}
      </div>
      <div className="order-go">
        <button type="submit" className="btn btn-primary" disabled={!text.trim() || busy !== null}>
          {busy === "preview" ? "Reading…" : "Preview"}
        </button>
        {source === "live" && <LimitNote k="order_preview" />}
      </div>
      {preview && (
        <div className={`order-preview ${preview.ok ? "" : "order-preview-no"}`} role="status" aria-live="polite">
          {preview.ok ? (
            <>
              <p className="order-preview-t">
                <span className="case-k">Chief reads it as</span> {preview.understood}
              </p>
              {preview.at && <p className="order-preview-at">Chief read this at {madeAt(preview.at)}</p>}
              <div className="card-actions">
                <button type="button" className="btn btn-primary" onClick={confirm} disabled={busy !== null}>
                  {busy === "confirm" ? "Saving…" : "Turn it on"}
                </button>
                <button type="button" className="btn btn-link" onClick={() => setPreview(null)} disabled={busy !== null}>
                  Change it
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="order-preview-t">
                <span className="case-k">Not yet</span> {preview.why}
              </p>
              {preview.at && <p className="order-preview-at">Chief read this at {madeAt(preview.at)}</p>}
            </>
          )}
        </div>
      )}
      {err && (
        <p className="err" role="alert">
          {err}
        </p>
      )}
    </form>
  );
}

/** Your alerts: each one's words, Chief's reading, on or paused, and when it last tripped. */
export function AlertList({ canAct, compact }: { canAct: boolean; compact?: boolean }) {
  const { actions, wallet } = useChief();
  const { sources } = useView();
  const now = useNow(30_000);
  const all = useAlerts();
  const [gone, setGone] = useState<string[]>([]);
  const [undo, setUndo] = useState<StandingOrder | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const orders = all.filter((o) => !gone.includes(o.id));

  async function remove(o: StandingOrder) {
    setErr(null);
    setGone((g) => [...g, o.id]);
    try {
      await actions.deleteOrder(o.id);
      dropLocal(wallet, o.id);
      setUndo(o);
    } catch (e) {
      setGone((g) => g.filter((x) => x !== o.id));
      setErr(plainError(errorText(e)));
    }
  }

  async function restore(o: StandingOrder) {
    setUndo(null);
    try {
      const back = await actions.createOrder(o.text, o.rule);
      addLocal(wallet, back);
    } catch (e) {
      setErr(`Couldn't bring it back: ${plainError(errorText(e))}`);
    }
  }

  if (orders.length === 0)
    return (
      <>
        {!compact && <p className="muted order-none">No alerts yet. {canAct ? "Add one in your own words." : ""}</p>}
        {undo && (
          <Toast onDone={() => setUndo(null)} action={<button className="btn btn-small btn-ghost" onClick={() => void restore(undo)}>Undo</button>}>
            Alert deleted.
          </Toast>
        )}
        {err && <p className="err">{err}</p>}
      </>
    );
  return (
    <>
      {compact && <h3 className="order-list-h">Your alerts</h3>}
      <ul className="order-list">
        {orders.map((o) => (
          <li key={o.id} className={`order ${o.active ? "" : "order-paused"}`}>
            <div className="order-main">
              <p className="order-words">
                <q>{o.text}</q>
              </p>
              <p className="order-und">{o.understood}</p>
              <p className="order-meta">
                <span className={`pill ${o.active ? "pill-live" : "pill-paused"}`}>{o.active ? "On" : "Paused"}</span>
                <span>{o.lastTrippedAt ? `Tripped ${ago(o.lastTrippedAt, now)}` : "Not tripped yet"}</span>
              </p>
              {sources && <span className="fact-src">our rule, read from your words · {o.rule.type}</span>}
            </div>
            {canAct && (
              <button className="btn btn-small btn-ghost" onClick={() => void remove(o)} aria-label={`Delete the alert: ${o.text}`}>
                Delete
              </button>
            )}
          </li>
        ))}
      </ul>
      {err && (
        <p className="err" role="alert">
          {err}
        </p>
      )}
      {undo && (
        <Toast onDone={() => setUndo(null)} action={<button className="btn btn-small btn-ghost" onClick={() => void restore(undo)}>Undo</button>}>
          Alert deleted.
        </Toast>
      )}
    </>
  );
}
