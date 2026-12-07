// The follow desk's Durable Object. One instance per allowlisted owner, named `follow-<owner>`, holds that owner's
// desk (src/core/follow/desk.ts) in its own SQLite and runs a pass every minute by alarm while the account exists and
// isn't stopped. One more instance, named `follow-feed`, keeps the signed push's ledger number (the highest accepted)
// so a push can never be replayed, whichever owner it fans out to.
//
// Everything outside goes through `workerIo` below: Solana through Helius, Jupiter's build, CoinGecko (each call
// counted against the daily Budget, and none made once the CoinGecko cap is reached), and Bumpwise's public site.json.
import { DurableObject } from "cloudflare:workers";
import { type Base64EncodedWireTransaction, type Signature } from "@solana/kit";
import { createTimedSolanaRpc } from "../core/follow/timedRpc";
import { CallLog, noCache } from "../core/calls";
import { CoinGecko } from "../core/cg";
import { Jupiter, USDC_MINT } from "../core/jupiter";
import { sendAndWatch } from "../core/solana";
import { chiefSigner, type ChiefSigner } from "../core/follow/chief";
import type { BreakoutBuilder, FollowChain, FollowEvent } from "../core/follow/contract";
import { builderPublic } from "../core/follow/publicRecord";
import { jupiterHints, type DeskStore } from "../core/follow/desk";
import { JUPITER_BUILD_HINTS } from "../core/squads/chain";
import { pickFollowChain } from "../core/follow/pickChain";
import { siteUrlAt } from "../core/follow/feed";
import type { DeskIo, TokenVerdict } from "../core/follow/io";
import { BAD_PUSHES_PER_MIN, pushKeyFrom, PUSH_RATE_PER_MIN, verifyPush } from "../core/follow/push";
import { mintFacts, type MarketFacts } from "../core/follow/rules";
import { RULE_WALLET_CLAUDE_CAP_USD } from "../core/follow/ownerRules";
import Anthropic from "@anthropic-ai/sdk";
import { budgetStub, workersCache } from "./agent";
import type { PriceWatch } from "./priceWatch";
import { feedDesk, followAllowlist } from "./follow";
import { countedJupiterLog, deskRpc } from "./counted";
import { Desk, PLAN_CHECKS_PER_NETWORK_DAY, PLANS_NOT_CONFIGURED, type DeskKind } from "../core/follow/desk";
import { planKeyRing, wrapKeyFrom } from "../core/follow/planKey";
import { claimSeat, liveSeats, planAccountCap, planBuysStopped, planOpenFor, type PlanSeats } from "../core/follow/planOpen";
import { PLAN_ACCOUNT_CAP_DEFAULT, PLAN_SEAT_HOLD_MS } from "../core/follow/contract";
import { heliusRpcUrl, type AppEnv } from "./env";

const toBytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/** The on-chain part for this Worker (see src/core/follow/pickChain.ts). */
export function chainFor(env: AppEnv): FollowChain | null {
  // Every chain RPC request (reads of the account, the permissions, balances; building) is counted in the desks' own
  // Helius allowance (counted.ts).
  return pickFollowChain({ guardProgram: env.FOLLOW_GUARD_PROGRAM, fake: env.FOLLOW_FAKE_CHAIN }, deskRpc(env));
}

/** The desk's outside world in the Worker. */
export function workerIo(env: AppEnv, chief: ChiefSigner, walletClaude?: { spent(): number; add(usd: number): void }, deskName = "desk"): DeskIo {
  // Every RPC request has a time limit and is counted as it is made (counted.ts: sendAndWatch's polls too); the desk's
  // fetches below have their own limits.
  const rpc = deskRpc(env);
  const budget = budgetStub(env);
  const jupiter = new Jupiter(countedJupiterLog(env), env.JUPITER_API_KEY);
  /** A CoinGecko read, only while the day's cap has room; its credits are recorded after. */
  async function cg<T>(fn: (c: CoinGecko, log: CallLog) => Promise<T>): Promise<{ value: T | null; budgetOut: boolean }> {
    const usage = await budget.usage();
    if (usage.coingecko_credits.spent + usage.coingecko_credits.reserved >= usage.coingecko_credits.cap) return { value: null, budgetOut: true };
    const log = new CallLog(3);
    try {
      return { value: await fn(new CoinGecko(env.COINGECKO_API_KEY, log, noCache), log), budgetOut: false };
    } catch {
      return { value: null, budgetOut: false };
    } finally {
      await budget.record("coingecko_credits", log.credits("coingecko")).catch(() => {});
    }
  }
  return {
    now: () => Date.now(),
    async fetchSite() {
      const res = await fetch(siteUrlAt(Date.now()), { headers: { accept: "application/json", "cache-control": "no-cache" }, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`site.json answered ${res.status}`);
      return res.json();
    },
    // Prices come from the one shared watcher (src/worker/priceWatch.ts): one CoinGecko call a minute for every desk.
    async prices(mints) {
      const ns = env.PriceWatch as unknown as DurableObjectNamespace<PriceWatch>;
      return ns.get(ns.idFromName("global")).read(deskName, mints);
    },
    async latestBlockhash() {
      const { value } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
      return { blockhash: value.blockhash as string, lastValidBlockHeight: BigInt(value.lastValidBlockHeight) };
    },
    async planChecks(n, network) {
      // This network's daily share (every wallet on it together), then the global daily cap on plan token checks.
      if (network && !(await budget.takeShare(`plan_checks:${network}`, n, PLAN_CHECKS_PER_NETWORK_DAY))) return "network";
      const r = await budget.reserve("plan_checks", n);
      if (!r.ok) return "all";
      await budget.settle(r.ticket, n);
      return true;
    },
    // A plan token check, kept for everyone (a token's verdict depends on the token alone): a pass to the end of the UTC
    // day, a refusal for minutes (the desk decides, and keeps nothing made from an incomplete read).
    async checkedToday(mint) {
      const hit = await workersCache(env).get(`plan-check:${new Date().toISOString().slice(0, 10)}:${mint}`);
      return (hit?.value as TokenVerdict | undefined) ?? null;
    },
    async rememberCheck(mint, verdict, keep) {
      const now = Date.now();
      const endOfDay = Math.ceil((Math.floor(now / 86_400_000) + 1) * 86_400 - now / 1000);
      const ttl = keep === "day" ? endOfDay : Math.min(keep, endOfDay);
      await workersCache(env).put(`plan-check:${new Date(now).toISOString().slice(0, 10)}:${mint}`, verdict, Math.max(1, ttl));
    },
    async heliusRoom() {
      // The desks' own Solana allowance (budget.ts): when used up, no new buys and no scheduled reads; sales never ask.
      const u = await budget.usage();
      return u.helius_desk_credits.spent < u.helius_desk_credits.cap;
    },
    async setupDeposit(signature, vault) {
      try {
        type Bal = { owner?: string; mint?: string; uiTokenAmount?: { amount?: string } };
        const tx = (await rpc.getTransaction(signature as Signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }).send()) as unknown as { meta?: { err: unknown; preTokenBalances?: Bal[]; postTokenBalances?: Bal[] } } | null;
        if (!tx?.meta || tx.meta.err) return null;
        const of = (list: Bal[] | undefined) => BigInt((list ?? []).find((b) => b.owner === vault && b.mint === USDC_MINT)?.uiTokenAmount?.amount ?? "0");
        const put = of(tx.meta.postTokenBalances) - of(tx.meta.preTokenBalances);
        return put > 0n ? put : null;
      } catch {
        return null;
      }
    },
    async solBalance(address) {
      try {
        const { value } = await rpc.getBalance(address as never, { commitment: "confirmed" }).send();
        return BigInt(value);
      } catch {
        return null;
      }
    },
    async marketFacts(mint) {
      const r = await cg(async (c, log) => {
        // The cached token info is counted too (same log): a cache hit costs nothing, a miss its credits.
        const shared = new CoinGecko(env.COINGECKO_API_KEY, log, workersCache(env));
        const [markets, info] = await Promise.all([c.tokensMulti([mint], 1), shared.tokenInfo(mint).catch(() => null)]);
        const m = markets.tokens.find((t) => t.mint === mint) ?? null;
        const pools = m?.topPool ? await c.poolsMulti([m.topPool]).catch(() => null) : null;
        return { m, info: info?.info ?? null, pool: pools?.pools[0] ?? null };
      });
      if (!r.value || !r.value.m) return { facts: null, priceUsd: null, symbol: null, budgetOut: r.budgetOut };
      const { m, info, pool } = r.value;
      const facts: MarketFacts | null = info ? { liquidityUsd: m.reserveUsd, poolCreatedAt: pool?.createdAt ?? null, holders: info.holderCount, top10Pct: info.top10Pct, categories: info.categories ?? [] } : null;
      return { facts, priceUsd: m.priceUsd, symbol: m.symbol || null, name: m.name || null, budgetOut: false };
    },
    async mintAccount(mint) {
      const { value } = await rpc.getAccountInfo(mint as never, { encoding: "base64", commitment: "confirmed" }).send();
      if (!value) return null;
      const data = value.data as unknown as [string, string];
      return mintFacts(String(value.owner), toBytes(data[0]));
    },
    async jupiter(p) {
      // Whatever the caller asked, every desk route is the shared-accounts kind, at most 14 accounts unless the desk
      // asked for fewer, and never through Manifest (src/core/squads/chain.ts JUPITER_BUILD_HINTS).
      return (await jupiter.build({ ...p, ...jupiterHints(Math.min(p.maxAccounts ?? JUPITER_BUILD_HINTS.maxAccounts, JUPITER_BUILD_HINTS.maxAccounts), p.excludeDexes ?? []) })).build;
    },
    async simulate(wire) {
      const { value } = await rpc.simulateTransaction(wire as Base64EncodedWireTransaction, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }).send();
      const logs = (value.logs ?? []).filter((l) => /error|failed|insufficient|exceeds|slippage/i.test(l)).slice(-2).join(" / ").slice(0, 200);
      return { ok: value.err === null, unitsConsumed: value.unitsConsumed == null ? null : Number(value.unitsConsumed), why: value.err === null ? null : logs || JSON.stringify(value.err).slice(0, 120) };
    },
    async send(wire, signature) {
      return sendAndWatch(rpc, wire as Base64EncodedWireTransaction, signature);
    },
    async status(signature) {
      const { value } = await rpc.getSignatureStatuses([signature as Signature], { searchTransactionHistory: true }).send({ abortSignal: AbortSignal.timeout(5_000) });
      const s = value[0];
      if (!s || (s.confirmationStatus !== "confirmed" && s.confirmationStatus !== "finalized")) return { found: false };
      return { found: true, ok: !s.err };
    },
    async blockhashValid(blockhash) {
      try {
        const { value } = await rpc.isBlockhashValid(blockhash as never, { commitment: "confirmed" }).send({ abortSignal: AbortSignal.timeout(5_000) });
        return value;
      } catch {
        return null;
      }
    },
    // Reading a rule written in words: Claude (Haiku), within this wallet's daily Claude cap and the global Budget.
    ruleReader: walletClaude
      ? {
          anthropic: new Anthropic({ apiKey: env.ANTHROPIC_API_KEY }),
          budget: {
            async reserve(usd: number) {
              if (walletClaude.spent() + usd > RULE_WALLET_CLAUDE_CAP_USD) return null;
              const r = await budget.reserve("claude_usd", usd);
              return r.ok ? r.ticket : null;
            },
            async settle(ticket: unknown, usd: number) {
              await budget.settle(ticket as string, usd);
              walletClaude.add(usd);
            },
          },
        }
      : undefined,
    chiefKey: chief.address,
    sign: (wire) => chief.sign(wire),
  };
}

/** The one object that keeps the plan account cap's seats. */
export function planSeats(env: AppEnv) {
  const ns = env.FollowDesk as unknown as DurableObjectNamespace<FollowDesk>;
  return ns.get(ns.idFromName("plan-seats"));
}

/** The DO's own SQLite as the desk's key-value store (JSON text, so tests can read and patch it). */
function sqlStore(sql: SqlStorage): DeskStore {
  sql.exec("CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
  return {
    get: (k) => {
      const rows = sql.exec<{ v: string }>("SELECT v FROM kv WHERE k = ?", k).toArray();
      return rows.length ? rows[0].v : null;
    },
    put: (k, v) => void sql.exec("INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)", k, v),
  };
}

export class FollowDesk extends DurableObject<AppEnv> {
  private readonly store: DeskStore;
  private desk: Desk | null = null;
  private pushQueue: Promise<unknown> = Promise.resolve();
  private pushTimes: number[] = [];
  private badPushTimes: number[] = [];

  constructor(ctx: DurableObjectState, env: AppEnv) {
    super(ctx, env);
    this.store = sqlStore(ctx.storage.sql);
  }

  /**
   * The owner's desk. The first call names the owner and the feature (a `follow-<owner>` instance is a Breakout desk, a
   * `plan-<owner>` one a plan desk); a later call for another owner or the other feature is refused.
   */
  private async deskFor(owner: string, kind: DeskKind = "breakout"): Promise<Desk> {
    const known = this.store.get("owner");
    if (known && known !== owner) throw new Error("this desk belongs to another wallet");
    if (!known) this.store.put("owner", owner);
    const knownKind = this.store.get("kind") as DeskKind | null;
    if (knownKind && knownKind !== kind) throw new Error("this desk is for another feature");
    if (!knownKind) this.store.put("kind", kind);
    if (this.desk) return this.desk;
    const day = () => new Date().toISOString().slice(0, 10);
    const walletClaude = { spent: () => Number(this.store.get(`claude:${day()}`) ?? "0"), add: (usd: number) => this.store.put(`claude:${day()}`, String(Number(this.store.get(`claude:${day()}`) ?? "0") + usd)) };
    if (kind === "plan") {
      // A plan trades with its own key, never Chief's: the io's own signer is never used.
      const none = { address: "", sign: async () => Promise.reject(new Error("a plan signs only with its own trading key")) };
      const seats = planSeats(this.env);
      const planSeat = {
        room: async () => !(await seats.seatsFull(owner, this.cap())),
        claim: () => seats.claimSeat(owner, this.cap()),
        confirm: () => seats.confirmSeat(owner),
        release: () => seats.releaseSeat(owner),
      };
      this.desk = new Desk(this.store, workerIo(this.env, none, walletClaude, `plan-${owner}`), chainFor(this.env), owner, { kind: "plan", keys: planKeyRing(this.store, this.env.PLAN_KEY_WRAP, owner), planOpen: () => planOpenFor(this.env.PLAN_OPEN, owner), buysStopped: () => planBuysStopped(this.env.PLAN_BUYS_STOPPED), planSeat });
      return this.desk;
    }
    const chief = await chiefSigner(this.env.FOLLOW_CHIEF_KEY);
    if (!chief) throw new Error("the Chief key is not set up");
    this.desk = new Desk(this.store, workerIo(this.env, chief, undefined, `follow-${owner}`), chainFor(this.env), owner, { kind: "breakout", following: () => followAllowlist(this.env).has(owner) });
    return this.desk;
  }

  private async wake(desk: Desk, inMs: number) {
    if (!desk.wantsPasses()) return;
    const at = await this.ctx.storage.getAlarm();
    const want = Date.now() + inMs;
    if (!at || at > want) await this.ctx.storage.setAlarm(want);
  }

  /** Whether this desk is `owner`'s Breakout desk and has an account (read only: makes nothing for anyone else). */
  async hasAccount(owner: string): Promise<boolean> {
    if (this.store.get("owner") !== owner || (this.store.get("kind") ?? "breakout") !== "breakout") return false;
    const raw = this.store.get("desk");
    return !!raw && !!(JSON.parse(raw) as { account?: unknown }).account;
  }
  async state(owner: string) {
    return (await this.deskFor(owner)).state();
  }
  /** The builder's account for the public Breakout view (BUILDER_FOLLOW_OWNER): read only, and only its public fields.
   * Null when this desk isn't `owner`'s Breakout desk with an account (nothing is made for anyone). */
  async publicBuilder(owner: string): Promise<BreakoutBuilder | null> {
    if (!(await this.hasAccount(owner))) return null;
    return builderPublic((await this.deskFor(owner)).state(), Date.now());
  }
  /** The plan page's state; `open`, `full` and the problem come from the Worker's own settings. */
  async planState(owner: string) {
    const desk = await this.deskFor(owner, "plan");
    const configured = (await wrapKeyFrom(this.env.PLAN_KEY_WRAP)) !== null;
    const open = configured && planOpenFor(this.env.PLAN_OPEN, owner);
    // Full only matters to a wallet with no plan and no setup under way; it never touches an existing plan.
    const s = desk.state();
    const mine = !!s.account || (s.setup?.done.length ?? 0) > 0;
    const full = open && !mine ? await planSeats(this.env).seatsFull(owner, this.cap()).catch(() => false) : false;
    return desk.planState(open, configured ? null : PLANS_NOT_CONFIGURED, full);
  }
  private cap() {
    return planAccountCap(this.env.PLAN_ACCOUNT_CAP, PLAN_ACCOUNT_CAP_DEFAULT);
  }

  // ---------------------------------------------------------------------------------------------- the plan seats
  // On the `plan-seats` instance only: who holds a seat under the plan account cap. One object, so two setups can never
  // both take the last seat.
  private seats(): PlanSeats {
    return JSON.parse(this.store.get("seats") ?? "{}") as PlanSeats;
  }
  async claimSeat(owner: string, cap: number): Promise<boolean> {
    const r = claimSeat(this.seats(), owner, cap, Date.now(), PLAN_SEAT_HOLD_MS);
    this.store.put("seats", JSON.stringify(r.seats));
    return r.ok;
  }
  /** The plan account exists: its seat is kept for good (taken even past the cap: the account is already there). */
  async confirmSeat(owner: string): Promise<void> {
    this.store.put("seats", JSON.stringify({ ...this.seats(), [owner]: { at: Date.now(), confirmed: true } }));
  }
  /** A setup refused before anything was built gives its seat back (never a confirmed one). */
  async releaseSeat(owner: string): Promise<void> {
    const seats = this.seats();
    if (seats[owner] && !seats[owner].confirmed) {
      delete seats[owner];
      this.store.put("seats", JSON.stringify(seats));
    }
  }
  async seatsFull(owner: string, cap: number): Promise<boolean> {
    const live = liveSeats(this.seats(), Date.now(), PLAN_SEAT_HOLD_MS);
    return !live[owner] && Object.keys(live).length >= cap;
  }
  /** How many seats are held now (for tests and operator checks). */
  async seatCount(): Promise<{ held: number; confirmed: number }> {
    const live = Object.values(liveSeats(this.seats(), Date.now(), PLAN_SEAT_HOLD_MS));
    return { held: live.length, confirmed: live.filter((s) => s.confirmed).length };
  }
  async accept(owner: string, version: unknown, typed: unknown, kind: DeskKind = "breakout") {
    return (await this.deskFor(owner, kind)).accept(version, typed);
  }
  async settings(owner: string, settings: unknown, kind: DeskKind = "breakout") {
    return (await this.deskFor(owner, kind)).setSettings(settings);
  }
  async startSetup(owner: string, body: { depositUsd?: unknown; usdcDailyCapUsd?: unknown; perSwapMaxUsd?: unknown; buyMints?: unknown; network?: string }, kind: DeskKind = "breakout") {
    const desk = await this.deskFor(owner, kind);
    if (kind === "plan") {
      // The plan's key is made here, before its first step is built, and only when plans are configured and open.
      const configured = (await wrapKeyFrom(this.env.PLAN_KEY_WRAP)) !== null;
      if (!configured) return { status: 503, body: { error: PLANS_NOT_CONFIGURED } };
    }
    return desk.startSetup(body);
  }
  async submitSetupStep(owner: string, setupId: unknown, index: unknown, signed: unknown, kind: DeskKind = "breakout") {
    const desk = await this.deskFor(owner, kind);
    const r = await desk.submitSetupStep(setupId, index, signed);
    await this.wake(desk, 1_000);
    return r;
  }
  // Rules live on plan desks only.
  async previewRule(owner: string, body: { text?: unknown; rule?: unknown }) {
    return (await this.deskFor(owner, "plan")).previewRule(body);
  }
  async saveRule(owner: string, previewId: unknown) {
    const desk = await this.deskFor(owner, "plan");
    const r = await desk.saveRule(previewId);
    await this.wake(desk, 1_000);
    return r;
  }
  async changeRule(owner: string, id: unknown, change: "pause" | "resume" | "delete") {
    const desk = await this.deskFor(owner, "plan");
    const r = await desk.changeRule(id, change);
    await this.wake(desk, 1_000);
    return r;
  }
  async previewTokens(owner: string, mints: unknown, network?: string) {
    return (await this.deskFor(owner, "plan")).previewTokens(mints, network);
  }
  async prepareOwnerAction(owner: string, body: { kind: unknown; mint?: unknown; amountRaw?: unknown; buyMints?: unknown; usdcDailyCapUsd?: unknown; perSwapMaxUsd?: unknown; network?: string }, kind: DeskKind = "breakout") {
    return (await this.deskFor(owner, kind)).prepareOwnerAction(body);
  }
  async submitOwnerAction(owner: string, actionId: unknown, signed: unknown, kind: DeskKind = "breakout") {
    const desk = await this.deskFor(owner, kind);
    const r = await desk.submitOwnerAction(actionId, signed);
    await this.wake(desk, 1_000);
    return r;
  }
  /** Events from a verified push: the desk takes them on its next pass, which comes at once. */
  async onEvents(owner: string, events: FollowEvent[]) {
    const desk = await this.deskFor(owner);
    const r = await desk.onEvents(events);
    await this.wake(desk, 500);
    return r;
  }
  /** One pass now (what the alarm runs). */
  async tick() {
    const owner = this.store.get("owner");
    if (!owner) return { next: null };
    const kind = (this.store.get("kind") as DeskKind | null) ?? "breakout";
    const desk = await this.deskFor(owner, kind);
    const r = await desk.tick();
    // A Breakout desk with an account is on the push list for good (so a removed owner still gets exits for what it holds).
    if (kind === "breakout" && !this.store.get("registered") && desk.state().account) {
      await feedDesk(this.env).registerOwner(owner);
      this.store.put("registered", "1");
    }
    // A plan account holds a seat under the cap for good (plans set up before the cap existed are counted here).
    if (kind === "plan" && !this.store.get("seat") && desk.state().account) {
      await planSeats(this.env).confirmSeat(owner);
      this.store.put("seat", "1");
    }
    if (r.next !== null) await this.ctx.storage.setAlarm(r.next);
    return r;
  }

  async alarm() {
    try {
      await this.tick();
    } catch (e) {
      console.error("follow desk pass failed", (e as Error).message);
      // A failed pass never ends the desk: the next one comes in a minute.
      await this.ctx.storage.setAlarm(Date.now() + 60_000);
    }
  }

  // ---------------------------------------------------------------------------------------------- the push ledger

  /** On the `follow-feed` instance: the Breakout owners with an account, for pushes (follow.ts). */
  async registerOwner(owner: string) {
    const owners = new Set(JSON.parse(this.store.get("owners") ?? "[]") as string[]);
    owners.add(owner);
    this.store.put("owners", JSON.stringify([...owners].slice(-5000)));
  }
  async owners(): Promise<string[]> {
    return JSON.parse(this.store.get("owners") ?? "[]") as string[];
  }

  /**
   * On the `follow-feed` instance only: checks a signed push and, when it is good, raises the ledger number. One push
   * at a time, so two can never both pass with the same numbers. A refused push changes nothing stored.
   */
  acceptPush(raw: ArrayBuffer, signature: string | null): Promise<{ ok: true; events: FollowEvent[] } | { ok: false; status: number; why: string }> {
    // The signature and shape are checked first, outside the queue: a forged push never waits in line ahead of a real
    // one, and never counts toward the push rate. Refused ones have their own limit (answered 429 past it).
    const key = pushKeyFrom(this.env.FOLLOW_PUSH_KEY_ID, this.env.FOLLOW_PUSH_PUBKEY);
    const pre = verifyPush(new Uint8Array(raw), signature, key, 0, Date.now()).then((v) => {
      if (v.ok) return null;
      const now = Date.now();
      this.badPushTimes = this.badPushTimes.filter((t) => now - t < 60_000);
      this.badPushTimes.push(now);
      return this.badPushTimes.length > BAD_PUSHES_PER_MIN ? { ok: false as const, status: 429, why: "too many refused pushes this minute" } : v;
    });
    // Only a push verified just now joins the queue (behind the verified ones already in it).
    return pre.then((refused) => {
      if (refused) return refused;
      const run = this.pushQueue.then(() => this.ledgerPush(raw, signature));
      this.pushQueue = run.catch(() => {});
      return run;
    });
  }

  /** A push already verified once: in the queue, checked again against the ledger and recorded. */
  private async ledgerPush(raw: ArrayBuffer, signature: string | null): Promise<{ ok: true; events: FollowEvent[] } | { ok: false; status: number; why: string }> {
    {
      const now = Date.now();
      const last = Number(this.store.get("lastLedgerSeq") ?? "0");
      const v = await verifyPush(new Uint8Array(raw), signature, pushKeyFrom(this.env.FOLLOW_PUSH_KEY_ID, this.env.FOLLOW_PUSH_PUBKEY), last, now);
      if (!v.ok) return v;
      // Only verified pushes count toward the push rate.
      this.pushTimes = this.pushTimes.filter((t) => now - t < 60_000);
      if (this.pushTimes.length >= PUSH_RATE_PER_MIN) return { ok: false as const, status: 429, why: "too many pushes this minute" };
      this.pushTimes.push(now);
      // Read again with no await between the read and the write: the queue already keeps pushes apart.
      if (Number(this.store.get("lastLedgerSeq") ?? "0") !== last) return { ok: false as const, status: 409, why: "another push was accepted meanwhile" };
      this.store.put("lastLedgerSeq", String(v.lastLedgerSeq));
      return { ok: true as const, events: v.push.events };
    }
  }
}
