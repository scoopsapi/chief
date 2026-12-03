// The live connection to one wallet's ChiefAgent (Agents SDK). Loaded lazily so the landing page stays small and mock
// mode never opens a socket. INTEGRATION: agent "chief-agent" is the kebab-case of the ChiefAgent binding.
import { useAgent } from "agents/react";
import { useEffect } from "react";
import type { LiveState } from "./types";

export function isChiefState(s: unknown): s is LiveState {
  const o = s as Partial<LiveState> | null;
  return !!o && Array.isArray(o.cards) && Array.isArray(o.memory) && Array.isArray(o.timeline) && typeof o.reclaimedLamports === "number";
}

export default function AgentBridge({ name, onState, onFail }: { name: string; onState: (s: LiveState) => void; onFail: (why: string) => void }) {
  const agent = useAgent<unknown>({
    agent: "chief-agent",
    name,
    onStateUpdate: (s) => (isChiefState(s) ? onState(s) : onFail("the agent is not sending inbox state yet")),
    onConnectionError: () => onFail("the agent connection closed"),
  });
  useEffect(() => {
    if (agent.state !== undefined && !isChiefState(agent.state)) onFail("the agent is not sending inbox state yet");
  }, [agent.state, onFail]);
  return null;
}
