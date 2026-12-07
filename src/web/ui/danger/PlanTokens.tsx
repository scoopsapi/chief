// The tokens a plan may buy: pasted addresses (up to PLAN_MAX_BUY_MINTS), each named by the server's check where it can
// (symbol and name), or flagged when it fails the token checks. The plan's buy permission allows only these, on chain.
import { useEffect, useState } from "react";
import { PLAN_MAX_BUY_MINTS } from "../../../core/follow/contract";
import { USDC_MINT } from "../../../core/jupiter";
import type { TokenCheck } from "../../live/types";
import { isAddress } from "../format";
import { Addr } from "./parts";
import type { TokenNames } from "./tokenNames";

export type TokenPick = { mints: string[]; ready: boolean; checks: TokenCheck[] | null };

/** The pasted text read into addresses (lines, commas or spaces), with what's wrong with it, if anything. */
function parse(text: string): { mints: string[]; problem: string | null } {
  const parts = text.split(/[\s,]+/).map((t) => t.trim()).filter(Boolean);
  const bad = parts.find((p) => !isAddress(p));
  if (bad) return { mints: [], problem: `"${bad.length > 16 ? `${bad.slice(0, 16)}…` : bad}" isn't a token address (32 to 44 letters and digits).` };
  const mints = [...new Set(parts)];
  if (mints.includes(USDC_MINT)) return { mints: [], problem: "USDC is what the plan holds and sells back into; list only the tokens it may buy." };
  if (mints.length > PLAN_MAX_BUY_MINTS) return { mints: [], problem: `At most ${PLAN_MAX_BUY_MINTS} tokens during the beta.` };
  return { mints, problem: null };
}

export function PlanTokens({ check, initial = [], onChange, known }: { check: (mints: string[]) => Promise<TokenCheck[] | null>; initial?: string[]; onChange: (t: TokenPick) => void; known?: TokenNames }) {
  const [text, setText] = useState(initial.join("\n"));
  const [checks, setChecks] = useState<TokenCheck[] | null | undefined>(undefined); // undefined: not checked yet; null: no check offered
  const [busy, setBusy] = useState(false);
  const { mints, problem } = parse(text);
  const failed = (checks ?? []).filter((c) => !c.ok);
  const ready = mints.length > 0 && !problem && checks !== undefined && failed.length === 0;

  useEffect(() => {
    onChange({ mints, ready, checks: checks ?? null });
  }, [text, checks]);

  async function run() {
    setBusy(true);
    try {
      setChecks(await check(mints));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="dz-tokens" aria-label="Tokens the plan may buy">
      <label className="dz-field">
        <span>Tokens the plan may buy: paste their addresses (mints), one per line, up to {PLAN_MAX_BUY_MINTS}</span>
        <textarea rows={3} value={text} onChange={(e) => (setText(e.target.value), setChecks(undefined))} spellCheck={false} autoComplete="off" aria-label="Token addresses" />
      </label>
      {problem && <p className="err">{problem}</p>}
      {!problem && mints.length > 0 && checks === undefined && (
        <div className="card-actions">
          <button className="btn btn-small" disabled={busy} onClick={() => void run()}>
            {busy ? "Checking…" : `Check ${mints.length === 1 ? "this token" : `these ${mints.length} tokens`}`}
          </button>
        </div>
      )}
      {checks === null && <p className="dz-again">The names couldn't be checked here. Check each address yourself; the setup still refuses a token that fails the token checks.</p>}
      {checks && (
        <ul className="dz-tokenlist">
          {mints.map((m) => {
            const c = checks.find((x) => x.mint === m);
            // The check's name, else a name the plan already keeps for it (a token it lists today): "No name found" only
            // when neither knows one.
            const symbol = c?.symbol ?? known?.(m)?.symbol ?? null;
            const name = c?.name ?? known?.(m)?.name ?? null;
            return (
              <li key={m} className={c && !c.ok ? "dz-token-bad" : ""} aria-label={`Token ${symbol ?? m}`}>
                {symbol ? <strong>{symbol}</strong> : <strong>No name found</strong>} {name && <span>{name}</span>} <Addr a={m} />
                {c && !c.ok ? <span className="dz-token-why">{c.why ?? "Fails the token checks."}</span> : !symbol && <span className="dz-token-why muted">Check this address yourself before you go on.</span>}
              </li>
            );
          })}
        </ul>
      )}
      {failed.length > 0 && <p className="err">Remove the token{failed.length === 1 ? "" : "s"} that fail{failed.length === 1 ? "s" : ""} the checks to go on.</p>}
    </div>
  );
}
