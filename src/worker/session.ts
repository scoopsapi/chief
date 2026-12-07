// Sign In With Solana: a signed nonce (checked without storing it, then claimed once when used), then an HMAC-signed
// session cookie tied to the wallet address.
import { address, getBase64Encoder, getPublicKeyFromAddress, signatureBytes, verifySignature } from "@solana/kit";

const enc = new TextEncoder();
const NONCE_TTL_MS = 10 * 60 * 1000;
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const SESSION_COOKIE = "chief_session";
/**
 * The cookie's name over https (production): the __Host- prefix makes the browser keep it only when it is Secure, has
 * Path=/ and no Domain, so no other site or subdomain can set or replace it. Plain-http local and test hosts keep the
 * plain name (a browser refuses a __Host- cookie without Secure). Over https a cookie with the old name is ignored.
 */
export const SESSION_COOKIE_SECURE = "__Host-chief_session";
export const sessionCookieName = (secure: boolean) => (secure ? SESSION_COOKIE_SECURE : SESSION_COOKIE);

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

/** The nonce and its expiry (ms) when the token is ours and still fresh; null otherwise. */
async function checkNonceToken(secret: string, token: string, now = Date.now()): Promise<{ nonce: string; expires: number } | null> {
  const [nonce, expires, mac] = token.split(".");
  if (!nonce || !expires || !mac) return null;
  if (Number(expires) < now) return null;
  return safeEqual(mac, await hmac(secret, `nonce:${nonce}.${expires}`)) ? { nonce, expires: Number(expires) } : null;
}

/**
 * Marks a nonce as used until the given time (ms). Resolves true the first time for a nonce, false every time after.
 * The Worker backs it with the SharedCache object, so one signed answer can sign in only once.
 */
export type ClaimNonce = (nonce: string, expiresAtMs: number) => Promise<boolean>;

export const NONCE_ALREADY_USED = "this sign-in was already used; sign in again";

/**
 * Checks a wallet's Sign In With Solana answer: our nonce, our domain, and a valid ed25519 signature by the address.
 * Only when all of that holds is the nonce claimed, so a signed answer that was seen (or sent twice) cannot sign in again.
 */
export async function verifySignIn(
  secret: string,
  host: string,
  input: { address: string; signedMessage: string; signature: string; nonceToken: string },
  claimNonce: ClaimNonce,
): Promise<{ ok: true; address: string } | { ok: false; reason: string }> {
  const checked = await checkNonceToken(secret, input.nonceToken);
  if (!checked) return { ok: false, reason: "sign-in request expired or invalid; try again" };
  const { nonce, expires } = checked;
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
  if (!valid) return { ok: false, reason: "signature does not match" };
  if (!(await claimNonce(nonce, expires))) return { ok: false, reason: NONCE_ALREADY_USED };
  return { ok: true, address: input.address };
}

export async function sessionCookie(secret: string, walletAddress: string, secure: boolean, now = Date.now()) {
  const expires = now + SESSION_TTL_MS;
  const value = `${walletAddress}.${expires}.${await hmac(secret, `session:${walletAddress}.${expires}`)}`;
  return `${sessionCookieName(secure)}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_MS / 1000}${secure ? "; Secure" : ""}`;
}

/**
 * The wallet a session cookie was signed for, and when it was issued (its expiry less SESSION_TTL_MS); null when there
 * is none, it expired or its signature is wrong. This checks the cookie only: whether the wallet signed out since is
 * the Worker's own record (signedIn.ts signedInAs, which every route uses).
 */
export async function sessionClaim(secret: string, request: Request, now = Date.now()): Promise<{ address: string; issuedAt: number } | null> {
  const cookie = request.headers.get("cookie") ?? "";
  const name = sessionCookieName(new URL(request.url).protocol === "https:");
  const m = cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  if (!m) return null;
  const [addr, expires, mac] = m[1].split(".");
  if (!addr || !expires || !mac || Number(expires) < now) return null;
  return safeEqual(mac, await hmac(secret, `session:${addr}.${expires}`)) ? { address: addr, issuedAt: Number(expires) - SESSION_TTL_MS } : null;
}

/** The cookie's wallet only (see sessionClaim): for tests and checks that don't need the sign-out record. */
export async function sessionAddress(secret: string, request: Request, now = Date.now()): Promise<string | null> {
  return (await sessionClaim(secret, request, now))?.address ?? null;
}

export function clearSessionCookie(secure: boolean) {
  return `${sessionCookieName(secure)}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? "; Secure" : ""}`;
}
