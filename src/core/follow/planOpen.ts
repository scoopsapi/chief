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
