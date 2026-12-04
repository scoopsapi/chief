// "Your rules": the owner's own rules, carried out automatically from the same Danger Zone account as the Breakout
// follow. Added from a form or in the owner's own words; either way the server reads it into one fixed shape, Chief
// restates it, the page shows the exact rule field by field, and only after "Are you sure?" is it saved (from the stored
// preview, never from the page). Pausing and deleting only stop things, so they never wait for the warning.
import { useEffect, useRef, useState } from "react";
import { MAX_RULES, type FollowRule, type FollowState, type RuleScope } from "../../../core/follow/contract";
import { USDC_MINT } from "../../../core/jupiter";
import type { FollowActions, RuleDraft, RulePreview } from "../../live/types";
import { errorText } from "../../wallet";
import { ago, isAddress, shortAddr } from "../format";
import { useNow } from "../shared";
import { AreYouSure } from "./parts";
import { describeRule, WEEKDAYS } from "./ruleText";

type Kind = "stop_loss" | "take_profit" | "price_below" | "price_above" | "trim" | "sell_by" | "dip_buy" | "weekly_buy";

const KINDS: { id: Kind; label: string; buy?: boolean; oneToken?: boolean }[] = [
  { id: "stop_loss", label: "Stop-loss from cost" },
  { id: "take_profit", label: "Take-profit from cost" },
  { id: "price_below", label: "Sell under a price", oneToken: true },
  { id: "price_above", label: "Sell over a price", oneToken: true },
  { id: "trim", label: "Keep a token under X%" },
  { id: "sell_by", label: "Sell by a date" },
  { id: "dip_buy", label: "Dip buy", buy: true, oneToken: true },
  { id: "weekly_buy", label: "Weekly buy", buy: true, oneToken: true },
];

const OTHER = "__other__";
const ANY = "__any__";
const num = (s: string) => (/^\d*\.?\d+$/.test(s.trim()) ? Number(s.trim()) : NaN);

/** The form's blanks, turned into one rule shape (the server checks it again, whatever is sent). */
function draftOf(f: Form, tokens: { mint: string; symbol: string | null }[]): { draft: RuleDraft | null; problem: string | null } {
  const k = KINDS.find((x) => x.id === f.kind)!;
  let scope: RuleScope;
  if (f.token === ANY) {
    if (k.oneToken) return { draft: null, problem: "Pick one token for this kind of rule." };
    scope = { kind: "any_token" };
  } else if (f.token === OTHER) {
    if (!isAddress(f.address)) return { draft: null, problem: "Paste the token's address (its mint), 32 to 44 letters and digits." };
    scope = { kind: "token", mint: f.address.trim(), symbol: null };
  } else {
    const t = tokens.find((x) => x.mint === f.token);
    if (!t) return { draft: null, problem: "Pick a token." };
    scope = { kind: "token", mint: t.mint, symbol: t.symbol };
  }
  const pct = num(f.pct);
  const share = num(f.share);
  const price = num(f.price);
  const usd = num(f.usd);
  const blank = (v: number, what: string) => (Number.isFinite(v) && v > 0 ? null : `Fill in ${what}.`);
  const sell = { kind: "sell" as const, sharePct: share };
  let d: RuleDraft;
  let problem: string | null = null;
  switch (f.kind) {
    case "stop_loss":
    case "take_profit":
      problem = blank(pct, "the percent") ?? blank(share, "how much to sell");
      d = { scope, trigger: { kind: f.kind === "stop_loss" ? "drawdown_from_cost" : "gain_from_cost", pct }, action: sell, once: f.once };
      break;
    case "price_below":
    case "price_above":
      problem = blank(price, "the price") ?? blank(share, "how much to sell");
      d = { scope, trigger: { kind: f.kind, usd: price }, action: sell, once: f.once };
      break;
    case "trim":
      problem = blank(pct, "the share of the account") ?? blank(num(f.trimTo), "the share to trim back to");
      d = { scope, trigger: { kind: "max_share", pct }, action: { kind: "trim_to", pct: num(f.trimTo) }, once: f.once };
      break;
    case "sell_by": {
      const at = Date.parse(f.date);
      problem = Number.isFinite(at) ? blank(share, "how much to sell") : "Pick the date and time.";
      d = { scope, trigger: { kind: "at_time", at: Number.isFinite(at) ? new Date(at).toISOString() : "" }, action: sell, once: true };
      break;
    }
    case "dip_buy":
      problem = blank(price, "the price") ?? blank(usd, "how many dollars to buy");
      d = { scope, trigger: { kind: "price_below", usd: price }, action: { kind: "buy", usd }, once: f.once };
      break;
    case "weekly_buy":
      problem = blank(usd, "how many dollars to buy");
      d = { scope, trigger: { kind: "weekly", weekday: Number(f.weekday), hourUtc: Number(f.hour) }, action: { kind: "buy", usd }, once: f.once };
      break;
  }
  return { draft: problem ? null : d, problem };
}

type Form = { kind: Kind; token: string; address: string; pct: string; share: string; price: string; trimTo: string; date: string; weekday: string; hour: string; usd: string; once: boolean };
const EMPTY: Form = { kind: "stop_loss", token: ANY, address: "", pct: "", share: "100", price: "", trimTo: "", date: "", weekday: "1", hour: "14", usd: "", once: false };

function RuleForm({ state, busy, onPreview }: { state: FollowState; busy: boolean; onPreview: (d: RuleDraft) => void }) {
  const [f, setF] = useState<Form>(EMPTY);
  const [shown, setShown] = useState<string | null>(null);
  const k = KINDS.find((x) => x.id === f.kind)!;
  const tokens = (state.vaultBalances ?? []).filter((b) => b.mint !== USDC_MINT && b.amountRaw !== "0");
  const set = (p: Partial<Form>) => (setF((x) => ({ ...x, ...p })), setShown(null));
  const pick = (kind: Kind) => {
    const next = KINDS.find((x) => x.id === kind)!;
    setF((x) => ({ ...x, kind, token: next.oneToken && x.token === ANY ? (tokens[0]?.mint ?? OTHER) : !next.buy && x.token === OTHER ? ANY : x.token }));
    setShown(null);
  };
  const { draft, problem } = draftOf(f, tokens);
  const field = (label: string, value: string, key: keyof Form, hint?: string, mode: "decimal" | "numeric" = "decimal") => (
    <label className="dz-field">
      <span>{label}</span>
      <input inputMode={mode} value={value} onChange={(e) => set({ [key]: e.target.value.replace(",", ".") } as Partial<Form>)} aria-label={label} />
      {hint && <small>{hint}</small>}
    </label>
  );
  return (
    <div className="dz-ruleform" aria-label="Rule form">
      <div className="chips" role="radiogroup" aria-label="Kind of rule">
        {KINDS.map((x) => (
          <button key={x.id} className={`chip ${f.kind === x.id ? "chip-on" : ""}`} role="radio" aria-checked={f.kind === x.id} onClick={() => pick(x.id)}>
            {x.label}
          </button>
        ))}
      </div>
      <div className="dz-form">
        <label className="dz-field">
          <span>Token</span>
          <select value={f.token} onChange={(e) => set({ token: e.target.value })} aria-label="Token">
            {!k.oneToken && <option value={ANY}>Every token the account holds</option>}
            {tokens.map((t) => (
              <option key={t.mint} value={t.mint}>
                {t.symbol ?? shortAddr(t.mint)}
              </option>
            ))}
            {k.buy && <option value={OTHER}>Another token (paste its address)</option>}
          </select>
        </label>
        {f.token === OTHER && (
          <label className="dz-field">
            <span>Token address</span>
            <input value={f.address} onChange={(e) => set({ address: e.target.value })} aria-label="Token address" spellCheck={false} autoComplete="off" />
          </label>
        )}
        {(f.kind === "stop_loss" || f.kind === "take_profit") && field(f.kind === "stop_loss" ? "Down at least (%) from cost" : "Up at least (%) from cost", f.pct, "pct")}
        {(f.kind === "price_below" || f.kind === "price_above" || f.kind === "dip_buy") && field(f.kind === "price_above" ? "Price at or over ($)" : "Price at or under ($)", f.price, "price")}
        {f.kind === "trim" && field("More than (%) of the account", f.pct, "pct")}
        {f.kind === "trim" && field("Trim back to (%)", f.trimTo, "trimTo")}
        {f.kind === "sell_by" && (
          <label className="dz-field">
            <span>Sell by (your time)</span>
            <input type="datetime-local" value={f.date} onChange={(e) => set({ date: e.target.value })} aria-label="Sell by" />
          </label>
        )}
        {f.kind === "weekly_buy" && (
          <>
            <label className="dz-field">
              <span>Day</span>
              <select value={f.weekday} onChange={(e) => set({ weekday: e.target.value })} aria-label="Day">
                {WEEKDAYS.map((d, i) => (
                  <option key={d} value={i}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
            {field("Hour (0 to 23, UTC)", f.hour, "hour", undefined, "numeric")}
          </>
        )}
        {k.buy ? field("Buy ($ of USDC)", f.usd, "usd", `Within your $${state.settings.perTradeUsd} per trade`) : f.kind !== "trim" && field("Sell (% of the holding)", f.share, "share", "100 sells all of it")}
      </div>
      {f.kind !== "sell_by" && (
        <label className="dz-check dz-once">
          <input type="checkbox" checked={f.once} onChange={(e) => set({ once: e.target.checked })} />
          <span>Only once: switch the rule off after it fires</span>
        </label>
      )}
      {shown && <p className="err">{shown}</p>}
      <div className="card-actions">
        <button className="btn btn-primary" disabled={busy} onClick={() => (draft ? onPreview(draft) : setShown(problem))}>
          {busy ? "Asking Chief…" : "Check this rule"}
        </button>
      </div>
    </div>
  );
}

function ExactRule({ rule }: { rule: RuleDraft }) {
  return (
    <dl className="dz-facts dz-exact">
      {describeRule(rule).map((r) => (
        <div key={r.k}>
          <dt>{r.k}</dt>
          <dd>{r.v}</dd>
        </div>
      ))}
    </dl>
  );
}

function AddRule({ state, actions, onAdded, demoWords }: { state: FollowState; actions: FollowActions; onAdded: (r: FollowRule) => void; demoWords?: string }) {
  const [how, setHow] = useState<"form" | "words">(demoWords ? "words" : "form");
  const [words, setWords] = useState(demoWords ?? "");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<RulePreview | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function ask(input: { text: string } | { rule: RuleDraft }) {
    setBusy(true);
    setError(null);
    setPreview(null);
    setConfirming(false);
    try {
      setPreview(await actions.previewRule(input));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  // The mock's two rule samples read their words at once, as if typed and sent.
  const asked = useRef(false);
  useEffect(() => {
    if (demoWords && !asked.current) {
      asked.current = true;
      void ask({ text: demoWords });
    }
  });

  async function save() {
    if (!preview?.ok) return;
    setBusy(true);
    setError(null);
    try {
      const r = await actions.saveRule(preview.previewId);
      setPreview(null);
      setConfirming(false);
      setWords("");
      onAdded(r);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pick dz-addrule" aria-label="Add a rule">
      <p className="pick-q">Add a rule</p>
      <div className="chips" role="tablist" aria-label="How to add it">
        <button role="tab" aria-selected={how === "form"} className={`chip ${how === "form" ? "chip-on" : ""}`} onClick={() => (setHow("form"), setPreview(null))}>
          Fill in a form
        </button>
        <button role="tab" aria-selected={how === "words"} className={`chip ${how === "words" ? "chip-on" : ""}`} onClick={() => (setHow("words"), setPreview(null))}>
          In your own words
        </button>
      </div>
      {how === "form" ? (
        <RuleForm state={state} busy={busy} onPreview={(d) => void ask({ rule: d })} />
      ) : (
        <div className="dz-words">
          <label className="dz-field">
            <span>Say the rule the way you'd tell a person</span>
            <textarea rows={2} value={words} onChange={(e) => (setWords(e.target.value), setPreview(null))} placeholder={'e.g. "sell anything that\'s down 20% from what I paid"'} aria-label="The rule in your own words" />
          </label>
          <div className="card-actions">
            <button className="btn btn-primary" disabled={busy || words.trim().length < 4} onClick={() => void ask({ text: words.trim() })}>
              {busy ? "Asking Chief…" : "Read it"}
            </button>
          </div>
        </div>
      )}

      {preview && !preview.ok && (
        <div className="notsent dz-refused" role="alert">
          <p className="notsent-h">Chief can't take that rule</p>
          <p className="notsent-why">{preview.why}</p>
        </div>
      )}
      {preview?.ok && (
        <div className="dz-preview" aria-label="Chief's reading">
          <p className="section-h">Chief reads it as</p>
          <blockquote className="dz-understood">{preview.understood}</blockquote>
          <p className="section-h">The exact rule</p>
          <ExactRule rule={preview.rule} />
          {!confirming ? (
            <div className="card-actions">
              <button className="btn btn-primary" onClick={() => setConfirming(true)}>
                Turn this rule on
              </button>
              <button className="btn btn-ghost" onClick={() => setPreview(null)}>
                Change it
              </button>
            </div>
          ) : (
            <AreYouSure label="Turn this rule on" yes="Yes, turn it on" busy={busy} onYes={() => void save()} onBack={() => setConfirming(false)}>
              <p className="confirm-sum">
                From now on Chief carries this out automatically from the account, without asking you each time, within your limits. It can sell Breakout's copies too. You can pause or delete it
                at any time.
              </p>
            </AreYouSure>
          )}
        </div>
      )}
      {error && <p className="err">{error}</p>}
    </div>
  );
}

function RuleRow({ rule, actions, canResume, onChanged }: { rule: FollowRule; actions: FollowActions; canResume: boolean; onChanged: () => void }) {
  const now = useNow(60_000);
  const [asking, setAsking] = useState<"pause" | "resume" | "delete" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  async function run() {
    if (!asking) return;
    setBusy(true);
    setError(null);
    try {
      await actions.ruleAction(rule.id, asking);
      setAsking(null);
      onChanged();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const TEXT = {
    pause: { yes: "Yes, pause it", body: "The rule stops firing until you resume it. Nothing already done is undone." },
    resume: { yes: "Yes, resume it", body: "Chief carries the rule out again, automatically, from the next check." },
    delete: { yes: "Yes, delete it", body: "The rule is gone for good; its past trades stay in the journal. To have it again you'd add it again." },
  };
  return (
    <li className={`dz-rule ${rule.active ? "" : "dz-rule-off"}`} aria-label={`Rule: ${rule.understood}`}>
      <p className="dz-rule-text">{rule.understood}</p>
      <p className="dz-rule-meta">
        <span className={`pill ${rule.active ? "dz-pill-landed" : "dz-pill-claimed"}`}>{rule.active ? "active" : "paused"}</span> <span className="pill">{rule.once ? "once" : "repeats"}</span>{" "}
        {rule.firedCount > 0 && rule.lastFiredAt ? `Fired ${rule.firedCount} time${rule.firedCount === 1 ? "" : "s"}, last ${ago(rule.lastFiredAt, now)}` : "Hasn't fired yet"}
        {" · "}
        <button className="btn-link linklike" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? "Hide the exact rule" : "The exact rule"}
        </button>
      </p>
      {open && (
        <>
          <ExactRule rule={rule} />
          {rule.text && rule.text !== rule.understood && <p className="dz-small muted">You said: "{rule.text}"</p>}
        </>
      )}
      {!asking && (
        <div className="dz-buttons">
          {rule.active ? (
            <button className="btn btn-small" onClick={() => setAsking("pause")}>
              Pause
            </button>
          ) : (
            <button className="btn btn-small" disabled={!canResume} title={canResume ? undefined : "Accept the warning above to resume a rule"} onClick={() => setAsking("resume")}>
              Resume
            </button>
          )}
          <button className="btn btn-small dz-btn-danger" onClick={() => setAsking("delete")}>
            Delete
          </button>
        </div>
      )}
      {asking && (
        <AreYouSure label={`${asking} this rule`} yes={TEXT[asking].yes} busy={busy} onYes={() => void run()} onBack={() => setAsking(null)}>
          <p className="confirm-sum">{TEXT[asking].body}</p>
        </AreYouSure>
      )}
      {error && <p className="err">{error}</p>}
    </li>
  );
}

/** The section: the plain line, the list, and adding (only with the current acceptance). */
export function RulesPanel({ state, actions, canAdd, onChanged, demoWords }: { state: FollowState; actions: FollowActions; canAdd: boolean; onChanged: () => void; demoWords?: string }) {
  const [adding, setAdding] = useState(Boolean(demoWords));
  const [added, setAdded] = useState<string | null>(null);
  const rules = state.rules ?? [];
  const full = rules.length >= MAX_RULES;
  return (
    <section className="panel dz-rules" aria-labelledby="dz-rules-h">
      <p className="section-h">Your rules</p>
      <h2 id="dz-rules-h" className="panel-h">
        Your own rules, carried out from this account
      </h2>
      <p className="dz-text dz-rules-line">
        Rules act on everything the account holds, Breakout's copies included: a stop-loss can sell a copy before Breakout's own exit. They trade within the same limits and through the same swap guard,
        and pausing, the stop flag, withdrawing and revoking stop them too.
      </p>
      {rules.length === 0 ? (
        <p className="empty">No rules yet.</p>
      ) : (
        <ul className="dz-rulelist">
          {rules.map((r) => (
            <RuleRow key={r.id} rule={r} actions={actions} canResume={canAdd} onChanged={onChanged} />
          ))}
        </ul>
      )}
      <p className="dz-small muted">
        {rules.length} of {MAX_RULES} rules.
      </p>
      {added && (
        <p className="dz-note" role="status">
          Rule on: {added}
        </p>
      )}
      {!canAdd ? (
        <p className="dz-again">Adding or resuming a rule waits until you accept the warning above. Pausing and deleting don't.</p>
      ) : full ? (
        <p className="dz-again">That's the most rules an account can have. Delete one to add another.</p>
      ) : adding ? (
        <AddRule
          state={state}
          actions={actions}
          demoWords={demoWords}
          onAdded={(r) => {
            setAdded(r.understood);
            setAdding(false);
            onChanged();
          }}
        />
      ) : (
        <div className="card-actions">
          <button className="btn btn-primary" onClick={() => (setAdding(true), setAdded(null))}>
            Add a rule
          </button>
        </div>
      )}
    </section>
  );
}
