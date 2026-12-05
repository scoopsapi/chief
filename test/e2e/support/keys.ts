// Throwaway ed25519 keys made fresh for each test run (never a real wallet, never read from disk), and the signing a
// wallet does: Sign In With Solana messages and transactions. Nothing signed here is ever sent to a real network.
import {
  generateKeyPairSigner,
  getBase64Decoder,
  getBase64Encoder,
  getTransactionDecoder,
  getTransactionEncoder,
  partiallySignTransaction,
  signBytes,
  type KeyPairSigner,
} from "@solana/kit";

export type TestKey = KeyPairSigner;
export const newKey = (): Promise<TestKey> => generateKeyPairSigner();

export const b64 = (bytes: Uint8Array) => getBase64Decoder().decode(bytes);
export const fromB64 = (s: string) => Uint8Array.from(getBase64Encoder().encode(s));

export type Nonce = { domain: string; uri: string; nonce: string; nonceToken: string; issuedAt: string; expirationTime: string };

export const STATEMENT = "Sign in to Chief by Bumpwise. This costs nothing and moves no funds.";

/**
 * The Sign In With Solana message a wallet writes from the page's signIn input, field by field as the SIWS spec
 * (wallet-standard's createSignInMessageText) lays it out.
 */
export function siwsMessage(n: Nonce, address: string, extra: { statement?: string; chainId?: string; version?: string } = {}): string {
  let m = `${n.domain} wants you to sign in with your Solana account:\n${address}`;
  const statement = extra.statement ?? STATEMENT;
  if (statement) m += `\n\n${statement}`;
  const fields = [`URI: ${n.uri}`, `Version: ${extra.version ?? "1"}`, `Chain ID: ${extra.chainId ?? "mainnet"}`, `Nonce: ${n.nonce}`, `Issued At: ${n.issuedAt}`, `Expiration Time: ${n.expirationTime}`];
  return `${m}\n\n${fields.join("\n")}`;
}

/** The page's own fallback text for wallets without signIn (Solflare's in-app browser), copied from src/web/wallet.ts. */
export function fallbackMessage(n: Nonce, address: string): string {
  return (
    `${n.domain} wants you to sign in with your Solana account:\n${address}\n\n` +
    `${STATEMENT}\n\n` +
    `URI: ${n.uri}\nVersion: 1\nChain ID: mainnet\nNonce: ${n.nonce}\nIssued At: ${n.issuedAt}\nExpiration Time: ${n.expirationTime}`
  );
}

export async function signText(key: TestKey, text: string) {
  const message = new TextEncoder().encode(text);
  const signature = await signBytes(key.keyPair.privateKey, message);
  return { signedMessage: b64(message), signature: b64(signature) };
}

/** Signs a base64 wire transaction with each key that is one of its signers, as a wallet's signTransaction does. */
export async function signWire(wire: string, ...keys: TestKey[]): Promise<string> {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wire));
  const signed = await partiallySignTransaction(
    keys.map((k) => k.keyPair),
    tx as Parameters<typeof partiallySignTransaction>[1],
  );
  return getBase64Decoder().decode(getTransactionEncoder().encode(signed));
}
