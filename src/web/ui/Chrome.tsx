// What every page carries: the header (the lockup, the Danger Zone link, your account or Connect), the footer (one
// "Powered by CoinGecko API"), and the sheets the header opens: Connect, Your account, and "Which wallet?".
import { useState, type ReactNode } from "react";
import type { Wallet } from "../wallet";
import { inWalletLinks } from "../wallet";
import { solscanAccount, WALLET_LOGO, walletLogo } from "../config";
import { isAddress, shortAddr } from "./format";
import { Icon } from "./icons";
import { Lockup, Sheet } from "./kit";
import { PhoneQR } from "./PhoneQR";
import { YourLimits } from "./Limits";
import { PoweredByCoinGecko, useView } from "./shared";

export type Theme = "auto" | "light" | "dark";

/** Phones and tablets (where a wallet's own browser is the way in), as opposed to a desktop with a mouse. */
export const isTouch = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

/** A colour of its own for each address, so your avatar is recognisably yours. */
export const avatarAngle = (a: string) => `${[...a].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 0)}deg`;

export function Avatar({ address, large }: { address: string; large?: boolean }) {
  return <span className={`avatar ${large ? "lg" : ""}`} style={{ ["--a" as string]: avatarAngle(address) }} aria-hidden="true" />;
}

export function Header(props: {
  me: string | null;
  onHome: () => void;
  /** The Danger Zone link, when it shows (signed in, or the mock's Danger Zone samples). */
  onDanger: (() => void) | null;
  inDanger: boolean;
  onAccount: () => void;
  onConnect: () => void;
  /** Signed out on a desktop: a code that opens Chief in Phantom's or Solflare's own browser on your phone. */
  onPhone: () => void;
  /** ?inside=1: the "Show the sources" switch, for judges and developers. */
  inside: boolean;
  onWallet: boolean;
}) {
  const { sources, setSources } = useView();
  return (
    <header className="top">
      <div className="top-in">
        <a href="#main" className="skip">
          Skip to content
        </a>
        <Lockup onClick={props.onHome} />
        <div className="top-tools">
          {props.onDanger && (
            <a
              className="dz-link"
              href="/danger"
              aria-current={props.inDanger ? "page" : undefined}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                e.preventDefault();
                props.onDanger!();
              }}
            >
              Danger Zone
            </a>
          )}
          {props.inside && props.onWallet && (
            <label className="switch">
              <input type="checkbox" checked={sources} onChange={(e) => setSources(e.target.checked)} />
              <span className="switch-ui" aria-hidden="true" />
              <span className="switch-label">Sources</span>
            </label>
          )}
          {!props.me && !isTouch() && (
            <button type="button" className="icon-btn" onClick={props.onPhone} aria-label="Open Chief on your phone" title="Open Chief on your phone">
              <Icon name="phone" />
            </button>
          )}
          {props.me ? (
            <button type="button" className="acct-chip" onClick={props.onAccount} aria-label={`Your account, ${shortAddr(props.me)}`}>
              <Avatar address={props.me} />
              <span className="acct-addr">{shortAddr(props.me)}</span>
            </button>
          ) : (
            <button type="button" className="btn btn-primary btn-small top-connect" onClick={props.onConnect}>
              Connect
            </button>
          )}
        </div>
      </div>
    </header>
  );
}

export function ThemePicker({ theme, onTheme, id }: { theme: Theme; onTheme: (t: Theme) => void; id: string }) {
  return (
    <div className="seg" role="radiogroup" aria-labelledby={id}>
      {(["auto", "light", "dark"] as const).map((t) => (
        <button key={t} type="button" role="radio" aria-checked={theme === t} onClick={() => onTheme(t)}>
          {t === "auto" ? "Auto" : t === "light" ? "Light" : "Dark"}
        </button>
      ))}
    </div>
  );
}

export function Footer({ me, mock, onDanger, onHow, theme, onTheme }: { me: string | null; mock: boolean; onDanger: () => void; onHow: () => void; theme: Theme; onTheme: (t: Theme) => void }) {
  return (
    <footer className="foot">
      <PoweredByCoinGecko />
      <nav className="foot-links" aria-label="More from Chief">
        <a
          href="/how"
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey) return;
            e.preventDefault();
            onHow();
          }}
        >
          How Chief works
        </a>
        <a
          href="/danger"
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey) return;
            e.preventDefault();
            onDanger();
          }}
        >
          Danger Zone
        </a>
        <a href="https://bumpwise.dev" target="_blank" rel="noreferrer">
          Bumpwise Traders
        </a>
      </nav>
      {!mock && <YourLimits me={me} />}
      <div className="foot-theme">
        <span id="foot-theme-h" className="muted">
          Appearance
        </span>
        <ThemePicker theme={theme} onTheme={onTheme} id="foot-theme-h" />
      </div>
      <p className="foot-small">Chief by Bumpwise. Nothing moves without your signature, unless you opt in to the Danger Zone.</p>
    </footer>
  );
}

/** Connect: one button per wallet found; on a phone with none, open Chief in Phantom or Solflare; on a desktop, the QR. */
export function ConnectSheet(props: { open: boolean; onClose: () => void; wallets: Wallet[]; signingIn: string | null; error: string | null; onSignIn: (w: Wallet) => void }) {
  const links = inWalletLinks(location.href.replace(/#.*$/, ""));
  return (
    <Sheet open={props.open} onClose={props.onClose} hash="connect" title="Connect your wallet" sub="One signature to sign in. It costs nothing and can't move funds." busy={props.signingIn !== null}>
      {props.wallets.length > 0 ? (
        <WalletButtons wallets={props.wallets} signingIn={props.signingIn} onPick={props.onSignIn} verb="Connect" />
      ) : (
        <NoWallet links={links} />
      )}
      {props.error && (
        <p className="err" role="alert">
          {props.error}
        </p>
      )}
    </Sheet>
  );
}

export function WalletButtons({ wallets, signingIn, onPick, verb }: { wallets: Wallet[]; signingIn: string | null; onPick: (w: Wallet) => void; verb: string }) {
  return (
    <div className="wallet-btns">
      {wallets.map((w, i) => (
        <button key={w.name} type="button" className={`btn btn-lg btn-block ${i === 0 ? "btn-primary" : ""}`} onClick={() => onPick(w)} disabled={signingIn !== null} data-autofocus={i === 0 ? true : undefined}>
          {walletLogo(w) && <img src={walletLogo(w)!} alt="" width={24} height={24} />}
          {signingIn === w.name ? "Check your wallet…" : `${verb} ${w.name}`}
        </button>
      ))}
    </div>
  );
}

/** No wallet in this browser: on a phone, open Chief inside the wallet's own browser; on a desktop, scan the QR. */
export function NoWallet({ links }: { links: { phantom: string; solflare: string } }) {
  return (
    <div className="no-wallet">
      <p className="muted">No wallet in this browser. Open Chief inside your wallet app, where you can sign:</p>
      <div className="wallet-btns">
        <a className="btn btn-lg btn-block btn-primary" href={links.phantom}>
          <img src={WALLET_LOGO.phantom} alt="" width={24} height={24} />          Open in Phantom
        </a>
        <a className="btn btn-lg btn-block" href={links.solflare}>
          <img src={WALLET_LOGO.solflare} alt="" width={24} height={24} />          Open in Solflare
        </a>
      </div>
      {!isTouch() && (
        <div className="no-wallet-qr">
          <p className="kicker">Or scan this with your phone</p>
          <PhoneQR />
        </div>
      )}
    </div>
  );
}

/** Your account: your address, your limits, the theme, Chief on your phone, look up another wallet, sign out. */
export function AccountSheet(props: { open: boolean; onClose: () => void; me: string; walletName: string | null; theme: Theme; onTheme: (t: Theme) => void; onLookUp: (address: string) => void; onSignOut: () => void; onHow: () => void; extra?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const [look, setLook] = useState("");
  const [lookErr, setLookErr] = useState<string | null>(null);
  const [phone, setPhone] = useState(false);
  return (
    <Sheet
      open={props.open}
      onClose={props.onClose}
      hash="account"
      lead={<Avatar address={props.me} large />}
      title={<span className="mono">{shortAddr(props.me)}</span>}
      sub={props.walletName ? `Signed in with ${props.walletName}` : "Signed in"}
      footer={
        <>
          <button type="button" className="btn" onClick={props.onSignOut}>
            <Icon name="logout" />
            Sign out
          </button>
          <p className="acct-signout-note muted">Signs this wallet out on every device.</p>
        </>
      }
    >
      <div className="acct-sheet">
        <div className="btn-row">
          <button
            type="button"
            className="btn btn-small"
            onClick={() => {
              void navigator.clipboard?.writeText(props.me).then(() => setCopied(true));
            }}
          >
            <Icon name={copied ? "check" : "copy"} />
            {copied ? "Copied" : "Copy address"}
          </button>
          <a className="btn btn-small" href={solscanAccount(props.me)} target="_blank" rel="noreferrer">
            View on Solscan <Icon name="external" />
          </a>
        </div>

        {props.extra}

        <section className="acct-sec" aria-labelledby="acct-limits-h">
          <h3 id="acct-limits-h" className="acct-sec-h">
            Your limits
          </h3>
          <YourLimits me={props.me} open />
        </section>

        <section className="acct-sec" aria-labelledby="acct-theme-h">
          <h3 id="acct-theme-h" className="acct-sec-h">
            Appearance
          </h3>
          <ThemePicker theme={props.theme} onTheme={props.onTheme} id="acct-theme-h" />
        </section>

        <section className="acct-sec" aria-labelledby="acct-look-h">
          <h3 id="acct-look-h" className="acct-sec-h">
            Look up another wallet
          </h3>
          <form
            className="lookup"
            onSubmit={(e) => {
              e.preventDefault();
              const a = look.trim();
              if (!isAddress(a)) return setLookErr("That doesn't look like a Solana address.");
              setLookErr(null);
              props.onLookUp(a);
            }}
          >
            <label htmlFor="acct-look" className="sr-only">
              Solana wallet address
            </label>
            <input id="acct-look" className="input mono" value={look} onChange={(e) => setLook(e.target.value)} placeholder="Paste a wallet address" autoComplete="off" autoCapitalize="off" spellCheck={false} aria-invalid={!!lookErr} />
            <button type="submit" className="btn btn-ink">
              Look
            </button>
          </form>
          {lookErr && (
            <p className="err" role="alert">
              {lookErr}
            </p>
          )}
        </section>

        <button type="button" className="btn btn-block btn-ghost" onClick={props.onHow}>
          How Chief works
        </button>

        {!isTouch() && (
          <section className="acct-sec">
            {phone ? (
              <PhoneQR />
            ) : (
              <button type="button" className="btn btn-block" onClick={() => setPhone(true)}>
                <Icon name="phone" />
                Open Chief on your phone
              </button>
            )}
          </section>
        )}
      </div>
    </Sheet>
  );
}

/** Open Chief on your phone: the QR for Phantom's or Solflare's own browser, where signing works. */
export function PhoneSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Sheet open={open} onClose={onClose} hash="phone" title="Open Chief on your phone" sub="Scan the code with your phone's camera. Chief opens in your wallet app's own browser, where you can connect and sign.">
      <PhoneQR />
    </Sheet>
  );
}

/** Before signing after a reload, with more than one wallet in the browser: which one signs. */
export function WhichWalletSheet({ wallets, onPick }: { wallets: Wallet[]; onPick: (w: Wallet | null) => void }) {
  return (
    <Sheet open onClose={() => onPick(null)} title="Which wallet?" sub="Pick the wallet that signs this.">
      <WalletButtons wallets={wallets} signingIn={null} onPick={onPick} verb="Use" />
    </Sheet>
  );
}
