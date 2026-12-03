// Chooses where the wallet view's state comes from: the live agent when it answers with inbox state, otherwise the
// mock agent (forced by ?mock=1). The page never waits on a dead connection for more than a few seconds.
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { ChiefActions, LiveState, ViewKind } from "./types";
import { mockActions, startPeek, useMockState } from "../mock/store";
import { liveActions, peekWallet } from "../api";
import type { Signer } from "../wallet";

const AgentBridge = lazy(() => import("./AgentBridge"));

export type ChiefSource = "live" | "mock" | "connecting";
type Ctx = { state: LiveState | null; actions: ChiefActions; source: ChiefSource; fallbackReason: string | null; wallet: string; kind: ViewKind };

const ChiefCtx = createContext<Ctx | null>(null);
export function useChief(): Ctx {
  const c = useContext(ChiefCtx);
  if (!c) throw new Error("useChief outside ChiefProvider");
  return c;
}

const CONNECT_TIMEOUT_MS = 4500;

export function ChiefProvider(props: { wallet: string; kind: ViewKind; forceMock: boolean; getSigner: () => Promise<Signer>; children: ReactNode }) {
  const { wallet, kind, forceMock, getSigner } = props;
  const [live, setLive] = useState<LiveState | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [agentName, setAgentName] = useState<string | null>(kind === "pasted" ? null : wallet);
  const useMock = forceMock || failed !== null;
  const mock = useMockState(wallet);

  useEffect(() => {
    setLive(null);
    setFailed(null);
    setAgentName(kind === "pasted" ? null : wallet);
  }, [wallet, kind]);

  // A pasted wallet needs a peek started first; the mock plays its first run live instead (also for your own wallet).
  useEffect(() => {
    if (useMock && (kind === "pasted" || kind === "own")) return startPeek(wallet);
    if (kind !== "pasted" || useMock) return;
    let off = false;
    peekWallet(wallet)
      .then((r) => !off && setAgentName(r.agentName))
      .catch((e: Error) => !off && setFailed(`the peek did not start (${e.message})`));
    return () => {
      off = true;
    };
  }, [kind, wallet, useMock]);

  // Fall back to the mock when no inbox state arrives in time.
  useEffect(() => {
    if (useMock || live) return;
    const t = setTimeout(() => setFailed("the agent did not answer in time"), CONNECT_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [useMock, live, wallet]);

  const onFail = useCallback((why: string) => setFailed((f) => f ?? why), []);
  const actions = useMemo(() => (useMock ? mockActions(wallet) : liveActions(wallet, getSigner)), [useMock, wallet, getSigner]);
  const state = useMock ? mock : live;
  const source: ChiefSource = useMock ? "mock" : live ? "live" : "connecting";
  const value = useMemo(() => ({ state, actions, source, fallbackReason: forceMock ? null : failed, wallet, kind }), [state, actions, source, forceMock, failed, wallet, kind]);

  return (
    <ChiefCtx.Provider value={value}>
      {!useMock && agentName && (
        <Suspense fallback={null}>
          <AgentBridge key={agentName} name={agentName} onState={setLive} onFail={onFail} />
        </Suspense>
      )}
      {props.children}
    </ChiefCtx.Provider>
  );
}
