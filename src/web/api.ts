// The page's calls to the Worker. The page calls only these; the mock in mock/store.ts implements the same
// ChiefActions. Routes: /api/cards/:id/{build,submit,reject}, /api/agent/run-now, /api/peek, and the rest below.
// For a card the page sends only its id: the server rebuilds, re-simulates and policy-checks the transaction itself.
import type { ChiefActions, DangerActions, FollowActions, PlanActions, TokenChangeStep, TokenCheck, FollowFail, FollowSent, FollowSetupStepDone, FollowStep, OrderPreview, RuleDraft, RulePreview, RejectReason, RunNowResult, SignResult, SignStep, TradePriceView, TradeQuoteView, TradeRequest } from "./live/types";
import type { BreakoutPublic, FollowRule, FollowSettings, FollowSetupProgress, FollowState, MarketPanel, PlanState, PlansPublic } from "../core/follow/contract";
import type { ReceiptCard, OrderRule, RunSummary, StandingOrder } from "../core/types";
import { post, signatureOf, signTransaction, type Signer } from "./wallet";
import { solscanTx } from "./config";

const card = (id: string, what: string) => `/api/cards/${encodeURIComponent(id)}/${what}`;

type Submitted = { signature: string; solscan?: string; confirmed?: boolean; ok?: boolean; lamports?: number; unknown?: boolean };

/**
 * Hands the signed transaction to our server, which checks it and sends it. Only an answer marked notSent means nothing
 * left the wallet. A lost answer or a server error may come after it was sent, so that is "unknown" (with the
 * transaction's own signature to look up), never an error that invites a second try; any other refusal is marked
 * maybeSent so the page doesn't say nothing left.
 */
async function submitSigned(path: string, body: Record<string, unknown>, signedTransaction: string): Promise<Submitted> {
  try {
    return await post<Submitted>(path, { ...body, signedTransaction });
  } catch (e) {
    const err = e as Error & { status?: number; notSent?: boolean };
    if (err.notSent) throw err;
    if (err.status === undefined || err.status >= 500) return { signature: signatureOf(signedTransaction), confirmed: false, unknown: true };
    throw Object.assign(err, { maybeSent: true });
  }
}

/**
 * Tap to sign: the server builds the card's transaction with a fresh blockhash and simulates it, the wallet signs it,
 * and the server sends it through our connection. The response shapes below are what the page expects.
 */
export async function signCard(cardId: string, signer: Signer, onStep: (s: SignStep) => void, accounts?: string[]): Promise<SignResult> {
  onStep("build");
  const built = await post<{ transaction: string }>(card(cardId, "build"), accounts ? { accounts } : undefined);
  onStep("wallet");
  const signedTransaction = await signTransaction(signer, built.transaction);
  onStep("send");
  // Submit answers once Solana confirms (200, ok true or false) or says it is sent but not confirmed yet (202).
  // The agent then marks the card signed and adds the reclaimed lamports in its state, which the page shows.
  onStep("confirm");
  const sent = await submitSigned(card(cardId, "submit"), {}, signedTransaction);
  return { signature: sent.signature, solscan: sent.solscan ?? solscanTx(sent.signature), confirmed: sent.confirmed, ok: sent.ok, lamports: sent.lamports, unknown: sent.unknown };
}

export async function rejectCard(cardId: string, reason: RejectReason, text?: string): Promise<void> {
  await post(card(cardId, "reject"), { reason, text: text?.trim() || undefined });
}

/**
 * "Got it" on an information-only card (action.type "none"). The route marks the card done without teaching memory
 * anything. Any 2xx answer will do; the new card status arrives with the agent's state.
 */
export async function dismissCard(cardId: string): Promise<void> {
  await post(card(cardId, "dismiss"));
}

/**
 * Standing orders. The routes:
 * - POST /api/orders/preview { text } -> { ok: true, understood, rule } | { ok: false, why }
 * - POST /api/orders { text, rule } -> { order: StandingOrder }
 * - POST /api/orders/:id/delete -> any 2xx
 * The list itself comes with the agent's state (ChiefState.orders).
 */
/**
 * The server's id for each preview, by its words: saving the same words sends it back, so the server uses its stored
 * preview instead of asking Claude again (and the save does not count as a second order read, src/worker/limits.ts).
 */
const previewIds = new Map<string, string>();

export async function previewOrder(text: string): Promise<OrderPreview> {
  // A refusal may come as 200 or as a 4xx with { ok: false, why }: read the body either way so the reason shows.
  const res = await fetch("/api/orders/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
  type Answer = { ok?: boolean; understood?: string; rule?: OrderRule; previewId?: string; at?: string; why?: string; error?: string };
  let r: Answer | null = null;
  try {
    r = (await res.json()) as Answer;
  } catch {
    /* not JSON */
  }
  if (res.ok && r?.ok && r.understood && r.rule) {
    if (r.previewId) previewIds.set(text, r.previewId);
    return { ok: true, understood: r.understood, rule: r.rule, at: r.at };
  }
  if (r?.why) return { ok: false, why: r.why, at: r.at };
  if (!res.ok) throw new Error(r?.error ?? `HTTP ${res.status}`);
  return { ok: false, why: "I could not turn that into an order I know how to watch." };
}

export async function createOrder(text: string, rule: OrderRule): Promise<StandingOrder> {
  const r = await post<{ order: StandingOrder }>("/api/orders", { text, rule, previewId: previewIds.get(text) });
  return r.order;
}

export async function deleteOrder(id: string): Promise<void> {
  await post(`/api/orders/${encodeURIComponent(id)}/delete`);
}

/** "Your trading": turns on one suggested standing order by its id (the rule is the server's own, never sent from here). */
export async function turnOnSuggestion(id: string): Promise<StandingOrder> {
  const r = await post<{ order: StandingOrder }>(`/api/trading/suggestions/${encodeURIComponent(id)}/on`);
  return r.order;
}

/** Forgets one learned rule (owner only). */
export async function forgetRule(key: string): Promise<void> {
  await post("/api/memory/forget", { key });
}

/** Starts a run; the answer comes when it ends (state streams meanwhile), or at once with the reason it did not start. */
export async function runNow(wallet: string): Promise<RunNowResult> {
  const r = await post<{ started?: boolean; reason?: string }>("/api/agent/run-now", { wallet });
  return { started: r.started !== false, reason: r.reason };
}

/** The signed-in owner opened their page: the agent writes "since you last looked" (a reload within 30 min keeps it). */
export async function markSeen(): Promise<void> {
  try {
    await post("/api/agent/seen");
  } catch {
    /* the page still shows the last brief */
  }
}

/** "Why?" on one holding: the agent looks into why it moved (the answer also arrives in the agent's state). */
export async function askWhy(wallet: string, mint: string): Promise<{ ok: boolean; reason?: string }> {
  try {
    return await post<{ ok: boolean; reason?: string }>("/api/why", { wallet, mint });
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
}

/** One run as stored by the agent, for the receipt page. */
/** A run as the agent stored it; with `tx`, also what the card signed with it did (for the receipt's headline). */
export async function fetchRun(agentName: string, runId: string, tx?: string | null): Promise<RunSummary & { receipt?: ReceiptCard }> {
  const q = tx ? `?tx=${encodeURIComponent(tx)}` : "";
  const res = await fetch(`/api/runs/${encodeURIComponent(agentName)}/${encodeURIComponent(runId)}${q}`);
  if (res.status === 404) throw Object.assign(new Error("We can't find that receipt. The link may be cut short, or it's older than 30 days."), { status: 404 });
  if (res.status === 403) throw Object.assign(new Error("This receipt belongs to a private wallet. Sign in as that wallet to see it."), { status: 403 });
  if (!res.ok) throw Object.assign(new Error("The receipt couldn't be loaded right now. Try again in a minute."), { status: res.status });
  return (await res.json()) as RunSummary & { receipt?: ReceiptCard };
}

/**
 * Starts a read-only run for any address (about 25 s) and names the agent to watch: "peek-<address>", or the address
 * itself for the signed-in owner and the public wallets. The answer may come only when the run ends, so the caller
 * should not wait on it before connecting: see peekAgentName.
 */
export async function peekWallet(address: string): Promise<{ agentName: string; started?: boolean; reason?: string }> {
  const r = await post<{ agentName?: string; started?: boolean; reason?: string }>("/api/peek", { address });
  return { agentName: r.agentName ?? peekAgentName(address), started: r.started, reason: r.reason };
}

/** The agent the server uses for a read-only look at a wallet that is not yours (mirrors the Worker's agentNameFor). */
export const peekAgentName = (address: string) => `peek-${address}`;

/**
 * Ends the session. By default only this browser's (the cookie is cleared): what the page does by itself when the
 * wallet switches account or goes away. everywhere: every session of this wallet on every device (Sign out). The page
 * also forgets its signer; a new sign-in needs the owner's tap.
 */
export async function logout(everywhere = false): Promise<void> {
  try {
    await post("/api/auth/logout", everywhere ? { everywhere: true } : undefined);
  } catch {
    /* the page still forgets the session locally; the cookie expires on its own */
  }
}

export async function fetchMe(): Promise<string | null> {
  try {
    const r = await fetch("/api/me");
    if (!r.ok) return null;
    return ((await r.json()) as { address: string | null }).address;
  } catch {
    return null;
  }
}

export async function quoteTrade(t: TradeRequest): Promise<TradeQuoteView> {
  return post<TradeQuoteView>("/api/trade/quote", t);
}

const TRADE_PRICE_TIMEOUT_MS = 8_000;
const priceAsks = new Map<string, { at: number; answer: Promise<TradePriceView | null> }>();
/**
 * The Trade tab's fresh price for one of your own tokens, or null (refused, failed or slow: the tab keeps the last
 * look's price). Asks made within a few seconds of each other for one token (the tab mounting twice) share one request.
 */
export function tradePrice(mint: string): Promise<TradePriceView | null> {
  const asked = priceAsks.get(mint);
  if (asked && Date.now() - asked.at < 5_000) return asked.answer;
  const answer = (async () => {
    try {
      const r = await fetch(`/api/trade/price?mint=${encodeURIComponent(mint)}`, { cache: "no-store", signal: AbortSignal.timeout(TRADE_PRICE_TIMEOUT_MS) });
      if (!r.ok) return null;
      return (await r.json()) as TradePriceView;
    } catch {
      return null;
    }
  })();
  priceAsks.set(mint, { at: Date.now(), answer });
  return answer;
}

export async function signTrade(q: TradeQuoteView, signer: Signer, onStep: (s: SignStep) => void): Promise<SignResult> {
  onStep("wallet");
  const signedTransaction = await signTransaction(signer, q.transaction);
  onStep("confirm");
  const sent = await submitSigned("/api/trade/submit", { tradeId: q.tradeId }, signedTransaction);
  return { signature: sent.signature, solscan: sent.solscan ?? solscanTx(sent.signature), confirmed: sent.confirmed, ok: sent.ok, unknown: sent.unknown };
}

export function liveActions(wallet: string, getSigner: () => Promise<Signer>): ChiefActions {
  return {
    quoteTrade,
    tradePrice,
    async signTrade(q, onStep) {
      onStep("connect");
      const signer = await getSigner();
      return signTrade(q, signer, onStep);
    },
    async signCard(cardId, onStep, accounts) {
      onStep("connect");
      const signer = await getSigner();
      return signCard(cardId, signer, onStep, accounts);
    },
    rejectCard,
    dismissCard,
    forgetRule,
    runNow: () => runNow(wallet),
    previewOrder,
    createOrder,
    deleteOrder,
    turnOnSuggestion,
  };
}

// ---------------------------------------------------------------------------------------------- the Danger Zone
// The follow routes of src/core/follow/contract.ts. Every one is owner only and allowlisted on the server; the page
// adds nothing to that, it only shows what the server answers.

/** The Danger Zone's state, or null when it is not available to this session (signed out, not allowed, no route). */
export async function fetchFollowState(): Promise<FollowState | null> {
  const r = await fetch("/api/follow/state");
  if (r.status === 401 || r.status === 403 || r.status === 404) return null;
  if (!r.ok) throw new Error(`The Danger Zone could not be loaded (HTTP ${r.status}).`);
  let s: FollowState | null = null;
  try {
    s = (await r.json()) as FollowState;
  } catch {
    throw new Error("The Danger Zone's answer could not be read.");
  }
  return s && s.allowed === true ? s : null;
}

const fail = (e: unknown, stage: FollowFail["stage"]): FollowFail => Object.assign(e instanceof Error ? e : new Error(String(e)), { stage });

/** How long setup waits for the server: building a step, and sending one (the send itself waits up to two minutes for
 * Solana). Past these the page stops waiting: a build says nothing was signed; a send counts as possibly sent. */
const SETUP_BUILD_WAIT_MS = 45_000;
const SETUP_SEND_WAIT_MS = 150_000;

/** A POST whose answer body is kept even when it is a refusal (setup's answers carry the step built again). */
async function postKeepingBody<T>(path: string, body: unknown, timeoutMs: number): Promise<{ ok: true; status: number; body: T } | { ok: false; status: number; error: string; raw: unknown }> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    /* not JSON */
  }
  if (res.ok && data) return { ok: true, status: res.status, body: data as T };
  const error = (data as { error?: unknown } | null)?.error;
  return { ok: false, status: res.status, error: typeof error === "string" ? error : `HTTP ${res.status}`, raw: data };
}

/**
 * Hands signed transactions to the server, which checks them against what it built and sends them. Same rule as the
 * cards and trades: only an answer marked notSent means nothing left the wallet; a lost answer or a server error may
 * come after sending, so it is "unknown" with the transactions' own signatures to look up; any other refusal is
 * maybeSent.
 */
async function submitFollow(path: string, body: Record<string, unknown>, signed: string[]): Promise<FollowSent> {
  try {
    const r = await post<{ ok?: boolean; signatures?: string[]; signature?: string; confirmed?: boolean }>(path, body);
    const signatures = r.signatures ?? (r.signature ? [r.signature] : signed.map(signatureOf));
    // 202: sent, not confirmed yet. ok false once confirmed: it landed but failed on chain (nothing changed).
    if (r.confirmed === false) return { signatures, pending: true };
    if (r.ok === false) return { signatures, failed: true };
    return { signatures };
  } catch (e) {
    const err = e as Error & { status?: number; notSent?: boolean };
    if (err.notSent) throw Object.assign(err, { stage: "send" as const });
    if (err.status === undefined || err.status >= 500) return { signatures: signed.map(signatureOf), unknown: true };
    throw Object.assign(err, { stage: "send" as const, maybeSent: true });
  }
}

/** The connected wallet, checked to be the one that owns the follow account (the signed-in owner). */
async function ownerSigner(getSigner: () => Promise<Signer>, owner: string): Promise<Signer> {
  let s: Signer;
  try {
    s = await getSigner();
  } catch (e) {
    throw fail(e, "wallet");
  }
  if (s.account.address !== owner) throw fail(new Error(`Your wallet is on ${s.account.address.slice(0, 4)}…${s.account.address.slice(-4)}, not the wallet that owns this account. Nothing was signed.`), "wallet");
  return s;
}

async function signAll(signer: Signer, transactions: string[], onStep: (s: FollowStep) => void): Promise<string[]> {
  const out: string[] = [];
  for (let i = 0; i < transactions.length; i++) {
    onStep({ kind: "wallet", n: i + 1, of: transactions.length });
    try {
      out.push(await signTransaction(signer, transactions[i]!));
    } catch (e) {
      throw fail(e, "wallet");
    }
  }
  return out;
}

/** The actions both Danger Zone features share, at their own routes (Breakout at /api/follow, a plan at /api/plan). */
function dangerActions<S>(base: "/api/follow" | "/api/plan", state: () => Promise<S | null>, getSigner: () => Promise<Signer>, owner: string): DangerActions<S> {
  return {
    state,
    async accept(version, typed) {
      await post(`${base}/accept`, { version, typed });
    },
    async saveSettings(settings: FollowSettings) {
      const r = await post<{ ok?: boolean; settings?: FollowSettings }>(`${base}/settings`, { settings });
      return r.settings ?? settings;
    },
    async startSetup(o) {
      let r: Awaited<ReturnType<typeof postKeepingBody<FollowSetupProgress>>>;
      try {
        r = await postKeepingBody<FollowSetupProgress>(`${base}/setup`, o ?? {}, SETUP_BUILD_WAIT_MS);
      } catch {
        throw Object.assign(new Error("The server didn't answer in time. Nothing was signed; try again."), { stage: "build" as const });
      }
      if (!r.ok) throw Object.assign(new Error(r.error), { stage: "build" as const, status: r.status });
      return r.body;
    },
    async setupStep(progress, onStep) {
      const next = progress.next;
      if (!next) throw Object.assign(new Error("There is no step waiting to be signed."), { stage: "build" as const });
      const signer = await ownerSigner(getSigner, owner);
      onStep({ kind: "wallet", n: next.index, of: progress.steps });
      let signedTransaction: string;
      try {
        signedTransaction = await signTransaction(signer, next.transaction);
      } catch (e) {
        throw Object.assign(fail(e, "wallet"), { setupStep: next.index });
      }
      onStep({ kind: "send" });
      let r: Awaited<ReturnType<typeof postKeepingBody<FollowSetupStepDone>>>;
      try {
        r = await postKeepingBody<FollowSetupStepDone>(`${base}/setup/step`, { setupId: progress.setupId, index: next.index, signedTransaction }, SETUP_SEND_WAIT_MS);
      } catch {
        // No answer at all: it may have been sent. The next start reads the chain.
        return { ...progress, next: null, signature: signatureOf(signedTransaction), unknown: true };
      }
      if (r.ok && r.status === 202) return { ...r.body, signature: r.body.signature ?? signatureOf(signedTransaction), unknown: true };
      if (r.ok) return r.body;
      if (r.status >= 500) return { ...progress, next: null, signature: signatureOf(signedTransaction), unknown: true };
      const body = r.raw as Partial<FollowSetupProgress> & { failedStep?: number; notSent?: boolean };
      const progressNow = body.setupId ? (body as FollowSetupProgress) : undefined;
      throw Object.assign(new Error(r.error), { stage: "send" as const, setupStep: body.failedStep ?? next.index, notSent: body.notSent === true, maybeSent: body.notSent !== true, progress: progressNow });
    },
    async owner(o, onStep) {
      onStep({ kind: "build" });
      let built: { actionId: string; transaction: string };
      try {
        built = await post<{ actionId: string; transaction: string }>(`${base}/owner`, o);
      } catch (e) {
        throw fail(e, "build");
      }
      const signer = await ownerSigner(getSigner, owner);
      const [signedTransaction] = await signAll(signer, [built.transaction], onStep);
      onStep({ kind: "send" });
      return submitFollow(`${base}/owner/submit`, { actionId: built.actionId, signedTransaction }, [signedTransaction!]);
    },
    changeLimits(limits, onStep) {
      return replaceBuyPermission(base, { kind: "limits", ...limits }, getSigner, owner, onStep);
    },
  };
}

/**
 * A new buy permission (owner action "tokens" or "limits"): built, signed and sent one part at a time. When the server
 * answers `more`, the first part only removes the old permission; it must land before the same request builds the
 * second. Stops after a part that didn't land.
 */
async function replaceBuyPermission(base: "/api/follow" | "/api/plan", body: Record<string, unknown>, getSigner: () => Promise<Signer>, owner: string, onStep: (s: TokenChangeStep) => void): Promise<{ parts: FollowSent[]; of: number }> {
  const parts: FollowSent[] = [];
  let of = 1;
  for (let part = 1; part <= of; part++) {
    onStep({ part, of, step: { kind: "build" } });
    let built: { actionId: string; transaction: string; more?: boolean };
    try {
      built = await post<{ actionId: string; transaction: string; more?: boolean }>(`${base}/owner`, body);
    } catch (e) {
      if (parts.length) return { parts, of }; // the removal landed; the new permission wasn't built (the page says so)
      throw fail(e, "build");
    }
    if (built.more && part === 1) of = 2;
    const signer = await ownerSigner(getSigner, owner);
    const [signedTransaction] = await signAll(signer, [built.transaction], (step) => onStep({ part, of, step }));
    onStep({ part, of, step: { kind: "send" } });
    const sent = await submitFollow(`${base}/owner/submit`, { actionId: built.actionId, signedTransaction }, [signedTransaction!]);
    parts.push(sent);
    if (sent.unknown || sent.pending || sent.failed) break; // the next part waits until this one has landed
  }
  return { parts, of };
}

export const liveFollowActions = (getSigner: () => Promise<Signer>, owner: string): FollowActions => dangerActions("/api/follow", fetchFollowState, getSigner, owner);

/** A plan's actions: the shared ones at /api/plan, its rules, and the check of the tokens it may buy. */
export function livePlanActions(getSigner: () => Promise<Signer>, owner: string): PlanActions {
  return {
    ...dangerActions("/api/plan", fetchPlanState, getSigner, owner),
    previewRule,
    async saveRule(previewId) {
      return (await post<{ rule: FollowRule }>("/api/plan/rules", { previewId })).rule;
    },
    async ruleAction(id, kind) {
      await post(`/api/plan/rules/${encodeURIComponent(id)}/${kind}`);
    },
    checkTokens,
    market: fetchMarketPanel,
    async gasBack() {
      // No wallet signature: the plan desk signs with the plan's trading key, to the owner's wallet only.
      let r: { ok?: boolean; signature?: string; confirmed?: boolean; lamports?: string };
      try {
        r = await post<typeof r>("/api/plan/owner", { kind: "gas_back" });
      } catch (e) {
        const err = e as Error & { status?: number; notSent?: boolean };
        // No answer at all: it may have been sent. A refusal before sending (notSent, any 4xx, or a server error that says
        // it stopped before sending: couldn't sign, couldn't read the balance or a blockhash) changed nothing.
        if (err.status === undefined) return { signatures: [], unknown: true };
        if (err.notSent || err.status < 500 || GAS_BACK_NOT_SENT.test(err.message)) throw Object.assign(err, { stage: "send" as const, notSent: true });
        return { signatures: [], unknown: true };
      }
      const signatures = r.signature ? [r.signature] : [];
      if (r.confirmed === false) return { signatures, pending: true, lamports: r.lamports };
      if (r.ok === false) return { signatures, failed: true, lamports: r.lamports };
      return { signatures, lamports: r.lamports };
    },
    changeTokens(buyMints, onStep) {
      return replaceBuyPermission("/api/plan", { kind: "tokens", buyMints }, getSigner, owner, onStep);
    },
  };
}

/** The rule form's market panel (GET /api/plan/market): the server's plain words when refused. */
async function fetchMarketPanel(mint: string): Promise<MarketPanel> {
  let r: Response;
  try {
    r = await fetch(`/api/plan/market?mint=${encodeURIComponent(mint)}`);
  } catch {
    throw new Error("The market couldn't be reached just now. Try again in a minute.");
  }
  let body: (MarketPanel & { error?: string }) | null = null;
  try {
    body = (await r.json()) as MarketPanel & { error?: string };
  } catch {
    /* not JSON */
  }
  if (r.ok && body && !body.error) return body;
  throw new Error(body?.error ?? "The market couldn't be loaded just now. Try again in a minute.");
}

/** The plans' public facts (anyone; no session): open or not, the cap, the seats held. */
export async function fetchPlansPublic(): Promise<PlansPublic> {
  const r = await fetch("/api/public/plans");
  const body = (await r.json().catch(() => null)) as (PlansPublic & { error?: string }) | null;
  if (r.ok && body && typeof body.open === "boolean" && typeof body.cap === "number") return body;
  throw new Error(body?.error ?? "The plans' facts couldn't be read just now.");
}

/** Breakout's public record (anyone; no session). */
export async function fetchBreakoutPublic(): Promise<BreakoutPublic> {
  let r: Response;
  try {
    r = await fetch("/api/public/breakout");
  } catch {
    throw new Error("Breakout's record couldn't be reached just now. Try again in a minute.");
  }
  const body = (await r.json().catch(() => null)) as (BreakoutPublic & { error?: string }) | null;
  if (r.ok && body && Array.isArray(body.trades)) return body;
  throw new Error(body?.error ?? "Breakout's record couldn't be read just now. Try again in a minute.");
}

/** The plan desk's own words for a gas_back it stopped before sending (src/core/follow/desk.ts gasBack). */
const GAS_BACK_NOT_SENT = /refused to sign|can't be reached|could not be read|blockhash|no SOL to send back|no trading key/i;

/** A plan's state, or null when signed out (401). Any other failure (a Worker without plans answers 404) is an error. */
export async function fetchPlanState(): Promise<PlanState | null> {
  const r = await fetch("/api/plan/state");
  if (r.status === 401) return null;
  if (r.status === 404) throw new Error("plans aren't available here yet");
  if (!r.ok) throw new Error(`Your plan could not be loaded (HTTP ${r.status}).`);
  try {
    return (await r.json()) as PlanState;
  } catch {
    throw new Error("Your plan's answer could not be read.");
  }
}

/**
 * Names the tokens a plan may buy and says whether each passes the token checks. NOT IN THE CONTRACT YET: the page asks
 * POST /api/plan/tokens/preview { mints } -> { tokens: TokenCheck[] }; any other answer means no check is offered, and
 * the page shows the addresses unconfirmed (the setup itself still refuses a token that fails the checks).
 */
async function checkTokens(mints: string[]): Promise<TokenCheck[] | null> {
  try {
    const r = await post<{ tokens?: TokenCheck[] }>("/api/plan/tokens/preview", { mints });
    return Array.isArray(r.tokens) ? r.tokens : null;
  } catch {
    return null;
  }
}

/** Your rules: a refusal may come as 200 or as a 4xx with { ok: false, why }, so the body is read either way. */
async function previewRule(input: { text: string } | { rule: RuleDraft }): Promise<RulePreview> {
  const res = await fetch("/api/plan/rules/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
  type Answer = { ok?: boolean; previewId?: string; rule?: FollowRule; understood?: string; why?: string; error?: string };
  let r: Answer | null = null;
  try {
    r = (await res.json()) as Answer;
  } catch {
    /* not JSON */
  }
  if (res.ok && r?.ok && r.previewId && r.rule) return { ok: true, previewId: r.previewId, rule: r.rule, understood: r.understood ?? r.rule.understood };
  if (r?.ok === false && r.why) return { ok: false, why: r.why };
  throw new Error(r?.error ?? r?.why ?? `HTTP ${res.status}`);
}
