// Who may start a new plan (the Worker variable PLAN_OPEN; contract.ts). "1": every signed-in wallet. A comma-separated
// list of wallet addresses: only those (so the owner can try a plan alone). Unset or anything else: nobody. Entries that
// aren't wallet addresses are ignored; nothing but exactly "1" ever opens plans to all. Existing plans never depend on
// it: sells, withdrawals and every money control work whatever it says.

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Whether `wallet` may start a new plan under the PLAN_OPEN setting `setting`. */
export function planOpenFor(setting: string | undefined, wallet: string): boolean {
  if (setting === undefined) return false;
  const s = setting.trim();
  if (s === "1") return true;
  const listed = new Set(
    s
      .split(",")
      .map((x) => x.trim())
      .filter((x) => ADDRESS.test(x)),
  );
  return ADDRESS.test(wallet) && listed.has(wallet);
}

/** Whether PLAN_OPEN opens new plans to every signed-in wallet (exactly "1"), as the public facts say before a sign-in. */
export function planOpenToAll(setting: string | undefined): boolean {
  return setting !== undefined && setting.trim() === "1";
}

/** Whether the Worker variable PLAN_BUYS_STOPPED stops new buys for every plan: exactly "1" (spaces around it allowed).
 * Unset or anything else: plans buy as their rules say. It stops buys only: sells, stop-losses, withdrawals, removing the
 * key, the fee SOL's return and every other money control go on, and Follow Breakout never reads it. No deploy needed. */
export function planBuysStopped(setting: string | undefined): boolean {
  return setting !== undefined && setting.trim() === "1";
}

/** The plan account cap from the Worker variable PLAN_ACCOUNT_CAP (a whole number, 0 or more); unset or not a whole
 * number: PLAN_ACCOUNT_CAP_DEFAULT. Changing the variable needs no deploy. */
export function planAccountCap(setting: string | undefined, fallback: number): number {
  const s = (setting ?? "").trim();
  return /^\d{1,6}$/.test(s) ? Number(s) : fallback;
}

/** Who holds a seat under the cap: confirmed (the plan account exists) or held since `at` by a setup under way. */
export type PlanSeats = Record<string, { at: number; confirmed: boolean }>;

/** The seats still held: confirmed ones, and unconfirmed ones younger than `holdMs`. Pure. */
export function liveSeats(seats: PlanSeats, now: number, holdMs: number): PlanSeats {
  return Object.fromEntries(Object.entries(seats).filter(([, s]) => s.confirmed || now - s.at < holdMs));
}

/** A seat for `owner`: one it holds already (refreshed), or a free one under `cap`. Pure: returns the new seats. */
export function claimSeat(seats: PlanSeats, owner: string, cap: number, now: number, holdMs: number): { ok: boolean; seats: PlanSeats } {
  const live = liveSeats(seats, now, holdMs);
  if (live[owner]) return { ok: true, seats: { ...live, [owner]: live[owner].confirmed ? live[owner] : { at: now, confirmed: false } } };
  if (Object.keys(live).length >= cap) return { ok: false, seats: live };
  return { ok: true, seats: { ...live, [owner]: { at: now, confirmed: false } } };
}
