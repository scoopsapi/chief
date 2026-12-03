// The phone moment: on desktop, a QR code that opens the current view inside Phantom's or Solflare's own browser.
import { useEffect, useRef, useState } from "react";
import { inWalletLinks } from "../wallet";

type Target = "phantom" | "solflare";

export function PhoneQR() {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<Target>("phantom");
  const [href, setHref] = useState(() => location.href);
  const box = useRef<HTMLDivElement>(null);

  // Follow the view: the page changes its URL with pushState, so read it each time the panel opens.
  useEffect(() => {
    if (open) setHref(location.href);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const onDown = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    addEventListener("keydown", onKey);
    addEventListener("mousedown", onDown);
    return () => {
      removeEventListener("keydown", onKey);
      removeEventListener("mousedown", onDown);
    };
  }, [open]);

  const link = inWalletLinks(href)[target];
  // The encoder loads on first open, so pages that never show the QR do not carry it.
  const [qr, setQr] = useState<{ d: string; size: number } | null | "error">(null);
  useEffect(() => {
    if (!open) return;
    let off = false;
    import("../qr")
      .then(({ qrMatrix, qrPath }) => !off && setQr(qrPath(qrMatrix(link))))
      .catch(() => !off && setQr("error"));
    return () => {
      off = true;
    };
  }, [open, link]);

  return (
    <div className="phone-qr" ref={box}>
      <button className="icon-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-controls="phone-qr-panel" aria-label="Open this view on your phone" title="Open on your phone">
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8">
          <rect x="6.5" y="2.5" width="11" height="19" rx="2.5" />
          <path d="M10.5 18.5h3" strokeLinecap="round" />
        </svg>
      </button>
      {open && (
        <div className="qr-panel" id="phone-qr-panel" role="dialog" aria-label="Open this view on your phone">
          <p className="qr-title">Open this view on your phone</p>
          <div className="qr-tabs" role="tablist" aria-label="Wallet app">
            {(["phantom", "solflare"] as const).map((t) => (
              <button key={t} role="tab" aria-selected={target === t} className={`chip ${target === t ? "chip-on" : ""}`} onClick={() => setTarget(t)}>
                {t === "phantom" ? "Phantom" : "Solflare"}
              </button>
            ))}
          </div>
          {qr && qr !== "error" ? (
            <svg className="qr" viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label={`QR code for ${link}`} shapeRendering="crispEdges">
              <rect width={qr.size} height={qr.size} fill="#fff" />
              <path d={qr.d} fill="#0b0c18" />
            </svg>
          ) : qr === "error" ? (
            <p className="muted">This address is too long for a QR code.</p>
          ) : (
            <div className="qr qr-wait" aria-hidden="true" />
          )}
          <p className="qr-note">
            Scan with your phone's camera: it opens in {target === "phantom" ? "Phantom" : "Solflare"}'s own browser, where you can sign.{" "}
            <a href={link} target="_blank" rel="noreferrer">
              Link
            </a>
          </p>
        </div>
      )}
    </div>
  );
}
