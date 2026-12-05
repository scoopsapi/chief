import { useState } from "react";
import type { Wallet } from "../wallet";
import { inWalletLinks } from "../wallet";
import { DEMO_WALLET, SAMPLE_WALLETS } from "../config";
import { isAddress } from "./format";
import { LimitNote } from "./Limits";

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
        <p className="kicker">An AI agent for your Solana wallet</p>
        <h1 className="hero-h">
          What's happening in your wallet, and <em>why</em>.
        </h1>
        <p className="hero-sub">
          Your own agent watches your holdings every hour with CoinGecko data. Open it and it tells you what changed since you last looked and why: who sold, whether the whole market moved, what the news says. <strong>Nothing happens without your signature.</strong>
        </p>
      </section>

      <ol className="doors" aria-label="Four ways in">
        <li className="door door-live">
          <p className="door-n">01</p>
          <h2 className="door-h">Watch the live agent</h2>
          <p className="door-p">Our demo wallet: its holdings, today's brief and every hourly check-in. Read-only.</p>
          <button className="btn btn-primary" onClick={() => onOpen(DEMO_WALLET, "demo")}>
            Open the demo wallet
          </button>
        </li>

        <li className="door">
          <p className="door-n">02</p>
          <h2 className="door-h">Try a sample wallet</h2>
          <p className="door-p">Real wallets, read-only. Read the brief, then tap Why? on any holding.</p>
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
          <p className="door-p">A read-only look at any Solana address: what it holds, what moved and why. About 25 seconds.</p>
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
          <LimitNote k="looks" />
        </li>

        <li className="door">
          <p className="door-n">04</p>
          <h2 className="door-h">Connect your wallet</h2>
          {me ? (
            <>
              <p className="door-p">
                Signed in as <span className="mono">{me.slice(0, 4)}…{me.slice(-4)}</span>. Your agent watches your holdings every hour and keeps your brief ready.
              </p>
              <div className="wallet-btns">
                <button className="btn btn-primary" onClick={() => onOpen(me, "own")}>
                  Open my wallet
                </button>
                <button className="btn" onClick={onSignOut}>
                  Not you? Sign out
                </button>
              </div>
            </>
          ) : wallets.length > 0 ? (
            <>
              <p className="door-p">Sign in once (it costs nothing and moves no funds). Your agent starts watching your holdings every hour.</p>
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
            <strong>Watch.</strong> Every holding priced with its 24-hour move, SOL included. A sharp move wakes it between hours.
          </li>
          <li>
            <strong>Explain.</strong> For each big move it checks trades, holders, news, the token's sector and its liquidity, and for a tokenized stock the share itself. Claude writes the brief; code fills in every number.
          </li>
          <li>
            <strong>Suggest.</strong> Only when something needs you: a forgotten approval, a position falling apart, one of your own standing orders. The transaction is built and checked before you see it.
          </li>
          <li>
            <strong>Remember.</strong> Tell it "not this one" and why; the next look takes it into account.
          </li>
        </ol>
        <p className="never">
          It can't move anything without your signature. It never sends your funds anywhere else, takes no fee, and you are the only signer. Market mood comes from Bumpwise Traders' public desk.
        </p>
      </section>
    </main>
  );
}
