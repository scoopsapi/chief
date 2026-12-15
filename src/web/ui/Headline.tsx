// The first thing read under a wallet's total: its strongest finding in big plain type, at most two more under it, and
// "See all findings" when there are more ("See trading habits" when the rest are in the trading habits). A wallet where
// the agent looked and found nothing says so once.
import { Fragment, useState, type ReactNode } from "react";
import { wholeDollars } from "../../core/detectors/format";
import type { Caught, Headline } from "../findings";
import { ago, clockDated } from "./format";

/** The finding headline shows at most this many before "See all findings": the headline and two more lines, all that
 * the agent's own findings hold (MAX_FINDINGS in core/topFinding.ts). Only a longer list (the trading habits standing
 * in for findings not saved yet, or the sample demo's four) has more to grow into. */
export const HEADLINE_SHOWN = 3;

/** A sentence with its dollar figures set in bold (whole dollars from $1,000 up), so the amount is what the eye lands on. */
export function withDollars(line: string): ReactNode {
  const parts = wholeDollars(line).split(/([−+-]?\$[\d,]+(?:\.\d+)?(?:[kKmM]\b)?)/);
  return parts.map((p, i) => (i % 2 === 1 ? <strong key={i} className="hl-usd">{p}</strong> : <Fragment key={i}>{p}</Fragment>));
}

/**
 * onAll: when given, and this list has nothing more of its own to show, "See trading habits" opens where the rest are
 * (the trading habits fold); the page passes it when the habits hold findings the headline doesn't show. With more of
 * its own, "See all findings" grows this list in place ("Show fewer" folds it again).
 */
export function HeadlineFindings({ headline, onAll }: { headline: Headline; onAll?: () => void }) {
  const [all, setAll] = useState(false);
  // "Nothing stands out", said once: the agent's own one line.
  if (headline.quiet)
    return (
      <section className="headline headline-quiet" aria-label="What Chief found">
        <p className="hl-top">{withDollars(headline.items[0]!.line)}</p>
      </section>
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
          {more.map((f, i) => (
            <li key={`${f.kind}-${i}`}>{withDollars(f.line)}</li>
          ))}
        </ul>
      )}
      {(hidden > 0 || all) && rest.length > HEADLINE_SHOWN - 1 ? (
        <button type="button" className="linklike hl-all" onClick={() => setAll((a) => !a)} aria-expanded={all}>
          {all ? "Show fewer" : "See all findings"}
        </button>
      ) : onAll ? (
        <button type="button" className="linklike hl-all" onClick={onAll}>
          See trading habits
        </button>
      ) : null}
    </section>
  );
}

/**
 * "Chief caught this": the last few things Chief noticed on this wallet over time, each with when, then one line of
 * proof that it keeps checking. Hidden when it caught nothing.
 */
export function CaughtStrip({ caught, checked, now }: { caught: Caught[]; checked: { count: number; since: string } | null; now: number }) {
  if (caught.length === 0) return null;
  return (
    <section className="caught" aria-labelledby="caught-h">
      <h2 id="caught-h" className="caught-h">
        Chief caught this
      </h2>
      <ol className="caught-list">
        {caught.map((c, i) => (
          <li key={`${c.at}-${i}`}>
            <time className="caught-t" dateTime={c.at} title={clockDated(c.at, now)}>
              {ago(c.at, now)}
            </time>
            <span className="caught-line">{wholeDollars(c.line)}</span>
          </li>
        ))}
      </ol>
      {checked && <p className="caught-proof">{checked.count > 1 ? `Checked ${checked.count} times since ${clockDated(checked.since, now)}` : `First checked ${clockDated(checked.since, now)}`}</p>}
    </section>
  );
}
