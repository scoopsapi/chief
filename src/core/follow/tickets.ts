// Events become tickets, the follow build's way (bumpwise-follow src/reader.mjs, adapted): opened → BUY, an added entry →
// BUY MORE, a plan change → STORE, a part sale → SELL PART, the first sign of an exit (an exit started, or a close seen
// first) → SELL ALL, and every later sign of the same exit continues that SELL ALL instead of starting another.
// PAUSE and RESUME come from Breakout's own desk.
//
// The same change can arrive twice: from the signed push and from the site file a minute later. Both are counted per
// trade and kind (the n-th part sale is the n-th part sale whichever way it came), and the ticket id is made from that
// count, never from the source, so one change makes one ticket.
import { ACTION_FOR, type FollowEvent, type FollowEventKind, type FollowTicket } from "./contract";

type TradeMemory = { handled: Partial<Record<FollowEventKind, number>>; pushed: Partial<Record<FollowEventKind, number>>; exitTicket: string | null };
export type TicketMemory = { trades: Record<string, TradeMemory>; pauses: string[] };
export const emptyTicketMemory = (): TicketMemory => ({ trades: {}, pauses: [] });

/** Kinds that happen once per trade whatever the source counts. */
const ONCE: readonly FollowEventKind[] = ["opened", "exit_started", "closed"];
const MAX_TRADES = 300;

/** The occurrence number a site event carries in its id (`site:<tradeSeq>:<kind>:<n>`). */
const siteN = (e: FollowEvent) => {
  const n = Number(e.id.split(":")[3]);
  return Number.isInteger(n) && n > 0 ? n : 1;
};

/** A short id for the memo: `chief-follow:v1 trade=<tradeSeq> t=<short>`. */
export function shortTicketId(id: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36).padStart(7, "0").slice(-7);
}

/** A rule's ticket id: `rule:<ruleId>:<firing>:...`; its memo names the rule instead of a Breakout trade. */
export const ruleIdOf = (ticketId: string): string | null => (ticketId.startsWith("rule:") ? ticketId.split(":")[1] || null : null);

export const memoFor = (t: Pick<FollowTicket, "id" | "event">) => {
  const rule = ruleIdOf(t.id);
  return rule ? `chief-follow:v1 rule=${rule.replace(/[^A-Za-z0-9]/g, "").slice(0, 8)} t=${shortTicketId(t.id)}` : `chief-follow:v1 trade=${t.event.tradeSeq} t=${shortTicketId(t.id)}`;
};

/** Turns new events into tickets. Duplicates make nothing. Returns the tickets and the updated memory. */
export function ticketsFor(memory: TicketMemory, events: FollowEvent[]): { tickets: FollowTicket[]; memory: TicketMemory; duplicates: number } {
  const m: TicketMemory = { trades: { ...memory.trades }, pauses: [...memory.pauses] };
  const tickets: FollowTicket[] = [];
  let duplicates = 0;
  for (const e of events) {
    if (e.kind === "paused" || e.kind === "resumed") {
      // Breakout's desk paused or resumed: one ticket per event id (each push carries its own ledger number).
      const id = `tk:${e.kind}:${e.id}`;
      if (m.pauses.includes(id)) {
        duplicates++;
        continue;
      }
      m.pauses = [...m.pauses, id].slice(-100);
      tickets.push({ id, action: ACTION_FOR[e.kind], event: e, continues: null });
      continue;
    }
    const key = String(e.tradeSeq);
    const t: TradeMemory = m.trades[key] ? { handled: { ...m.trades[key].handled }, pushed: { ...m.trades[key].pushed }, exitTicket: m.trades[key].exitTicket } : { handled: {}, pushed: {}, exitTicket: null };
    let n: number;
    if (ONCE.includes(e.kind)) n = 1;
    else if (e.source === "site") n = siteN(e);
    else n = (t.pushed[e.kind] = (t.pushed[e.kind] ?? 0) + 1);
    if (n <= (t.handled[e.kind] ?? 0)) {
      duplicates++;
      m.trades[key] = t;
      continue;
    }
    t.handled[e.kind] = n;
    const id = `tk:${e.tradeSeq}:${e.kind}:${n}`;
    const action = ACTION_FOR[e.kind];
    if (e.kind === "exit_started" || e.kind === "closed") {
      // An exit is one SELL ALL: the first sign starts it, every later one continues it.
      if (t.exitTicket) {
        if (e.kind === "exit_started") {
          duplicates++; // a close was seen first: the exit has already started
          m.trades[key] = t;
          continue;
        }
        tickets.push({ id, action, event: e, continues: t.exitTicket });
      } else {
        t.exitTicket = id;
        if (e.kind === "closed") t.handled.exit_started = 1;
        tickets.push({ id, action, event: e, continues: null });
      }
    } else if (e.kind === "exit_partial" && t.exitTicket) {
      // A part sale after the exit started is part of that exit, which sells everything already.
      tickets.push({ id, action, event: e, continues: t.exitTicket });
    } else {
      tickets.push({ id, action, event: e, continues: null });
    }
    m.trades[key] = t;
  }
  const keys = Object.keys(m.trades);
  if (keys.length > MAX_TRADES) {
    for (const k of keys.sort((a, b) => Number(a) - Number(b)).slice(0, keys.length - MAX_TRADES)) delete m.trades[k];
  }
  return { tickets, memory: m, duplicates };
}
