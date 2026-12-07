// The pieces both Danger Zone chapters (Breakout and your plan) are built from, in plan B's order: the title with its
// state and the two buttons (Manage, Add money), the value first (what the account is worth, what it made since you
// started, never counting money you added or took out), the latest activity in plain words with everything else one
// fold away, and the account's details folded at the end.
import type { ReactNode } from "react";
import type { AccountMoney, FollowAccount, FollowRule, JournalEntry, Transfer } from "../../../core/follow/contract";
import { USDC_MINT } from "../../../core/jupiter";
import { Details } from "../kit";
import { Icon } from "../icons";
import { ago, shortAddr } from "../format";
import { useNow } from "../shared";
import { sourceOf } from "./ruleText";
import { money, signedMoney, signedPct, Tx, when } from "./parts";
import { Journal } from "./Running";
import { VaultChart } from "./Results";
import type { TokenNames } from "./tokenNames";

/** How a chapter's state reads: a heading word or two, its tone, and the sentence under it. */
export type ChapterState = {
  head: string;
  short?: string;
  tone: "live" | "paused" | "stopped" | "problem" | "revoked";
  text: string;
};

/** The chapter's title row: name, state pill, and its main buttons (two equal buttons on a phone). */
export function ChapterHead({ id, title, line, state, actions }: { id: string; title: string; line: string; state: ChapterState | null; actions?: ReactNode }) {
  return (
    <header className="dz-ch-head">
      <div className="dz-ch-title">
        <h2 id={id} className="dz-ch-h">
          {title}
        </h2>
        {state && <span className={`pill dz-ch-pill dz-tone-${state.tone}`}>{state.short ?? state.head}</span>}
      </div>
      <p className="dz-ch-line">{line}</p>
      {actions && <div className="dz-ch-actions">{actions}</div>}
    </header>
  );
}

/** The chapter's body: the money and what it holds in the main column; activity and details at the side (desktop). */
export function ChapterBody({ main, side }: { main: ReactNode; side: ReactNode }) {
  return (
    <div className="dz-ch-body">
      <div className="dz-ch-main">{main}</div>
      <div className="dz-ch-side">{side}</div>
    </div>
  );
}

/** The state, said once in a heading and a sentence (the status the old page had in its own panel). */
export function StateLine({ state, children }: { state: ChapterState; children?: ReactNode }) {
  return (
    <div className={`dz-state dz-state-${state.tone}`} role={state.tone === "problem" || state.tone === "stopped" ? "status" : undefined}>
      <h3 className="dz-state-h">
        <span className="dz-dot" aria-hidden="true" /> {state.head}
      </h3>
      <p className="dz-state-t">{state.text}</p>
      {children}
    </div>
  );
}

const pctOf = (gain: number | null, base: number) => (gain === null || !(base > 0) ? null : (gain / base) * 100);

/**
 * The value first: what the account is worth now, and what it made since it started (now − put in + taken out), so
 * money added or withdrawn is never a gain or a loss. The chart marks each deposit and withdrawal.
 */
export function ValueBlock({
  label,
  money: m,
  series,
  transfers,
  since,
  children,
}: {
  label: string;
  money: AccountMoney | null | undefined;
  series: { at: string; usd: number }[];
  transfers?: Transfer[];
  since: string;
  children?: ReactNode;
}) {
  const last = [...series].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).pop();
  const now = m?.nowUsd ?? last?.usd ?? null;
  const gain = m ? m.gainUsd : null;
  const pct = m ? pctOf(gain, m.putInUsd) : null;
  const tone = gain === null ? "" : gain > 0.005 ? "up" : gain < -0.005 ? "down" : "";
  return (
    <section className="dz-value" aria-label={label}>
      <p className="dz-value-k">{label}</p>
      <p className="dz-value-now big-num">{now === null ? "—" : money(now)}</p>
      {gain !== null && (
        <p className={`dz-value-change ${tone}`}>
          {signedMoney(gain)}
          {pct !== null ? ` (${signedPct(pct)})` : ""} since you started,{" "}
          {new Date(since).toLocaleDateString([], {
            month: "short",
            day: "numeric",
          })}
          {m?.estimated ? <span className="dz-small muted"> · about: this account began before Chief recorded deposits</span> : null}
        </p>
      )}
      {m && (
        <p className="dz-value-flow dz-small muted">
          Put in {money(m.putInUsd)}
          {m.takenOutUsd > 0 ? ` · taken out ${money(m.takenOutUsd)}` : ""}
          {m.unpricedOut ? " · plus tokens withdrawn with no price" : ""} · now worth {now === null ? "unknown" : money(now)}
        </p>
      )}
      {children}
      {series.length > 0 && <VaultChart points={series} marks={marksOf(series, transfers)} />}
    </section>
  );
}

/** The chart's marks: each deposit and withdrawal that landed, but not the setup's deposit the line starts from. */
function marksOf(series: { at: string }[], transfers: Transfer[] | undefined) {
  const start = Math.min(...series.map((p) => Date.parse(p.at)));
  return (transfers ?? []).filter((t) => t.state === "landed" && t.usd !== null && Date.parse(t.at) > start + 60_000).map((t) => ({ at: t.at, kind: t.kind, usd: t.usd! }));
}

/** "You, for real" next to "Breakout, on paper": two bars on one scale, each with its percent. */
export function Bars({ mine, paper, note }: { mine: number | null; paper: number | null; note?: ReactNode }) {
  if (mine === null && paper === null) return null;
  const top = Math.max(Math.abs(mine ?? 0), Math.abs(paper ?? 0), 1);
  const bar = (v: number | null, ghost: boolean) => (
    <span className="dz-bar" aria-hidden="true">
      <i
        className={`${ghost ? "dz-bar-ghost" : ""} ${v !== null && v < 0 ? "dz-bar-down" : ""}`}
        style={{
          width: `${v === null ? 0 : Math.max(2, (Math.abs(v) / top) * 100)}%`,
        }}
      />
    </span>
  );
  const val = (v: number | null) => <span className={`dz-bar-v ${v === null ? "muted" : v > 0 ? "up" : v < 0 ? "down" : ""}`}>{v === null ? "—" : signedPct(v)}</span>;
  return (
    <div className="dz-bars">
      <div className="dz-bars-row" aria-label={`You, for real: ${mine === null ? "no result yet" : signedPct(mine)}`}>
        <span className="dz-bars-k">You, for real</span>
        {bar(mine, false)}
        {val(mine)}
      </div>
      <div className="dz-bars-row" aria-label={`Breakout, on paper: ${paper === null ? "no closed trade yet" : signedPct(paper)}`}>
        <span className="dz-bars-k muted">Breakout, on paper</span>
        {bar(paper, true)}
        {val(paper)}
      </div>
      {note && <p className="dz-small muted">{note}</p>}
    </div>
  );
}

/** One journal entry in plain words: what happened, to what, for how much. */
export function plainEntry(
  j: JournalEntry,
  rules: FollowRule[] = [],
  names?: TokenNames,
): {
  icon: "coins" | "check" | "warning" | "info" | "clock" | "x";
  tone: "cobalt" | "up" | "down" | "amber" | "";
  title: string;
  sub: string;
} {
  // The entry's own symbol, else the name the plan keeps for that token (a rule's buy can be journaled before the
  // token's symbol is known), else its short address.
  const sym = j.symbol ?? names?.(j.mint)?.symbol ?? shortAddr(j.mint);
  const src = sourceOf(j, rules);
  const by = src.kind === "rule" ? (src.rule ? `your rule: ${src.rule.understood}` : "a rule you've since deleted") : "copying Breakout";
  if (j.transfer) {
    const usd = j.usd === null ? "" : ` ${money(j.usd)}`;
    if (j.state === "failed")
      return {
        icon: "x",
        tone: "down",
        title: `${j.transfer === "deposit" ? "Adding money" : "A withdrawal"} failed`,
        sub: "Nothing moved.",
      };
    if (j.state === "unknown")
      return {
        icon: "clock",
        tone: "amber",
        title: j.transfer === "deposit" ? `Adding${usd}: waiting for Solana` : `Withdrawing${usd}: waiting for Solana`,
        sub: "Sent; Chief checks until it's confirmed.",
      };
    return {
      icon: "coins",
      tone: "cobalt",
      title: j.transfer === "deposit" ? `You added${usd}` : `You withdrew${usd || ` ${sym}`}`,
      sub: j.transfer === "deposit" ? "From your wallet" : "To your wallet",
    };
  }
  if (j.state === "note")
    return {
      icon: "info",
      tone: "amber",
      title: j.why ?? `About ${sym}`,
      sub: src.kind === "rule" ? "From your rule" : "Note",
    };
  const buy = j.side === "buy";
  const part = j.action === "SELL_PART";
  const amount = j.usd === null ? "" : buy ? ` for ${money(j.usd)}` : `: ${money(j.usd)} back`;
  switch (j.state) {
    case "landed":
      return {
        icon: buy ? "coins" : "check",
        tone: buy ? "cobalt" : "up",
        title: buy ? `Bought ${sym}${amount}` : `Sold ${part ? "part of " : ""}${sym}${amount}`,
        sub: by,
      };
    case "skipped":
    case "refused":
    case "missed":
      return {
        icon: "x",
        tone: "",
        title: `${j.state === "missed" ? "Missed" : "Skipped"} ${sym}`,
        sub: j.why ?? by,
      };
    case "failed":
      return {
        icon: "warning",
        tone: "down",
        title: `${buy ? "A buy" : "A sale"} of ${sym} failed`,
        sub: j.why ?? "Nothing changed hands.",
      };
    case "unknown":
      return {
        icon: "warning",
        tone: "amber",
        title: `We couldn't confirm a ${buy ? "buy" : "sale"} of ${sym} went out`,
        sub: "Check Solscan before doing anything about it.",
      };
    default:
      return {
        icon: "clock",
        tone: "amber",
        title: `${buy ? "Buying" : "Selling"} ${sym}`,
        sub: "Sent; waiting for Solana to confirm.",
      };
  }
}

/** The latest three things, in plain words, then everything (the full journal) one fold away. */
export function Activity({ journal, rules, empty, names }: { journal: JournalEntry[]; rules?: FollowRule[]; empty: string; names?: TokenNames }) {
  const now = useNow(60_000);
  const rows = [...journal].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return (
    <section className="dz-activity" aria-label="Latest activity">
      <div className="sec-h">
        <h3>Latest</h3>
      </div>
      {rows.length === 0 ? (
        <p className="empty-block dz-empty">{empty}</p>
      ) : (
        <ul className="c-card flush dz-latest">
          {rows.slice(0, 3).map((j) => {
            const p = plainEntry(j, rules, names);
            return (
              <li key={`${j.ticketId}-${j.at}-${j.state}`} className="dz-latest-row">
                <span className={`ico ${p.tone ? `ico-${p.tone}` : ""}`}>
                  <Icon name={p.icon} />
                </span>
                <span className="dz-latest-t">
                  <span className="dz-latest-title">{p.title}</span>
                  <span className="dz-latest-sub">
                    {ago(j.at, now)} · {p.sub}
                  </span>
                </span>
                <span className="dz-latest-r">{j.signature ? <Tx sig={j.signature}>Solscan ↗</Tx> : null}</span>
              </li>
            );
          })}
        </ul>
      )}
      {rows.length > 0 && (
        <Details summary="All activity" sum={`${rows.length} ${rows.length === 1 ? "entry" : "entries"}`}>
          <Journal state={{ journal, rules }} empty={empty} names={names} />
        </Details>
      )}
    </section>
  );
}

/** Where the money is, the limits on chain and every address, folded. `extra` adds lines (the feed, the tokens). */
export function AccountDetails({ account, keyName, extra }: { account: FollowAccount; keyName: string; extra?: ReactNode }) {
  const now = useNow(60_000);
  return (
    <Details summary="Account details" sum="on the blockchain" card>
      <div className="dz-vault">
        <dl className="facts">
          <div>
            <dt>Where the money is</dt>
            <dd>
              <a href={`https://solscan.io/account/${account.vault}`} target="_blank" rel="noreferrer" className="mono" title={account.vault}>
                {shortAddr(account.vault, 6)} ↗
              </a>
              <small>Track it yourself on Solscan, whether or not this page is up.</small>
            </dd>
          </div>
          <div>
            <dt>Owned by</dt>
            <dd className="mono">your wallet {shortAddr(account.owner)}</dd>
          </div>
          <div>
            <dt>Limits on chain</dt>
            <dd>
              {money(account.usdcDailyCapUsd)} of buys a day · {money(account.perSwapMaxUsd)} a swap
              <small>Sales back into USDC are never capped.</small>
            </dd>
          </div>
          {extra}
          <div>
            <dt>Set up</dt>
            <dd>
              {ago(account.createdAt, now)} · {when(account.createdAt)}
              <small>
                {account.createdSignatures.map((s, i) => (
                  <span key={s}>
                    {i > 0 && " "}
                    <Tx sig={s}>{`tx ${i + 1} ↗`}</Tx>
                  </span>
                ))}
              </small>
            </dd>
          </div>
        </dl>
        <Details summary="Every address" sum="7">
          <dl className="facts dz-addrs">
            {(
              [
                ["Owner (your wallet)", account.owner],
                ["Smart account", account.settings],
                [keyName, account.chiefKey],
                ["Buy permission", account.buyPolicy],
                ["Sell permission", account.sellPolicy],
                ["Swap guard", account.guardProgram],
                ["Stop flag", account.stopFlag],
              ] as const
            ).map(([k, a]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>
                  <a href={`https://solscan.io/account/${a}`} target="_blank" rel="noreferrer" className="mono" title={a}>
                    {shortAddr(a, 6)} ↗
                  </a>
                </dd>
              </div>
            ))}
          </dl>
        </Details>
      </div>
    </Details>
  );
}

/** USDC first, then each token by value: a holding row with its logo, amount, value and what was paid. */
export const usdcFirst = <T extends { mint: string; usd: number | null }>(a: T, b: T) => (a.mint === USDC_MINT ? -1 : b.mint === USDC_MINT ? 1 : (b.usd ?? -1) - (a.usd ?? -1));
