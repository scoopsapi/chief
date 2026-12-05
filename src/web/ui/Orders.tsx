// Standing orders: the person tells their chief, in their own words, what to watch for. The agent restates what it
// understood (preview) and nothing is saved until they confirm. The list shows each order's words, our reading of
// them, whether it is active and when it last tripped.
import { useId, useRef, useState, type FormEvent } from "react";
import type { StandingOrder } from "../../core/types";
import type { OrderPreview } from "../live/types";
import { useChief } from "../live/ChiefProvider";
import { useNow, useView } from "./shared";
import { ago } from "./format";
import { errorText } from "../wallet";
import { madeAt, refreshLimits } from "../limits";
import { LimitNote } from "./Limits";

export const ORDER_EXAMPLES = ["Never let memes go over 30% of my wallet", "If anything drops 60% from what I paid, ask me about cutting it", "Keep at least 1 SOL for fees"];

function OrderRow({ o, now, canAct, fresh, onGone }: { o: StandingOrder; now: number; canAct: boolean; fresh: boolean; onGone: (id: string) => void }) {
  const { actions } = useChief();
  const { sources } = useView();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <li className={`order ${fresh ? "rule-new" : ""} ${o.active ? "" : "order-paused"}`}>
      <div className="rule-main">
        <p className="order-words">
          {fresh && <span className="pill pill-new">New</span>}
          <q>{o.text}</q>
        </p>
        <p className="order-und">{o.understood}</p>
        <p className="order-meta">
          <span className={`order-state ${o.active ? "is-on" : "is-off"}`}>
            <span className="order-state-dot" aria-hidden="true" />
            {o.active ? "Active" : "Paused"}
          </span>
          <span>{o.lastTrippedAt ? `Last tripped ${ago(o.lastTrippedAt, now)}` : "Not tripped yet"}</span>
        </p>
        {sources && <span className="fact-src">our rule, read from your words · {o.rule.type}</span>}
        {err && <p className="err">{err}</p>}
      </div>
      {canAct && (
        <button
          className="btn btn-small btn-ghost"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setErr(null);
            try {
              await actions.deleteOrder(o.id);
              onGone(o.id);
            } catch (e) {
              setErr(errorText(e));
              setBusy(false);
            }
          }}
          aria-label={`Delete the order: ${o.text}`}
        >
          {busy ? "Deleting…" : "Delete"}
        </button>
      )}
    </li>
  );
}

export function Orders({ canAct }: { canAct: boolean }) {
  const { state, actions, source } = useChief();
  const now = useNow(30_000);
  const ids = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<OrderPreview | null>(null);
  const [busy, setBusy] = useState<"preview" | "confirm" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // An order just confirmed shows at once, even before the agent's next state arrives with it.
  const [added, setAdded] = useState<StandingOrder[]>([]);
  const [freshId, setFreshId] = useState<string | null>(null);
  const known = state?.orders ?? [];
  const orders = [...known, ...added.filter((a) => !known.some((o) => o.id === a.id))];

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
      setErr(errorText(e));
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
      setAdded((a) => [...a, order]);
      setFreshId(order.id);
      setText("");
      setPreview(null);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="panel orders" aria-labelledby="orders-h">
      <h2 id="orders-h" className="panel-h">
        Standing orders
      </h2>
      <p className="panel-sub">Your own rules, in your words. I check them on every run and tell you when one trips.</p>

      {canAct ? (
        <form className="order-form" onSubmit={doPreview}>
          <label htmlFor={`${ids}-t`} className="order-label">
            Tell your chief what to watch for
          </label>
          <div className="order-input">
            <textarea
              id={`${ids}-t`}
              ref={box}
              rows={2}
              maxLength={240}
              value={text}
              placeholder="e.g. Keep at least 1 SOL for fees"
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
            <button type="submit" className="btn btn-small" disabled={!text.trim() || busy !== null}>
              {busy === "preview" ? "Reading…" : "Preview"}
            </button>
          </div>
          {source === "live" && <LimitNote k="order_preview" />}
          <div className="chips order-examples" aria-label="Examples">
            {ORDER_EXAMPLES.map((x) => (
              <button key={x} type="button" className="chip chip-ex" onClick={() => fill(x)}>
                {x}
              </button>
            ))}
          </div>
          {preview && (
            <div className={`order-preview ${preview.ok ? "" : "order-preview-no"}`} role="status" aria-live="polite">
              {preview.ok ? (
                <>
                  <p className="order-preview-t">
                    <span className="case-k">I understood</span> {preview.understood}
                  </p>
                  {preview.at && <p className="order-preview-at">Chief read this at {madeAt(preview.at)}</p>}
                  <div className="card-actions">
                    <button type="button" className="btn btn-primary btn-small" onClick={confirm} disabled={busy !== null}>
                      {busy === "confirm" ? "Saving…" : "Confirm"}
                    </button>
                    <button type="button" className="btn btn-link btn-small" onClick={() => setPreview(null)} disabled={busy !== null}>
                      Cancel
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
      ) : (
        <p className="muted order-ro">Read-only: connect this wallet to add or remove orders.</p>
      )}

      {orders.length === 0 ? (
        <p className="muted">No standing orders yet.{canAct ? " Tap an example to start from it." : ""}</p>
      ) : (
        <ul className="rules order-list">
          {orders.map((o) => (
            <OrderRow key={o.id} o={o} now={now} canAct={canAct} fresh={o.id === freshId} onGone={(id) => setAdded((a) => a.filter((x) => x.id !== id))} />
          ))}
        </ul>
      )}
    </section>
  );
}
