// The watcher: one global Durable Object that keeps an eye on the tokens people hold, between their checks every 4 hours.
// Every minute it reads the prices of every watched token in one batched CoinGecko call (up to 100 tokens, 1 credit).
// While someone is looking at their inbox, it also opens CoinGecko's live WebSocket stream for that wallet's tokens
// (at most 10, a tenth of a credit per message) so a move is caught within seconds. When a held token moves sharply,
// it wakes the agent of each wallet holding it, which investigates and brings a case file to the inbox.
import { DurableObject } from "cloudflare:workers";
import { getAgentByName } from "agents";
import type { AppEnv } from "./env";
import type { ChiefAgent } from "./agent";
import type { Budget } from "./budget";
import { detectMove, keepWatched, parseTokenPrices, type MoveEvent } from "./watcher.logic";
export type { MoveEvent } from "./watcher.logic";

import { WINDOW_MIN } from "./watcher.logic";
const POLL_SECONDS = 60;
const STREAM_ALARM_SECONDS = 20;
const HISTORY_MIN = 45;
const WAKE_COOLDOWN_MS = 2 * 3600_000; // per wallet and token
const MAX_POLL_TOKENS = 100;
/** Slots the public demo and sample wallets may hold in all, always below real owners. */
const MAX_PUBLIC_TOKENS = 10;
const MAX_STREAM_TOKENS = 10;
const VIEW_TTL_MS = 10 * 60_000; // streaming continues this long after the page was last open
const STREAM_URL = "https://stream.coingecko.com/v1";

export type WatchedToken = { mint: string; symbol?: string };
/** lastMove: this token's last sharp move, so each wallet is told only about the tokens it holds. */
type TokenState = { symbol?: string; wallets: string[]; history: [number, number][]; lastWake: Record<string, number>; lastMove?: { at: string; text: string } };
/**
 * `visited`: each watched wallet's owner's last signed-in visit (ms), which decides whose tokens stay when the list is
 * full; `publicWallets`: the demo and sample wallets, which share a few slots below every owner. `lastEventAt` and
 * `lastEvent` are the old watcher-wide last move, which named any wallet's token to every wallet: no longer read or
 * written, and dropped at the next save (the watch list is untouched).
 */
type WatchState = { tokens: Record<string, TokenState>; viewers: Record<string, number>; visited?: Record<string, number>; publicWallets?: Record<string, boolean>; lastEventAt?: string; lastEvent?: string; streamMessages: number };

export class Watcher extends DurableObject<AppEnv> {
  private ws: WebSocket | null = null;
  private streamed = new Set<string>();

  private async load(): Promise<WatchState> {
    return (await this.ctx.storage.get<WatchState>("state")) ?? { tokens: {}, viewers: {}, streamMessages: 0 };
  }

  private async save(s: WatchState) {
    delete s.lastEventAt;
    delete s.lastEvent;
    await this.ctx.storage.put("state", s);
  }

  private async ensureAlarm(seconds: number) {
    const at = await this.ctx.storage.getAlarm();
    const want = Date.now() + seconds * 1000;
    if (!at || at > want) await this.ctx.storage.setAlarm(want);
  }

  /**
   * A wallet's agent reports what it holds after each run, when its owner last visited signed in, and whether it is
   * one of the public demo and sample wallets. An empty list stops watching that wallet.
   */
  async track(wallet: string, tokens: WatchedToken[], visitedAt?: number, isPublic = false) {
    const s = await this.load();
    const visited = (s.visited ??= {});
    const publicWallets = (s.publicWallets ??= {});
    if (!tokens.length) {
      delete visited[wallet];
      delete publicWallets[wallet];
    } else {
      if (visitedAt !== undefined) visited[wallet] = visitedAt;
      if (isPublic) publicWallets[wallet] = true;
      else delete publicWallets[wallet];
    }
    const want = new Set(tokens.map((t) => t.mint));
    for (const [mint, t] of Object.entries(s.tokens)) {
      if (!want.has(mint)) t.wallets = t.wallets.filter((w) => w !== wallet);
      if (t.wallets.length === 0) delete s.tokens[mint];
    }
    for (const tok of tokens) {
      const t = (s.tokens[tok.mint] ??= { symbol: tok.symbol, wallets: [], history: [], lastWake: {} });
      if (tok.symbol) t.symbol = tok.symbol;
      if (!t.wallets.includes(wallet)) t.wallets.push(wallet);
    }
    // Keep the global list within one batched call: when it is full, the tokens of the owners who came back last stay.
    const keep = new Set(keepWatched(s.tokens, visited, publicWallets, MAX_POLL_TOKENS, MAX_PUBLIC_TOKENS));
    for (const m of Object.keys(s.tokens)) if (!keep.has(m)) delete s.tokens[m];
    await this.save(s);
    if (Object.keys(s.tokens).length) await this.ensureAlarm(5);
    return this.statusFor(s, wallet);
  }

  /** The page is open on this wallet: stream its tokens live for a while. */
  async viewing(wallet: string) {
    const s = await this.load();
    s.viewers[wallet] = Date.now();
    await this.save(s);
    await this.ensureAlarm(2);
    return this.statusFor(s, wallet);
  }

  /** Local checks only (the route exists only with DEV_TOOLS=1): pretend a token moved, and wake its wallets. */
  async simulateMove(mint: string, changePct: number) {
    const s = await this.load();
    const tok = s.tokens[mint];
    if (!tok) return { woke: 0 };
    const now = Date.now();
    tok.history = [[now - 10 * 60_000, 1], [now, 1 + changePct / 100]];
    tok.lastWake = {};
    const events = this.findEvents(s, now);
    await this.save(s);
    await this.wake(s, events);
    return { woke: events.reduce((n, e) => n + e.wallets.length, 0), events: events.map((e) => e.event) };
  }

  /** Counts only, for local checks: how many price points each watched token has and whether the stream is open. */
  async debug() {
    const s = await this.load();
    return { stream: this.ws !== null, streamed: this.streamed.size, pendingStreamMessages: s.streamMessages, points: Object.fromEntries(Object.entries(s.tokens).map(([m, t]) => [t.symbol ?? m.slice(0, 4), t.history.length])) };
  }

  /** What ranks a wallet's tokens when the list is full: its owner's signed-in visit, and whether it is a public wallet. No route reaches it: for tests and checks by hand. */
  async ranking(wallet: string): Promise<{ visited: number | null; isPublic: boolean }> {
    const s = await this.load();
    return { visited: s.visited?.[wallet] ?? null, isPublic: s.publicWallets?.[wallet] === true };
  }

  /**
   * The latest price this watcher has for a token, if `wallet` is one of the wallets it watches that token for and the
   * price is younger than `maxAgeMs`; null otherwise. Read only: the Trade tab's price (GET /api/trade/price).
   */
  async priceFor(wallet: string, mint: string, maxAgeMs: number): Promise<{ priceUsd: number; at: number } | null> {
    const t = (await this.load()).tokens[mint];
    if (!t || !t.wallets.includes(wallet)) return null;
    const last = t.history[t.history.length - 1];
    if (!last || !(last[1] > 0) || Date.now() - last[0] > maxAgeMs) return null;
    return { priceUsd: last[1], at: last[0] };
  }

  async status(wallet: string) {
    return this.statusFor(await this.load(), wallet);
  }

  private statusFor(s: WatchState, wallet: string) {
    const mine = Object.entries(s.tokens).filter(([, t]) => t.wallets.includes(wallet)).map(([m]) => m);
    const streaming = this.ws !== null && mine.some((m) => this.streamed.has(m));
    // The latest sharp move among this wallet's own tokens, or none.
    const last = mine.map((m) => s.tokens[m].lastMove).filter((x): x is { at: string; text: string } => !!x).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
    return { tokens: mine.length, mode: (mine.length ? (streaming ? "stream" : "poll") : "off") as "stream" | "poll" | "off", lastEventAt: last?.at, lastEvent: last?.text };
  }

  async alarm() {
    const s = await this.load();
    const now = Date.now();
    for (const [w, at] of Object.entries(s.viewers)) if (now - at > VIEW_TTL_MS) delete s.viewers[w];
    const mints = Object.keys(s.tokens);
    if (!mints.length) {
      this.closeStream();
      await this.save(s);
      return; // nothing to watch: no new alarm until an agent tracks something
    }

    const budget = (this.env.Budget as unknown as DurableObjectNamespace<Budget>).get((this.env.Budget as unknown as DurableObjectNamespace<Budget>).idFromName("global"));
    const usage = await budget.usage();
    const cgFull = usage.coingecko_credits.spent >= usage.coingecko_credits.cap;

    if (!cgFull) {
      // One batched price read for every watched token.
      try {
        const res = await fetch(`https://pro-api.coingecko.com/api/v3/onchain/simple/networks/solana/token_price/${mints.join(",")}`, {
          headers: { "x-cg-pro-api-key": this.env.COINGECKO_API_KEY, accept: "application/json" },
          signal: AbortSignal.timeout(15_000),
        });
        await budget.record("coingecko_credits", 1);
        if (res.ok) {
          const prices = parseTokenPrices(await res.json());
          for (const [mint, p] of Object.entries(prices)) this.addPrice(s, mint, now, p);
        }
      } catch {
        // a missed minute is fine; the next alarm tries again
      }
    }

    // Live stream for the tokens of wallets someone is looking at.
    const viewed = new Set(Object.keys(s.viewers));
    const streamWant = mints.filter((m) => s.tokens[m].wallets.some((w) => viewed.has(w))).slice(0, MAX_STREAM_TOKENS);
    if (!cgFull && streamWant.length) await this.openStream(streamWant);
    else this.closeStream();
    if (s.streamMessages > 0) {
      await budget.record("coingecko_credits", s.streamMessages / 10);
      s.streamMessages = 0;
    }

    const events = this.findEvents(s, now);
    await this.save(s);
    await this.wake(s, events);
    await this.ctx.storage.setAlarm(Date.now() + (this.ws ? STREAM_ALARM_SECONDS : POLL_SECONDS) * 1000);
  }

  private addPrice(s: WatchState, mint: string, t: number, price: number) {
    const tok = s.tokens[mint];
    if (!tok) return;
    const last = tok.history[tok.history.length - 1];
    if (last && t - last[0] < 5_000) last[1] = price; // keep at most one point per 5 s
    else tok.history.push([t, price]);
    tok.history = tok.history.filter(([at]) => t - at <= HISTORY_MIN * 60_000);
  }

  private findEvents(s: WatchState, now: number): { event: MoveEvent; wallets: string[] }[] {
    const out: { event: MoveEvent; wallets: string[] }[] = [];
    for (const [mint, tok] of Object.entries(s.tokens)) {
      const move = detectMove(tok.history, now);
      if (!move) continue;
      const wallets = tok.wallets.filter((w) => now - (tok.lastWake[w] ?? 0) > WAKE_COOLDOWN_MS);
      if (!wallets.length) continue;
      for (const w of wallets) tok.lastWake[w] = now;
      const event: MoveEvent = { mint, symbol: tok.symbol, changePct: Math.round(move.changePct * 10) / 10, windowMinutes: WINDOW_MIN, fromUsd: move.fromUsd, toUsd: move.toUsd, at: new Date(now).toISOString() };
      tok.lastMove = { at: event.at, text: `${tok.symbol ?? mint.slice(0, 4)} ${event.changePct > 0 ? "+" : event.changePct < 0 ? "−" : ""}${Math.abs(event.changePct)}% in ${WINDOW_MIN} min` };
      out.push({ event, wallets });
    }
    return out;
  }

  private async wake(s: WatchState, events: { event: MoveEvent; wallets: string[] }[]) {
    const ns = this.env.ChiefAgent as unknown as DurableObjectNamespace<ChiefAgent>;
    await Promise.allSettled(
      events.flatMap(({ event, wallets }) =>
        wallets.map(async (w) => {
          const agent = await getAgentByName(ns, w);
          await agent.onMove(event);
        }),
      ),
    );
    void s;
  }

  // ---------------------------------------------------------------------------------------------- live stream

  private async openStream(mints: string[]) {
    const want = new Set(mints);
    const same = this.ws && mints.length === this.streamed.size && mints.every((m) => this.streamed.has(m));
    if (same) return;
    if (!this.ws) {
      try {
        const res = await fetch(STREAM_URL, { headers: { Upgrade: "websocket", "x-cg-pro-api-key": this.env.COINGECKO_API_KEY } });
        const ws = res.webSocket;
        if (!ws) return;
        ws.accept();
        this.ws = ws;
        ws.addEventListener("message", (e) => void this.onStreamMessage(String(e.data)));
        ws.addEventListener("close", () => {
          this.ws = null;
          this.streamed.clear();
        });
        ws.addEventListener("error", () => {
          this.ws = null;
          this.streamed.clear();
        });
        const identifier = JSON.stringify({ channel: "OnchainSimpleTokenPrice" });
        ws.send(JSON.stringify({ command: "subscribe", identifier }));
      } catch {
        this.ws = null;
        return;
      }
    }
    const identifier = JSON.stringify({ channel: "OnchainSimpleTokenPrice" });
    const remove = [...this.streamed].filter((m) => !want.has(m));
    if (remove.length) this.ws?.send(JSON.stringify({ command: "message", identifier, data: JSON.stringify({ "network_id:token_addresses": remove.map((m) => `solana:${m}`), action: "unset_tokens" }) }));
    const add = mints.filter((m) => !this.streamed.has(m));
    if (add.length) this.ws?.send(JSON.stringify({ command: "message", identifier, data: JSON.stringify({ "network_id:token_addresses": add.map((m) => `solana:${m}`), action: "set_tokens" }) }));
    this.streamed = want;
  }

  private closeStream() {
    if (this.ws) {
      try {
        this.ws.close(1000, "no viewers");
      } catch {
        /* already closed */
      }
    }
    this.ws = null;
    this.streamed.clear();
  }

  private async onStreamMessage(raw: string) {
    let msg: { c?: string; ta?: string; p?: number | string; t?: number } | null = null;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || msg.c !== "G1" || !msg.ta) return;
    const price = Number(msg.p);
    if (!(price > 0)) return;
    const s = await this.load();
    s.streamMessages += 1;
    const now = Date.now();
    this.addPrice(s, msg.ta, now, price);
    const events = this.findEvents(s, now);
    await this.save(s);
    if (events.length) await this.wake(s, events);
  }
}
