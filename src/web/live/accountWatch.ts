// Keeps the page honest about which account the wallet is on. The session cookie names the account that signed in;
// if the wallet switches accounts (Phantom's account menu, say), the page must not keep showing the old one.
// Sources of truth, in order: the wallet's change event, a re-check on load (one silent connect when a session exists)
// and a re-check whenever the page comes back into view (focus, visibility). Each compares with /api/me.
import { useCallback, useEffect, useRef, useState } from "react";
import { onAccountsChange, rememberedWallet, sharedAddresses, silentAccounts, type Wallet } from "../wallet";

/** The wallet now shows `address` (null: an account it has not shared with this page) instead of the signed-in one. */
export type Mismatch = { wallet: Wallet; address: string | null };
/** The account the wallet currently shares with this page, signed in or not. */
export type Connected = { wallet: Wallet; address: string } | null;

/** The wallet to watch: the one last used to sign in here, else the only wallet sharing an account. */
function watched(wallets: Wallet[]): Wallet | null {
  const name = rememberedWallet();
  const remembered = name ? wallets.find((w) => w.name === name) : undefined;
  if (remembered) return remembered;
  const sharing = wallets.filter((w) => w.accounts.length > 0);
  return sharing.length === 1 ? sharing[0]! : null;
}

export function useAccountWatch(opts: { me: string | null; meKnown: boolean; wallets: Wallet[]; enabled: boolean; onMismatch: (m: Mismatch) => void }): Connected {
  const { me, meKnown, wallets, enabled, onMismatch } = opts;
  const [connected, setConnected] = useState<Connected>(null);
  const silentDone = useRef(false);
  const mismatchRef = useRef(onMismatch);
  mismatchRef.current = onMismatch;

  const evaluate = useCallback(
    (changed?: { wallet: Wallet; addresses: string[] }, afterSilentCheck = false) => {
      if (!enabled) return;
      const w = changed?.wallet ?? watched(wallets);
      const addresses = changed?.addresses ?? (w ? sharedAddresses(w) : []);
      setConnected(w && addresses[0] ? { wallet: w, address: addresses[0] } : null);
      if (!me || !w) return;
      // Fine if any wallet still shares the signed-in account (two wallets installed, each on its own account).
      if (wallets.some((x) => sharedAddresses(x).includes(me)) || addresses.includes(me)) return;
      // No shared account: fine before we have asked the wallet; after a change event, or after asking the wallet
      // silently and hearing no account back (disconnected, or switched), the session no longer matches: sign out.
      if (addresses.length === 0 && !changed && !afterSilentCheck) return;
      mismatchRef.current({ wallet: w, address: addresses[0] ?? null });
    },
    [enabled, me, wallets],
  );

  // Change events from every wallet; only the watched one (or a lone sharer) can trigger a sign-out.
  useEffect(() => {
    if (!enabled) return;
    const offs = wallets.map((w) =>
      onAccountsChange(w, (addresses) => {
        const target = watched(wallets);
        if (target && target !== w) return;
        evaluate({ wallet: w, addresses: addresses ?? sharedAddresses(w) });
      }),
    );
    return () => offs.forEach((off) => off());
  }, [enabled, wallets, evaluate]);

  // On load: once the session is known, ask silently which account the wallet is on (only if there is a session).
  useEffect(() => {
    if (!enabled || !meKnown) return;
    const w = watched(wallets) ?? (wallets.length === 1 ? wallets[0]! : null);
    if (me && w && w.accounts.length === 0 && !silentDone.current) {
      silentDone.current = true;
      silentAccounts(w).then((addresses) => (addresses.length ? evaluate({ wallet: w, addresses }) : evaluate(undefined, true)));
      return;
    }
    evaluate();
  }, [enabled, meKnown, me, wallets, evaluate]);

  // Back in view (the owner may have switched accounts inside the wallet app meanwhile).
  useEffect(() => {
    if (!enabled) return;
    const check = () => document.visibilityState === "visible" && evaluate();
    addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [enabled, evaluate]);

  return connected;
}
