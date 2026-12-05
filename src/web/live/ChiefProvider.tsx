// Where the wallet view's state comes from: the live agent, always, unless ?mock=1 asks for the mock. When the agent
// cannot be reached the page says so plainly (no sample data stands in for a real wallet) and offers to try again.
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ChiefActions, LiveState, ViewKind } from "./types";
import { mockActions, startPeek, useMockState } from "../mock/store";
import { liveActions, markSeen, peekAgentName, peekWallet } from "../api";
import type { Signer } from "../wallet";
import { refreshLimits } from "../limits";

const AgentBridge = lazy(() => import("./AgentBridge"));

export type ChiefSource = "live" | "mock" | "connecting" | "offline";
type Ctx = {
  state: LiveState | null;
  actions: ChiefActions;
  source: ChiefSource;
  /** Why the agent is not reachable, in plain words (only when source is "offline"). */
  offlineReason: string | null;
  retry: () => void;
  wallet: string;
  kind: ViewKind;
  /** The agent instance the page is watching: the receipt links and run lookups use it. */
  agentName: string;
};

const ChiefCtx = createContext<Ctx | null>(null);
export function useChief(): Ctx {
  const c = useContext(ChiefCtx);
  if (!c) throw new Error("useChief outside ChiefProvider");
  return c;
}

const CONNECT_TIMEOUT_MS = 9000;
const PEEK_FRESH_MS = 10 * 60_000; // a pasted wallet looked at within 10 minutes is shown as it is

export function ChiefProvider(props: { wallet: string; kind: ViewKind; forceMock: boolean; getSigner: () => Promise<Signer>; children: ReactNode }) {
  const { wallet, kind, forceMock, getSigner } = props;
  const [live, setLive] = useState<LiveState | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // A wallet that is not yours (and not one of the public ones) is watched as a read-only peek.
  const [agentName, setAgentName] = useState(kind === "pasted" ? peekAgentName(wallet) : wallet);
  const mock = useMockState(wallet);

  useEffect(() => {
    setLive(null);
    setFailed(null);
    setAgentName(kind === "pasted" ? peekAgentName(wallet) : wallet);
  }, [wallet, kind]);

  // A pasted wallet: connect first, then start a peek only if the agent has no run yet or its last one is stale, so a
  // reload or a shared link does not pay for a fresh run every time. The peek answers only when its run ends, so the
  // page does not wait on it: the run streams in through the connection already open.
  const peeked = useRef<string | null>(null);
  useEffect(() => {
    if (forceMock) {
      if (kind === "pasted" || kind === "own") startPeek(wallet);
      return;
    }
    // Pasted wallets get a read-only look; the demo and sample wallets get one too (the server keeps their hourly loop).
    if ((kind !== "pasted" && kind !== "demo" && kind !== "sample") || !live || peeked.current === wallet) return;
    peeked.current = wallet;
    const last = live.currentRun ? Date.now() : Date.parse(live.lastRun?.startedAt ?? "") || 0;
    if (Date.now() - last < (kind === "pasted" ? PEEK_FRESH_MS : 30 * 60_000)) return;
    peekWallet(wallet)
      .then((r) => setAgentName((n) => (r.agentName && r.agentName !== n ? r.agentName : n)))
      .catch(() => {
        /* the agent's own state still tells the story; a refused peek just means no new run */
      })
      .finally(() => void refreshLimits());
  }, [forceMock, kind, wallet, live]);

  // Your own wallet: tell your agent you're looking, so it can say what changed since your last visit.
  useEffect(() => {
    if (forceMock || kind !== "own") return;
    void markSeen();
  }, [forceMock, kind, wallet]);

  // No inbox state in time: say so, and keep listening (a late answer still replaces the message).
  useEffect(() => {
    if (forceMock || live) return;
    const t = setTimeout(() => setFailed((f) => f ?? "the agent did not answer in time"), CONNECT_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [forceMock, live, wallet, attempt]);

  const onState = useCallback((s: LiveState) => {
    setLive(s);
    setFailed(null);
  }, []);
  const onFail = useCallback((why: string) => setFailed((f) => f ?? why), []);
  const retry = useCallback(() => {
    setFailed(null);
    setAttempt((a) => a + 1);
  }, []);

  const actions = useMemo(() => (forceMock ? mockActions(wallet) : liveActions(wallet, getSigner)), [forceMock, wallet, getSigner]);
  const state = forceMock ? mock : live;
  const source: ChiefSource = forceMock ? "mock" : live ? "live" : failed ? "offline" : "connecting";
  const value = useMemo(
    () => ({ state, actions, source, offlineReason: live ? null : failed, retry, wallet, kind, agentName }),
    [state, actions, source, live, failed, retry, wallet, kind, agentName],
  );

  return (
    <ChiefCtx.Provider value={value}>
      {!forceMock && (
        <Suspense fallback={null}>
          <AgentBridge key={`${agentName}#${attempt}`} name={agentName} onState={onState} onFail={onFail} />
        </Suspense>
      )}
      {props.children}
    </ChiefCtx.Provider>
  );
}
