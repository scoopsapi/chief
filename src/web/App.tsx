import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { ChiefProvider } from "./live/ChiefProvider";
import type { ViewKind } from "./live/types";
import { Landing } from "./ui/Landing";
import { WalletView } from "./ui/WalletView";
// The receipt page loads only when a /r/ link is opened.
const Receipt = lazy(() => import("./ui/Receipt").then((m) => ({ default: m.Receipt })));
import { PhoneQR } from "./ui/PhoneQR";
import { CgAttribution, PoweredByCoinGecko, useView, ViewProvider } from "./ui/shared";
import { fetchMe } from "./api";
import { connect, errorText, onWalletsChange, signIn, solanaWallets, type Signer, type Wallet } from "./wallet";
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

function Header({ route, onHome, onTheme }: { route: Route; onHome: () => void; onTheme: () => void }) {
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

export function App() {
  const [me, setMe] = useState<string | null>(null);
  const [route, setRoute] = useState<Route>(() => readRoute(null));
  const [receipt, setReceipt] = useState<ReceiptRoute>(() => readReceipt());
  const [wallets, setWallets] = useState<Wallet[]>(() => solanaWallets());
  const [, cycleTheme] = useTheme();
  const signer = useRef<Signer | null>(null);
  const [signingIn, setSigningIn] = useState<string | null>(null);
  const [signInError, setSignInError] = useState<string | null>(null);
  const [picker, setPicker] = useState<{ resolve: (w: Wallet | null) => void } | null>(null);

  useEffect(() => {
    const off = onWalletsChange(setWallets);
    if (!FORCE_MOCK) fetchMe().then(setMe);
    const onPop = () => {
      setRoute(readRoute(me));
      setReceipt(readReceipt());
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
    if (r) {
      p.set("w", r.wallet);
      if (r.kind === "own") p.set("k", "own");
    }
    const qs = p.toString();
    history.pushState(null, "", `/${qs ? `?${qs}` : ""}`);
    setRoute(r);
    setReceipt(null);
    scrollTo(0, 0);
  }, []);

  async function doSignIn(w: Wallet) {
    setSignInError(null);
    setSigningIn(w.name);
    try {
      const s = await signIn(w);
      signer.current = s;
      setMe(s.address);
      go({ wallet: s.address, kind: "own" });
    } catch (e) {
      setSignInError(`Sign-in failed: ${errorText(e)}`);
    } finally {
      setSigningIn(null);
    }
  }

  // Signing a card needs a connected wallet; after a reload the session cookie remains but the wallet object does not.
  const getSigner = useCallback(async (): Promise<Signer> => {
    if (signer.current) return signer.current;
    const list = solanaWallets();
    if (list.length === 0) throw new Error("No Solana wallet in this browser. Open this page inside Phantom or Solflare.");
    const w = list.length === 1 ? list[0]! : await new Promise<Wallet | null>((resolve) => setPicker({ resolve }));
    setPicker(null);
    if (!w) throw new Error("No wallet chosen.");
    const s = await connect(w);
    if (route && s.account.address !== route.wallet) throw new Error(`${w.name} shared ${shortAddr(s.account.address)}, but this inbox belongs to ${shortAddr(route.wallet)}.`);
    signer.current = s;
    return s;
  }, [route]);

  return (
    <ViewProvider>
      <Header route={route} onHome={() => go(null)} onTheme={cycleTheme} />
      {receipt ? (
        <Suspense fallback={<main id="main" className="receipt" aria-busy="true" />}>
          <Receipt agentName={receipt.agentName} runId={receipt.runId} tx={receipt.tx} />
        </Suspense>
      ) : route ? (
        <ChiefProvider key={route.wallet} wallet={route.wallet} kind={route.kind} forceMock={FORCE_MOCK} getSigner={getSigner}>
          <WalletView me={me} />
        </ChiefProvider>
      ) : (
        <Landing wallets={wallets} me={me} onOpen={(wallet, kind) => go({ wallet, kind })} onSignIn={doSignIn} signInError={signInError} signingIn={signingIn} />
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
        </p>
        <p>
          <CgAttribution /> · Wallet data via Helius · Swaps quoted by Jupiter · Wording by Claude
        </p>
        <p className="foot-small">
          Thresholds, labels and anything marked "our rule" are Chief of Staff's own judgments, not CoinGecko's. Prices, pools and profit and loss come from CoinGecko, token accounts from
          Helius; every number links to the call it came from.
        </p>
      </footer>
    </ViewProvider>
  );
}
