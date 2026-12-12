// Chief's shared pieces, used by the wallet side and the Danger Zone alike (styles in brand.css):
//   ChiefMark, Lockup           the Bumpwise "b" and the "chief / by bumpwise" lockup
//   Sheet                       a bottom sheet on a phone, a centred glass panel on a desktop
//   Details                     the one fold pattern ("Why?", "Account details", "How this is verified")
//   TokenLogo                   a token's logo, or a coloured disc with its letters when there is none
//   Amount, Money, Change       token amounts with dollars next to them, signed changes
//   Notice, Resting, Empty, Skeleton, Toast   the states every list and page needs
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./icons";
import { money, pct, signedMoney, tokenAmount, toneOf } from "./format";

// ---------------------------------------------------------------------------------------------- the brand

/** The Bumpwise "b": ink stem and bowl, a cobalt tick on top. Follows the ink colour in dark mode. */
export function ChiefMark({ size = 30 }: { size?: number }) {
  // The real Bumpwise "b" (public/bumpwise-logo.png), as two masks so it takes the theme's ink and cobalt: the
  // proportions are the logo's own, never redrawn. The glyph fills about 95% of the mask's height.
  const h = Math.round(size * 0.82);
  return (
    <span className="chief-mark" style={{ height: h, width: Math.round(h * (176 / 300)) }} aria-hidden="true">
      <span className="cm-ink" />
      <span className="cm-blue" />
    </span>
  );
}

/** "chief / by bumpwise", as a home link. */
export function Lockup({ href = "/", onClick }: { href?: string; onClick?: () => void }) {
  return (
    <a
      className="brand"
      href={href}
      aria-label="Chief by Bumpwise, home"
      onClick={
        onClick
          ? (e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
              e.preventDefault();
              onClick();
            }
          : undefined
      }
    >
      <ChiefMark />
      <span className="brand-word" aria-hidden="true">
        <span className="brand-name">chief</span>
        <span className="brand-by">by bumpwise</span>
      </span>
    </a>
  );
}

// ---------------------------------------------------------------------------------------------- sheets

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"]), summary';

/** Content inside a sheet says a signature is under way (true) or over (false), so the sheet refuses to close meanwhile. */
export const SheetBusy = createContext<(busy: boolean) => void>(() => {});

/** Lets content inside a sheet close it (a "Done" button), going back through history like the × does. */
const SheetCtx = createContext<{ close: () => void } | null>(null);
export const useSheet = () => useContext(SheetCtx);

export type SheetProps = {
  /** Whether it shows. Closed sheets render nothing. */
  open: boolean;
  /** Called when the person closes it: ×, Esc, a tap on the dim area, or the browser's back button. */
  onClose: () => void;
  title: ReactNode;
  /** A line under the title. */
  sub?: ReactNode;
  /** Its address in the URL (#trade-JUP), so the back button closes it and a link can open it. */
  hash?: string;
  /** Pinned to the bottom of the sheet, on glass: the main buttons. */
  footer?: ReactNode;
  /** A signature is under way: the sheet does not close, and says why. */
  busy?: boolean;
  /** A wider panel on a desktop (720 px rather than 540). */
  wide?: boolean;
  /** Something before the title (an avatar, a token logo). */
  lead?: ReactNode;
  className?: string;
  children: ReactNode;
};

/**
 * A sheet over the page: a bottom sheet on a phone (grab handle, up to 92% of the height, scrolling inside), a centred
 * glass panel on a desktop. One at a time; an "Are you sure?" is a step inside it, never a second sheet. Focus moves
 * in and stays in; Esc and the back button close it; closing during a signature is refused with a plain line.
 */
export function Sheet(props: SheetProps) {
  if (!props.open) return null;
  return createPortal(<SheetBody {...props} />, document.body);
}

function SheetBody({ onClose, title, sub, hash, footer, busy = false, wide, lead, className = "", children }: SheetProps) {
  const ids = useId();
  const box = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const pushed = useRef(false);
  const [nudge, setNudge] = useState(false);
  useEffect(() => {
    if (!busy) setNudge(false);
  }, [busy]);

  const requestClose = useCallback(() => {
    if (busyRef.current) return setNudge(true);
    if (pushed.current && location.hash === `#${hash}`) history.back(); // the popstate below closes it
    else closeRef.current();
  }, [hash]);

  // The sheet's own history entry: the back button closes it.
  useEffect(() => {
    if (!hash) return;
    const h = `#${hash}`;
    if (location.hash !== h) {
      history.pushState(history.state, "", `${location.pathname}${location.search}${h}`);
      pushed.current = true;
    }
    const onPop = () => {
      if (location.hash === h) return;
      if (busyRef.current) {
        history.pushState(history.state, "", `${location.pathname}${location.search}${h}`);
        setNudge(true);
        return;
      }
      pushed.current = false;
      closeRef.current();
    };
    addEventListener("popstate", onPop);
    return () => {
      removeEventListener("popstate", onPop);
      // Closed from inside (Done, signing out, a finished step): drop the #hash where it is. Going back instead would
      // race with any navigation that closed it (the back would land after it).
      if (pushed.current && location.hash === h) history.replaceState(history.state, "", `${location.pathname}${location.search}`);
      pushed.current = false;
    };
  }, [hash]);

  // Focus: into the sheet on open, kept inside while open, back where it was on close. The page behind can't scroll.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const el = box.current!;
    const first = el.querySelector<HTMLElement>("[data-autofocus]") ?? el;
    first.focus({ preventScroll: true });
    const root = document.documentElement;
    const overflow = root.style.overflow;
    root.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        requestClose();
        return;
      }
      if (e.key !== "Tab") return;
      const items = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.offsetParent !== null || x === document.activeElement);
      if (!items.length) return e.preventDefault();
      const a = items[0]!;
      const z = items[items.length - 1]!;
      if (e.shiftKey && (document.activeElement === a || document.activeElement === el)) {
        e.preventDefault();
        z.focus();
      } else if (!e.shiftKey && document.activeElement === z) {
        e.preventDefault();
        a.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      root.style.overflow = overflow;
      if (before && document.contains(before)) before.focus({ preventScroll: true });
    };
  }, [requestClose]);

  return (
    <SheetCtx.Provider value={{ close: requestClose }}>
      <div
        className="sheet-scrim"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) requestClose();
        }}
      >
        <div
          ref={box}
          className={`sheet ${wide ? "sheet-wide" : ""} ${className}`}
          role="dialog"
          aria-modal="true"
          aria-labelledby={`${ids}-t`}
          aria-describedby={sub ? `${ids}-s` : undefined}
          tabIndex={-1}
          data-sheet={hash}
        >
          <div className="sheet-grab" aria-hidden="true" />
          <div className="sheet-head">
            {lead}
            <div style={{ flex: 1, minWidth: 0 }}>
              <h2 className="sheet-title" id={`${ids}-t`}>
                {title}
              </h2>
              {sub && (
                <p className="sheet-sub" id={`${ids}-s`}>
                  {sub}
                </p>
              )}
            </div>
            <button type="button" className="sheet-x" onClick={requestClose} aria-label="Close">
              <Icon name="x" />
            </button>
          </div>
          <div className="sheet-body">{children}</div>
          {(footer || nudge) && (
            <div className="sheet-bar">
              {nudge && (
                <p className="sheet-blocked" role="status">
                  Finish or cancel in your wallet first.
                </p>
              )}
              {footer}
            </div>
          )}
        </div>
      </div>
    </SheetCtx.Provider>
  );
}

// ---------------------------------------------------------------------------------------------- folds

/**
 * The one fold pattern: a line saying what is inside, an optional count or summary on the right, closed by default.
 * `card` draws it as a card of its own.
 */
/** A fold. `peek` is shown under the summary line while the fold is closed (part of the summary, so a tap on it opens
 * the fold); the fold's own content is expected to say it again in full. */
export function Details({ summary, sum, peek, defaultOpen, card, className = "", onToggle, children }: { summary: ReactNode; sum?: ReactNode; peek?: ReactNode; defaultOpen?: boolean; card?: boolean; className?: string; onToggle?: (open: boolean) => void; children: ReactNode }) {
  const [open, setOpen] = useState(Boolean(defaultOpen));
  return (
    <details
      className={`fold ${card ? "fold-card" : ""} ${className}`}
      open={defaultOpen || undefined}
      onToggle={(e) => {
        const o = (e.currentTarget as HTMLDetailsElement).open;
        setOpen(o);
        onToggle?.(o);
      }}
    >
      <summary className={peek && !open ? "has-peek" : undefined}>
        <span>{summary}</span>
        {sum !== undefined && sum !== null && <span className="fold-sum">{sum}</span>}
        {peek && !open && <span className="fold-peek">{peek}</span>}
      </summary>
      {/* Folded content renders only once opened: a closed fold costs nothing. */}
      {open && <div className="fold-in">{children}</div>}
    </details>
  );
}

// ---------------------------------------------------------------------------------------------- tokens and money

const KNOWN: Record<string, { bg: string; fg?: string }> = {
  So11111111111111111111111111111111111111112: { bg: "linear-gradient(135deg, #9945ff, #14f195)" },
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { bg: "#2775ca" },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: { bg: "#26a17b" },
};
const PALETTE = ["#2b4fb3", "#17794a", "#b07a12", "#7a4fb3", "#b4362b", "#2a7f8f", "#8a6d3b", "#5b6b2f", "#a34d7a", "#3d5a80"];
const hashOf = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

/** A token's logo; with no logo (or one that fails to load), a disc in a colour of its own with its first letters. */
export function TokenLogo({ symbol, mint, src, size }: { symbol: string | null | undefined; mint: string; src?: string | null; size?: "sm" | "lg" }) {
  const [broken, setBroken] = useState(false);
  const letters = (symbol ?? mint).replace(/^\$/, "").slice(0, symbol && symbol.length <= 4 ? 4 : 3).toUpperCase();
  const known = KNOWN[mint];
  const bg = known?.bg ?? PALETTE[hashOf(mint) % PALETTE.length];
  const show = src && !broken;
  return (
    <span className={`tok ${size ? `tok-${size}` : ""}`} style={show ? undefined : { background: bg, color: known?.fg ?? "#fff" }} aria-hidden="true">
      {show ? <img src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setBroken(true)} /> : letters}
    </span>
  );
}

/** "300 JUP ($102.30)": a token amount with its dollars beside it. Pass usd = null when it has no price. */
export function Amount({ n, sym, usd }: { n: number; sym: string; usd?: number | null }) {
  return (
    <span className="amt">
      {tokenAmount(n)} <span className="sym">{sym}</span>
      {usd !== undefined && usd !== null && Number.isFinite(usd) && <span className="usd"> ({money(usd)})</span>}
    </span>
  );
}

/** Dollars. `signed` writes a change ("+$6.00"). */
export function Money({ usd, signed }: { usd: number | null | undefined; signed?: boolean }) {
  return <span className="money-v">{signed ? signedMoney(usd) : money(usd)}</span>;
}

/** A change, coloured: "−$118.20 (−3.8%)", or just the percent. */
export function Change({ usd, pct: p, suffix }: { usd?: number | null; pct?: number | null; suffix?: string }) {
  const tone = toneOf(p ?? usd ?? null);
  const parts = [usd !== undefined && usd !== null ? signedMoney(usd) : null, p !== undefined && p !== null ? (usd !== undefined && usd !== null ? `(${pct(p)})` : pct(p)) : null].filter(Boolean);
  if (!parts.length) return null;
  return (
    <span className={`chg ${tone}`}>
      {parts.join(" ")}
      {suffix ? ` ${suffix}` : ""}
    </span>
  );
}

// ---------------------------------------------------------------------------------------------- states

/** A tinted line with an icon: info (cobalt), rest (Chief is resting), warn (amber), danger (red), ok (green). */
export function Notice({ tone = "info", icon, title, children, action, role }: { tone?: "info" | "rest" | "warn" | "danger" | "ok"; icon?: IconName; title?: ReactNode; children?: ReactNode; action?: ReactNode; role?: "status" | "alert" | "note" }) {
  const name: IconName = icon ?? (tone === "rest" ? "clock" : tone === "warn" ? "warning" : tone === "danger" ? "warning" : tone === "ok" ? "check" : "info");
  return (
    <div className={`notice notice-${tone}`} role={role}>
      <Icon name={name} />
      <div>
        {title && <p className="notice-t">{title}</p>}
        {children && <div className="notice-s">{children}</div>}
        {action}
      </div>
    </div>
  );
}

/** "Chief is resting until 7:00 PM": what still works while the day's shared budget is out. */
export function Resting({ until, children }: { until: string; children?: ReactNode }) {
  return (
    <Notice tone="rest" title={`Chief is resting until ${until}`} role="status">
      {children ?? "It has used today's market data. Your balances still update."}
    </Notice>
  );
}

/** One sentence and the one next thing to do. */
export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty-block">
      <p>{children}</p>
      {action}
    </div>
  );
}

/** The shape of what is coming, so nothing jumps when it lands: a number, lines, or rows. */
export function Skeleton({ kind = "lines", count = 3, label = "Loading" }: { kind?: "num" | "lines" | "rows"; count?: number; label?: string }) {
  return (
    <div role="status" aria-label={label} aria-busy="true">
      {kind === "num" ? (
        <div className="sk sk-num" />
      ) : (
        Array.from({ length: count }, (_, i) => <div key={i} className={`sk ${kind === "rows" ? "sk-row" : "sk-line"}`} style={kind === "lines" ? { width: `${92 - i * 14}%` } : { marginBottom: 8 }} />)
      )}
    </div>
  );
}

/** A short line that floats at the bottom for a few seconds, with one action ("Deleted · Undo"). */
export function Toast({ children, action, onDone, ms = 6000 }: { children: ReactNode; action?: ReactNode; onDone: () => void; ms?: number }) {
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const t = setTimeout(() => done.current(), ms);
    return () => clearTimeout(t);
  }, [ms]);
  return createPortal(
    <div className="toast" role="status" aria-live="polite">
      <span>{children}</span>
      {action}
    </div>,
    document.body,
  );
}
