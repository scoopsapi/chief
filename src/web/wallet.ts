// Wallet Standard plumbing, moved from the day-1 spike unchanged in behaviour: Sign In With Solana where the wallet
// offers it, and Solflare's in-app browser fallback (connect, then sign the same sign-in text as a plain message, which
// the server checks exactly like a signIn answer). Signing uses solana:signTransaction; we send through our connection.
import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import type { SolanaSignInFeature, SolanaSignMessageFeature, SolanaSignTransactionFeature } from "@solana/wallet-standard-features";
import type { StandardConnectFeature, StandardEventsFeature } from "@wallet-standard/features";

export type { Wallet, WalletAccount };
export const SOLANA_MAINNET = "solana:mainnet";

/** A connected wallet and the account it shared: everything signing needs. */
export type Signer = { wallet: Wallet; account: WalletAccount };

/** Wallets reject with Error objects, plain objects or strings; show whatever they gave. */
export function errorText(e: unknown): string {
  // Wallets throw many shapes: an Error, a string, { code, message }, or an Error whose message is "[object Object]"
  // because the wallet's own error (an object) was turned into a string; the words are then in .error, .cause or .data.
  const words = (v: unknown, depth: number): string | null => {
    if (typeof v === "string") {
      const t = v.trim();
      return t && t !== "[object Object]" ? t : null;
    }
    if (!v || typeof v !== "object" || depth > 4) return null;
    const o = v as Record<string, unknown>;
    for (const k of ["message", "error", "cause", "reason", "details", "data", "logs"]) {
      const val = o[k];
      const w = Array.isArray(val) ? val.map((x) => words(x, depth + 1)).filter(Boolean).slice(-2).join(" / ") || null : words(val, depth + 1);
      if (w) return w;
    }
    return null;
  };
  const o = e && typeof e === "object" ? (e as { code?: unknown; error?: { code?: unknown } }) : null;
  const code = o ? (o.code ?? (o.error && typeof o.error === "object" ? o.error.code : undefined)) : undefined;
  const hasCode = typeof code === "number" || (typeof code === "string" && code.trim() !== "");
  const w = words(e, 0);
  if (w) return hasCode && !w.includes(String(code)) ? `${w} (code ${code})` : w;
  if (hasCode) return `the wallet refused it (code ${code}) and gave no reason`;
  try {
    const json = JSON.stringify(e);
    return json && json !== "{}" && json !== "null" && !json.includes("[object Object]") ? json.slice(0, 300) : "the wallet gave no reason";
  } catch {
    return "the wallet gave no reason";
  }
}

/**
 * A wallet's or Solana's refusal in plain words, for the person: what happened, never a code. The raw words stay for
 * the page's internals (?inside=1). Anything not recognised is shown as given.
 */
export function plainError(raw: string): string {
  const e = raw.trim();
  if (/user rejected|rejected the request|user declined|declined|cancel(l)?ed|denied/i.test(e)) return "You cancelled it in your wallet.";
  if (/wallet changed the transaction/i.test(e)) {
    const detail = e.match(/\(([^)]*)\)/)?.[1];
    return `Your wallet changed part of the transaction after Chief built it, so Chief didn't send it${detail ? ` (${detail})` : ""}.`;
  }
  if (/final safety check/i.test(e)) return `Chief's last safety check refused the signed transaction: ${e.replace(/^our final safety check stopped it: /i, "")}`;
  if (/build this card again|blockhash not found|block height exceeded|transaction expired|has expired/i.test(e)) return "That took too long and the transaction expired. Try again and sign within a minute.";
  if (/0x1771|0x1788|slippage|SlippageToleranceExceeded/i.test(e)) return "The price moved too much while you were signing, so the trade stopped itself. Try again.";
  if (/insufficient (funds|lamports)|not enough sol|custom program error: 0x1\b|attempt to debit/i.test(e)) return "There isn't enough SOL in your wallet to pay the network fee. Add a little SOL and try again.";
  if (/simulation failed|custom program error|program error/i.test(e)) return "Solana's test run of the transaction failed, so it wasn't sent. Try again in a moment.";
  if (/failed to fetch|networkerror|network error|load failed/i.test(e)) return "Your connection dropped before Chief answered. Check your connection and try again.";
  if (/^HTTP 429\b|too many requests/i.test(e)) return "Too many requests right now. Try again in a minute.";
  if (/^HTTP 40[13]\b/i.test(e)) return "Chief can't do that for this wallet. Sign in as its owner first.";
  if (/^HTTP 404\b/i.test(e)) return "Chief couldn't find that any more. Refresh the page.";
  if (/^HTTP 5\d\d\b|bad gateway|service unavailable/i.test(e)) return "Chief's server didn't answer. Try again in a minute.";
  if (/gave no reason|\[object Object\]|the wallet refused it \(code/i.test(e)) return "Your wallet stopped it without saying why.";
  return e;
}

export const toB64 = (bytes: Uint8Array) => {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return btoa(s);
};
export const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function post<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  let data: (T & { error?: string }) | null = null;
  try {
    data = (await res.json()) as T & { error?: string };
  } catch {
    /* not JSON */
  }
  // The status and the server's notSent mark travel with the error: only notSent means nothing left the wallet.
  if (!res.ok || !data) throw Object.assign(new Error(data?.error ?? `HTTP ${res.status}`), { status: res.status, notSent: (data as { notSent?: unknown } | null)?.notSent === true });
  return data;
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(bytes: Uint8Array): string {
  const digits = [0];
  for (const byte of bytes) {
    let carry = byte;
    for (let i = 0; i < digits.length; i++) {
      carry += digits[i]! << 8;
      digits[i] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let out = "";
  for (const byte of bytes) {
    if (byte !== 0) break;
    out += "1";
  }
  for (let i = digits.length - 1; i >= 0; i--) out += B58[digits[i]!];
  return out;
}

/** A signed transaction's first signature (one signer: our transactions have only yours), its name on Solana. */
export function signatureOf(signedB64: string): string {
  return base58(fromB64(signedB64).slice(1, 65));
}

export function solanaWallets(): Wallet[] {
  return getWallets()
    .get()
    .filter((w) => w.chains.some((c) => c.startsWith("solana:")) && "solana:signTransaction" in w.features);
}

/** Calls back whenever a wallet registers (some in-app browsers inject theirs late). Returns the unsubscribe. */
export function onWalletsChange(cb: (wallets: Wallet[]) => void): () => void {
  return getWallets().on("register", () => cb(solanaWallets()));
}

/** Connects without signing in: enough to sign a card when the session cookie already names this wallet. */
export async function connect(w: Wallet): Promise<Signer> {
  const feature = (w.features as Partial<StandardConnectFeature>)["standard:connect"];
  if (!feature) throw new Error(`${w.name} cannot connect`);
  const { accounts } = await feature.connect();
  const account = accounts[0];
  if (!account) throw new Error(`${w.name} shared no account`);
  return { wallet: w, account };
}

type Nonce = { domain: string; uri: string; nonce: string; nonceToken: string; issuedAt: string; expirationTime: string };
const STATEMENT = "Sign in to Chief by Bumpwise. This costs nothing and moves no funds.";

/** Signs in (Sign In With Solana, or the signMessage fallback) and returns the verified address plus the signer. */
export async function signIn(w: Wallet): Promise<Signer & { address: string; via: "siws" | "message" }> {
  const n = await post<Nonce>("/api/auth/nonce");
  const feature = (w.features as Partial<SolanaSignInFeature>)["solana:signIn"];
  if (!feature) {
    const signMessage = (w.features as Partial<SolanaSignMessageFeature>)["solana:signMessage"];
    if (!signMessage) throw new Error(`${w.name} cannot sign a message`);
    const { account } = await connect(w);
    const text =
      `${n.domain} wants you to sign in with your Solana account:\n${account.address}\n\n` +
      `${STATEMENT}\n\n` +
      `URI: ${n.uri}\nVersion: 1\nChain ID: mainnet\nNonce: ${n.nonce}\nIssued At: ${n.issuedAt}\nExpiration Time: ${n.expirationTime}`;
    const message = new TextEncoder().encode(text);
    const [signed] = await signMessage.signMessage({ account, message });
    if (!signed) throw new Error(`${w.name} returned no signature`);
    const v = await post<{ address: string }>("/api/auth/verify", {
      address: account.address,
      signedMessage: toB64(signed.signedMessage ?? message),
      signature: toB64(signed.signature),
      nonceToken: n.nonceToken,
    });
    return { wallet: w, account, address: v.address, via: "message" };
  }
  const [out] = await feature.signIn({
    domain: n.domain,
    uri: n.uri,
    statement: STATEMENT,
    version: "1",
    chainId: "mainnet",
    nonce: n.nonce,
    issuedAt: n.issuedAt,
    expirationTime: n.expirationTime,
  });
  if (!out) throw new Error(`${w.name} returned no sign-in`);
  const v = await post<{ address: string }>("/api/auth/verify", {
    address: out.account.address,
    signedMessage: toB64(out.signedMessage),
    signature: toB64(out.signature),
    nonceToken: n.nonceToken,
  });
  return { wallet: w, account: out.account, address: v.address, via: "siws" };
}

/** Asks the wallet to sign a base64 transaction the server built; returns the signed transaction as base64. */
export async function signTransaction(signer: Signer, transactionB64: string): Promise<string> {
  const feature = (signer.wallet.features as Partial<SolanaSignTransactionFeature>)["solana:signTransaction"];
  if (!feature) throw new Error(`${signer.wallet.name} cannot sign transactions`);
  const [signed] = await feature.signTransaction({ account: signer.account, transaction: fromB64(transactionB64), chain: SOLANA_MAINNET });
  if (!signed) throw new Error(`${signer.wallet.name} returned no signed transaction`);
  return toB64(signed.signedTransaction);
}

/** Links that open this page inside a phone wallet's own browser (the phone moment). */
export function inWalletLinks(url: string) {
  // A phone link never carries the sample-data switch or a stale ownership flag: the phone gets the real page.
  const clean = new URL(url);
  clean.searchParams.delete("mock");
  clean.searchParams.delete("k");
  const u = encodeURIComponent(clean.toString());
  const ref = encodeURIComponent(clean.origin);
  return {
    phantom: `https://phantom.app/ul/browse/${u}?ref=${ref}`,
    solflare: `https://solflare.com/ul/v1/browse/${u}?ref=${ref}`,
  };
}

// ---------------------------------------------------------------------------------------------- account switching

/** The wallet last used to sign in here, so a second installed wallet's account is never mistaken for a switch. */
const WALLET_KEY = "chief-wallet";
export const rememberWallet = (w: Wallet) => {
  try {
    localStorage.setItem(WALLET_KEY, w.name);
  } catch {
    /* private mode */
  }
};
export const rememberedWallet = (): string | null => {
  try {
    return localStorage.getItem(WALLET_KEY);
  } catch {
    return null;
  }
};

/** Addresses the wallet has already shared with this page, without asking. */
export const sharedAddresses = (w: Wallet): string[] => w.accounts.map((a) => a.address);

/**
 * Asks for accounts already authorized for this page without a prompt (`standard:connect` with silent: true). Wallets
 * that ignore the flag could prompt, so the page calls this only when a session already exists, once per load.
 */
export async function silentAccounts(w: Wallet): Promise<string[]> {
  const feature = (w.features as Partial<StandardConnectFeature>)["standard:connect"];
  if (!feature) return sharedAddresses(w);
  try {
    const { accounts } = await feature.connect({ silent: true });
    return accounts.map((a) => a.address);
  } catch {
    return sharedAddresses(w);
  }
}

/** Calls back when the wallet reports an account change (Phantom does on an account switch). Returns the unsubscribe. */
export function onAccountsChange(w: Wallet, cb: (addresses: string[] | null) => void): () => void {
  const events = (w.features as Partial<StandardEventsFeature>)["standard:events"];
  if (!events) return () => {};
  // accounts is only present when it changed; the wallet's own list is the truth either way.
  return events.on("change", (props) => cb(props.accounts ? props.accounts.map((a) => a.address) : null));
}
