// "Change limits" in the ?mock=1 world, for both features: as the server does it, one transaction, or two when the
// buy permission doesn't fit with the removal (a plan with more than four tokens, as the fake chain has it), the
// account's limits and buy permission replaced once it lands, the owner's settings clamped to them (never raised), and
// the half-done state in between. URL switches: limfail=pending (the first part sent, not confirmed), limfail=late (the
// first part sent, not confirmed, then it lands a second later: the server's state turns half done), limfail=half (the
// removal lands, then the new permission can't be built: the page's half-done state), limfail=two (two parts even for
// Breakout), limfail=refused (the server refuses before anything is signed), limfail=settle (one transaction, sent and
// not confirmed, landing a second later).
import { limitsRefusal, type ChainLimits, type FollowState, type PlanState } from "../../core/follow/contract";
import { clampSettings } from "../../core/follow/rules";
import type { FollowFail, FollowSent, TokenChangeStep } from "../live/types";
import { fakeB58 } from "./follow";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mode = () => new URLSearchParams(location.search).get("limfail");
let halfFailedOnce = false;

export async function mockChangeLimits<S extends FollowState | PlanState>(read: () => S | null, patch: (f: (s: S) => S) => void, limits: ChainLimits, onStep: (s: TokenChangeStep) => void): Promise<{ parts: FollowSent[]; of: number }> {
  const s = read();
  const a = s?.account;
  const buildFail = (msg: string) => Object.assign(new Error(msg), { stage: "build", notSent: true }) as FollowFail;
  if (!s || !a) throw buildFail("There is no account yet. Nothing was signed.");
  const half = s.limitsChange ?? null;
  if (half && (half.usdcDailyCapUsd !== limits.usdcDailyCapUsd || half.perSwapMaxUsd !== limits.perSwapMaxUsd))
    throw buildFail(`a limits change is half done: finish it first with the same numbers ($${half.perSwapMaxUsd.toFixed(2)} a swap, $${half.usdcDailyCapUsd.toFixed(2)} a day); no buys until it is`);
  if (!half) {
    if (mode() === "refused") throw buildFail("the server refused it before anything was signed (sample data)");
    const why = limitsRefusal(a.feature, a, limits);
    if (why) throw buildFail(why);
  }
  const step = async (part: number, of: number) => {
    onStep({ part, of, step: { kind: "build" } });
    await sleep(200);
    onStep({ part, of, step: { kind: "wallet", n: 1, of: 1 } });
    await sleep(250);
    onStep({ part, of, step: { kind: "send" } });
    await sleep(300);
  };
  const landed = () =>
    patch((x) =>
      x.account
        ? ({
            ...x,
            account: { ...x.account, ...limits, buyPolicy: fakeB58(`buy-policy:${limits.usdcDailyCapUsd}:${limits.perSwapMaxUsd}:${Date.now()}`) },
            settings: clampSettings(x.settings, limits),
            limitsChange: null,
          } as S)
        : x,
    );
  const sig = (seed: string) => fakeB58(`limits-sig:${seed}:${Date.now()}`, 88);
  // Half done: only the new permission is left to sign (one transaction).
  if (half) {
    await step(1, 1);
    landed();
    return { parts: [{ signatures: [sig("create")] }], of: 1 };
  }
  const two = mode() === "two" || mode() === "half" || mode() === "pending" || mode() === "late" || (a.buyMints ?? []).length > 4;
  if (!two) {
    await step(1, 1);
    // settle: sent, not confirmed; it lands a second later (the server's state settles at its next reload).
    if (mode() === "settle") {
      patch((x) => ({ ...x, pendingChange: "limits" }) as S);
      setTimeout(() => {
        landed();
        patch((x) => ({ ...x, pendingChange: null }) as S);
      }, 1_000);
      return { parts: [{ signatures: [sig("both")], pending: true }], of: 1 };
    }
    landed();
    return { parts: [{ signatures: [sig("both")] }], of: 1 };
  }
  const parts: FollowSent[] = [];
  for (let part = 1; part <= 2; part++) {
    if (part === 2 && mode() === "half" && !halfFailedOnce) {
      onStep({ part, of: 2, step: { kind: "build" } });
      await sleep(200);
      halfFailedOnce = true;
      return { parts, of: 2 }; // the removal landed; the new permission wasn't built
    }
    await step(part, 2);
    const sent: FollowSent = { signatures: [sig(`part-${part}`)], ...(part === 1 && (mode() === "pending" || mode() === "late") ? { pending: true } : {}) };
    parts.push(sent);
    if (sent.pending) {
      patch((x) => ({ ...x, pendingChange: "limits" }) as S);
      // late: Solana confirms the removal a moment later; the next refresh shows the change half done.
      if (mode() === "late") setTimeout(() => patch((x) => ({ ...x, pendingChange: null, limitsChange: { ...limits, removedAt: new Date().toISOString() } }) as S), 1_000);
      break;
    }
    if (part === 1) patch((x) => ({ ...x, limitsChange: { ...limits, removedAt: new Date().toISOString() } }) as S);
    else landed();
  }
  return { parts, of: 2 };
}
