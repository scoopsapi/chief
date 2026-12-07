// "Your rules" on a plan ("Set your plan"): the owner's own rules, carried out automatically from the plan's own account
// (never the Breakout one). Added from a form or in the owner's own words; either way the server reads it into one fixed
// shape, Chief
// restates it, the page shows the exact rule field by field, and only after "Are you sure?" is it saved (from the stored
// preview, never from the page). Pausing and deleting only stop things, so they never wait for the warning.
import { useEffect, useRef, useState } from "react";
import { MAX_RULES, type FollowRule, type PlanState, type RuleScope } from "../../../core/follow/contract";
import { USDC_MINT } from "../../../core/jupiter";
import type { RuleActions, RuleDraft, RulePreview } from "../../live/types";

/** What the rules section reads from the plan. */
type RulesState = Pick<PlanState, "rules" | "vaultBalances" | "settings" | "account" | "buyTokens">;
import { errorText } from "../../wallet";
import { ago, shortAddr } from "../format";
import { useNow } from "../shared";
import { AreYouSure } from "./parts";
import { describeRule, WEEKDAYS } from "./ruleText";
import { tokenNames } from "./tokenNames";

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

const ANY = "__any__";
const num = (s: string) => (/^\d*\.?\d+$/.test(s.trim()) ? Number(s.trim()) : NaN);

/** The form's blanks, turned into one rule shape (the server checks it again, whatever is sent). */
function draftOf(f: Form, tokens: { mint: string; symbol: string | null }[]): { draft: RuleDraft | null; problem: string | null } {
  const k = KINDS.find((x) => x.id === f.kind)!;
  let scope: RuleScope;
  if (f.token === ANY) {
    if (k.oneToken) return { draft: null, problem: "Pick one token for this kind of rule." };
    scope = { kind: "any_token" };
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

type Form = { kind: Kind; token: string; pct: string; share: string; price: string; trimTo: string; date: string; weekday: string; hour: string; usd: string; once: boolean };
const EMPTY: Form = { kind: "stop_loss", token: ANY, pct: "", share: "100", price: "", trimTo: "", date: "", weekday: "1", hour: "14", usd: "", once: false };

/** What the market panel needs from the form: the one token (null for "every token") and the trigger price, if any. */
export type RulePick = { mint: string | null; symbol: string | null; triggerUsd: number | null; side: "buy" | "sell"; kind: string };

/** The market panel's pick for a rule Chief read from words: its one token, its price trigger if any, buy or sell. */
export function pickOf(rule: Pick<FollowRule, "scope" | "trigger" | "action">): RulePick {
  const t = rule.trigger;
  return {
    mint: rule.scope.kind === "token" ? rule.scope.mint : null,
    symbol: rule.scope.kind === "token" ? (rule.scope.symbol ?? null) : null,
    triggerUsd: t.kind === "price_below" || t.kind === "price_above" ? t.usd : null,
    side: rule.action.kind === "buy" ? "buy" : "sell",
    kind: t.kind,
  };
}

function RuleForm({ state, busy, onPreview, onPick }: { state: RulesState; busy: boolean; onPreview: (d: RuleDraft) => void; onPick?: (p: RulePick) => void }) {
  const [f, setF] = useState<Form>(EMPTY);
  const [shown, setShown] = useState<string | null>(null);
  const k = KINDS.find((x) => x.id === f.kind)!;
  // Sells watch what the plan holds; buys only the tokens listed for the plan (its buy permission allows nothing else).
  const held = (state.vaultBalances ?? []).filter((b) => b.mint !== USDC_MINT && b.amountRaw !== "0");
  const names = tokenNames(state);
  const listed = (state.account?.buyMints ?? []).map((m) => ({ mint: m, symbol: names(m)?.symbol ?? null }));
  const tokensFor = (buy: boolean | undefined) => (buy ? listed : held);
  const tokens = tokensFor(k.buy);
  const set = (p: Partial<Form>) => (setF((x) => ({ ...x, ...p })), setShown(null));
  const pick = (kind: Kind) => {
    const next = KINDS.find((x) => x.id === kind)!;
    const list = tokensFor(next.buy);
    setF((x) => ({ ...x, kind, token: list.some((t) => t.mint === x.token) ? x.token : next.oneToken ? (list[0]?.mint ?? "") : ANY }));
    setShown(null);
  };
  const { draft, problem } = draftOf(f, tokens);
  const pickedMint = f.token !== ANY && f.token ? f.token : null;
  const triggerUsd = f.kind === "price_below" || f.kind === "price_above" || f.kind === "dip_buy" ? num(f.price) : NaN;
  const pickedSym = tokens.find((t) => t.mint === pickedMint)?.symbol ?? null;
  useEffect(() => {
    onPick?.({ mint: pickedMint, symbol: pickedSym, triggerUsd: Number.isFinite(triggerUsd) && triggerUsd > 0 ? triggerUsd : null, side: k.buy ? "buy" : "sell", kind: k.label });
  }, [pickedMint, pickedSym, triggerUsd, k.buy, k.label]); // eslint-disable-line react-hooks/exhaustive-deps
  // A sell's share in dollars, for one held token at today's value.
  const heldUsd = pickedMint ? (state.vaultBalances.find((b) => b.mint === pickedMint)?.usd ?? null) : null;
  const shareUsd = heldUsd !== null && Number.isFinite(num(f.share)) ? (heldUsd * Math.min(100, num(f.share))) / 100 : null;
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
            {!k.oneToken && <option value={ANY}>Every token the plan holds</option>}
            {tokens.map((t) => (
              <option key={t.mint} value={t.mint}>
                {t.symbol ?? names(t.mint)?.symbol ?? shortAddr(t.mint)}
              </option>
            ))}
          </select>
          {k.buy && <small>Only the tokens listed for this plan: its buy permission allows nothing else on chain.</small>}
        </label>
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
        {k.buy ? field("Buy ($ of USDC)", f.usd, "usd", `Within your $${state.settings.perTradeUsd} per trade`) : f.kind !== "trim" && field("Sell (% of the holding)", f.share, "share", shareUsd !== null ? `100 sells all of it · about $${shareUsd.toFixed(2)} today` : "100 sells all of it")}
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

export function AddRule({ state, actions, onAdded, demoWords, onPick }: { state: RulesState; actions: RuleActions; onAdded: (r: FollowRule) => void; demoWords?: string; onPick?: (p: RulePick | null) => void }) {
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
      const p = await actions.previewRule(input);
      setPreview(p);
      // In your own words: once Chief has read which one token the rule is about, its market panel shows, as in the form.
      if ("text" in input && p.ok && p.rule.scope.kind === "token") onPick?.(pickOf(p.rule));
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
    <div className="dz-addrule" aria-label="Add a rule">
      <div className="chips" role="tablist" aria-label="How to add it">
        <button role="tab" aria-selected={how === "form"} className={`chip ${how === "form" ? "chip-on" : ""}`} onClick={() => (setHow("form"), setPreview(null))}>
          Fill in a form
        </button>
        <button role="tab" aria-selected={how === "words"} className={`chip ${how === "words" ? "chip-on" : ""}`} onClick={() => (setHow("words"), setPreview(null), onPick?.(null))}>
          In your own words
        </button>
      </div>
      {how === "form" ? (
        <RuleForm state={state} busy={busy} onPreview={(d) => void ask({ rule: d })} onPick={onPick} />
      ) : (
        <div className="dz-words">
          <label className="dz-field">
            <span>Say the rule the way you'd tell a person</span>
            <textarea rows={2} value={words} onChange={(e) => (setWords(e.target.value), setPreview(null), onPick?.(null))} placeholder={'e.g. "sell anything that\'s down 20% from what I paid"'} aria-label="The rule in your own words" />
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
              <button className="btn btn-ghost" onClick={() => (setPreview(null), how === "words" && onPick?.(null))}>
                Change it
              </button>
            </div>
          ) : (
            <AreYouSure label="Turn this rule on" yes="Yes, turn it on" busy={busy} onYes={() => void save()} onBack={() => setConfirming(false)}>
              <p className="confirm-sum">
                From now on Chief carries this out automatically from the account, without asking you each time, within the plan's limits. You can pause or delete it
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

/** How near a rule is to firing, from what the plan holds today (prices and costs), in a few words; null when unknown. */
export function nearTrigger(rule: FollowRule, state: RulesState & { positions?: PlanState["positions"] }): { text: string; pct: number | null } | null {
  if (!rule.active) return null;
  const t = rule.trigger;
  const mint = rule.scope.kind === "token" ? rule.scope.mint : null;
  const bal = mint ? state.vaultBalances.find((b) => b.mint === mint) : null;
  const amount = bal ? Number(bal.amountRaw) / 10 ** bal.decimals : 0;
  const price = bal && bal.usd !== null && amount > 0 ? bal.usd / amount : null;
  const fmt = (n: number) => (n >= 1 ? n.toFixed(2) : n.toPrecision(3));
  if ((t.kind === "price_below" || t.kind === "price_above") && price !== null) {
    const away = t.kind === "price_below" ? ((price - t.usd) / price) * 100 : ((t.usd - price) / price) * 100;
    return away <= 0 ? { text: `Today $${fmt(price)} · at the trigger`, pct: 100 } : { text: `Today $${fmt(price)} · ${away.toFixed(0)}% from the trigger`, pct: Math.max(0, 100 - away) };
  }
  if ((t.kind === "drawdown_from_cost" || t.kind === "gain_from_cost") && bal && mint) {
    const pos = (state.positions ?? []).find((p) => p.mint === mint && p.status !== "closed");
    if (!pos || !(pos.costUsd > 0) || bal.usd === null) return null;
    const change = ((bal.usd - pos.costUsd) / pos.costUsd) * 100;
    const want = t.kind === "drawdown_from_cost" ? -t.pct : t.pct;
    const away = Math.abs(want - change);
    return { text: `${change >= 0 ? "Up" : "Down"} ${Math.abs(change).toFixed(0)}% from cost · ${away.toFixed(0)}% from the trigger`, pct: Math.max(0, 100 - (away / Math.max(1, Math.abs(want))) * 100) };
  }
  if (t.kind === "weekly") return { text: `Every ${WEEKDAYS[t.weekday]} at ${t.hourUtc}:00 UTC`, pct: null };
  if (t.kind === "at_time") return { text: `On ${new Date(t.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`, pct: null };
  return null;
}

function RuleRow({ rule, actions, canResume, onChanged, near }: { rule: FollowRule; actions: RuleActions; canResume: boolean; onChanged: () => void; near?: { text: string; pct: number | null } | null }) {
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
      {near && (
        <p className="dz-rule-near">
          <span>{near.text}</span>
          {near.pct !== null && (
            <span className="dz-near" aria-hidden="true">
              <i style={{ width: `${Math.min(100, near.pct)}%` }} />
            </span>
          )}
        </p>
      )}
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

/** The section: one line, the rules as sentences with their state, and "Add a rule" (it opens the rule sheet). */
export function RulesPanel({ state, actions, canAdd, onChanged, onAdd, added }: { state: RulesState & { positions?: PlanState["positions"] }; actions: RuleActions; canAdd: boolean; onChanged: () => void; onAdd?: () => void; added?: string | null }) {
  const rules = state.rules ?? [];
  const full = rules.length >= MAX_RULES;
  const on = rules.filter((r) => r.active).length;
  return (
    <section className="dz-rules" aria-labelledby="dz-rules-h">
      <div className="sec-h">
        <h3 id="dz-rules-h">Your rules</h3>
        <span className="sec-aside">
          {on} on · {rules.length} of {MAX_RULES}
        </span>
      </div>
      <p className="dz-small muted dz-rules-line">
        Rules act only on what this plan's account holds, inside the limits its contract enforces on chain: the daily cap, the most per swap, and the tokens it may buy. Pausing the plan, stopping all
        trading, withdrawing and removing the key stop them too.
      </p>
      {!canAdd ? (
        <p className="dz-again">Adding or resuming a rule waits until you accept the warning. Pausing and deleting don't.</p>
      ) : full ? (
        <p className="dz-again">That's the most rules an account can have. Delete one to add another.</p>
      ) : (
        onAdd && (
          <div className="card-actions">
            <button className="btn btn-primary" onClick={onAdd}>
              Add a rule
            </button>
          </div>
        )
      )}
      {rules.length === 0 ? (
        <p className="empty-block dz-empty">No rules yet. Add one: a stop-loss, a take-profit, a dip buy or a weekly buy.</p>
      ) : (
        <ul className="c-card flush dz-rulelist">
          {rules.map((r) => (
            <RuleRow key={r.id} rule={r} actions={actions} canResume={canAdd} onChanged={onChanged} near={nearTrigger(r, state)} />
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
    </section>
  );
}
