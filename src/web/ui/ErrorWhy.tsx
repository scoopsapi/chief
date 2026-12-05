// The reason under a "Not sent" or "It reached Solana but failed" heading: plain words, and, when a program refused it,
// its short code in a Details line (the raw text only with ?inside=1).
import { plainErrorParts } from "../errors";
import { INSIDE } from "./shared";

export function ErrorWhy({ raw }: { raw: string }) {
  const { text, code } = plainErrorParts(raw);
  return (
    <>
      <p className="notsent-why">{text}</p>
      {code && (
        <details className="notsent-code">
          <summary>Details</summary>
          <span className="mono">{code}</span>
        </details>
      )}
      {INSIDE && text !== raw && <p className="notsent-raw mono">{raw}</p>}
    </>
  );
}
