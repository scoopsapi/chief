// The signed push from Bumpwise: `POST /api/follow/events`. Checked exactly as the contract says, with WebCrypto's
// Ed25519 (available in Workers and in Node): the signature over PUSH_DOMAIN + the raw body, by the key named in the
// body and held as a Worker variable; a fresh sentAt; Breakout's events only; ledger numbers strictly above the last
// one accepted and rising within the push; size and count limits. Anything else is refused with a reason and changes
// nothing (the caller records the new ledger number only when this says ok).
import { getBase58Encoder } from "@solana/kit";
import { FOLLOW_TRADER, PUSH_DOMAIN, PUSH_MAX_AGE_S, PUSH_MAX_BYTES, PUSH_MAX_EVENTS, type FollowEvent, type FollowEventKind, type SignedPush } from "./contract";

/** At most this many pushes reach the signature check per minute (more are refused before any work). */
export const PUSH_RATE_PER_MIN = 60;
/** Refused (unverified) pushes answered with their own error a minute; past this, 429. They never count toward
 * PUSH_RATE_PER_MIN, so they can't use up Bumpwise's allowance. */
export const BAD_PUSHES_PER_MIN = 30;
/** Pushes one address may send a minute before anything is checked (Bumpwise sends far fewer). */
export const IP_PUSHES_PER_MIN = 120;

const KINDS: readonly FollowEventKind[] = ["opened", "entry_added", "plan_changed", "exit_started", "exit_partial", "closed", "paused", "resumed"];
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export type PushKey = { keyId: string; publicKey: Uint8Array };
export type PushVerdict = { ok: true; push: SignedPush; lastLedgerSeq: number } | { ok: false; status: number; why: string };

/** The Worker variables, read once: FOLLOW_PUSH_KEY_ID and FOLLOW_PUSH_PUBKEY (base58, 32 bytes). Null when unset or bad. */
export function pushKeyFrom(keyId: string | undefined, pubkey: string | undefined): PushKey | null {
  if (!keyId || !pubkey) return null;
  try {
    const bytes = Uint8Array.from(getBase58Encoder().encode(pubkey.trim()));
    return bytes.length === 32 ? { keyId: keyId.trim(), publicKey: bytes } : null;
  } catch {
    return null;
  }
}

function fromBase64(s: string): Uint8Array<ArrayBuffer> | null {
  try {
    const bin = atob(s.trim());
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

const finiteOrNull = (v: unknown) => v === null || (typeof v === "number" && Number.isFinite(v));
const isoOk = (v: unknown) => typeof v === "string" && v.length <= 40 && Number.isFinite(Date.parse(v));

/** One pushed event's shape, or why not. */
function eventProblem(e: FollowEvent): string | null {
  if (!e || typeof e !== "object") return "an event is not an object";
  if (e.v !== 1) return "an event has an unknown version";
  if (e.source !== "push") return "an event does not say it came from the push";
  if (e.trader !== FOLLOW_TRADER) return "an event is not Breakout's";
  if (typeof e.ledgerSeq !== "number" || !Number.isSafeInteger(e.ledgerSeq) || e.ledgerSeq <= 0) return "an event has no ledger number";
  if (e.id !== `push:${e.ledgerSeq}`) return "an event's id does not match its ledger number";
  if (typeof e.tradeSeq !== "number" || !Number.isSafeInteger(e.tradeSeq) || e.tradeSeq <= 0) return "an event has no trade number";
  if (!KINDS.includes(e.kind)) return "an event has an unknown kind";
  if (!isoOk(e.at)) return "an event has no time";
  if (typeof e.mint !== "string" || !BASE58.test(e.mint)) return "an event's token is not a Solana address";
  if (e.symbol !== null && (typeof e.symbol !== "string" || e.symbol.length > 32)) return "an event's symbol is malformed";
  if (!finiteOrNull(e.priceUsd) || !finiteOrNull(e.traderPaidUsd) || !finiteOrNull(e.sharePct)) return "an event has a malformed number";
  if (e.sharePct !== null && (e.sharePct <= 0 || e.sharePct > 100)) return "an event's share is outside 0 to 100";
  if (e.kind === "exit_partial" && e.sharePct === null) return "a part sale has no share";
  if (e.plan !== null) {
    const p = e.plan;
    if (typeof p !== "object" || !finiteOrNull(p.stopUsd) || !finiteOrNull(p.targetUsd) || !finiteOrNull(p.trailBps) || !(p.exitBy === null || isoOk(p.exitBy))) return "an event's plan is malformed";
  }
  if (e.exitReason !== null && (typeof e.exitReason !== "string" || e.exitReason.length > 60)) return "an event's exit reason is malformed";
  return null;
}

/**
 * Checks a push. `raw` is the request body exactly as received; `signature` the x-chief-signature header;
 * `lastLedgerSeq` the highest ledger number accepted so far. On ok, `lastLedgerSeq` is the new highest.
 */
export async function verifyPush(raw: Uint8Array, signature: string | null, key: PushKey | null, lastLedgerSeq: number, nowMs = Date.now()): Promise<PushVerdict> {
  if (!key) return { ok: false, status: 503, why: "the push is not set up here" };
  if (raw.length > PUSH_MAX_BYTES) return { ok: false, status: 413, why: "the push is too large" };
  const sig = signature ? fromBase64(signature) : null;
  if (!sig || sig.length !== 64) return { ok: false, status: 401, why: "the push carries no valid signature" };
  let good = false;
  try {
    const pub = await crypto.subtle.importKey("raw", new Uint8Array(key.publicKey), { name: "Ed25519" }, false, ["verify"]);
    const domain = new TextEncoder().encode(PUSH_DOMAIN);
    const signed = new Uint8Array(domain.length + raw.length);
    signed.set(domain, 0);
    signed.set(raw, domain.length);
    good = await crypto.subtle.verify({ name: "Ed25519" }, pub, sig, signed);
  } catch {
    good = false;
  }
  if (!good) return { ok: false, status: 401, why: "the push's signature does not verify" };
  let push: SignedPush;
  try {
    push = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)) as SignedPush;
  } catch {
    return { ok: false, status: 400, why: "the push is not JSON" };
  }
  if (!push || push.v !== 1 || !Array.isArray(push.events)) return { ok: false, status: 400, why: "the push is not a version 1 push" };
  // The key that signed must be the one the body names: a signature by one key never vouches for another key's id.
  if (push.keyId !== key.keyId) return { ok: false, status: 401, why: "the push names a key this desk does not hold" };
  const sentAt = typeof push.sentAt === "string" ? Date.parse(push.sentAt) : NaN;
  if (!Number.isFinite(sentAt) || Math.abs(nowMs - sentAt) > PUSH_MAX_AGE_S * 1000) return { ok: false, status: 409, why: "the push is not fresh" };
  if (push.events.length === 0) return { ok: false, status: 400, why: "the push holds no events" };
  if (push.events.length > PUSH_MAX_EVENTS) return { ok: false, status: 413, why: "the push holds too many events" };
  let last = lastLedgerSeq;
  for (const e of push.events) {
    const problem = eventProblem(e);
    if (problem) return { ok: false, status: 400, why: problem };
    if ((e.ledgerSeq as number) <= last) return { ok: false, status: 409, why: "an event's ledger number is not above the last one accepted (a replay)" };
    last = e.ledgerSeq as number;
  }
  return { ok: true, push, lastLedgerSeq: last };
}
