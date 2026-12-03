// The integration points the lead wires to the Worker. The page calls only these; the mock in mock/store.ts implements
// the same ChiefActions. Routes follow the plan: /api/cards/:id/{build,submit,reject}, /api/agent/run-now, /api/peek.
// The page only ever sends a card id: the server rebuilds, re-simulates and policy-checks the transaction itself.
import type { ChiefActions, RejectReason, SignResult, SignStep } from "./live/types";
import { post, signTransaction, type Signer } from "./wallet";
import { solscanTx } from "./config";

const card = (id: string, what: string) => `/api/cards/${encodeURIComponent(id)}/${what}`;

/**
 * Tap to sign: the server builds the card's transaction with a fresh blockhash and simulates it, the wallet signs it,
 * and the server sends it through our connection. INTEGRATION: the response shapes below are what the page expects.
 */
export async function signCard(cardId: string, signer: Signer, onStep: (s: SignStep) => void): Promise<SignResult> {
  onStep("build");
  const built = await post<{ transaction: string }>(card(cardId, "build"));
  onStep("wallet");
  const signedTransaction = await signTransaction(signer, built.transaction);
  onStep("send");
  // INTEGRATION: submit should answer once the transaction is confirmed (or say it is still pending); the agent then
  // marks the card signed and adds the reclaimed lamports in its state, which the page shows.
  onStep("confirm");
  const sent = await post<{ signature: string; solscan?: string }>(card(cardId, "submit"), { signedTransaction });
  return { signature: sent.signature, solscan: sent.solscan ?? solscanTx(sent.signature) };
}

export async function rejectCard(cardId: string, reason: RejectReason, text?: string): Promise<void> {
  await post(card(cardId, "reject"), { reason, text: text?.trim() || undefined });
}

/** INTEGRATION: route not in the plan yet; POST /api/memory/forget { key } (or an agent callable). */
export async function forgetRule(key: string): Promise<void> {
  await post("/api/memory/forget", { key });
}

export async function runNow(wallet: string): Promise<void> {
  await post("/api/agent/run-now", { wallet });
}

/** Starts a read-only run for any address (about 25 s). INTEGRATION: returns the agent instance name to watch. */
export async function peekWallet(address: string): Promise<{ agentName: string }> {
  const r = await post<{ agentName?: string }>("/api/peek", { address });
  return { agentName: r.agentName ?? `peek:${address}` };
}

export async function fetchMe(): Promise<string | null> {
  try {
    const r = await fetch("/api/me");
    if (!r.ok) return null;
    return ((await r.json()) as { address: string | null }).address;
  } catch {
    return null;
  }
}

export function liveActions(wallet: string, getSigner: () => Promise<Signer>): ChiefActions {
  return {
    async signCard(cardId, onStep) {
      onStep("connect");
      const signer = await getSigner();
      return signCard(cardId, signer, onStep);
    },
    rejectCard,
    forgetRule,
    runNow: () => runNow(wallet),
  };
}
