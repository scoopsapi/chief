import { getAgentByName, routeAgentRequest } from "agents";
import { budgetStub, watcherStub, workersCache, type ChiefAgent as ChiefAgentClass } from "./agent";
import { CallLog } from "../core/calls";
import { budgetRefusal, budgetView, dataBudgetRefusal, limitRefusal, lookOthersRefusal, networkKeys, networkOf, personFor, recordLookOthers, statusFor, take, takeLook, takeNewAgent, takeNewWallet, takeSignIn, takeTradePrice, TX_BUILD_RPC_CREDITS, windowOf, type Person, type Taken } from "./limits";
import { buildCard, submitCard } from "./cards";
import { quoteTrade, submitTrade } from "./trades";
import { tradePriceAnswer } from "./tradePrice";
import { CoinGecko } from "../core/cg";
import { DEMO_WALLET, SAMPLE_WALLETS } from "../web/config";
import { headlineOf } from "../web/findings";
import type { ChiefState, HoldingRow, Portfolio } from "../core/types";
import { heliusRpcUrl, noDataKeys, type AppEnv } from "./env";
import { createSolanaRpc, getBase58Encoder, type Signature } from "@solana/kit";
import { MEMO_PROGRAM } from "../core/solana";
import { clearSessionCookie, issueNonce, sessionCookie, verifySignIn, type ClaimNonce } from "./session";
import { endSessions, signedInAs } from "./signedIn";
import type { SharedCache } from "./sharedCache";
import { handleFollow } from "./follow";
import { handlePlan } from "./plan";
import { publicBreakout } from "./publicBreakout";
import { publicPlans } from "./publicPlans";
import { withHsts } from "./hsts";

export { ChiefAgent } from "./agent";
export { Budget } from "./budget";
export { Watcher } from "./watcher";
export { SharedCache } from "./sharedCache";
export { FollowDesk } from "./followDesk";
export { PriceWatch } from "./priceWatch";

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v)), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });

async function readJson<T>(request: Request): Promise<T | null> {
  try {
    return (await request.json()) as T;
  } catch {
    return null;
  }
}

export default {
  async fetch(request: Request, env: AppEnv): Promise<Response> {
    try {
      return withHsts(await handle(request, env));
    } catch (e) {
      // Outside services (Solana RPC, CoinGecko, Claude) fail sometimes; answer with a clean error, never a stack trace.
      console.error("request failed", (e as Error).message);
      return withHsts(json({ error: "an outside service did not answer; try again shortly" }, 502));
    }
  },
} satisfies ExportedHandler<AppEnv>;

const isAddress = (s: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
const PUBLIC_WALLETS = new Set([DEMO_WALLET, ...SAMPLE_WALLETS.map((w) => w.address)]);

/** An example wallet (the demo or a sample) that isn't the signed-in owner's own: free to open (exampleLook). */
const isExample = (wallet: string, owner: string | null) => PUBLIC_WALLETS.has(wallet) && wallet !== owner;

/** The owner's own wallet and the public demo and sample wallets have their own agent; anything else is a peek. */
function agentNameFor(wallet: string, owner: string | null): string {
  return wallet === owner || PUBLIC_WALLETS.has(wallet) ? wallet : `peek-${wallet}`;
}

/**
 * Who may read an agent. A wallet's own agent (named by its address) holds what its owner told it and what it wrote for
 * them: memory, standing orders, the brief, cards and check-ins. Only that wallet's signed-in owner may read it. Read-only
 * looks ("peek-<address>", made from public chain data by anyone who pastes the address) and the public demo and sample
 * wallets stay open to everyone.
 */
async function canRead(env: AppEnv, request: Request, name: string): Promise<boolean> {
  if (name.startsWith("peek-") || PUBLIC_WALLETS.has(name)) return true;
  const owner = await signedInAs(env, request);
  return owner !== null && owner === name;
}

function agentFor(env: AppEnv, name: string) {
  return getAgentByName(env.ChiefAgent as unknown as DurableObjectNamespace<ChiefAgentClass>, name);
}

/** The only agent names the live route serves: a wallet's own agent ("<address>") or a read-only look ("peek-<address>"). */
const AGENT_NAME = /^(peek-)?[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * The path's pieces exactly as the Agents SDK router reads them: split on "/", empty pieces dropped. So
 * "/agents//chief-agent/X", "/agents/chief-agent//X" and "//agents/chief-agent/X" all name agent X, here as there.
 */
const routerPieces = (path: string) => path.split("/").filter(Boolean);

/**
 * Refuses a request to an agent unless it names an agent the caller may read: 404 for anything but exactly
 * "agents/chief-agent/<address>" or "agents/chief-agent/peek-<address>" as written (never decoded, so no
 * percent-encoding can name a different object than the one checked; nothing after the name, so the agents library's
 * "/sub/<class>/<name>" child routing is never reached from outside), 403 for a wallet's own agent without that wallet's
 * session. Null lets it on.
 */
async function agentRouteRefusal(env: AppEnv, request: Request, path: string): Promise<Response | null> {
  const pieces = routerPieces(path);
  const [first, namespace, name = ""] = pieces;
  if (first !== "agents") return null;
  if (pieces.length !== 3 || namespace !== "chief-agent" || !AGENT_NAME.test(name)) return new Response("Not found", { status: 404 });
  if (await canRead(env, request, name)) return null;
  return new Response("This wallet's agent is private: sign in as this wallet to see it.", { status: 403 });
}

/**
 * A browser page on another site trying to act here. The session cookie is SameSite=Strict already; this is a second
 * lock on every POST under /api/ and everything under /agents/ (the WebSocket too). Browsers say where a request comes
 * from: Origin must be this site, and Sec-Fetch-Site must be same-origin (or none, typed by the person). A request with
 * neither header is not from a web page and cannot carry a visitor's cookie (scripts, tests), so it is let through.
 */
function isCrossSite(request: Request, url: URL): boolean {
  const guarded = (request.method === "POST" && url.pathname.startsWith("/api/")) || routerPieces(url.pathname)[0] === "agents";
  if (!guarded) return false;
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== url.origin) return true;
  const site = request.headers.get("sec-fetch-site");
  return site !== null && site !== "same-origin" && site !== "none";
}

/** Marks a sign-in nonce used until its token expires; false when it was used already. */
function claimNonce(env: AppEnv): ClaimNonce {
  const ns = env.SharedCache as unknown as DurableObjectNamespace<SharedCache>;
  const cache = ns.get(ns.idFromName("global"));
  return (nonce, expiresAtMs) => cache.claimOnce(`signin-nonce:${nonce}`, Math.ceil((expiresAtMs - Date.now()) / 1000));
}

async function handle(request: Request, env: AppEnv): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (isCrossSite(request, url)) {
      return json({ error: "this request came from another site and was refused" }, 403);
    }

    if (path === "/api/public/breakout" && request.method === "GET") {
      // Breakout's published record for anyone (publicBreakout.ts): public data only, cached.
      return publicBreakout(env, null, networkOf(request.headers.get("cf-connecting-ip")));
    }

    if (path === "/api/public/plans" && request.method === "GET") {
      // Whether new plans are open, the cap and the seats held, for anyone (publicPlans.ts): settings only, cached.
      return publicPlans(env, networkOf(request.headers.get("cf-connecting-ip")));
    }

    if (path === "/api/public/example-finding" && request.method === "GET") {
      // The home page's real finding: read from the example agents' saved state only (exampleFinding), cached.
      return exampleFinding(env);
    }

    if (path === "/api/health") {
      return json({ ok: true, service: "chief", time: new Date().toISOString() });
    }

    if (path === "/api/auth/nonce" && request.method === "POST") {
      const n = await issueNonce(env.SESSION_SECRET);
      return json({ domain: url.host, uri: url.origin, nonce: n.nonce, nonceToken: n.token, issuedAt: n.issuedAt, expirationTime: n.expirationTime });
    }

    if (path === "/api/auth/verify" && request.method === "POST") {
      const body = await readJson<{ address: string; signedMessage: string; signature: string; nonceToken: string }>(request);
      if (!body) return json({ error: "bad request" }, 400);
      const result = await verifySignIn(env.SESSION_SECRET, url.host, body, claimNonce(env));
      if (!result.ok) return json({ error: result.reason }, 401);
      const agent = await agentFor(env, result.address);
      // A wallet signing in for the first time starts a new agent: a set number a day per network (above it, refused).
      // Past the day's new agents for everyone it still signs in, but its hourly runs start only at the next 00:00 UTC.
      // Sign-ins are counted too (per network an hour, per wallet a day), so signing in over and over can't be scripted.
      // Counted by the creation key (an IPv6 /48, limits.ts networkKeys): sign-ins and new wallets are what bulk sign-up
      // scripts make.
      const network = networkKeys(request.headers.get("cf-connecting-ip")).creation;
      const signIn = await takeSignIn(env, network, `w:${result.address}`);
      if (!signIn.ok) return limitRefusal(signIn.status);
      let deferHourlyUntil: number | undefined;
      if (!(await agent.enrolled())) {
        const mine = await takeNewWallet(env, network);
        if (!mine.ok) {
          await signIn.giveBack();
          return limitRefusal(mine.status);
        }
        if (!(await takeNewAgent(env)).ok) deferHourlyUntil = windowOf("day").end;
      }
      const cookie = await sessionCookie(env.SESSION_SECRET, result.address, url.protocol === "https:");
      const enrolled = await agent.enroll(result.address, deferHourlyUntil);
      return json({ address: result.address, nextRunAt: enrolled.nextRunAt, hourlyFrom: enrolled.hourlyFrom }, 200, { "set-cookie": cookie });
    }

    // Sign out, two kinds. By default only this browser: its cookie is cleared, as the page does by itself when the
    // wallet switches to another account or goes away (so a laptop wallet locking never signs the phone out, and never
    // spends one of the wallet's sign-ins a day). With { everywhere: true } (the person pressing Sign out): every
    // session of the wallet ends on every device, a copied cookie too, and the sockets open to its own agent close.
    if (path === "/api/auth/logout" && request.method === "POST") {
      const body = await readJson<{ everywhere?: unknown }>(request);
      const who = body?.everywhere === true ? await signedInAs(env, request) : null;
      if (who) {
        await endSessions(env, who);
        await (await agentFor(env, who)).closeConnections("signed out").catch(() => {});
      }
      return json({ ok: true, everywhere: who !== null }, 200, { "set-cookie": clearSessionCookie(url.protocol === "https:") });
    }

    // What this person may still use, and the shared budget's state (the page shows both). noDataKeys: this server has
    // neither a CoinGecko nor a Helius key set (a fresh local copy), so the page can say why no real wallet loads. Only
    // whether they are set, never anything about them; a key that is set but refused or over budget reads false.
    if (path === "/api/limits" && request.method === "GET") {
      const person = await personFor(env, request);
      const [limits, budget] = await Promise.all([statusFor(env, person), budgetView(env)]);
      return json({ who: person.who, limits, budget, noDataKeys: noDataKeys(env) });
    }

    // The receipt page reads a signed card's memo through our connection (Solana's public endpoint refuses browsers).
    // Counted per person, and against the day's Helius budget (one getTransaction); never against looks at others, so a
    // shared receipt link keeps working when those are used up.
    const memoMatch = path.match(/^\/api\/tx\/([1-9A-HJ-NP-Za-km-z]{64,90})\/memo$/);
    if (memoMatch && request.method === "GET") {
      const person = await personFor(env, request);
      const t = await startLimited(env, person, "receipt");
      if (t instanceof Response) return t;
      const reserved = await budgetStub(env).reserve("helius_credits", 1);
      if (!reserved.ok) {
        await t?.giveBack();
        return budgetRefusal("Helius");
      }
      let read: Awaited<ReturnType<typeof readMemo>>;
      try {
        read = await readMemo(env, memoMatch[1]);
      } finally {
        await budgetStub(env).settle(reserved.ticket, 1);
      }
      // failed: the transaction landed but failed (its meta.err), with the program of the failing instruction.
      return read === undefined ? json({ error: "transaction not found" }, 404) : json({ memo: read.memo, failed: read.failed });
    }

    // What the watcher is doing for a wallet (counts only; no token list).
    if (path === "/api/watch/status" && request.method === "GET") {
      const wallet = url.searchParams.get("wallet") ?? "";
      if (!isAddress(wallet)) return json({ error: "that is not a Solana wallet address" }, 400);
      if (!(await canRead(env, request, wallet))) return json({ error: "sign in as this wallet to see what is being watched" }, 403);
      return json(await watcherStub(env).status(wallet));
    }

    // Local development only (DEV_TOOLS=1 in .dev.vars, never set on Cloudflare): drive the watcher by hand.
    if (path === "/api/dev/watch" && request.method === "POST" && (env as unknown as { DEV_TOOLS?: string }).DEV_TOOLS === "1") {
      const body = await readJson<{ wallet: string; tokens?: { mint: string; symbol?: string }[]; view?: boolean; move?: { mint: string; pct: number } }>(request);
      if (!body?.wallet) return json({ error: "bad request" }, 400);
      const w = watcherStub(env);
      if (body.tokens) await w.track(body.wallet, body.tokens);
      if (body.view) await w.viewing(body.wallet);
      if (body.move) return json(await w.simulateMove(body.move.mint, body.move.pct));
      return json({ ...(await w.status(body.wallet)), debug: await w.debug() });
    }

    if (path === "/api/me") {
      return json({ address: await signedInAs(env, request) });
    }

    // The signed-in wallet's own agent: enroll starts the hourly loop (sign-in does it too).
    if (path === "/api/agent/enroll" && request.method === "POST") {
      const owner = await signedInAs(env, request);
      if (!owner) return json({ error: "sign in first" }, 401);
      return json(await (await agentFor(env, owner)).enroll(owner));
    }

    // The signed-in owner opened their page: "since you last looked" is measured from their own visits only.
    if (path === "/api/agent/seen" && request.method === "POST") {
      const owner = await signedInAs(env, request);
      if (!owner) return json({ error: "sign in first" }, 401);
      return json(await (await agentFor(env, agentNameFor(owner, owner))).markSeen());
    }

    // "Why?" on one holding: the owner's agent, or the read-only look's agent for any other wallet.
    if (path === "/api/why" && request.method === "POST") {
      const body = await readJson<{ wallet?: string; mint?: string }>(request);
      const owner = await signedInAs(env, request);
      const wallet = (body?.wallet ?? "").trim();
      const mint = (body?.mint ?? "").trim();
      if (!isAddress(wallet) || !isAddress(mint)) return json({ error: "a wallet and a token address are needed" }, 400);
      const whyAgent = await agentFor(env, agentNameFor(wallet, owner));
      // Today's answer for this holding (anyone's ask, or a run's own look) is shown again: free and uncounted.
      const saved = await whyAgent.whySaved(mint);
      if (saved) return json({ ok: true, why: saved, fresh: false, saved: true });
      const person = await personFor(env, request);
      const t = await startLimited(env, person, "why");
      if (t instanceof Response) return t;
      // Why? on a wallet that isn't yours spends from the looks-at-others share.
      const other = wallet !== owner;
      if (other) {
        const full = await lookOthersRefusal(env);
        if (full) {
          await t?.giveBack();
          return full;
        }
      }
      const r = await whyAgent.explainNow(mint);
      // A refusal, or an answer still fresh from before, spent nothing: the use is given back.
      if (!r.ok || !r.fresh) await t?.giveBack();
      else if (other) await recordLookOthers(env, { coingecko_credits: r.credits });
      return json(r);
    }

    // Run now: the owner's own agent, a public demo or sample wallet's agent, or a read-only peek of any wallet.
    if (path === "/api/agent/run-now" && request.method === "POST") {
      const body = await readJson<{ wallet?: string }>(request);
      const owner = await signedInAs(env, request);
      const wallet = (body?.wallet ?? owner ?? "").trim();
      if (!isAddress(wallet)) return json({ error: "that is not a Solana wallet address" }, 400);
      const name = agentNameFor(wallet, owner);
      const agent = await agentFor(env, name);
      // An example wallet (not your own): free, and no faster than its half-hour gap (exampleLook).
      const r = isExample(wallet, owner)
        ? await exampleLook(env, agent, wallet)
        : await countedLook(env, request, agent, wallet === owner, wallet, () => agent.runNow(wallet, name.startsWith("peek-") ? "peek" : "run_now", wallet === owner));
      return r instanceof Response ? r : json({ ...r, agentName: name });
    }

    if (path === "/api/peek" && request.method === "POST") {
      const body = await readJson<{ wallet?: string; address?: string }>(request);
      const owner = await signedInAs(env, request);
      const wallet = (body?.address ?? body?.wallet ?? "").trim();
      if (!isAddress(wallet)) return json({ error: "that is not a Solana wallet address" }, 400);
      const name = agentNameFor(wallet, owner);
      const agent = await agentFor(env, name);
      // The demo and sample wallets are free to open (exampleLook); any other wallet is a counted look.
      const r = isExample(wallet, owner)
        ? await exampleLook(env, agent, wallet)
        : await countedLook(env, request, agent, wallet === owner, wallet, () => agent.runNow(wallet, name.startsWith("peek-") ? "peek" : "run_now", wallet === owner));
      return r instanceof Response ? r : json({ ...r, agentName: name });
    }

    const runMatch = path.match(/^\/api\/runs\/([A-Za-z0-9-]+)\/([A-Za-z0-9-]+)$/);
    if (runMatch && request.method === "GET") {
      if (!(await canRead(env, request, runMatch[1]))) return json({ error: "this run belongs to a private wallet: sign in as that wallet to see it" }, 403);
      const agent = await agentFor(env, runMatch[1]);
      const run = await agent.getRun(runMatch[2]);
      if (!run) return json({ error: "not found" }, 404);
      // With ?tx=<signature>: what the card signed with it did, for the receipt's headline (display only).
      const tx = url.searchParams.get("tx");
      const receipt = tx && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(tx) ? await agent.receiptCard(tx) : null;
      return json(receipt ? { ...run, receipt } : run);
    }

    // Cards: only the wallet's signed-in owner may build, submit or reject them.
    const cardMatch = path.match(/^\/api\/cards\/([^/]+)\/(build|submit|reject|dismiss)$/);
    if (cardMatch && request.method === "POST") {
      const owner = await signedInAs(env, request);
      if (!owner) return json({ error: "sign in with this wallet first" }, 401);
      let cardId: string;
      try {
        cardId = decodeURIComponent(cardMatch[1]);
      } catch {
        return json({ error: "that is not a card id" }, 400); // a malformed %: the caller's mistake, not an outside service's
      }
      const agent = await agentFor(env, owner);
      if (cardMatch[2] === "build") {
        // A cleanup card may come with the accounts the person picked (a subset of the card's own).
        const body = await readJson<{ accounts?: unknown }>(request).catch(() => null);
        const picked = Array.isArray(body?.accounts) ? body!.accounts.filter((a): a is string => typeof a === "string" && isAddress(a)).slice(0, 64) : undefined;
        const r = await countedBuild(env, request, "card_build", (log) => buildCard(env, agent, owner, cardId, picked, log));
        return r instanceof Response ? r : json(r.body, r.status);
      }
      if (cardMatch[2] === "submit") {
        const body = await readJson<{ signedTransaction?: string }>(request);
        if (!body?.signedTransaction) return json({ error: "bad request" }, 400);
        const r = await submitCard(env, agent, owner, cardId, body.signedTransaction);
        return json(r.body, r.status);
      }
      if (cardMatch[2] === "dismiss") return json(await agent.dismissCard(cardId));
      const body = await readJson<{ reason?: string }>(request);
      const reason = body?.reason;
      if (reason !== "not_now" && reason !== "too_small" && reason !== "holding" && reason !== "wrong") return json({ error: "unknown reason" }, 400);
      return json(await agent.rejectCard(cardId, reason));
    }

    // The Trade tab's fresh price for one of your own tokens: the watcher's, else CoinGecko's (cached 60 s). Read only,
    // display only, owner only (src/worker/tradePrice.ts).
    if (path === "/api/trade/price" && request.method === "GET") {
      const owner = await signedInAs(env, request);
      const log = new CallLog(1);
      const r = await tradePriceAnswer(owner, url.searchParams.get("mint"), {
        take: async () => {
          const t = await takeTradePrice(env, `w:${owner}`);
          return t.ok ? null : limitRefusal(t.status);
        },
        held: async (mint) => (await agentFor(env, owner!)).heldInLastLook(mint),
        watched: (mint, maxAgeMs) => watcherStub(env).priceFor(owner!, mint, maxAgeMs),
        budgetFull: async () => (await dataBudgetRefusal(env)) !== null,
        cg: new CoinGecko(env.COINGECKO_API_KEY, log, workersCache(env)),
        log,
        record: async (credits) => {
          if (credits > 0) await budgetStub(env).record("coingecko_credits", credits);
        },
      });
      return "refused" in r ? r.refused : json(r.body, r.status, { "cache-control": "no-store" });
    }

    // The Trade tab: quote (build and check, keep it server-side) and submit (check the signed bytes, send). Owner only.
    if ((path === "/api/trade/quote" || path === "/api/trade/submit") && request.method === "POST") {
      const owner = await signedInAs(env, request);
      if (!owner) return json({ error: "sign in first" }, 401);
      const body = (await readJson<Record<string, unknown>>(request)) ?? {};
      const agent = await agentFor(env, owner);
      if (path.endsWith("/quote")) {
        const q = await countedBuild(env, request, "trade_quote", (log) => quoteTrade(env, agent, owner, body, log));
        return q instanceof Response ? q : json(q.body, q.status);
      }
      const r = await submitTrade(env, agent, owner, body);
      return json(r.body, r.status);
    }

    // The Danger Zone: owner only and allowlisted, except the signed push (src/worker/follow.ts).
    const follow = await handleFollow(request, env, url, json);
    if (follow) return follow;
    // "Set your plan": any signed-in wallet, owner only (src/worker/plan.ts).
    const plan = await handlePlan(request, env, url, json);
    if (plan) return plan;

    // Standing orders: preview (understand the words, save nothing), save, delete. Owner only.
    if (path === "/api/orders/preview" && request.method === "POST") {
      const owner = await signedInAs(env, request);
      if (!owner) return json({ error: "sign in first" }, 401);
      const body = await readJson<{ text?: string }>(request);
      const text = (body?.text ?? "").trim();
      if (!text) return json({ ok: false, why: "Write what you want your chief to watch for." }, 400);
      const words = text.slice(0, 300);
      const agent = await agentFor(env, owner);
      // The same words read today: that reading again, free and uncounted.
      const saved = await agent.savedPreview(words);
      if (saved) return json(saved.ok ? { ok: true, understood: saved.understood, rule: saved.rule, previewId: saved.previewId, at: saved.at, saved: true } : { ok: false, why: saved.reason, at: saved.at, saved: true });
      const t = await startLimited(env, await personFor(env, request), "order_preview");
      if (t instanceof Response) return t;
      const r = await agent.previewOrder(words);
      // Claude wasn't asked or charged nothing (our own rules refused first, its budget is used up, it didn't answer).
      if (!r.ok && !(r.costUsd > 0)) await t?.giveBack();
      return json(r.ok ? { ok: true, understood: r.understood, rule: r.rule, previewId: r.previewId, at: r.at } : { ok: false, why: r.reason });
    }
    if (path === "/api/orders" && request.method === "POST") {
      const owner = await signedInAs(env, request);
      if (!owner) return json({ error: "sign in first" }, 401);
      const body = await readJson<{ text?: string; previewId?: string }>(request);
      const text = (body?.text ?? "").trim();
      if (!text) return json({ error: "bad request" }, 400);
      const agent = await agentFor(env, owner);
      // Saving reads the words again (Claude) unless a fresh preview of these exact words is stored: that counts as one.
      if (!(await agent.previewValid(text.slice(0, 300), body?.previewId))) {
        const t = await startLimited(env, await personFor(env, request), "order_preview");
        if (t instanceof Response) return t;
      }
      const r = await agent.addOrder(text.slice(0, 300), body?.previewId);
      return r.ok ? json({ order: r.order }) : json({ error: r.reason }, 422);
    }
    const orderDel = path.match(/^\/api\/orders\/([A-Za-z0-9-]{1,40})\/delete$/);
    if (orderDel && request.method === "POST") {
      const owner = await signedInAs(env, request);
      if (!owner) return json({ error: "sign in first" }, 401);
      return json(await (await agentFor(env, owner)).deleteOrder(orderDel[1]));
    }

    // "Your trading": turn on a suggested standing order. Owner only. The page sends only the suggestion's id; the rule is
    // the one the owner's agent stored with its suggestion, and anything else in the request is ignored.
    const suggestion = path.match(/^\/api\/trading\/suggestions\/([A-Za-z0-9._-]{1,80})\/on$/);
    if (suggestion && request.method === "POST") {
      const owner = await signedInAs(env, request);
      if (!owner) return json({ error: "sign in first" }, 401);
      const r = await (await agentFor(env, agentNameFor(owner, owner))).turnOnSuggestion(suggestion[1]);
      return r.ok ? json({ order: r.order }) : json({ error: r.reason }, 422);
    }

    if (path === "/api/memory/forget" && request.method === "POST") {
      const owner = await signedInAs(env, request);
      if (!owner) return json({ error: "sign in first" }, 401);
      const body = await readJson<{ key?: string }>(request);
      if (!body?.key) return json({ error: "bad request" }, 400);
      return json(await (await agentFor(env, owner)).forget(body.key));
    }

    // The live connection to an agent (WebSocket and HTTP alike): a wallet's own agent only for its signed-in owner.
    const refused = await agentRouteRefusal(env, request, path);
    if (refused) return refused;
    const agentResponse = await routeAgentRequest(request, env);
    if (agentResponse) return agentResponse;

    if (path.startsWith("/api/")) return json({ error: "not found" }, 404);
    return new Response("Not found", { status: 404 });
}

/** The home page's real finding: which example it is from, its line, and when the agent made it, with that wallet's
 * saved portfolio (its total, today's change and its holdings, hidden ones apart) for the phone picture around it. */
export type ExampleFinding = { wallet: string; line: string; at: string | null; portfolio: ExamplePortfolio | null };
export type ExamplePortfolio = Pick<Portfolio, "asOf" | "valueUsd" | "change24hPct" | "change24hUsd" | "noChange24h"> & { holdings: HoldingRow[]; hidden?: HoldingRow[] };

/** The fields the home page's picture uses (and the spam split needs): never the trade-only ones or the call ids.
 * Hidden rows are never sent: when the agent already split them off (Portfolio.hidden), an empty list says so, and
 * the total and change it saved already leave them out. */
const slimRow = (h: HoldingRow): HoldingRow => ({
  mint: h.mint,
  symbol: h.symbol,
  name: h.name,
  amount: h.amount,
  priceUsd: h.priceUsd,
  valueUsd: h.valueUsd,
  change24hPct: h.change24hPct,
  avgBuyUsd: null,
  vsBuyPct: null,
  ...(h.native ? { native: true } : {}),
  ...(h.imageUrl ? { imageUrl: h.imageUrl } : {}),
  ...(h.reserveUsd !== undefined ? { reserveUsd: h.reserveUsd } : {}),
  ...(h.coinListed !== undefined ? { coinListed: h.coinListed } : {}),
});
const examplePortfolio = (p: Portfolio | null | undefined): ExamplePortfolio | null =>
  p
    ? {
        asOf: p.asOf,
        valueUsd: p.valueUsd,
        change24hPct: p.change24hPct,
        ...(p.change24hUsd !== undefined ? { change24hUsd: p.change24hUsd } : {}),
        ...(p.noChange24h !== undefined ? { noChange24h: p.noChange24h } : {}),
        holdings: p.holdings.map(slimRow),
        ...(p.hidden ? { hidden: [] } : {}),
      }
    : null;
/** Kept this long per Worker instance (and by browsers and Cloudflare's cache, by the response's own header). */
const EXAMPLE_FINDING_TTL_S = 300;
/** A failed read, or no example with a finding saved yet (a fresh deploy): kept only this long, so the real one shows soon. */
const EXAMPLE_FINDING_SHORT_TTL_S = 60;
let exampleFindingCache: { until: number; ttlS: number; finding: ExampleFinding | null } | null = null;

/**
 * The default example's headline finding (or, when it has none saved, the first sample's that has one), for the home
 * page's hero. Reads each example agent's saved state and nothing else: it never starts a look, records no visit,
 * calls no outside service and spends nothing. Cached for EXAMPLE_FINDING_TTL_S; a read that fails, or finds no
 * example with a finding yet, answers { finding: null } (the page then shows a neutral line) and is cached for a
 * minute. The response's max-age is what is left of this Worker's own cache time, never more.
 */
async function exampleFinding(env: AppEnv): Promise<Response> {
  const now = Date.now();
  if (!exampleFindingCache || exampleFindingCache.until <= now) {
    let finding: ExampleFinding | null = null;
    let failed = false;
    try {
      for (const wallet of [DEMO_WALLET, ...SAMPLE_WALLETS.map((s) => s.address)]) {
        const saved = (await (await agentFor(env, wallet)).state) as ChiefState | undefined;
        if (!saved || saved.wallet !== wallet) continue; // never opened: nothing saved yet
        // A wallet where nothing stands out has no finding to lead with: try the next example.
        const h = headlineOf(saved);
        const top = h && !h.quiet ? h.items[0] : undefined;
        if (top) {
          finding = { wallet, line: top.line, at: top.at ?? h?.at ?? null, portfolio: examplePortfolio(saved.portfolio) };
          break;
        }
      }
    } catch (e) {
      console.error("example finding read failed", (e as Error).message);
      failed = true;
    }
    const ttlS = failed || !finding ? EXAMPLE_FINDING_SHORT_TTL_S : EXAMPLE_FINDING_TTL_S;
    exampleFindingCache = { until: now + ttlS * 1000, ttlS, finding };
  }
  // Browsers and Cloudflare keep it no longer than this Worker does: what is left of its time here.
  const left = Math.max(1, Math.min(exampleFindingCache.ttlS, Math.ceil((exampleFindingCache.until - now) / 1000)));
  return json({ finding: exampleFindingCache.finding }, 200, { "cache-control": `public, max-age=${left}` });
}

/** One use of a limited action, or the 429 to send. Null when no limit applies to this person for this key. */
async function startLimited(env: AppEnv, person: Person, key: Parameters<typeof take>[2]): Promise<Extract<Taken, { ok: true }> | null | Response> {
  const t = await take(env, person, key);
  if (t && !t.ok) return limitRefusal(t.status);
  return t;
}

/**
 * A run on a wallet, counted. Run now on your own wallet takes your Run now for the day. A look at any other wallet (a
 * pasted one; the example wallets go through exampleLook instead) is once a day per wallet: a wallet this person already looked at today
 * shows that saved look, free and uncounted. A new one takes one of the person's different wallets for the day and one
 * of their network's looks, and must fit in the looks-at-others share of the day's budget; what it spent is recorded
 * there. A use is given back when no run started (the agent's own gap, or one already running).
 */
type LookResult = { started: boolean; reason?: string; runId?: string | null; saved?: boolean; savedAt?: string | null };
async function countedLook(env: AppEnv, request: Request, agent: Awaited<ReturnType<typeof agentFor>>, own: boolean, wallet: string, go: () => Promise<unknown>): Promise<LookResult | Response> {
  const person = await personFor(env, request);
  let t: Extract<Taken, { ok: true }> | null;
  if (own) {
    const r = await startLimited(env, person, "run_now");
    if (r instanceof Response) return r;
    t = r;
  } else {
    const l = await takeLook(env, person, wallet);
    if ("saved" in l) {
      const last = await agent.lastLook();
      return { started: false, saved: true, savedAt: last?.at ?? null, runId: last?.runId ?? null, reason: "you looked at this wallet today; this is that look" };
    }
    if (!l.ok) return limitRefusal(l.status);
    t = l;
    const full = await lookOthersRefusal(env);
    if (full) {
      await t.giveBack();
      return full;
    }
  }
  const claudeBefore = own ? 0 : await agent.claudeSpentToday();
  const r = (await go()) as LookResult;
  if (!r.started) {
    await t?.giveBack();
    return r;
  }
  if (!own) await recordLookSpend(env, agent, r, claudeBefore);
  return r;
}

/** What a started look at a wallet that isn't the caller's spent, recorded against the looks-at-others share. */
async function recordLookSpend(env: AppEnv, agent: Awaited<ReturnType<typeof agentFor>>, r: LookResult, claudeBefore: number) {
  const run = r.runId ? await agent.getRun(r.runId) : null;
  const claude = Math.max(0, (await agent.claudeSpentToday()) - claudeBefore);
  await recordLookOthers(env, { coingecko_credits: run?.credits.coingecko ?? 0, helius_credits: run?.credits.helius ?? 0, claude_usd: claude });
}

/**
 * A look at an example wallet (the demo or a sample), by anyone but its owner: free. It takes none of the person's looks
 * and none of their network's, so nobody is refused for being out of them. The example's agent starts a fresh look only
 * when its last one began CHECK_INTERVAL (4 hours) ago or more (publicLookDue in schedule.ts): however many people or
 * scripts open it, visits start at most one look per example per 4 hours; otherwise everyone gets the saved look. What a look spends
 * is recorded against the looks-at-others share of the day's budget, like any look at a wallet that isn't yours, and
 * when that share is used up no new look starts: the saved one is shown.
 */
async function exampleLook(env: AppEnv, agent: Awaited<ReturnType<typeof agentFor>>, wallet: string): Promise<LookResult> {
  const saved = async (reason: string): Promise<LookResult> => {
    const last = await agent.lastLook();
    return { started: false, saved: last !== null, savedAt: last?.at ?? null, runId: last?.runId ?? null, reason };
  };
  if (await lookOthersRefusal(env)) {
    await agent.visitPublicTrading(wallet); // free: it only records that the share is used up
    return saved("looks at other wallets have used today's share of the budget; this is the last look");
  }
  const claudeBefore = await agent.claudeSpentToday();
  const r = (await agent.visitPublic(wallet)) as LookResult;
  if (!r.started) return saved(r.reason ?? "this is the last look");
  await recordLookSpend(env, agent, r, claudeBefore);
  return r;
}

/**
 * A trade quote or a card build, counted per person and against the day's CoinGecko and Helius budget: refused plainly
 * when that is used up, and what it read recorded after (its Solana RPC calls as an estimate). A request that read
 * nothing (refused before any call) gives its use back.
 */
async function countedBuild<R>(env: AppEnv, request: Request, key: "trade_quote" | "card_build", go: (log: CallLog) => Promise<R>): Promise<R | Response> {
  const t = await startLimited(env, await personFor(env, request), key);
  if (t instanceof Response) return t;
  const full = await dataBudgetRefusal(env);
  if (full) {
    await t?.giveBack();
    return full;
  }
  const log = new CallLog(4);
  try {
    return await go(log);
  } finally {
    const spent = log.records.length > 0;
    if (!spent) await t?.giveBack();
    const b = budgetStub(env);
    await Promise.allSettled([b.record("coingecko_credits", log.credits("coingecko")), b.record("helius_credits", log.credits("helius") + (spent ? TX_BUILD_RPC_CREDITS : 0))]);
  }
}

/**
 * Our receipt memo in a transaction (null when it has none), and whether the transaction failed on chain: its error
 * and the program of the failing instruction. Undefined when the transaction is unknown.
 */
async function readMemo(env: AppEnv, signature: string): Promise<{ memo: string | null; failed: { err: unknown; program: string | null } | null } | undefined> {
  const rpc = createSolanaRpc(heliusRpcUrl(env));
  const tx = await rpc.getTransaction(signature as Signature, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" }).send();
  if (!tx) return undefined;
  const keys: readonly string[] = tx.transaction.message.accountKeys;
  let memo: string | null = null;
  for (const ix of tx.transaction.message.instructions) {
    if (keys[ix.programIdIndex] !== MEMO_PROGRAM) continue;
    const text = new TextDecoder().decode(getBase58Encoder().encode(ix.data as string));
    if (text.startsWith("chief:")) {
      memo = text.slice(0, 200);
      break;
    }
  }
  const err = (tx.meta as { err?: unknown } | null)?.err ?? null;
  if (!err) return { memo, failed: null };
  const at = (err as { InstructionError?: [number, unknown] }).InstructionError?.[0];
  const failing = typeof at === "number" ? tx.transaction.message.instructions[at] : undefined;
  // BigInt-safe copy of the error for JSON (Custom codes are small numbers).
  const plain = JSON.parse(JSON.stringify(err, (_k, v) => (typeof v === "bigint" ? Number(v) : v)));
  return { memo, failed: { err: plain, program: failing ? (keys[failing.programIdIndex] ?? null) : null } };
}
