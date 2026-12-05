// Small pieces used across the wallet view: the "show the sources" switch, the call focus that links a number to its
// call in the console, fact chips, the CoinGecko attribution and a ticking clock.
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Fact } from "../../core/types";
import type { CallRecord } from "../live/types";
import { useChief } from "../live/ChiefProvider";
import { COINGECKO_API_URL } from "../config";
import { SOURCE_NAME, SOURCE_TAG } from "./format";

type View = { sources: boolean; setSources: (b: boolean) => void; focused: string | null; focusCall: (id: string) => void };
const ViewCtx = createContext<View>({ sources: false, setSources: () => {}, focused: null, focusCall: () => {} });
export const useView = () => useContext(ViewCtx);

export function ViewProvider({ children }: { children: ReactNode }) {
  const [sources, setSources] = useState(false);
  const [focused, setFocused] = useState<string | null>(null);
  const value = useMemo<View>(
    () => ({
      sources,
      setSources,
      focused,
      focusCall: (id) => {
        setFocused(id);
        // A call folded into a group appears only once the group opens, so look for it over a few frames.
        let tries = 0;
        const find = () => {
          const el = document.getElementById(`call-${id}`);
          if (!el) {
            if (++tries < 8) requestAnimationFrame(find);
            return;
          }
          el.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
          el.focus({ preventScroll: true });
        };
        requestAnimationFrame(find);
        window.setTimeout(() => setFocused((f) => (f === id ? null : f)), 2600);
      },
    }),
    [sources, focused],
  );
  return <ViewCtx.Provider value={value}>{children}</ViewCtx.Provider>;
}

/** Every call the page knows about, by id: the run in progress first, then the last finished run. */
export function useCalls(): Map<string, CallRecord> {
  const { state } = useChief();
  return useMemo(() => {
    const m = new Map<string, CallRecord>();
    for (const c of state?.lastRun?.calls ?? []) m.set(c.id, c);
    for (const c of state?.currentRun?.calls ?? []) if (!m.has(c.id)) m.set(c.id, c);
    return m;
  }, [state?.lastRun, state?.currentRun]);
}

/** Re-renders on an interval while active, for ages and waiting timers. */
export function useNow(intervalMs = 1000, active = true) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs, active]);
  return now;
}

export function CgAttribution({ className = "" }: { className?: string }) {
  return (
    <a className={`cg-attr ${className}`} href={COINGECKO_API_URL} target="_blank" rel="noreferrer">
      Data by CoinGecko API
    </a>
  );
}

/** "Powered by CoinGecko API" with CoinGecko's own logo, unaltered and linked, as their attribution guide asks. */
export function PoweredByCoinGecko({ className = "" }: { className?: string }) {
  return (
    <a className={`cg-powered ${className}`} href={`${COINGECKO_API_URL}?utm_source=chief-by-bumpwise&utm_medium=referral`} target="_blank" rel="noreferrer">
      <img src="/coingecko-symbol.svg" alt="" width={18} height={18} />
      <span className="cg-powered-text">Powered by CoinGecko API</span>
    </a>
  );
}

export const usesCoinGecko = (facts: Fact[]) => facts.some((f) => f.callIds.some((id) => id.startsWith("cg-")));

export function SourceTag({ source, small }: { source: string; small?: boolean }) {
  return (
    <span className={`src src-${source} ${small ? "src-sm" : ""}`} title={SOURCE_NAME[source] ?? source}>
      {SOURCE_TAG[source] ?? source}
    </span>
  );
}

/** "our rule" for our thresholds ("our dust rule: …"), "our math" for values we computed ourselves. */
export const oursLabel = (f: Fact) => (/^our\s/i.test(f.label) ? "our rule" : "our math");

/** ?inside=1: Chief's internals (the run console, call ids, "Show the sources") for judges and developers. */
export const INSIDE = typeof location !== "undefined" && new URLSearchParams(location.search).get("inside") === "1";

/** A number on a card. Plain text for people; under ?inside=1 a button that shows the call behind it in the console. */
export function FactChip({ fact, onOpen }: { fact: Fact; onOpen?: (f: Fact) => void }) {
  if (!INSIDE) return <span className="fact-plain">{fact.display}</span>;
  return <InsideFactChip fact={fact} onOpen={onOpen} />;
}

function InsideFactChip({ fact, onOpen }: { fact: Fact; onOpen?: (f: Fact) => void }) {
  const { sources, focusCall } = useView();
  const calls = useCalls();
  const first = fact.callIds[0];
  const call = first ? calls.get(first) : undefined;
  const label = fact.ours ? `${fact.label} (${oursLabel(fact)})` : `${fact.label}, from ${fact.callIds.join(", ") || "our own math"}`;
  return (
    <span className="fact-wrap">
      <button
        type="button"
        className={`fact ${fact.ours ? "fact-ours" : ""}`}
        aria-label={`${fact.display}: ${label}`}
        title={label}
        onClick={() => {
          onOpen?.(fact);
          if (first) focusCall(first);
        }}
      >
        {fact.display}
      </button>
      {sources && (
        <span className="fact-src" aria-hidden="true">
          {fact.ours ? oursLabel(fact) : call ? `${call.id} · ${call.path}` : fact.callIds.join(" ") || "ours"}
        </span>
      )}
    </span>
  );
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Renders card text with each fact's display value turned into a chip; returns the facts it could not place. */
export function useFactText(text: string, facts: Fact[]): { parts: (string | Fact)[]; unplaced: Fact[] } {
  return useMemo(() => {
    const sorted = [...facts].filter((f) => f.display).sort((a, b) => b.display.length - a.display.length);
    if (!sorted.length) return { parts: [text], unplaced: facts };
    // No lookbehind (older in-app browsers): the character before a match is checked by hand instead.
    const re = new RegExp(`(${sorted.map((f) => esc(f.display)).join("|")})(?![\\w])`, "g");
    const used = new Set<string>();
    const parts: (string | Fact)[] = [];
    let last = 0;
    for (const m of text.matchAll(re)) {
      if (m.index! > 0 && /[\w.,$]/.test(text[m.index! - 1]!)) continue;
      const f = sorted.find((x) => x.display === m[0] && !used.has(x.id));
      if (!f) continue;
      used.add(f.id);
      parts.push(text.slice(last, m.index), f);
      last = m.index! + m[0].length;
    }
    parts.push(text.slice(last));
    return { parts, unplaced: facts.filter((f) => !used.has(f.id)) };
  }, [text, facts]);
}
