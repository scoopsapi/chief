// The first thing read under a wallet's total: its strongest finding in big plain type, up to two more under it, and
// "See all findings" when there are more. A wallet where the agent looked and found nothing says so once.
import { Fragment, useState, type ReactNode } from "react";
import type { Headline } from "../findings";

/** The finding headline shows at most this many before "See all findings". */
export const HEADLINE_SHOWN = 3;

/** A sentence with its dollar figures set in bold, so the amount is what the eye lands on. */
export function withDollars(line: string): ReactNode {
  const parts = line.split(/([−+-]?\$[\d,]+(?:\.\d+)?(?:[kKmM]\b)?)/);
  return parts.map((p, i) => (i % 2 === 1 ? <strong key={i} className="hl-usd">{p}</strong> : <Fragment key={i}>{p}</Fragment>));
}

export function HeadlineFindings({ headline }: { headline: Headline }) {
  const [all, setAll] = useState(false);
  if (headline.quiet)
    return (
      <div className="headline headline-quiet" aria-label="What Chief found">
        <p className="hl-top">Nothing stands out in this wallet today.</p>
      </div>
    );
  const [top, ...rest] = headline.items;
  if (!top) return null;
  const more = all ? rest : rest.slice(0, HEADLINE_SHOWN - 1);
  const hidden = rest.length - more.length;
  return (
    <section className="headline" aria-label="What Chief found">
      <p className="hl-top">{withDollars(top.line)}</p>
      {more.length > 0 && (
        <ul className="hl-more">
          {more.map((f) => (
            <li key={f.id}>{withDollars(f.line)}</li>
          ))}
        </ul>
      )}
      {(hidden > 0 || all) && rest.length > HEADLINE_SHOWN - 1 && (
        <button type="button" className="linklike hl-all" onClick={() => setAll((a) => !a)} aria-expanded={all}>
          {all ? "Show fewer" : "See all findings"}
        </button>
      )}
    </section>
  );
}
