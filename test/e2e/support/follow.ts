// Test support for the follow desk: a throwaway Chief key and push key (made fresh each run, never read from disk), the
// push's signature, Breakout's site.json cards, Jupiter routes for the vault (the recorded route moved onto it), an
// in-memory outside world for the desk's unit tests, and the e2e world's additions (site.json, mint accounts,
// blockhash checks, a failing probe, and fake balances that move when a fake-follow-chain swap is sent).
import { createKeyPairSignerFromBytes, getBase58Decoder, getBase64Decoder, getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { USDC_MINT, parseBuild, type BuildParams, type JupBuild } from "../../../src/core/jupiter";
import { PUSH_DOMAIN, type FollowEvent, type FollowEventKind, type SignedPush } from "../../../src/core/follow/contract";
import { chiefSigner } from "../../../src/core/follow/chief";
import { FAKE_SQUADS_CONFIG_LABEL, fakeAddress, fakeEffect, FakeFollowChain, fakeSimulation } from "../../../src/core/follow/fakeChain";
import type { DeskIo, SigStatus } from "../../../src/core/follow/io";
import { mintFacts, type MarketFacts } from "../../../src/core/follow/rules";
import type { RuleReader } from "../../../src/core/follow/ownerRules";
import type { SendOutcome } from "../../../src/core/solana";
import { addr } from "../../support/wallet";
import { jupiterRoute, type World } from "./world";

// ------------------------------------------------------------------------------------------------ keys

/** An Ed25519 key pair made with WebCrypto, extractable so its 64-byte Solana form can be written as a Worker secret. */
async function ed25519() {
  const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey));
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const seed = pkcs8.slice(pkcs8.length - 32);
  return { kp, pub, seed };
}

/** A throwaway Chief key: its secret in the Worker secret's form (base58, 64 bytes) and its address. */
export async function newChiefKey(): Promise<{ secret: string; address: string }> {
  const { pub, seed } = await ed25519();
  const bytes = new Uint8Array(64);
  bytes.set(seed, 0);
  bytes.set(pub, 32);
  const signer = await createKeyPairSignerFromBytes(bytes);
  return { secret: getBase58Decoder().decode(bytes), address: signer.address };
}

/** A throwaway push key: the public key as the Worker variable holds it (base58), and a signer for push bodies. */
export async function newPushKey(keyId = "bumpwise-test-1") {
  const { kp, pub } = await ed25519();
  return {
    keyId,
    pubkey: getBase58Decoder().decode(pub),
    /** base64 of the Ed25519 signature over PUSH_DOMAIN + body, as the x-chief-signature header carries it. */
    async sign(body: string): Promise<string> {
      const bytes = new TextEncoder().encode(PUSH_DOMAIN + body);
      return getBase64Decoder().decode(new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, kp.privateKey, bytes)));
    },
  };
}
export type PushKey = Awaited<ReturnType<typeof newPushKey>>;

// ------------------------------------------------------------------------------------------------ events and cards

export const BREAKOUT_MINT = addr("mint:BRK");
/** A second token, for plans: one the plan does not list. */
export const OTHER_MINT = addr("mint:OTH");
export const BREAKOUT_PRICE = 0.5; // dollars per whole token; 6 decimals

let nextLedger = 1_000;
/** A pushed event (ledger numbers rise across the whole run). */
export function pushEvent(kind: FollowEventKind, tradeSeq: number, extra: Partial<FollowEvent> = {}): FollowEvent {
  const ledgerSeq = ++nextLedger;
  return {
    v: 1,
    id: `push:${ledgerSeq}`,
    source: "push",
    ledgerSeq,
    trader: "breakout",
    tradeSeq,
    kind,
    at: new Date().toISOString(),
    mint: BREAKOUT_MINT,
    symbol: "BRK",
    priceUsd: kind === "opened" || kind === "entry_added" ? BREAKOUT_PRICE : null,
    traderPaidUsd: kind === "opened" ? 100 : kind === "entry_added" ? 150 : null,
    sharePct: kind === "exit_partial" ? 50 : null,
    plan: { stopUsd: 0.45, targetUsd: 0.6, exitBy: new Date(Date.now() + 12 * 3600_000).toISOString(), trailBps: null },
    exitReason: kind === "closed" || kind === "exit_started" ? "take_profit" : null,
    ...extra,
  };
}
export const pushBody = (events: FollowEvent[], keyId: string, sentAt = new Date().toISOString()): string => JSON.stringify({ v: 1, keyId, sentAt, events } satisfies SignedPush);

/** One Breakout card as site.json shows it (the fields the desk reads, named as the site names them). */
export function siteCard(seq: number, o: Partial<{ open: boolean; openedAt: string; closedAt: string | null; exitReason: string | null; inUsd: number; entry: number; exit: number | null; stops: number[]; target: number; exitBy: string; partials: { at: string; price: number; share_pct: number }[]; checkins: { at: string; action: string }[]; mint: string; profile: string; pnlUsd: number | null; pnlPct: number | null }> = {}) {
  const openedAt = o.openedAt ?? new Date().toISOString();
  return {
    seq,
    profile: o.profile ?? "momentum",
    name: "Breakout",
    symbol: "BRK",
    mint: o.mint ?? BREAKOUT_MINT,
    open: o.open ?? true,
    status: o.open === false ? "Closed" : "Open",
    exit_reason: o.exitReason ?? null,
    entry_price: o.entry ?? BREAKOUT_PRICE,
    exit_price: o.exit ?? null,
    in_usd: o.inUsd ?? 100,
    pnl_usd: o.pnlUsd ?? null,
    pnl_pct: o.pnlPct ?? null,
    opened_at: openedAt,
    closed_at: o.closedAt ?? null,
    exit_by: o.exitBy ?? new Date(Date.parse(openedAt) + 12 * 3600_000).toISOString(),
    stops: (o.stops ?? [0.45]).map((price, i) => ({ at: openedAt, price, why: i ? "raised at a check-in" : "locked at the fill" })),
    target: o.target ?? 0.6,
    targets: [{ at: openedAt, price: o.target ?? 0.6, why: "locked at the fill" }],
    trail_bps: null,
    trail_changes: [],
    exit_bys: [],
    partials: o.partials ?? [],
    checkins: (o.checkins ?? []).map((c) => ({ ...c, changes: [], new_stop: null, words: "" })),
  };
}
export const siteBody = (cards: unknown[]) => ({ updated_at: new Date().toISOString(), market: { at: new Date().toISOString(), label: "neutral", fear_greed: "50", fear_greed_label: "Neutral", why: "calm" }, trades: cards });

// ------------------------------------------------------------------------------------------------ Jupiter for the vault

/** Jupiter's answer for a swap by the vault: the recorded route moved onto it, parsed as the desk parses it. */
export async function vaultRoute(vault: string, inMint: string, outMint: string, inRaw: bigint, outRaw: bigint): Promise<{ answer: Record<string, unknown>; build: JupBuild }> {
  const { answer } = await jupiterRoute(vault, inMint, outMint, inRaw, outRaw);
  return { answer, build: parseBuild(answer) };
}

/** Prices a route the way the fake market does: the token at `priceUsd`, USDC at 1, 6 decimals each side. */
export const outFor = (p: BuildParams, priceUsd: number): bigint => {
  const inRaw = BigInt(p.amount);
  return p.inputMint === USDC_MINT ? BigInt(Math.floor(Number(inRaw) / priceUsd)) : BigInt(Math.floor(Number(inRaw) * priceUsd));
};

// ------------------------------------------------------------------------------------------------ mint accounts

/** A classic SPL mint account's data: authorities as asked, the given decimals. */
export function mintData(o: { decimals?: number; mintAuthority?: boolean; freezeAuthority?: boolean } = {}): Uint8Array {
  const d = new Uint8Array(82);
  const v = new DataView(d.buffer);
  if (o.mintAuthority) {
    v.setUint32(0, 1, true);
    d.fill(7, 4, 36);
  }
  v.setBigUint64(36, 1_000_000_000_000n, true);
  d[44] = o.decimals ?? 6;
  d[45] = 1;
  if (o.freezeAuthority) {
    v.setUint32(46, 1, true);
    d.fill(9, 50, 82);
  }
  return d;
}

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const GOOD_MARKET: MarketFacts = { liquidityUsd: 2_000_000, poolCreatedAt: "2025-01-01T00:00:00.000Z", holders: 50_000, top10Pct: 20, categories: [] };

// ------------------------------------------------------------------------------------------------ the unit tests' world

/** Everything outside the desk, in memory: balances, prices, Jupiter, Solana's answers, and their faults. */
export class FakeDeskWorld implements DeskIo {
  /** Plans' token checks kept for the day: absent unless a test shares a map between desks (as the Worker's cache is). */
  checkedToday?: DeskIo["checkedToday"];
  rememberCheck?: DeskIo["rememberCheck"];
  clock = Date.now();
  balances = new Map<string, Map<string, bigint>>();
  flags = new Set<string>();
  prices_: Record<string, number> = { [BREAKOUT_MINT]: BREAKOUT_PRICE };
  market: MarketFacts | null = GOOD_MARKET;
  budgetOut = false;
  mint: Uint8Array | null = mintData();
  site: unknown = siteBody([]);
  /** The next sends' outcomes (default: landed ok). "lost" sends but the answer is lost; "refused" sends nothing. */
  sendPlan: ("ok" | "refused" | "lost" | "fail")[] = [];
  /** Signatures Solana has seen land. */
  landed = new Map<string, boolean>();
  sent: { signature: string; wire: string; effect: Record<string, string> | null }[] = [];
  /** A simulation that fails when this matches the transaction's fake effect. */
  failSim: (effect: Record<string, string> | null) => string | null = () => null;
  /** Jupiter: the market price, unless a test answers differently (null: no route). */
  route: ((p: BuildParams) => { price: number } | null) | null = null;
  expiredBlockhash = false;
  calls: { cg: number; jupiter: number; sim: number } = { cg: 0, jupiter: 0, sim: 0 };
  /** Each build gets a new blockhash, as on Solana a few seconds apart (so a retry is a new transaction). */
  private blockhashes = 0;
  nextBlockhash() {
    const b = new Uint8Array(32);
    new DataView(b.buffer).setUint32(0, ++this.blockhashes + 1);
    b[31] = 7;
    return getBase58Decoder().decode(b);
  }

  private constructor(
    readonly chiefKey: string,
    private readonly signer: NonNullable<Awaited<ReturnType<typeof chiefSigner>>>,
  ) {}
  static async create() {
    const k = await newChiefKey();
    const s = (await chiefSigner(k.secret))!;
    return new FakeDeskWorld(k.address, s);
  }

  chain(): FakeFollowChain {
    return new FakeFollowChain({
      blockhash: async () => ({ blockhash: this.nextBlockhash(), lastValidBlockHeight: 1_000n }),
      balances: async (owner) => {
        this.chainReads++;
        return Object.fromEntries([...(this.balances.get(owner) ?? new Map()).entries()].map(([m, v]) => [m, v.toString()]));
      },
      flagged: async (a) => this.flags.has(a),
      squadsIndex: async () => this.squads,
      twoSteps: () => this.twoStepChanges,
      permissions: async (vault) => this.permissions.get(vault) ?? [],
      revokeMax: () => this.revokeMax,
    });
  }
  /** Permissions on chain besides the two on record, by vault (FakeChainDeps.permissions): every limits or tokens change
   * that landed adds its new one; a test may add others (one naming the key, or the owner's own). */
  permissions = new Map<string, { address: string; namesKey: boolean; ownerRent: boolean; readable?: boolean }[]>();
  /** The most removals one revoke holds (FakeChainDeps.revokeMax). */
  revokeMax = Number.POSITIVE_INFINITY;
  /** A limits change takes two transactions whatever the account (FakeChainDeps.twoSteps). */
  twoStepChanges = false;
  /** How many times the account was read from the (fake) chain. */
  chainReads = 0;
  /** The fake Squads' account counter (the next account takes squads + 1). */
  squads = 0n;
  /** What a wallet's simulation (or Solana's preflight) says about a transaction now: null when it would succeed. */
  simulateNow(wire: string): string | null {
    return fakeSimulation(fakeEffect(wire), { flagged: (a) => this.flags.has(a), squadsIndex: this.squads });
  }
  bal(owner: string, mint: string) {
    return this.balances.get(owner)?.get(mint) ?? 0n;
  }
  setBal(owner: string, mint: string, raw: bigint) {
    if (!this.balances.has(owner)) this.balances.set(owner, new Map());
    this.balances.get(owner)!.set(mint, raw);
  }
  /** What a landed fake transaction does: a swap moves the vault's balances at the quoted amounts; a deposit funds it. */
  apply(e: Record<string, string> | null) {
    if (!e) return;
    if (e.kind === "swap") {
      this.setBal(e.vault, e.in, this.bal(e.vault, e.in) - BigInt(e.in_amount));
      this.setBal(e.vault, e.out, this.bal(e.vault, e.out) + BigInt(e.out_amount));
    } else if (e.kind === "setup") {
      if (e.marker) this.flags.add(e.marker);
      if (e.index) this.squads = BigInt(e.index);
      if (e.deposit) this.setBal(e.vault, USDC_MINT, this.bal(e.vault, USDC_MINT) + BigInt(e.deposit));
      if (e.gas && e.trader) this.lamports.set(e.trader, (this.lamports.get(e.trader) ?? 0n) + BigInt(e.gas));
    } else if (e.kind === "owner" && e.action === "gas") {
      this.lamports.set(e.to, (this.lamports.get(e.to) ?? 0n) + BigInt(e.amount));
    } else if (e.kind === "owner" && e.action === "withdraw" && e.mint && e.amount) {
      this.setBal(e.vault, e.mint, this.bal(e.vault, e.mint) - BigInt(e.amount));
    } else if (e.kind === "owner" && e.action === "deposit") {
      this.setBal(e.from, USDC_MINT, this.bal(e.from, USDC_MINT) - BigInt(e.amount));
      this.setBal(e.vault, USDC_MINT, this.bal(e.vault, USDC_MINT) + BigInt(e.amount));
    } else if (e.kind === "owner") {
      if (e.clear) this.flags.delete(e.clear);
      if (e.flag && e.action === "resume") this.flags.delete(e.flag);
      else if (e.flag) this.flags.add(e.flag);
      if (e.marker) this.flags.add(e.marker);
      for (const f of e.flags ? e.flags.split(",") : []) this.flags.add(f);
      if (e.marker && (e.action === "limits" || e.action === "tokens")) this.permissions.set(e.vault, [...(this.permissions.get(e.vault) ?? []), { address: e.marker, namesKey: true, ownerRent: true }]);
    }
  }

  /** The global daily cap on plan token checks (Budget plan_checks): how many are left today. */
  checksLeft = Number.POSITIVE_INFINITY;
  /** Each network's share of token checks today (as the Budget keeps it). */
  networkChecks = new Map<string, number>();
  networkShare = Number.POSITIVE_INFINITY;
  async planChecks(n: number, network?: string): Promise<true | "network" | "all"> {
    if (network) {
      const used = this.networkChecks.get(network) ?? 0;
      if (used + n > this.networkShare) return "network";
      this.networkChecks.set(network, used + n);
    }
    if (n > this.checksLeft) return "all";
    this.checksLeft -= n;
    return true;
  }
  /** The desks' Solana allowance: false once a test uses it up. */
  heliusLeft = true;
  async heliusRoom() {
    return this.heliusLeft;
  }
  /** SOL by address (a plan's trading key's gas); unknown addresses have none. */
  lamports = new Map<string, bigint>();
  async solBalance(address: string) {
    return this.lamports.get(address) ?? 0n;
  }
  /** What the setup's first transaction (by signature) put into the vault, from what was sent; null when unknown. */
  setupDepositReads = 0;
  async setupDeposit(signature: string, vault: string) {
    this.setupDepositReads++;
    const e = this.sent.find((x) => x.signature === signature)?.effect;
    return e?.kind === "setup" && e.vault === vault && e.deposit ? BigInt(e.deposit) : null;
  }

  now() {
    return this.clock;
  }
  async fetchSite() {
    if (this.site instanceof Error) throw this.site;
    return structuredClone(this.site);
  }
  /** When each price was read, as the shared watcher says (unset: no times, every reading counts as new). */
  readingAt: Record<string, number> | null = null;
  /** The tokens each price read asked for. */
  pricesAsked: string[][] = [];
  async prices(mints: string[]) {
    this.pricesAsked.push([...mints]);
    if (this.budgetOut) return { prices: {}, budgetOut: true };
    this.calls.cg++;
    const prices = Object.fromEntries(mints.filter((m) => this.prices_[m] !== undefined).map((m) => [m, this.prices_[m]]));
    const readingAt = this.readingAt;
    return { prices, budgetOut: false, ...(readingAt ? { at: Object.fromEntries(Object.keys(prices).map((m) => [m, readingAt[m] ?? 0])) } : {}) };
  }
  async latestBlockhash() {
    return { blockhash: this.nextBlockhash(), lastValidBlockHeight: 1_000n };
  }
  /** What CoinGecko calls each token (default: BRK, "Breakout Token"). */
  names: Record<string, { symbol: string; name: string }> = {};
  async marketFacts(mint: string) {
    if (this.budgetOut) return { facts: null, priceUsd: null, symbol: null, budgetOut: true };
    this.calls.cg += 3;
    const n = this.names[mint] ?? { symbol: "BRK", name: "Breakout Token" };
    return { facts: this.market, priceUsd: this.prices_[mint] ?? null, symbol: n.symbol, name: n.name, budgetOut: false };
  }
  async mintAccount() {
    return this.mint ? mintFacts(TOKEN_PROGRAM, this.mint) : null;
  }
  /** Reads rules written in words (a fake Claude); unset: words can't be read. */
  ruleReader?: RuleReader<unknown>;
  /** Every Jupiter request the desk made, as asked. */
  asked: BuildParams[] = [];
  async jupiter(p: BuildParams): Promise<JupBuild> {
    this.calls.jupiter++;
    this.asked.push(structuredClone(p));
    const mint = p.inputMint === USDC_MINT ? p.outputMint! : p.inputMint;
    const answer = this.route ? this.route(p) : { price: this.prices_[mint] };
    if (!answer || answer.price === undefined) throw new Error("no route");
    return (await vaultRoute(p.taker, p.inputMint, p.outputMint ?? USDC_MINT, BigInt(p.amount), outFor(p, answer.price))).build;
  }
  async simulate(wire: string) {
    this.calls.sim++;
    const why = this.failSim(fakeEffect(wire));
    return why ? { ok: false, unitsConsumed: null, why } : { ok: true, unitsConsumed: 150_000, why: null };
  }
  /** Called as each transaction is sent (before Solana answers). */
  beforeSend: ((signature: string) => void) | null = null;
  async send(wire: string, signature: string): Promise<SendOutcome> {
    this.beforeSend?.(signature);
    const plan = this.sendPlan.shift() ?? "ok";
    if (plan === "refused") return { kind: "refused", why: "Blockhash not found" };
    // Solana's preflight: what simulation refuses is never sent.
    const preflight = this.simulateNow(wire);
    if (preflight) return { kind: "refused", why: preflight };
    const effect = fakeEffect(wire);
    this.sent.push({ signature, wire, effect });
    for (const t of systemTransfers(wire)) {
      this.lamports.set(t.from, (this.lamports.get(t.from) ?? 0n) - t.lamports);
      this.lamports.set(t.to, (this.lamports.get(t.to) ?? 0n) + t.lamports);
    }
    if (plan === "fail") {
      this.landed.set(signature, false);
      return { kind: "landed", ok: false };
    }
    if (plan === "lost") return { kind: "unknown" };
    this.landed.set(signature, true);
    this.apply(effect);
    return { kind: "landed", ok: true };
  }
  async status(signature: string): Promise<SigStatus> {
    return this.landed.has(signature) ? { found: true, ok: this.landed.get(signature)! } : { found: false };
  }
  async blockhashValid() {
    return !this.expiredBlockhash;
  }
  sign(wire: string) {
    return this.signer.sign(wire);
  }
}

/** The fake-follow-chain effect of each transaction the e2e world was sent. */
export const effectsSent = (world: World) => world.sent.map((s) => fakeEffect(s.wire));

// ------------------------------------------------------------------------------------------------ the e2e world

export type FollowWorld = {
  site: unknown;
  mint: Record<string, Uint8Array>;
  blockhashValid: boolean;
  probeFails: boolean;
  /** The fake Squads' account counter (the next account takes squads + 1); a test may move it, as another account would. */
  squads: bigint;
  /** What a wallet's simulation (or Solana's preflight) says about a transaction now: null when it would succeed. */
  simulateNow(wire: string): string | null;
  /** The next `times` requests that match never get an answer (as an outbound request lost under load). */
  hangNext(match: (r: { service: string; method: string; params: unknown[] }) => boolean, times?: number): void;
  /** Requests that were left hanging, in order. */
  hung: { service: string; method: string }[];
};

/**
 * Adds the follow desk's outside world to the e2e World: Bumpwise's site.json (`fw.site`), mint accounts, the
 * blockhash check, a failing sell probe on request, and the vault's fake balances moving when a fake-follow-chain
 * transaction is sent (a swap moves the vault's tokens; setup's deposit funds it; stop and revoke raise their flags).
 */
export function installFollowWorld(world: World, chiefKey: string): FollowWorld {
  const flagged = (addr: string) => (world.wallets.get(addr)?.accounts ?? []).some((a) => (a.amount ?? 0n) > 0n);
  const hangs: { match: (r: { service: string; method: string; params: unknown[] }) => boolean; left: number }[] = [];
  const fw: FollowWorld = {
    site: siteBody([]),
    mint: {},
    blockhashValid: true,
    probeFails: false,
    squads: 0n,
    simulateNow: (wire) => fakeSimulation(fakeEffect(wire), { flagged, squadsIndex: fw.squads }),
    hangNext: (match, times = 1) => void hangs.push({ match, left: times }),
    hung: [],
  };
  const json = (id: unknown, result: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), { headers: { "content-type": "application/json" } });
  let configAddress = "";
  void fakeAddress(FAKE_SQUADS_CONFIG_LABEL).then((a) => (configAddress = a));
  world.overrides.push(({ service, method, url, body }) => {
    const params = ((body as { params?: unknown[] } | undefined)?.params ?? []) as unknown[];
    const h = hangs.find((x) => x.left > 0 && x.match({ service, method, params }));
    if (h) {
      h.left--;
      fw.hung.push({ service, method });
      return new Promise<Response>(() => {}); // never answers
    }
    if (service === "bumpwise" && url.pathname === "/data/site.json") return new Response(JSON.stringify(fw.site), { headers: { "content-type": "application/json" } });
    if (service !== "helius") return undefined;
    const req = body as { id: unknown; params: unknown[] };
    if (method === "getAccountInfo" && req.params[0] === configAddress) {
      const data = new Uint8Array(8);
      new DataView(data.buffer).setBigUint64(0, fw.squads, true);
      return json(req.id, { context: { slot: 381000000 }, value: { data: [Buffer.from(data).toString("base64"), "base64"], executable: false, lamports: 1_000_000, owner: "11111111111111111111111111111111", rentEpoch: 0, space: 8 } });
    }
    if (method === "getAccountInfo") {
      const mint = req.params[0] as string;
      const data = fw.mint[mint];
      if (!data) return json(req.id, { context: { slot: 381000000 }, value: null });
      return json(req.id, { context: { slot: 381000000 }, value: { data: [Buffer.from(data).toString("base64"), "base64"], executable: false, lamports: 1461600, owner: TOKEN_PROGRAM, rentEpoch: 0, space: 82 } });
    }
    if (method === "isBlockhashValid") return json(req.id, { context: { slot: 381000000 }, value: fw.blockhashValid });
    if (method === "simulateTransaction" && fw.probeFails) {
      const e = fakeEffect(req.params[0] as string);
      if (e?.kind === "probe") return json(req.id, { context: { slot: 381000000 }, value: { err: { InstructionError: [2, { Custom: 6001 }] }, logs: ["Program log: Error: the sell permission refused the sale"], unitsConsumed: 0 } });
    }
    // Solana's preflight and simulation: a setup step the fake chain says would fail is refused, as the node would.
    if (method === "simulateTransaction" || method === "sendTransaction") {
      const why = fw.simulateNow(req.params[0] as string);
      if (why && method === "simulateTransaction") return json(req.id, { context: { slot: 381000000 }, value: { err: { InstructionError: [0, { Custom: 3012 }] }, logs: [`Program log: ${why}`], unitsConsumed: 0 } });
      if (why) return new Response(JSON.stringify({ jsonrpc: "2.0", id: req.id, error: { code: -32002, message: why, data: { err: { InstructionError: [0, { Custom: 3012 }] }, logs: [why] } } }), { headers: { "content-type": "application/json" } });
    }
    if (method === "sendTransaction" && world.sendFaults[0] !== "refused" && world.sendFaults[0] !== "http-error" && world.sendHangs === 0) {
      applyToWorld(world, fakeEffect(req.params[0] as string), fw);
      for (const t of systemTransfers(req.params[0] as string)) {
        const from = world.wallets.get(t.from);
        const to = world.wallets.get(t.to);
        world.setWallet(t.from, from?.accounts ?? [], (from?.lamports ?? 0) - Number(t.lamports));
        world.setWallet(t.to, to?.accounts ?? [], (to?.lamports ?? 0) + Number(t.lamports));
      }
    }
    return undefined;
  });
  void chiefKey;
  return fw;
}

/** The plain SOL transfers (System program, tag 2) in a transaction: what a test world moves when it lands. */
export function systemTransfers(wire: string): { from: string; to: string; lamports: bigint }[] {
  try {
    const m = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(getBase64Encoder().encode(wire)).messageBytes);
    if (m.version !== 0 && m.version !== "legacy") return [];
    return m.instructions
      .filter((ix) => m.staticAccounts[ix.programAddressIndex] === "11111111111111111111111111111111" && ix.data?.length === 12 && new DataView(ix.data.buffer, ix.data.byteOffset).getUint32(0, true) === 2)
      .map((ix) => ({ from: m.staticAccounts[ix.accountIndices![0]] as string, to: m.staticAccounts[ix.accountIndices![1]] as string, lamports: new DataView(ix.data!.buffer, ix.data!.byteOffset).getBigUint64(4, true) }));
  } catch {
    return [];
  }
}

function applyToWorld(world: World, e: Record<string, string> | null, fw: FollowWorld) {
  if (!e) return;
  const holding = (owner: string) => world.wallets.get(owner) ?? { lamports: 0, accounts: [] };
  const add = (owner: string, mint: string, delta: bigint) => {
    const w = holding(owner);
    const accounts = [...w.accounts];
    const i = accounts.findIndex((a) => a.mint === mint);
    if (i >= 0) accounts[i] = { ...accounts[i], amount: (accounts[i].amount ?? 0n) + delta };
    else accounts.push({ label: `${owner}:${mint}`, mint, amount: delta, decimals: 6, owner });
    world.setWallet(owner, accounts, w.lamports);
  };
  if (e.kind === "swap") {
    add(e.vault, e.in, -BigInt(e.in_amount));
    add(e.vault, e.out, BigInt(e.out_amount));
  } else if (e.kind === "setup") {
    if (e.marker) world.setWallet(e.marker, [{ label: `${e.marker}:on-chain`, mint: USDC_MINT, amount: 1n, decimals: 6, owner: e.marker }]);
    if (e.index) fw.squads = BigInt(e.index);
    if (e.deposit) add(e.vault, USDC_MINT, BigInt(e.deposit));
    if (e.gas && e.trader) {
      const t = holding(e.trader);
      world.setWallet(e.trader, t.accounts, (world.wallets.has(e.trader) ? t.lamports : 0) + Number(e.gas));
    }
  } else if (e.kind === "owner" && e.action === "withdraw" && e.mint && e.amount) {
    add(e.vault, e.mint, -BigInt(e.amount));
  } else if (e.kind === "owner" && e.action === "deposit") {
    add(e.from, USDC_MINT, -BigInt(e.amount));
    add(e.vault, USDC_MINT, BigInt(e.amount));
  } else if (e.kind === "owner" && e.action === "gas") {
    const t = holding(e.to);
    world.setWallet(e.to, t.accounts, (world.wallets.has(e.to) ? t.lamports : 0) + Number(e.amount));
  } else if (e.kind === "owner") {
    if (e.clear) world.setWallet(e.clear, []);
    if (e.flag && e.action === "resume") world.setWallet(e.flag, []);
    else if (e.flag) world.setWallet(e.flag, [{ label: `${e.flag}:flag`, mint: USDC_MINT, amount: 1n, decimals: 6, owner: e.flag }]);
    if (e.marker) world.setWallet(e.marker, [{ label: `${e.marker}:on-chain`, mint: USDC_MINT, amount: 1n, decimals: 6, owner: e.marker }]);
    for (const f of e.flags ? e.flags.split(",") : []) world.setWallet(f, [{ label: `${f}:flag`, mint: USDC_MINT, amount: 1n, decimals: 6, owner: f }]);
  }
}

// ------------------------------------------------------------------------------------------------ setting up, as the page does

/** What a Phantom-like wallet does when asked to sign: simulate first against the chain as it is now, and refuse a
 * transaction that fails (the error comes back as the wallet's own words). */
export class WalletRefused extends Error {}

/**
 * Sets up a follow account the way the page does: start, then for each step the owner's wallet simulates and signs
 * that one step, the desk sends and confirms it and builds the next. `simulate` is the wallet's simulation.
 */
export async function setUpOneByOne(
  desk: { startSetup(o: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }>; submitSetupStep(id: unknown, i: unknown, s: unknown): Promise<{ status: number; body: Record<string, unknown> }> },
  owner: { address: string },
  sign: (wire: string) => Promise<string>,
  simulate: (wire: string) => string | null | Promise<string | null>,
  amounts: { depositUsd: number; usdcDailyCapUsd: number; perSwapMaxUsd: number; buyMints?: string[] } = { depositUsd: 100, usdcDailyCapUsd: 50, perSwapMaxUsd: 25 },
  stopAfter = Infinity,
) {
  let r = await desk.startSetup(amounts);
  const answers = [r];
  let signed = 0;
  while (r.status === 200 && (r.body.next as { index: number } | null) && signed < stopAfter) {
    const next = r.body.next as { index: number; transaction: string };
    const why = await simulate(next.transaction);
    if (why) throw new WalletRefused(why);
    r = await desk.submitSetupStep(r.body.setupId, next.index, await sign(next.transaction));
    answers.push(r);
    signed++;
  }
  void owner;
  return { last: r, answers };
}

/** A fake Claude for the rule reader: answers each rule-reading request with `answer` (the structured JSON), and counts. */
export type WordsToken = { ref: string; symbol: string | null; name: string | null; address: string; held: boolean; buyable: boolean };
export function fakeRuleReader(answer: (text: string, tokens: WordsToken[]) => Record<string, unknown>, o: { capUsd?: number } = {}) {
  let spent = 0;
  const asked: string[] = [];
  const reader: RuleReader<string> = {
    anthropic: {
      messages: {
        async create(body) {
          const msg = String((body.messages[0] as { content: string }).content);
          const words = JSON.parse(msg.slice(msg.indexOf("<rule>") + 6, msg.indexOf("</rule>"))) as string;
          const tokens = JSON.parse(msg.slice(msg.indexOf("<tokens>") + 8, msg.indexOf("</tokens>"))) as WordsToken[];
          asked.push(msg);
          return { id: "msg_rule", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text: JSON.stringify(answer(words, tokens)), citations: null }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 400, output_tokens: 60, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } as never;
        },
      },
    },
    budget: {
      async reserve(usd) {
        return spent + usd > (o.capUsd ?? 1) ? null : "ticket";
      },
      async settle(_t, usd) {
        spent += usd;
      },
    },
  };
  return { reader, asked };
}

// ------------------------------------------------------------------------------------------------ plans

/** A fresh PLAN_KEY_WRAP for a test (base64 of 32 random bytes), never a real one. */
export const testWrapSecret = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));

