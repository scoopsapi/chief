import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import type { SolanaSignInFeature, SolanaSignMessageFeature, SolanaSignTransactionFeature } from "@solana/wallet-standard-features";
import type { StandardConnectFeature } from "@wallet-standard/features";

const SOLANA_MAINNET = "solana:mainnet";

/** Wallets reject with Error objects, plain objects or strings; show whatever they gave. */
function errorText(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  if (typeof e === "string") return e;
  try {
    return JSON.stringify(e) || "the wallet gave no reason";
  } catch {
    return "the wallet gave no reason";
  }
}

const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

function solanaWallets(): Wallet[] {
  return getWallets()
    .get()
    .filter((w) => w.chains.some((c) => c.startsWith("solana:")) && "solana:signTransaction" in w.features);
}

async function post<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

function Spike() {
  const [wallets, setWallets] = useState<Wallet[]>(solanaWallets());
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [account, setAccount] = useState<WalletAccount | null>(null);
  const [me, setMe] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [tx, setTx] = useState<string | null>(null);
  const say = (line: string) => setLog((l) => [...l, `${new Date().toLocaleTimeString()}  ${line}`]);

  useEffect(() => {
    const api = getWallets();
    const off = api.on("register", () => setWallets(solanaWallets()));
    fetch("/api/me").then((r) => r.json() as Promise<{ address: string | null }>).then((d) => setMe(d.address)).catch(() => {});
    return off;
  }, []);

  async function signIn(w: Wallet) {
    try {
      setWallet(w);
      const n = await post<{ domain: string; uri: string; nonce: string; nonceToken: string; issuedAt: string; expirationTime: string }>("/api/auth/nonce");
      const feature = (w.features as Partial<SolanaSignInFeature>)["solana:signIn"];
      if (!feature) {
        // Fallback for wallets without Sign In With Solana (Solflare's in-app browser): connect, then sign the same
        // sign-in text as a plain message. The server checks it exactly like a signIn answer.
        const connect = (w.features as Partial<StandardConnectFeature>)["standard:connect"];
        const signMessage = (w.features as Partial<SolanaSignMessageFeature>)["solana:signMessage"];
        if (!connect || !signMessage) return say(`${w.name} cannot sign a message`);
        const { accounts } = await connect.connect();
        const acct = accounts[0];
        if (!acct) return say(`${w.name} shared no account`);
        const text =
          `${n.domain} wants you to sign in with your Solana account:\n${acct.address}\n\n` +
          `Sign in to Chief of Staff. This costs nothing and moves no funds.\n\n` +
          `URI: ${n.uri}\nVersion: 1\nChain ID: mainnet\nNonce: ${n.nonce}\nIssued At: ${n.issuedAt}\nExpiration Time: ${n.expirationTime}`;
        const message = new TextEncoder().encode(text);
        const [signed] = await signMessage.signMessage({ account: acct, message });
        setAccount(acct);
        const v = await post<{ address: string }>("/api/auth/verify", {
          address: acct.address,
          signedMessage: toB64(signed.signedMessage ?? message),
          signature: toB64(signed.signature),
          nonceToken: n.nonceToken,
        });
        setMe(v.address);
        say(`signed in as ${v.address.slice(0, 4)}…${v.address.slice(-4)} with ${w.name} (message fallback)`);
        return;
      }
      const [out] = await feature.signIn({
        domain: n.domain,
        uri: n.uri,
        statement: "Sign in to Chief of Staff. This costs nothing and moves no funds.",
        version: "1",
        chainId: "mainnet",
        nonce: n.nonce,
        issuedAt: n.issuedAt,
        expirationTime: n.expirationTime,
      });
      setAccount(out.account);
      const v = await post<{ address: string }>("/api/auth/verify", {
        address: out.account.address,
        signedMessage: toB64(out.signedMessage),
        signature: toB64(out.signature),
        nonceToken: n.nonceToken,
      });
      setMe(v.address);
      say(`signed in as ${v.address.slice(0, 4)}…${v.address.slice(-4)} with ${w.name}`);
    } catch (e) {
      say(`sign-in failed: ${errorText(e)}`);
    }
  }

  async function memo() {
    if (!wallet || !account) return say("connect a wallet first");
    try {
      const built = await post<{ transaction: string; memo: string; microLamports: number; simulation: { unitsConsumed: string | null } }>("/api/spike/memo-tx");
      say(`built: memo "${built.memo}", simulated OK (${built.simulation.unitsConsumed} compute units), priority fee ${built.microLamports} µlamports/CU`);
      const feature = (wallet.features as Partial<SolanaSignTransactionFeature>)["solana:signTransaction"];
      if (!feature) return say(`${wallet.name} cannot sign transactions`);
      const [signed] = await feature.signTransaction({ account, transaction: fromB64(built.transaction), chain: SOLANA_MAINNET });
      const sent = await post<{ signature: string; solscan: string }>("/api/spike/send", { signedTransaction: toB64(signed.signedTransaction) });
      setTx(sent.solscan);
      say(`sent: ${sent.signature.slice(0, 8)}…`);
      for (let i = 0; i < 15; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        const s = await (await fetch(`/api/spike/status?sig=${sent.signature}`)).json() as { status: { confirmationStatus?: string; err?: unknown } | null };
        if (s.status?.confirmationStatus === "confirmed" || s.status?.confirmationStatus === "finalized") {
          say(s.status.err ? `landed with an error: ${JSON.stringify(s.status.err)}` : `confirmed on Solana`);
          return;
        }
      }
      say("not confirmed after 30 s; check Solscan");
    } catch (e) {
      say(`memo failed: ${errorText(e)}`);
    }
  }

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", maxWidth: 720, margin: "40px auto", padding: "0 16px", lineHeight: 1.5 }}>
      <h1>Chief of Staff</h1>
      <p>Day-1 check: sign in with your Solana wallet, then sign a memo-only transaction (it costs a fraction of a cent in fees and moves no funds).</p>
      <p>Signed in: {me ?? "no"}</p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {wallets.length === 0 && <span>No Solana wallet found in this browser.</span>}
        {wallets.map((w) => (
          <button key={w.name} onClick={() => signIn(w)}>
            Sign in with {w.name}
          </button>
        ))}
        <button onClick={memo} disabled={!account}>
          Sign a test memo
        </button>
      </div>
      {tx && (
        <p>
          <a href={tx} target="_blank" rel="noreferrer">
            View on Solscan
          </a>
        </p>
      )}
      <pre style={{ background: "#f4f4f4", padding: 12, whiteSpace: "pre-wrap" }}>{log.join("\n") || "…"}</pre>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Spike />
  </StrictMode>,
);
