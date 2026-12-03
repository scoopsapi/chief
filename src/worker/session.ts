// Sign In With Solana: a stateless, signed nonce, then an HMAC-signed session cookie tied to the wallet address.
import { address, getBase64Encoder, getPublicKeyFromAddress, signatureBytes, verifySignature } from "@solana/kit";

const enc = new TextEncoder();
const NONCE_TTL_MS = 10 * 60 * 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const SESSION_COOKIE = "chief_session";

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data))));
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** A nonce the server can check later without storing it: random part, expiry, and an HMAC over both. */
export async function issueNonce(secret: string, now = Date.now()) {
  const nonce = b64url(crypto.getRandomValues(new Uint8Array(12))).replace(/[-_]/g, "x");
  const expires = now + NONCE_TTL_MS;
  const token = `${nonce}.${expires}.${await hmac(secret, `nonce:${nonce}.${expires}`)}`;
  return { nonce, token, issuedAt: new Date(now).toISOString(), expirationTime: new Date(expires).toISOString() };
}

async function checkNonceToken(secret: string, token: string, now = Date.now()): Promise<string | null> {
  const [nonce, expires, mac] = token.split(".");
  if (!nonce || !expires || !mac) return null;
  if (Number(expires) < now) return null;
  return safeEqual(mac, await hmac(secret, `nonce:${nonce}.${expires}`)) ? nonce : null;
}

/** Checks a wallet's Sign In With Solana answer: our nonce, our domain, and a valid ed25519 signature by the address. */
export async function verifySignIn(
  secret: string,
  host: string,
  input: { address: string; signedMessage: string; signature: string; nonceToken: string },
): Promise<{ ok: true; address: string } | { ok: false; reason: string }> {
  const nonce = await checkNonceToken(secret, input.nonceToken);
  if (!nonce) return { ok: false, reason: "sign-in request expired or invalid; try again" };
  const b64 = getBase64Encoder();
  const message = b64.encode(input.signedMessage) as Uint8Array;
  const text = new TextDecoder().decode(message);
  if (!text.startsWith(`${host} wants you to sign in with your Solana account:`)) return { ok: false, reason: "wrong domain" };
  if (!text.includes(`\n${input.address}\n`) && !text.includes(`\n${input.address}`)) return { ok: false, reason: "wrong address" };
  if (!text.includes(`Nonce: ${nonce}`)) return { ok: false, reason: "wrong nonce" };
  let addr;
  try {
    addr = address(input.address);
  } catch {
    return { ok: false, reason: "not a Solana address" };
  }
  const key = await getPublicKeyFromAddress(addr);
  const sig = signatureBytes(b64.encode(input.signature));
  const valid = await verifySignature(key, sig, message);
  return valid ? { ok: true, address: input.address } : { ok: false, reason: "signature does not match" };
}

export async function sessionCookie(secret: string, walletAddress: string, secure: boolean, now = Date.now()) {
  const expires = now + SESSION_TTL_MS;
  const value = `${walletAddress}.${expires}.${await hmac(secret, `session:${walletAddress}.${expires}`)}`;
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_MS / 1000}${secure ? "; Secure" : ""}`;
}

export async function sessionAddress(secret: string, request: Request, now = Date.now()): Promise<string | null> {
  const cookie = request.headers.get("cookie") ?? "";
  const m = cookie.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`));
  if (!m) return null;
  const [addr, expires, mac] = m[1].split(".");
  if (!addr || !expires || !mac || Number(expires) < now) return null;
  return safeEqual(mac, await hmac(secret, `session:${addr}.${expires}`)) ? addr : null;
}

export function clearSessionCookie(secure: boolean) {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? "; Secure" : ""}`;
}
