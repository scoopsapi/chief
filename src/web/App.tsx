import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { ChiefProvider } from "./live/ChiefProvider";
import type { ViewKind } from "./live/types";
import { Landing } from "./ui/Landing";
import { WalletView } from "./ui/WalletView";
// The receipt page loads only when a /r/ link is opened.
const Receipt = lazy(() => import("./ui/Receipt").then((m) => ({ default: m.Receipt })));
// The Danger Zone loads only when a /danger page is opened (and shows anything only to a signed-in wallet).
const DangerZone = lazy(() => import("./ui/danger/DangerZone").then((m) => ({ default: m.DangerZone })));
import { PhoneQR } from "./ui/PhoneQR";
import { BudgetNotice, YourLimits } from "./ui/Limits";
import { CgAttribution, PoweredByCoinGecko, useView, ViewProvider } from "./ui/shared";
import { fetchMe, logout } from "./api";
import { followScenarioChanged, useMockDangerOn } from "./mock/followScenario";
import { useAccountWatch, type Mismatch } from "./live/accountWatch";
import { connect, errorText, onWalletsChange, rememberWallet, sharedAddresses, signIn, solanaWallets, type Signer, type Wallet } from "./wallet";
import { DEMO_WALLET, SAMPLE_WALLETS } from "./config";
import { isAddress, shortAddr } from "./ui/format";

type Route = { wallet: string; kind: ViewKind } | null;
type Theme = "auto" | "light" | "dark";

const params = () => new URLSearchParams(location.search);
const FORCE_MOCK = params().get("mock") === "1";

function kindOf(wallet: string, given: string | null, me: string | null): ViewKind {
  if (wallet === DEMO_WALLET) return "demo";
  if (SAMPLE_WALLETS.some((s) => s.address === wallet)) return "sample";
  if (given === "own" || wallet === me) return "own";
  return "pasted";
}

/** /r/<agentName>/<runId>?tx=<signature>: the public receipt for one run. */
type ReceiptRoute = { agentName: string; runId: string; tx: string | null } | null;
function readReceipt(): ReceiptRoute {
  const m = location.pathname.match(/^\/r\/([A-Za-z0-9-]+)\/([A-Za-z0-9_-]+)\/?$/);
  return m ? { agentName: m[1]!, runId: m[2]!, tx: params().get("tx") } : null;
}

/** The Danger Zone's pages: /danger (its home), /danger/breakout and /danger/plan. */
type DangerSub = "home" | "breakout" | "plan";
const DANGER_PATHS: Record<DangerSub, string> = { home: "/danger", breakout: "/danger/breakout", plan: "/danger/plan" };
function readDanger(): DangerSub | null {
  const m = location.pathname.match(/^\/danger(?:\/(breakout|plan))?\/?$/);
  return m ? ((m[1] as DangerSub | undefined) ?? "home") : null;
}

/**
 * Whether the header shows the Danger Zone link: for every signed-in wallet (a plan is open to anyone; the home shows
 * Breakout only to allowlisted wallets). Under ?mock=1, only when a sample was asked for (dz= or plan=) or on /danger,
 * so the plain mock pages stay as they were.
 */
function useDangerLink(me: string | null): boolean {
  const mockOn = useMockDangerOn();
  return FORCE_MOCK ? mockOn : me !== null;
}

function readRoute(me: string | null): Route {
  const p = params();
  const w = p.get("w");
  return w && isAddress(w) ? { wallet: w, kind: kindOf(w, p.get("k"), me) } : null;
}

function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => (localStorage.getItem("chief-theme") as Theme) || "auto");
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "auto") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", theme);
    localStorage.setItem("chief-theme", theme);
  }, [theme]);
  const cycle = () =>
    setTheme((t) => {
      const dark = t === "dark" || (t === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
      return dark ? "light" : "dark";
    });
  return [theme, cycle];
}

function Header({ route, onHome, onTheme, onDanger }: { route: Route; onHome: () => void; onTheme: () => void; onDanger: (() => void) | null }) {
  const { sources, setSources } = useView();
  return (
    <header className="top">
      <a href="#main" className="skip">
        Skip to content
      </a>
      <button className="mark" onClick={onHome} aria-label="Chief of Staff, home">
        <span className="mark-seal" aria-hidden="true">
          C
        </span>
        <span className="mark-word">Chief of Staff</span>
      </button>
      <PoweredByCoinGecko className="top-powered" />
      <div className="top-tools">
        {onDanger && (
          <a
            className="dz-link"
            href="/danger"
            onClick={(e) => {
              e.preventDefault();
              onDanger();
            }}
          >
            Danger Zone
          </a>
        )}
        <PhoneQR />
        {route && (
          <label className="switch">
            <input type="checkbox" checked={sources} onChange={(e) => setSources(e.target.checked)} />
            <span className="switch-ui" aria-hidden="true" />
            <span className="switch-label">
              <span className="sl-long">Show the sources</span>
              <span className="sl-short">Sources</span>
            </span>
          </label>
        )}
        <button className="icon-btn" onClick={onTheme} aria-label="Switch light or dark theme" title="Light / dark">
          <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 3a9 9 0 1 0 9 9 7 7 0 0 1-9-9Z" fill="currentColor" />
          </svg>
        </button>
      </div>
    </header>
  );
}

type Prompt = { wallet: Wallet; address: string | null; inbox?: string };

/** "Sign in as …" when the wallet's account is not the signed-in one; "Switch to …" when Sign found another account. */
function AccountPrompt(props: { prompt: Prompt | null; signingIn: string | null; error: string | null; onSignIn: (w: Wallet) => void; onSwitch: (p: Prompt) => void; onDismiss: () => void }) {
  const p = props.prompt;
  if (!p) return null;
  const who = p.address ? shortAddr(p.address) : null;
  return (
    <div className="acct" role="status" aria-live="polite">
      <div className="acct-in">
        <p className="acct-text">
          {p.inbox && who ? (
            <>
              Your wallet is on <strong className="mono">{who}</strong> now, but this inbox belongs to <span className="mono">{shortAddr(p.inbox)}</span>.
            </>
          ) : who ? (
            <>
              {p.wallet.name} is on <strong className="mono">{who}</strong>. You are viewing it read-only; sign in as it to see its own agent and sign its cards.
            </>
          ) : (
            <>{p.wallet.name} switched to an account this page has not seen. You were signed out; connect to continue.</>
          )}
        </p>
        <div className="acct-actions">
          {p.inbox && p.address ? (
            <button className="btn btn-primary btn-small" onClick={() => props.onSwitch(p)}>
              Switch to {who}
            </button>
          ) : (
            <button className="btn btn-primary btn-small" onClick={() => props.onSignIn(p.wallet)} disabled={props.signingIn !== null}>
              {props.signingIn ? "Check your wallet…" : who ? `Sign in as ${who}` : `Connect ${p.wallet.name}`}
            </button>
          )}
          <button className="btn btn-link btn-small" onClick={props.onDismiss}>
            Not now
          </button>
        </div>
        {props.error && <p className="err">{props.error}</p>}
      </div>
    </div>
  );
}

export function App() {
  const [me, setMe] = useState<string | null>(null);
  const [route, setRoute] = useState<Route>(() => readRoute(null));
  const [receipt, setReceipt] = useState<ReceiptRoute>(() => readReceipt());
  const [danger, setDanger] = useState<DangerSub | null>(readDanger);
  const [wallets, setWallets] = useState<Wallet[]>(() => solanaWallets());
  const [, cycleTheme] = useTheme();
  const signer = useRef<Signer | null>(null);
  const [signingIn, setSigningIn] = useState<string | null>(null);
  const [signInError, setSignInError] = useState<string | null>(null);
  const [picker, setPicker] = useState<{ resolve: (w: Wallet | null) => void } | null>(null);
  const [meKnown, setMeKnown] = useState(FORCE_MOCK);
  // Shown when the wallet is on another account than the session: sign in as it (a tap), or switch to it first.
  const [prompt, setPrompt] = useState<{ wallet: Wallet; address: string | null; inbox?: string } | null>(null);

  // The session, once per load: after a sign-out the page keeps me = null even if an old cookie lingers.
  useEffect(() => {
    if (FORCE_MOCK) return;
    fetchMe().then((a) => {
      setMe(a);
      setMeKnown(true);
    });
  }, []);

  useEffect(() => {
    const off = onWalletsChange(setWallets);
    const onPop = () => {
      setRoute(readRoute(me));
      setReceipt(readReceipt());
      setDanger(readDanger());
    };
    addEventListener("popstate", onPop);
    return () => {
      off();
      removeEventListener("popstate", onPop);
    };
  }, [me]);

  // Signed in as the wallet on screen: it is yours, so watch your own agent rather than a read-only peek.
  useEffect(() => {
    if (me && route && route.wallet === me && route.kind !== "own") setRoute({ wallet: me, kind: "own" });
  }, [me, route]);

  const go = useCallback((r: Route) => {
    const p = new URLSearchParams();
    if (FORCE_MOCK) p.set("mock", "1");
    // The Danger Zone mocks' samples stay with the sample-data switch.
    for (const k of ["dz", "plan"]) {
      const v = params().get(k);
      if (FORCE_MOCK && v) p.set(k, v);
    }
    if (r) {
      p.set("w", r.wallet);
      if (r.kind === "own") p.set("k", "own");
    }
    const qs = p.toString();
    history.pushState(null, "", `/${qs ? `?${qs}` : ""}`);
    setRoute(r);
    setReceipt(null);
    setDanger(null);
    followScenarioChanged();
    scrollTo(0, 0);
  }, []);

  // To a Danger Zone page, keeping the sample-data switch and its samples when they are on.
  const goDanger = useCallback((sub: DangerSub = "home") => {
    const p = new URLSearchParams();
    if (FORCE_MOCK) {
      p.set("mock", "1");
      for (const k of ["dz", "plan"]) {
        const v = params().get(k);
        if (v) p.set(k, v);
      }
    }
    const qs = p.toString();
    history.pushState(null, "", `${DANGER_PATHS[sub]}${qs ? `?${qs}` : ""}`);
    setRoute(null);
    setReceipt(null);
    setDanger(sub);
    followScenarioChanged();
    scrollTo(0, 0);
  }, []);
  const dangerLink = useDangerLink(me);

  // The wallet is on another account than the session: end the session (no silent sign-in, that needs a tap), forget
  // the signer, and show the account the wallet is on now, with a "Sign in as …" prompt.
  const switchTo = useCallback(
    async (m: Mismatch) => {
      signer.current = null;
      setMe(null);
      setPrompt({ wallet: m.wallet, address: m.address });
      await logout();
      if (m.address) go({ wallet: m.address, kind: "pasted" });
      else {
        // The account it switched to is unknown: the wallet on screen is no longer "yours" in this session.
        setRoute((r) => (r && r.kind === "own" ? { ...r, kind: "pasted" } : r));
        const p = new URLSearchParams(location.search);
        if (p.get("k") === "own") {
          p.delete("k");
          history.replaceState(null, "", `/?${p.toString()}`);
        }
      }
    },
    [go],
  );
  const connected = useAccountWatch({ me, meKnown, wallets, enabled: !FORCE_MOCK, onMismatch: switchTo });

  async function doSignOut() {
    signer.current = null;
    setPrompt(null);
    setMe(null);
    await logout();
  }

  async function doSignIn(w: Wallet) {
    setSignInError(null);
    setSigningIn(w.name);
    try {
      const s = await signIn(w);
      signer.current = s;
      rememberWallet(w);
      setPrompt(null);
      setMe(s.address);
      go({ wallet: s.address, kind: "own" });
    } catch (e) {
      setSignInError(`Sign-in failed: ${errorText(e)}`);
    } finally {
      setSigningIn(null);
    }
  }

  // Signing a card needs a connected wallet; after a reload the session cookie remains but the wallet object does not.
  // Before each Sign the account is checked again (in-app browsers may send no change event): if the wallet moved to
  // another account, the page offers to switch to it instead of signing for the wrong inbox.
  const getSigner = useCallback(async (): Promise<Signer> => {
    if (signer.current) {
      const shared = sharedAddresses(signer.current.wallet);
      const still = shared.length === 0 || shared.includes(signer.current.account.address);
      if (still && (!route || signer.current.account.address === route.wallet)) return signer.current;
      signer.current = null;
    }
    const list = solanaWallets();
    if (list.length === 0) throw new Error("No Solana wallet in this browser. Open this page inside Phantom or Solflare.");
    const w = list.length === 1 ? list[0]! : await new Promise<Wallet | null>((resolve) => setPicker({ resolve }));
    setPicker(null);
    if (!w) throw new Error("No wallet chosen.");
    const s = await connect(w);
    if (route && s.account.address !== route.wallet) {
      setPrompt({ wallet: w, address: s.account.address, inbox: route.wallet });
      throw new Error(`${w.name} is on ${shortAddr(s.account.address)} now, not ${shortAddr(route.wallet)}. Nothing was signed; switch at the top of the page to see that wallet.`);
    }
    rememberWallet(w);
    signer.current = s;
    return s;
  }, [route]);

  return (
    <ViewProvider>
      <Header route={route} onHome={() => go(null)} onTheme={cycleTheme} onDanger={dangerLink ? () => goDanger("home") : null} />
      <AccountPrompt
        prompt={!route ? null : (prompt ?? (connected && route.wallet === connected.address && me !== connected.address ? { wallet: connected.wallet, address: connected.address } : null))}
        signingIn={signingIn}
        error={signInError}
        onSignIn={doSignIn}
        onSwitch={(p) => switchTo({ wallet: p.wallet, address: p.address })}
        onDismiss={() => setPrompt(null)}
      />
      {!FORCE_MOCK && <BudgetNotice />}
      {danger ? (
        <Suspense fallback={<main id="main" className="danger" aria-busy="true" />}>
          <DangerZone sub={danger} me={me} meKnown={meKnown} mock={FORCE_MOCK} getSigner={getSigner} onOpen={goDanger} />
        </Suspense>
      ) : receipt ? (
        <Suspense fallback={<main id="main" className="receipt" aria-busy="true" />}>
          <Receipt agentName={receipt.agentName} runId={receipt.runId} tx={receipt.tx} />
        </Suspense>
      ) : route && !meKnown && route.kind === "pasted" ? (
        // Until the session is known, a wallet that may be yours is not opened as a read-only peek (which could start
        // a run under the wrong agent); /api/me answers in a moment.
        <main id="main" className="wallet-view" aria-busy="true">
          <div className="skeleton" aria-hidden="true" />
        </main>
      ) : route ? (
        <ChiefProvider key={`${route.wallet}#${me && route.wallet === me ? "own" : route.kind}`} wallet={route.wallet} kind={me && route.wallet === me ? "own" : route.kind} forceMock={FORCE_MOCK} getSigner={getSigner}>
          <WalletView me={me} />
        </ChiefProvider>
      ) : (
        <Landing wallets={wallets} me={me} onOpen={(wallet, kind) => go({ wallet, kind })} onSignIn={doSignIn} onSignOut={doSignOut} signInError={signInError} signingIn={signingIn} />
      )}
      {picker && (
        <div className="scrim" role="dialog" aria-modal="true" aria-labelledby="pick-h">
          <div className="sheet">
            <h2 id="pick-h" className="panel-h">
              Which wallet signs?
            </h2>
            <div className="wallet-btns">
              {wallets.map((w) => (
                <button key={w.name} className="btn btn-wallet" onClick={() => picker.resolve(w)} autoFocus={w === wallets[0]}>
                  {w.icon && <img src={w.icon} alt="" width={20} height={20} />} {w.name}
                </button>
              ))}
            </div>
            <button className="btn btn-link" onClick={() => picker.resolve(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      <footer className="foot">
        <p className="foot-powered">
          <PoweredByCoinGecko />
          <a className="built-by" href="https://bumpwise.dev" target="_blank" rel="noreferrer">
            <img src="/bumpwise-logo.png" alt="" width={16} height={16} />
            <span>Built by Bumpwise Traders</span>
          </a>
        </p>
        <p>
          <CgAttribution /> · Wallet data via Helius · Swaps quoted by Jupiter · Wording by Claude
        </p>
        {!FORCE_MOCK && <YourLimits me={me} />}
        <p className="foot-small">
          Thresholds, labels and anything marked "our rule" are Chief of Staff's own judgments, not CoinGecko's. Prices, pools and profit and loss come from CoinGecko, token accounts from
          Helius; every number links to the call it came from.
        </p>
      </footer>
    </ViewProvider>
  );
}
