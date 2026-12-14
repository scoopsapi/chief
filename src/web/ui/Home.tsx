// The signed-out home: connect (one button per wallet found, or "Open in Phantom / Solflare") and "See an example
// wallet" as equal buttons, the three named examples under them, "look first" (paste any wallet), and a real finding
// from the default example wallet (with when, and "See this wallet"), shown in a phone frame. Below the first screen,
// after the benefits: "Set your plan", the one way Chief acts for you (sample rules, its limits, the guard, a link to
// /danger). The first screen stays about watching a wallet.
import { useEffect, useState } from "react";
import type { Wallet } from "../wallet";
import { inWalletLinks } from "../wallet";
import { demoTitle, exampleWallets, sampleFor, WALLET_LOGO, walletLogo } from "../config";
import { isAddress, money, shortAddr } from "./format";
import { LimitNote } from "./Limits";
import { Icon } from "./icons";
import { Change, ChiefMark, Skeleton, TokenLogo } from "./kit";
import { withDollars } from "./Headline";
import { madeAt } from "../limits";
import { initialState } from "../mock/data";
import { isTouch } from "./Chrome";
import { splitHoldings } from "./spam";
import type { HoldingRow, Portfolio } from "../../core/types";
import { PLAN_EXAMPLES } from "./danger/PlanChapter";
import { PLAN_MAX_DEPOSIT_USD } from "../../core/follow/contract";

type Props = {
  wallets: Wallet[];
  onOpen: (address: string, kind: "demo" | "sample" | "pasted") => void;
  onSignIn: (w: Wallet) => void;
  /** Opens the Connect sheet (on a desktop with no wallet: the QR for your phone). */
  onConnect: () => void;
  /** Opens /how, at a section when one is named. */
  onHow: (section?: string) => void;
  onDanger: () => void;
  signInError: string | null;
  signingIn: string | null;
  /** The address asked for a page that doesn't exist. */
  notFound?: boolean;
};

export function Home({ wallets, onOpen, onSignIn, onConnect, onHow, onDanger, signInError, signingIn, notFound }: Props) {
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
        {/* Set your plan: the one way Chief acts for you, below the first screen and apart from it. The $100 is
            PLAN_MAX_DEPOSIT_USD; the rules are the plan page's own samples. Exact to README "How Solana is used": the
            swap guard is on mainnet with its upgrade authority removed. */}
        <section className="c-card home-plan" aria-labelledby="home-plan-h">
          <div className="home-plan-text">
            <p className="home-plan-k">Optional · real money · a beta</p>
            <h2 id="home-plan-h" className="home-plan-h">
              Set your plan: your own rules, carried out for you
            </h2>
            <p className="home-plan-s">Write rules in a form or in your own words. Chief shows you how it read each one, and nothing runs until you turn it on.</p>
            <p className="home-plan-g">
              It trades from a separate account your wallet owns, holding at most ${PLAN_MAX_DEPOSIT_USD} during the beta. Its trading key trades inside that account and can't take money out; only your wallet can. Chief charges no fee. Not audited: you can lose what you put in.
            </p>
            <p className="home-solana">
              Every swap passes a guard program on Solana mainnet whose code can no longer be changed.{" "}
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
            <a
              className="btn home-plan-go"
              href="/danger/plan"
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                e.preventDefault();
                onDanger();
              }}
            >
              Set your plan in the Danger Zone
              <Icon name="chevron" />
            </a>
          </div>
          <div className="home-plan-side">
            <p className="home-plan-rules-h">Rules like these</p>
            <ul className="home-plan-rules">
              {PLAN_EXAMPLES.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          </div>
        </section>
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
type ExamplePortfolio = Pick<Portfolio, "asOf" | "valueUsd" | "change24hPct"> & { holdings: HoldingRow[]; hidden?: HoldingRow[] };
type ExampleFinding = { wallet: string; line: string; at: string | null; portfolio?: ExamplePortfolio | null };

/** How many holdings the phone lists: what fits under the finding. */
const PHONE_ROWS = 4;

/** Under ?mock=1 the hero shows the sample demo's own finding, said to be sample data. */
function mockFinding(): ExampleFinding | null {
  const demo = exampleWallets(true).demo;
  const f = initialState(demo).findings;
  const s = initialState(demo);
  return f?.items[0] ? { wallet: demo, line: f.items[0].line, at: f.at, portfolio: s.portfolio ?? null } : null;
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
  // The wallet as its own page shows it: the same split (hidden tokens out of the total and its change, never listed).
  const split = f?.portfolio ? splitHoldings({ ...f.portfolio, more: { count: 0, valueUsd: 0 }, unpriced: 0, callIds: [] }) : null;
  const total = split?.totalUsd ?? null;
  const chg = split?.changePct ?? null;
  const today = total !== null && chg !== null ? total - total / (1 + chg / 100) : null;
  const rows = (split?.shown ?? []).filter((h) => h.valueUsd !== null).slice(0, PHONE_ROWS);
  const title = f ? (f.wallet === demo ? demoTitle() : (sampleFor(f.wallet)?.title ?? "An example wallet")) : null;
  // A phone frame around the real wallet: the look of the app, with nothing in it made up.
  return (
    <div className="rf-phone">
      <div className="phone">
        <div className="screen">
          <span className="rf-notch" aria-hidden="true" />
          {/* A phone's status bar: decoration only, so the frame reads as a phone. */}
          <div className="rf-status" aria-hidden="true">
            <span className="rf-time">9:41</span>
            <span className="rf-sys">
              <svg viewBox="0 0 18 12" width="17" height="11">
                <rect x="0" y="8" width="3" height="4" rx="1" />
                <rect x="5" y="5.5" width="3" height="6.5" rx="1" />
                <rect x="10" y="3" width="3" height="9" rx="1" />
                <rect x="15" y="0" width="3" height="12" rx="1" />
              </svg>
              <svg viewBox="0 0 16 12" width="15" height="11">
                <path d="M8 11.5 5.6 9a3.4 3.4 0 0 1 4.8 0zM3.4 6.8a6.5 6.5 0 0 1 9.2 0l-1.4 1.4a4.5 4.5 0 0 0-6.4 0zM1 4.4a9.9 9.9 0 0 1 14 0l-1.4 1.4a7.9 7.9 0 0 0-11.2 0z" />
              </svg>
              <span className="rf-batt">
                <span />
              </span>
            </span>
          </div>
          <div className="pv-top" aria-hidden="true">
            <span className="pv-brand">
              <ChiefMark size={22} />
              <span>chief</span>
            </span>
            {f ? <span className="rf-acct">{shortAddr(f.wallet)}</span> : <span className="rf-tag">{mock ? "Sample" : "Example wallet"}</span>}
          </div>
          {f && total !== null && (
            <div className="rf-wallet">
              <p className="rf-kick">
                Example: {title!.toLowerCase()}
                {mock ? " (sample data)" : ""}
              </p>
              <p className="rf-total">{money(total)}</p>
              <p className="rf-chg">{chg !== null ? <Change usd={today} pct={chg} suffix="today" /> : " "}</p>
            </div>
          )}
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
          {rows.length > 0 ? (
            <div className="rf-holds">
              <p className="rf-holds-h">What it holds</p>
              <ul>
                {rows.map((h) => (
                  <li key={h.mint} className="rf-hold">
                    <TokenLogo symbol={h.symbol} mint={h.mint} src={h.imageUrl} size="sm" />
                    <span className="rf-hold-n">{h.symbol ?? shortAddr(h.mint)}</span>
                    <span className="rf-hold-v">
                      {money(h.valueUsd)}
                      {h.change24hPct !== null && <Change pct={h.change24hPct} />}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            /* Blank rows where the holdings list would be: shapes only, no numbers. */
            <div className="rf-rows" aria-hidden="true">
              {[0, 1, 2, 3, 4, 5, 6].map((i) => (
                <span key={i} className="rf-row">
                  <span className="rf-dot" />
                  <span className="rf-bar" />
                  <span className="rf-bar rf-bar-s" />
                </span>
              ))}
            </div>
          )}
          <span className="rf-home" aria-hidden="true" />
        </div>
      </div>
    </div>
  );
}
