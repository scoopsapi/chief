// The signed-out home: connect (one button per wallet found, or "Open in Phantom / Solflare") and "See an example
// wallet" as equal buttons, the three named examples under them, "look first" (paste any wallet), and a real finding
// from the default example wallet (with when, and "See this wallet"). The Danger Zone is not offered here: a newcomer's
// page is about watching a wallet. It stays one link away in the footer (/danger), and the one Solana line about its
// guard program links to /how#how-solana.
import { useEffect, useState } from "react";
import type { Wallet } from "../wallet";
import { inWalletLinks } from "../wallet";
import { exampleWallets, WALLET_LOGO, walletLogo } from "../config";
import { isAddress } from "./format";
import { LimitNote } from "./Limits";
import { Icon } from "./icons";
import { ChiefMark, Skeleton } from "./kit";
import { withDollars } from "./Headline";
import { madeAt } from "../limits";
import { initialState } from "../mock/data";
import { isTouch } from "./Chrome";

type Props = {
  wallets: Wallet[];
  onOpen: (address: string, kind: "demo" | "sample" | "pasted") => void;
  onSignIn: (w: Wallet) => void;
  /** Opens the Connect sheet (on a desktop with no wallet: the QR for your phone). */
  onConnect: () => void;
  /** Opens /how, at a section when one is named. */
  onHow: (section?: string) => void;
  signInError: string | null;
  signingIn: string | null;
  /** The address asked for a page that doesn't exist. */
  notFound?: boolean;
};

export function Home({ wallets, onOpen, onSignIn, onConnect, onHow, signInError, signingIn, notFound }: Props) {
  const [paste, setPaste] = useState("");
  const [pasteErr, setPasteErr] = useState<string | null>(null);
  const links = inWalletLinks(location.href.replace(/#.*$/, ""));

  return (
    <main id="main" className="landing home">
      {notFound && (
        <p className="home-404" role="status">
          That page doesn't exist. Here's the start.
        </p>
      )}
      <section className="home-top">
        <div className="home-hero">
          <p className="home-kick">Your wallet's chief of staff</p>
          <h1 className="home-h">
            Know what's happening in your wallet, and <em>why.</em>
          </h1>
          <p className="home-sub">Chief watches your Solana wallet, tells you plainly what changed and why, and helps you act. Nothing leaves your wallet without your signature.</p>

          <div className="home-connect">
            {wallets.length > 0 ? (
              <div className="wallet-btns">
                {wallets.map((w, i) => (
                  <button key={w.name} type="button" className={`btn btn-lg btn-block ${i === 0 ? "btn-primary" : ""}`} onClick={() => onSignIn(w)} disabled={signingIn !== null}>
                    {walletLogo(w) && <img src={walletLogo(w)!} alt="" width={24} height={24} />}
                    {signingIn === w.name ? "Check your wallet…" : `Connect ${w.name}`}
                  </button>
                ))}
              </div>
            ) : isTouch() ? (
              <div className="wallet-btns">
                <a className="btn btn-lg btn-block btn-primary" href={links.phantom}>
                  <img src={WALLET_LOGO.phantom} alt="" width={24} height={24} />                  Open in Phantom
                </a>
                <a className="btn btn-lg btn-block" href={links.solflare}>
                  <img src={WALLET_LOGO.solflare} alt="" width={24} height={24} />                  Open in Solflare
                </a>
              </div>
            ) : (
              <div className="wallet-btns">
                <button type="button" className="btn btn-lg btn-block btn-primary" onClick={onConnect}>
                  <Icon name="phone" />
                  Connect on your phone
                </button>
                <p className="home-note">No Solana wallet in this browser. Scan a code to open Chief in Phantom or Solflare, two Solana wallet apps.</p>
              </div>
            )}
            <p className="home-note">
              {wallets.length > 0 || isTouch() ? "One signature to sign in. It costs nothing and can't move funds." : null}
            </p>
            {signInError && (
              <p className="err" role="alert">
                {signInError}
              </p>
            )}
            <button type="button" className="btn btn-lg btn-block home-example-btn" onClick={() => onOpen(exampleWallets().demo, "demo")}>
              <Icon name="eye" />
              See an example wallet
            </button>
            <p className="home-note home-example">Read-only, about 25 seconds. Examples are free and don't count toward your daily limit.</p>
            <ul className="samples" aria-label="More examples">
              {exampleWallets().samples.map((s) => (
                <li key={s.address}>
                  <button type="button" className="sample" onClick={() => onOpen(s.address, "sample")}>
                    <span className="sample-t">{s.title}</span>
                    <span className="sample-b">{s.blurb}</span>
                    <Icon name="chevron" />
                  </button>
                </li>
              ))}
            </ul>
          </div>

          <p className="or">or look first</p>
          <form
            className="lookup paste"
            onSubmit={(e) => {
              e.preventDefault();
              const a = paste.trim();
              if (!isAddress(a)) return setPasteErr("That doesn't look like a Solana address.");
              setPasteErr(null);
              onOpen(a, "pasted");
            }}
          >
            <label htmlFor="paste" className="sr-only">
              Solana wallet address
            </label>
            <input
              id="paste"
              className="input mono"
              value={paste}
              onChange={(e) => setPaste(e.target.value)}
              placeholder="Paste any Solana wallet"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              aria-invalid={!!pasteErr}
              aria-describedby={pasteErr ? "paste-err" : undefined}
            />
            <button type="submit" className="btn btn-ink">
              Look
            </button>
          </form>
          {pasteErr && (
            <p className="err" id="paste-err" role="alert">
              {pasteErr}
            </p>
          )}
          <LimitNote k="looks" unused={(n) => `You can look at up to ${n} wallet${n === 1 ? "" : "s"} a day.`} />
        </div>

        <RealFinding onOpen={onOpen} />
      </section>

      <section className="home-lower" aria-label="What you get">
        <div className="benefits">
          <Benefit icon="eye" title="It watches, so you don't have to">
            Every holding, every 4 hours, and right away when something moves fast.
          </Benefit>
          <Benefit icon="spark" title="It tells you why">
            Who sold, whether the whole market moved, what the news says. In a sentence.
          </Benefit>
          <Benefit icon="shield" title="On Solana, and you sign">
            Chief reads your wallet straight from Solana. Every action it suggests is a Solana transaction, built and simulated first, that you sign in your own wallet.
          </Benefit>
        </div>
        {/* Exact to README "How Solana is used": the swap guard is on mainnet with its upgrade authority removed. */}
        <p className="home-solana">
          The optional auto-trading for experienced users runs through a guard program on Solana mainnet whose code can no longer be changed.{" "}
          <a
            href="/how#how-solana"
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey) return;
              e.preventDefault();
              onHow("how-solana");
            }}
          >
            How Chief uses Solana
          </a>
        </p>
        <p className="trust">
          <span>Only your wallet can take money out</span>
          <span>Chief charges no fees</span>
          <span>Prices from CoinGecko</span>
        </p>
      </section>
    </main>
  );
}

function Benefit({ icon, title, children }: { icon: "eye" | "spark" | "shield"; title: string; children: string }) {
  return (
    <div className="benefit">
      <span className="ico ico-cobalt">
        <Icon name={icon} />
      </span>
      <div>
        <p className="benefit-t">{title}</p>
        <p className="benefit-s">{children}</p>
      </div>
    </div>
  );
}

/** The home page's real finding, as GET /api/public/example-finding answers it (worker/index.ts exampleFinding). */
type ExampleFinding = { wallet: string; line: string; at: string | null };

/** Under ?mock=1 the hero shows the sample demo's own finding, said to be sample data. */
function mockFinding(): ExampleFinding | null {
  const demo = exampleWallets(true).demo;
  const f = initialState(demo).findings;
  return f?.items[0] ? { wallet: demo, line: f.items[0].line, at: f.at } : null;
}

/**
 * The hero's picture: a real finding from the default example wallet, with when Chief made it and a button to open
 * that wallet. When it can't be read, a neutral line and the example button instead; nothing is made up.
 */
function RealFinding({ onOpen }: { onOpen: (address: string, kind: "demo" | "sample") => void }) {
  const mock = new URLSearchParams(location.search).get("mock") === "1";
  const [f, setF] = useState<ExampleFinding | null | undefined>(() => (mock ? mockFinding() : undefined));
  useEffect(() => {
    if (mock) return;
    let live = true;
    fetch("/api/public/example-finding")
      .then((r) => (r.ok ? (r.json() as Promise<{ finding: ExampleFinding | null }>) : null))
      .then((b) => live && setF(b?.finding ?? null))
      .catch(() => live && setF(null));
    return () => {
      live = false;
    };
  }, [mock]);
  const { demo } = exampleWallets();
  // A phone frame around the real card: the look of the app, with nothing in it made up.
  return (
    <div className="rf-phone">
      <div className="phone">
        <div className="screen">
          <span className="rf-notch" aria-hidden="true" />
          <div className="pv-top" aria-hidden="true">
            <span className="pv-brand">
              <ChiefMark size={22} />
              <span>chief</span>
            </span>
            <span className="rf-tag">{mock ? "Sample" : "Example wallet"}</span>
          </div>
          <figure className="c-card real-finding" aria-busy={f === undefined}>
            {f === undefined ? (
              <Skeleton kind="lines" count={3} label="Loading a finding from an example wallet" />
            ) : f ? (
              <>
                <figcaption className="rf-k">{mock ? "From a sample wallet (sample data)" : "From a real wallet Chief watches"}</figcaption>
                <p className="rf-line">{withDollars(f.line)}</p>
                {f.at && <p className="rf-at">Chief's look from {madeAt(f.at)}</p>}
                <button type="button" className="btn btn-primary rf-go" onClick={() => onOpen(f.wallet, f.wallet === demo ? "demo" : "sample")}>
                  See this wallet
                  <Icon name="chevron" />
                </button>
              </>
            ) : (
              <>
                <figcaption className="rf-k">What Chief does</figcaption>
                <p className="rf-line">Chief reads every holding, every 4 hours, and says plainly what changed and why.</p>
                <button type="button" className="btn rf-go" onClick={() => onOpen(demo, "demo")}>
                  Open the example wallet
                  <Icon name="chevron" />
                </button>
              </>
            )}
          </figure>
          {/* Blank rows where the holdings list would be: shapes only, no numbers. */}
          <div className="rf-rows" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => (
              <span key={i} className="rf-row">
                <span className="rf-dot" />
                <span className="rf-bar" />
                <span className="rf-bar rf-bar-s" />
              </span>
            ))}
          </div>
          <span className="rf-home" aria-hidden="true" />
        </div>
      </div>
    </div>
  );
}
