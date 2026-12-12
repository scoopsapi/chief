import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { ChiefProvider } from "./live/ChiefProvider";
import type { ViewKind } from "./live/types";
import { Home } from "./ui/Home";
import { WalletView } from "./ui/WalletView";
// The receipt page loads only when a /r/ link is opened.
const Receipt = lazy(() => import("./ui/Receipt").then((m) => ({ default: m.Receipt })));
// How Chief works: a small page for the curious, loaded when opened.
const How = lazy(() => import("./ui/How").then((m) => ({ default: m.How })));
// The Danger Zone loads only when a /danger page is opened (and shows anything only to a signed-in wallet).
const DangerZone = lazy(() => import("./ui/danger/DangerZone").then((m) => ({ default: m.DangerZone })));
import { BudgetNotice } from "./ui/Limits";
import { INSIDE, ViewProvider } from "./ui/shared";
import { AccountSheet, ConnectSheet, Footer, Header, PhoneSheet, WhichWalletSheet, type Theme } from "./ui/Chrome";
import { fetchMe, logout } from "./api";
import { followScenarioChanged, useMockDangerOn } from "./mock/followScenario";
import { useAccountWatch, type Mismatch } from "./live/accountWatch";
import { connect, errorText, onWalletsChange, rememberedWallet, rememberWallet, sharedAddresses, signIn, solanaWallets, type Signer, type Wallet } from "./wallet";
import { isDemoWallet, sampleFor } from "./config";
import { isAddress, shortAddr } from "./ui/format";

type Route = { wallet: string; kind: ViewKind } | null;

const params = () => new URLSearchParams(location.search);
const FORCE_MOCK = params().get("mock") === "1";


function kindOf(wallet: string, given: string | null, me: string | null): ViewKind {
  if (isDemoWallet(wallet)) return "demo";
  if (sampleFor(wallet)) return "sample";
  if (given === "own" || wallet === me) return "own";
  return "pasted";
}

/** /r/<agentName>/<runId>?tx=<signature>: the public receipt for one run. */
type ReceiptRoute = { agentName: string; runId: string; tx: string | null } | null;
function readReceipt(): ReceiptRoute {
  const m = location.pathname.match(/^\/r\/([A-Za-z0-9-]+)\/([A-Za-z0-9_-]+)\/?$/);
  return m ? { agentName: m[1]!, runId: m[2]!, tx: params().get("tx") } : null;
}

/** Pages of their own besides the wallet, the receipt and the Danger Zone: /how, and any address that isn't a page. */
type Page = "how" | "notfound" | null;
function readPage(): Page {
  const path = location.pathname.replace(/\/+$/, "") || "/";
  if (path === "/how") return "how";
  if (path === "/" || path === "/index.html" || readReceipt() || readDanger()) return null;
  return "notfound";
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

function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      return (localStorage.getItem("chief-theme") as Theme) || "auto";
    } catch {
      return "auto";
    }
  });
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "auto") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", theme);
    try {
      localStorage.setItem("chief-theme", theme);
    } catch {
      /* private mode: the choice lasts this visit */
    }
  }, [theme]);
  return [theme, setTheme];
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
  const [page, setPage] = useState<Page>(readPage);
  const [wallets, setWallets] = useState<Wallet[]>(() => solanaWallets());
  const [theme, setTheme] = useTheme();
  const [connectOpen, setConnectOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [phoneOpen, setPhoneOpen] = useState(false);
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
      setPage(readPage());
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

  const go = useCallback((r: Route, replace = false) => {
    const p = new URLSearchParams();
    if (FORCE_MOCK) p.set("mock", "1");
    if (INSIDE) p.set("inside", "1");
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
    history[replace ? "replaceState" : "pushState"](null, "", `/${qs ? `?${qs}` : ""}`);
    setRoute(r);
    setReceipt(null);
    setDanger(null);
    setPage(null);
    followScenarioChanged();
    scrollTo(0, 0);
  }, []);

  // To a Danger Zone page, keeping the sample-data switch and its samples when they are on.
  const goDanger = useCallback((sub: DangerSub = "home") => {
    const p = new URLSearchParams();
    if (INSIDE) p.set("inside", "1");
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
    setPage(null);
    followScenarioChanged();
    scrollTo(0, 0);
  }, []);
  const dangerLink = useDangerLink(me);

  // How Chief works.
  // `section`: an id on /how to open at (How scrolls to the page's #hash once it is drawn).
  const goHow = useCallback((section?: string) => {
    history.pushState(null, "", `/how${INSIDE ? "?inside=1" : ""}${section ? `#${section}` : ""}`);
    setRoute(null);
    setReceipt(null);
    setDanger(null);
    setPage("how");
    scrollTo(0, 0);
  }, []);

  // Signed in, home is your wallet: the start page opens it (in place of the start page, so Back doesn't bounce).
  useEffect(() => {
    if (meKnown && me && !route && !receipt && !danger && page !== "how" && !FORCE_MOCK) go({ wallet: me, kind: "own" }, true);
  }, [meKnown, me, route, receipt, danger, page, go]);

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

  // The person pressed Sign out: every session of this wallet ends, on every device. (The automatic sign-out above,
  // when the wallet switches account, ends only this browser's.)
  async function doSignOut() {
    signer.current = null;
    setPrompt(null);
    setMe(null);
    setAccountOpen(false);
    await logout(true);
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
      setConnectOpen(false);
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
      <Header
        me={me}
        onHome={() => go(null)}
        onDanger={dangerLink ? () => goDanger("home") : null}
        inDanger={danger !== null}
        onAccount={() => setAccountOpen(true)}
        onConnect={() => {
          setSignInError(null);
          setConnectOpen(true);
        }}
        onPhone={() => setPhoneOpen(true)}
        inside={INSIDE}
        onWallet={route !== null}
      />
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
          <WalletView
            me={me}
            onConnect={() => {
              setSignInError(null);
              setConnectOpen(true);
            }}
            onMine={() => me && go({ wallet: me, kind: "own" })}
          />
        </ChiefProvider>
      ) : page === "how" ? (
        <Suspense fallback={<main id="main" className="how" aria-busy="true" />}>
          <How me={me} onOpen={(wallet, kind) => go({ wallet, kind })} onDanger={() => goDanger("home")} />
        </Suspense>
      ) : me && !FORCE_MOCK ? (
        <main id="main" className="wallet-view" aria-busy="true">
          <div className="hero-sk">
            <div className="sk sk-num" />
          </div>
        </main>
      ) : (
        <Home
          wallets={wallets}
          onOpen={(wallet, kind) => go({ wallet, kind })}
          onSignIn={doSignIn}
          onConnect={() => {
            setSignInError(null);
            setConnectOpen(true);
          }}
          onDanger={() => goDanger("home")}
          onHow={goHow}
          signInError={signInError}
          signingIn={signingIn}
          notFound={page === "notfound"}
        />
      )}
      <PhoneSheet open={phoneOpen && !me} onClose={() => setPhoneOpen(false)} />
      {picker && <WhichWalletSheet wallets={wallets} onPick={(w) => picker.resolve(w)} />}
      <ConnectSheet open={connectOpen && !me} onClose={() => setConnectOpen(false)} wallets={wallets} signingIn={signingIn} error={signInError} onSignIn={doSignIn} />
      {me && (
        <AccountSheet
          open={accountOpen}
          onClose={() => setAccountOpen(false)}
          me={me}
          walletName={signer.current?.wallet.name ?? rememberedWallet()}
          theme={theme}
          onTheme={setTheme}
          onLookUp={(a) => {
            setAccountOpen(false);
            go({ wallet: a, kind: a === me ? "own" : "pasted" });
          }}
          onSignOut={() => {
            void doSignOut().then(() => go(null));
          }}
          onHow={() => {
            setAccountOpen(false);
            goHow();
          }}
        />
      )}
      <Footer me={me} mock={FORCE_MOCK} onDanger={() => goDanger("home")} onHow={() => goHow()} theme={theme} onTheme={setTheme} />
    </ViewProvider>
  );
}
