import { useState } from "react";
import type { Wallet } from "../wallet";
import { inWalletLinks } from "../wallet";
import { DEMO_WALLET, SAMPLE_WALLETS } from "../config";
import { isAddress } from "./format";

type Props = {
  wallets: Wallet[];
  me: string | null;
  onOpen: (address: string, kind: "demo" | "sample" | "pasted" | "own") => void;
  onSignOut: () => void;
  onSignIn: (w: Wallet) => Promise<void>;
  signInError: string | null;
  signingIn: string | null;
};

export function Landing({ wallets, me, onOpen, onSignIn, onSignOut, signInError, signingIn }: Props) {
  const [paste, setPaste] = useState("");
  const [pasteErr, setPasteErr] = useState<string | null>(null);
  const links = inWalletLinks(location.href);

  return (
    <main id="main" className="landing">
      <section className="hero">
        <p className="kicker">An agent for your Solana wallet</p>
        <h1 className="hero-h">
          Your own chief of staff for the <em>long tail</em> of your wallet.
        </h1>
        <p className="hero-sub">
          Every hour it looks over your wallet, decides what's worth your time, and builds the transaction. <strong>You sign every action.</strong>
        </p>
      </section>

      <ol className="doors" aria-label="Four ways in">
        <li className="door door-live">
          <p className="door-n">01</p>
          <h2 className="door-h">Watch the live agent</h2>
          <p className="door-p">Our demo wallet's real inbox, its overnight runs and what it has learned. Read-only.</p>
          <button className="btn btn-primary" onClick={() => onOpen(DEMO_WALLET, "demo")}>
            Open the demo wallet
          </button>
        </li>

        <li className="door">
          <p className="door-n">02</p>
          <h2 className="door-h">Try a sample wallet</h2>
          <p className="door-p">Each had a run within the hour. Press Run now to watch one live.</p>
          <ul className="samples">
            {SAMPLE_WALLETS.map((s) => (
              <li key={s.address}>
                <button className="sample" onClick={() => onOpen(s.address, "sample")}>
                  <span className="sample-t">{s.title}</span>
                  <span className="sample-b">{s.blurb}</span>
                  <span className="sample-arrow" aria-hidden="true">
                    →
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </li>

        <li className="door">
          <p className="door-n">03</p>
          <h2 className="door-h">Paste any wallet</h2>
          <p className="door-p">A read-only look at any Solana address. About 25 seconds.</p>
          <form
            className="paste"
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
              className="mono"
              value={paste}
              onChange={(e) => setPaste(e.target.value)}
              placeholder="Wallet address"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              aria-invalid={!!pasteErr}
              aria-describedby={pasteErr ? "paste-err" : undefined}
            />
            <button className="btn">Look</button>
          </form>
          {pasteErr && (
            <p className="err" id="paste-err" role="alert">
              {pasteErr}
            </p>
          )}
        </li>

        <li className="door">
          <p className="door-n">04</p>
          <h2 className="door-h">Connect your wallet</h2>
          {me ? (
            <>
              <p className="door-p">
                Signed in as <span className="mono">{me.slice(0, 4)}…{me.slice(-4)}</span>. Your agent runs every hour from now on.
              </p>
              <div className="wallet-btns">
                <button className="btn btn-primary" onClick={() => onOpen(me, "own")}>
                  Open my inbox
                </button>
                <button className="btn" onClick={onSignOut}>
                  Not you? Sign out
                </button>
              </div>
            </>
          ) : wallets.length > 0 ? (
            <>
              <p className="door-p">Sign in once (it costs nothing and moves no funds). Your agent starts its hourly loop.</p>
              <div className="wallet-btns">
                {wallets.map((w) => (
                  <button key={w.name} className="btn btn-wallet" onClick={() => onSignIn(w)} disabled={signingIn !== null}>
                    {w.icon && <img src={w.icon} alt="" width={20} height={20} />}
                    {signingIn === w.name ? "Check your wallet…" : `Sign in with ${w.name}`}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <>
              <p className="door-p">No wallet in this browser. On a phone, open this page inside your wallet:</p>
              <div className="wallet-btns">
                <a className="btn btn-wallet" href={links.phantom}>
                  Open in Phantom
                </a>
                <a className="btn btn-wallet" href={links.solflare}>
                  Open in Solflare
                </a>
              </div>
            </>
          )}
          {signInError && (
            <p className="err" role="alert">
              {signInError}
            </p>
          )}
        </li>
      </ol>

      <section className="loop" aria-labelledby="loop-h">
        <h2 id="loop-h" className="section-h">
          One loop, every hour
        </h2>
        <ol className="loop-steps">
          <li>
            <strong>Look.</strong> Every token account, priced, including the empty and dead ones.
          </li>
          <li>
            <strong>Decide.</strong> Our rules find candidates; Claude picks what's worth your time and can check CoinGecko itself.
          </li>
          <li>
            <strong>Act.</strong> The transaction is built and simulated before you see it. One tap, your wallet signs.
          </li>
          <li>
            <strong>Remember.</strong> Say "not this one" and why; the next run takes it into account.
          </li>
        </ol>
        <p className="never">
          It never sends your funds to anyone else, never burns anything worth $1 or more, takes no fee, and you are the only signer.
        </p>
      </section>
    </main>
  );
}
