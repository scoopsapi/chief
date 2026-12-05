// The phone moment: a QR code that opens the current page inside Phantom's or Solflare's own browser, where signing
// works. Shown in the Connect sheet (a desktop with no wallet) and in Your account ("Open on your phone").
import { useEffect, useState } from "react";
import { inWalletLinks } from "../wallet";
import { WALLET_LOGO } from "../config";

type Target = "phantom" | "solflare";

export function PhoneQR() {
  const [target, setTarget] = useState<Target>("phantom");
  // The page changes its address with pushState: read it when the block opens (sheets mount it fresh each time).
  const [href] = useState(() => location.href.replace(/#.*$/, ""));
  const link = inWalletLinks(href)[target];
  // The encoder loads on first use, so pages that never show the QR do not carry it.
  const [qr, setQr] = useState<{ d: string; size: number } | null | "error">(null);
  useEffect(() => {
    let off = false;
    setQr(null);
    import("../qr")
      .then(({ qrMatrix, qrPath }) => !off && setQr(qrPath(qrMatrix(link))))
      .catch(() => !off && setQr("error"));
    return () => {
      off = true;
    };
  }, [link]);

  return (
    <div className="phone-qr">
      <div className="seg" role="radiogroup" aria-label="Wallet app">
        {(["phantom", "solflare"] as const).map((t) => (
          <button key={t} type="button" role="radio" aria-checked={target === t} onClick={() => setTarget(t)}>
            <img src={WALLET_LOGO[t]} alt="" width={16} height={16} className="seg-logo" />
            {t === "phantom" ? "Phantom" : "Solflare"}
          </button>
        ))}
      </div>
      {qr && qr !== "error" ? (
        <svg className="qr" viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label={`QR code for ${link}`} shapeRendering="crispEdges">
          <rect width={qr.size} height={qr.size} fill="#fff" />
          <path d={qr.d} fill="#141413" />
        </svg>
      ) : qr === "error" ? (
        <p className="muted">This address is too long for a QR code.</p>
      ) : (
        <div className="qr qr-wait" aria-hidden="true" />
      )}
      <p className="qr-note">
        Scan it with your phone's camera. It opens in {target === "phantom" ? "Phantom" : "Solflare"}'s own browser, where you can sign.{" "}
        <a href={link} target="_blank" rel="noreferrer">
          The link
        </a>
      </p>
    </div>
  );
}
