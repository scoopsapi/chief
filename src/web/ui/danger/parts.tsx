// Small pieces the Danger Zone page shares: money and time formats, Solscan links, the "Are you sure?" step, the
// signing progress line and the honest outcome of a sign-and-send.
import type { ReactNode } from "react";
import { SETUP_STEPS } from "../../../core/follow/contract";
import type { FollowFail, FollowSent, FollowStep } from "../../live/types";
import { solscanAccount, solscanTx } from "../../config";
import { shortAddr } from "../format";
import { errorText } from "../../wallet";

/** "$5.00", "−$1.18", "$1,250". */
export function money(n: number): string {
  const a = Math.abs(n);
  return `${n < 0 ? "−" : ""}$${a < 1000 ? a.toFixed(2) : Math.round(a).toLocaleString("en-US")}`;
}
/** "+$0.71", "−$1.18". */
export const signedMoney = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${money(Math.abs(n))}`;
/** "+14.2%", "−23.6%". */
export const signedPct = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(1)}%`;
export const when = (iso: string) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
export const tone = (n: number | null) => (n === null ? "" : n > 0 ? "dz-up" : n < 0 ? "dz-down" : "");

/** A token amount from its raw units, for display only. */
export function uiAmount(raw: string, decimals: number): string {
  let n: number;
  try {
    n = Number(BigInt(raw)) / 10 ** decimals;
  } catch {
    return raw;
  }
  return n >= 1000 ? Math.round(n).toLocaleString("en-US") : n >= 1 ? n.toLocaleString("en-US", { maximumFractionDigits: 4 }) : n.toPrecision(4);
}

/** A typed amount in raw units, never more precise than the token allows; null when it isn't a positive number. */
export function toRaw(text: string, decimals: number): string | null {
  const t = text.trim();
  if (!/^\d*(\.\d*)?$/.test(t) || t === "" || t === ".") return null;
  const [whole, frac = ""] = t.split(".");
  const raw = BigInt(whole || "0") * 10n ** BigInt(decimals) + BigInt((frac + "0".repeat(decimals)).slice(0, decimals) || "0");
  return raw > 0n ? raw.toString() : null;
}

export function Tx({ sig, children }: { sig: string; children?: ReactNode }) {
  return (
    <a href={solscanTx(sig)} target="_blank" rel="noreferrer" className="mono" title={sig}>
      {children ?? `${sig.slice(0, 6)}… ↗`}
    </a>
  );
}

export function Addr({ a, n = 4 }: { a: string; n?: number }) {
  return (
    <a href={solscanAccount(a)} target="_blank" rel="noreferrer" className="mono" title={a}>
      {shortAddr(a, n)} ↗
    </a>
  );
}

/** The "Are you sure?" step: what will happen, then Yes or Go back. */
export function AreYouSure(props: { label: string; children: ReactNode; yes: string; onYes: () => void; onBack: () => void; busy?: boolean; disabled?: boolean; step?: FollowStep | null }) {
  return (
    <div className="pick confirm dz-confirm" role="alertdialog" aria-label={`Are you sure? ${props.label}`}>
      <p className="pick-q">Are you sure?</p>
      {props.children}
      {props.step && <StepLine step={props.step} />}
      <div className="card-actions">
        <button className="btn btn-primary" disabled={props.busy || props.disabled} onClick={props.onYes}>
          {props.yes}
        </button>
        <button className="btn btn-ghost" disabled={props.busy} onClick={props.onBack}>
          Go back
        </button>
      </div>
    </div>
  );
}

export function StepLine({ step }: { step: FollowStep }) {
  const text = step.kind === "build" ? "Building the transaction…" : step.kind === "wallet" ? (step.of > 1 ? `Check your wallet: sign ${step.n} of ${step.of}…` : "Check your wallet to sign…") : "Sending and waiting for Solana to confirm…";
  return (
    <p className="sign-step" role="status">
      {text}
    </p>
  );
}

/** What a failed sign-and-send means for the money, in plain words. "Nothing left your wallet" only on the server's notSent. */
export function failureText(e: unknown): { head: string; why: string } {
  const f = e as FollowFail;
  const t = failureWords(f, errorText(e));
  // A setup step says which one failed; the wallet's or Solana's own words follow.
  return f.setupStep ? { head: `Step ${f.setupStep} of ${f.progress?.steps ?? SETUP_STEPS}: ${t.head}`, why: t.why } : t;
}

function failureWords(f: FollowFail, msg: string): { head: string; why: string } {
  const cancelled = /user rejected|rejected the request|declined|cancel/i.test(msg);
  if (f.stage === "build") return { head: "Not built: nothing was signed or sent", why: msg };
  if (f.stage === "wallet") return cancelled ? { head: "Cancelled in your wallet: nothing was sent", why: "You cancelled it in your wallet." } : { head: "Not signed: nothing was sent", why: msg };
  if (f.stage === "send" && f.notSent) return { head: "Not sent: nothing left your wallet", why: msg };
  if (f.stage === "send" && f.maybeSent) return { head: "Not confirmed: check your wallet's activity", why: `${msg} It may have gone out: look at the account on Solscan before trying again.` };
  return { head: "Something went wrong", why: msg };
}

export function Failure({ error }: { error: unknown }) {
  const t = failureText(error);
  return (
    <div className="notsent" role="alert">
      <p className="notsent-h">{t.head}</p>
      <p className="notsent-why">{t.why}</p>
    </div>
  );
}

/** A send that answered: confirmed, or (answer lost) possibly sent, never shown as success. */
export function Sent({ sent, what, onClose }: { sent: FollowSent; what: string; onClose?: () => void }) {
  const caution = sent.unknown || sent.pending || sent.failed;
  const head = sent.failed ? "It reached Solana but failed: nothing changed" : sent.unknown ? "We couldn't confirm it went out" : sent.pending ? "Sent: waiting for Solana to confirm" : `Done: ${what}`;
  const lead = sent.failed ? "See the reason on Solscan: " : sent.unknown ? "It may have gone through. Check each transaction on Solscan before trying again: " : sent.pending ? "Check it on Solscan before doing it again: " : "On Solscan: ";
  return (
    <div className={`trade done${caution ? " unknown" : ""}`} role="status">
      <p className="trade-h">{head}</p>
      <p className="trade-line">
        {lead}
        {sent.signatures.map((s, i) => (
          <span key={s}>
            {i > 0 && ", "}
            <Tx sig={s} />
          </span>
        ))}
      </p>
      {onClose && (
        <div className="card-actions">
          <button className="btn btn-ghost" onClick={onClose}>
            Close
          </button>
        </div>
      )}
    </div>
  );
}

/** The start page, keeping the sample-data switch when it is on. */
export const homeHref = () => (new URLSearchParams(location.search).get("mock") === "1" ? "/?mock=1" : "/");

/** Raw units as an exact decimal string ("1873.420113"), so "all of it" withdraws exactly what is held. */
export function rawToText(raw: string, decimals: number): string {
  const r = BigInt(raw);
  const d = 10n ** BigInt(decimals);
  const frac = (r % d).toString().padStart(decimals, "0").replace(/0+$/, "");
  return frac ? `${r / d}.${frac}` : `${r / d}`;
}
