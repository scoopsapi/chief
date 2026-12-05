// A Wallet Standard wallet injected into the page before it loads, so the real page code (getWallets, signIn,
// signTransaction, the change events) talks to it exactly as it talks to Phantom. Keys never enter the page: the page
// asks Node to sign through exposed functions, and Node signs with throwaway test keys. The test can switch the
// wallet's account and disconnect it, as Phantom's account menu does.
import { getAddressEncoder, getBase64Decoder, getBase64Encoder, getTransactionDecoder, type Address } from "@solana/kit";
import type { Page } from "playwright-core";
import { siwsMessage, signText, signWire, type Nonce, type TestKey } from "./keys";

/** In-page code (a string, so nothing from Node is bundled into the page). */
const WALLET_SCRIPT = `(() => {
  const b64ToBytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const bytesToB64 = (b) => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
  const listeners = new Set();
  let list = [];
  let current = 0;
  let connected = false;
  // Like a real wallet, it remembers that it trusted this site (for the tab's session): after a reload, a silent connect
  // gets the account back. Disconnecting forgets it.
  const trusted = () => sessionStorage.getItem("e2e-wallet-trusted") === "1";
  const trust = (on) => (on ? sessionStorage.setItem("e2e-wallet-trusted", "1") : sessionStorage.removeItem("e2e-wallet-trusted"));
  const FEATURES = ["solana:signIn", "solana:signMessage", "solana:signTransaction"];
  const acct = (a) => ({ address: a.address, publicKey: new Uint8Array(a.publicKey), chains: ["solana:mainnet"], features: FEATURES, label: a.label });
  const shared = () => (connected && list[current] ? [acct(list[current])] : []);
  const emit = () => { const accounts = shared(); for (const l of listeners) l({ accounts }); };
  const wallet = {
    version: "1.0.0",
    name: "Test Wallet",
    icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=",
    chains: ["solana:mainnet", "solana:devnet"],
    get accounts() { return shared(); },
    features: {
      "standard:connect": { version: "1.0.0", connect: async (input) => {
        if (input && input.silent && !connected && !trusted()) return { accounts: [] };
        connected = true; trust(true); emit(); return { accounts: shared() };
      } },
      "standard:disconnect": { version: "1.0.0", disconnect: async () => { connected = false; trust(false); emit(); } },
      "standard:events": { version: "1.0.0", on: (event, cb) => { if (event !== "change") return () => {}; listeners.add(cb); return () => listeners.delete(cb); } },
      "solana:signIn": { version: "1.0.0", signIn: async (...inputs) => Promise.all(inputs.map(async (input) => {
        connected = true; trust(true); emit();
        const a = list[current];
        const r = await window.__e2eSignIn(a.address, input);
        return { account: acct(a), signedMessage: b64ToBytes(r.signedMessage), signature: b64ToBytes(r.signature), signatureType: "ed25519" };
      })) },
      "solana:signMessage": { version: "1.0.0", signMessage: async (...inputs) => Promise.all(inputs.map(async ({ account, message }) => {
        const r = await window.__e2eSignMessage(account.address, bytesToB64(message));
        return { signedMessage: message, signature: b64ToBytes(r.signature), signatureType: "ed25519" };
      })) },
      "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], signTransaction: async (...inputs) => Promise.all(inputs.map(async ({ account, transaction }) => {
        if (!connected || !list[current] || list[current].address !== account.address) throw new Error("Test Wallet: that account is not connected");
        const r = await window.__e2eSignTransaction(account.address, bytesToB64(transaction));
        if (typeof r !== "string") {
          // As Phantom refuses after its simulation fails: an Error whose message is "[object Object]" (the wallet's own
          // error was an object), with the words underneath.
          const err = new Error(String({}));
          err.code = -32603;
          err.error = { code: -32603, message: r.refused };
          throw err;
        }
        return { signedTransaction: b64ToBytes(r) };
      })) },
    },
  };
  window.__testWallet = {
    setAccounts(accounts) { list = accounts; },
    switchTo(i) { current = i; emit(); },
    disconnect() { connected = false; trust(false); emit(); },
    get address() { return connected && list[current] ? list[current].address : null; },
  };
  const register = ({ register }) => register(wallet);
  window.addEventListener("wallet-standard:app-ready", (e) => register(e.detail));
  window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: register }));
})();`;

export type FakeWalletControls = {
  switchTo(i: number): Promise<void>;
  disconnect(): Promise<void>;
  signedTransactions: string[];
  /** What the wallet's simulation refused, in Solana's words (with `simulate` only). */
  simulationRefusals: string[];
  /** Which way each sign-in went: "siws" (solana:signIn) or "message" (solana:signMessage). */
  signIns: ("siws" | "message")[];
};

/**
 * Installs the wallet in `page` with `keys` as its accounts (the first is selected). Call before page.goto. With
 * `simulate`, the wallet behaves like Phantom: before signing it simulates the transaction against the chain as it is
 * now, and refuses (without signing) when the simulation fails.
 */
export async function installWallet(page: Page, keys: TestKey[], opts: { signIn?: boolean; simulate?: (txB64: string) => string | null | Promise<string | null> } = {}): Promise<FakeWalletControls> {
  const byAddress = new Map<string, TestKey>(keys.map((k) => [k.address, k]));
  const signedTransactions: string[] = [];
  const signIns: ("siws" | "message")[] = [];
  const simulationRefusals: string[] = [];
  await page.exposeFunction("__e2eSignIn", async (address: string, input: Partial<Nonce> & { statement?: string; chainId?: string; version?: string }) => {
    const key = byAddress.get(address)!;
    signIns.push("siws");
    const text = siwsMessage(
      { domain: input.domain!, uri: input.uri!, nonce: input.nonce!, nonceToken: "", issuedAt: input.issuedAt!, expirationTime: input.expirationTime! },
      address,
      { statement: input.statement, chainId: input.chainId, version: input.version },
    );
    return signText(key, text);
  });
  await page.exposeFunction("__e2eSignMessage", async (address: string, messageB64: string) => {
    const key = byAddress.get(address)!;
    const text = new TextDecoder().decode(getBase64Encoder().encode(messageB64));
    signIns.push("message");
    return signText(key, text);
  });
  await page.exposeFunction("__e2eSignTransaction", async (address: string, txB64: string) => {
    const key = byAddress.get(address)!;
    getTransactionDecoder().decode(getBase64Encoder().encode(txB64)); // must at least be a transaction
    const refused = opts.simulate ? await opts.simulate(txB64) : null;
    if (refused) {
      simulationRefusals.push(refused);
      return { refused };
    }
    const signed = await signWire(txB64, key);
    signedTransactions.push(signed);
    return signed;
  });
  const accounts = keys.map((k, i) => ({ address: k.address, publicKey: [...getAddressEncoder().encode(k.address as Address)], label: `Account ${i + 1}` }));
  // Without signIn the wallet is like Solflare's in-app browser: the page connects, then signs its own message.
  const script = opts.signIn === false ? WALLET_SCRIPT.replace('"solana:signIn": {', '"x-no-signIn": {').replace('"solana:signIn", ', "") : WALLET_SCRIPT;
  await page.addInitScript({ content: `${script}\nwindow.__testWallet.setAccounts(${JSON.stringify(accounts)});` });
  return {
    signedTransactions,
    signIns,
    simulationRefusals,
    switchTo: (i) => page.evaluate((n) => (window as unknown as { __testWallet: { switchTo(n: number): void } }).__testWallet.switchTo(n), i),
    disconnect: () => page.evaluate(() => (window as unknown as { __testWallet: { disconnect(): void } }).__testWallet.disconnect()),
  };
}

export const b64decode = (s: string) => getBase64Decoder().decode(getBase64Encoder().encode(s));
