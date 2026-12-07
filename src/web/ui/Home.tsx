// The signed-out home: connect first (one button per wallet found, or "Open in Phantom / Solflare"), "look first"
// second (paste any wallet), a small "see an example", and a phone-frame picture of what Chief shows you.
import { useState } from "react";
import type { Wallet } from "../wallet";
import { inWalletLinks } from "../wallet";
import { exampleWallets, WALLET_LOGO, walletLogo } from "../config";
import { isAddress } from "./format";
import { LimitNote } from "./Limits";
import { Icon } from "./icons";
import { ChiefMark, Details } from "./kit";
import { isTouch } from "./Chrome";

type Props = {
  wallets: Wallet[];
  onOpen: (address: string, kind: "demo" | "sample" | "pasted") => void;
  onSignIn: (w: Wallet) => void;
  /** Opens the Connect sheet (on a desktop with no wallet: the QR for your phone). */
  onConnect: () => void;
  onDanger: () => void;
  signInError: string | null;
  signingIn: string | null;
  /** The address asked for a page that doesn't exist. */
  notFound?: boolean;
};

export function Home({ wallets, onOpen, onSignIn, onConnect, onDanger, signInError, signingIn, notFound }: Props) {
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
          <p className="home-sub">Chief watches what you hold, tells you plainly what changed and why, and helps you act. Nothing moves without your signature, unless you opt in to the Danger Zone.</p>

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
                <p className="home-note">No Solana wallet in this browser. Scan a code to open Chief in Phantom or Solflare.</p>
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
          <LimitNote k="looks" />
          <p className="home-example">
            Read-only, about 25 seconds.{" "}
            <button type="button" className="linklike" onClick={() => onOpen(exampleWallets().demo, "demo")}>
              See an example wallet →
            </button>{" "}
            Examples are free and don't count toward your looks.
          </p>
          <Details summary="More examples" className="home-more">
            <ul className="samples">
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
          </Details>
        </div>

        <PhonePreview />
      </section>

      <section className="home-lower" aria-label="What you get">
        <div className="benefits">
          <Benefit icon="eye" title="It watches, so you don't have to">
            Every holding, every 4 hours, and right away when something moves fast.
          </Benefit>
          <Benefit icon="spark" title="It tells you why">
            Who sold, whether the whole market moved, what the news says. In a sentence.
          </Benefit>
          <Benefit icon="shield" title="You sign">
            When something needs you, the transaction is built and checked first. You approve it in your wallet. The opt-in Danger Zone is the one exception: there Chief trades inside limits you set.
          </Benefit>
        </div>
        <p className="trust">
          <span>Only your wallet can take money out</span>
          <span>Chief charges no fees</span>
          <span>Prices from CoinGecko</span>
        </p>
        <a
          className="c-card dz-invite"
          href="/danger"
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey) return;
            e.preventDefault();
            onDanger();
          }}
        >
          <span className="ico ico-amber">
            <Icon name="warning" />
          </span>
          <span>
            <span className="dz-invite-t">Danger Zone: let Chief trade for you</span>
            <span className="dz-invite-s">Follow Breakout, an AI trader by Bumpwise, or set your own rules. Real money, inside limits the blockchain enforces.</span>
          </span>
          <Icon name="chevron" className="dz-invite-chev" />
        </a>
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

/** A picture of Chief on a phone, with made-up numbers (it says so): what you'll see once you connect. */
function PhonePreview() {
  return (
    <figure className="preview">
      <div className="phone" aria-hidden="true">
        <div className="screen">
          <div className="pv-top">
            <span className="pv-brand">
              <ChiefMark size={24} />
              <span>chief</span>
            </span>
            <span className="pv-acct">
              <span className="avatar" style={{ width: 18, height: 18 }} />
              9fWr…kQ2m
            </span>
          </div>
          <p className="pv-label">Your wallet</p>
          <p className="pv-total">$4,218.40</p>
          <p className="pv-chg down">−$142.18 (−3.3%) today</p>
          <div className="pv-card">
            <p className="pv-k">
              <span className="pv-dot" /> Worth doing today
            </p>
            <p className="pv-t">An old approval can still move your BONK</p>
            <div className="gets">
              <span className="gets-k">Remove it</span>
              <span className="gets-v">Free · 1 signature</span>
            </div>
          </div>
          <div className="pv-rows">
            <div className="pv-row">
              <span className="tok tok-sm" style={{ background: "linear-gradient(135deg, #9945ff, #14f195)" }}>
                SOL
              </span>
              <span className="pv-n">
                Solana<small>21.4 SOL</small>
              </span>
              <span className="pv-v">
                $2,807.68<small className="down">−2.1%</small>
              </span>
            </div>
            <div className="pv-row">
              <span className="tok tok-sm" style={{ background: "#c89b6d" }}>
                WIF
              </span>
              <span className="pv-n">
                dogwifhat<small>1,840 WIF</small>
              </span>
              <span className="pv-v">
                $754.40<small className="down">−11.8%</small>
              </span>
              <span className="pv-why">Two large holders sold into a thin pool.</span>
            </div>
          </div>
        </div>
      </div>
      <figcaption className="preview-cap">An example of what Chief shows you. The numbers are made up.</figcaption>
    </figure>
  );
}
