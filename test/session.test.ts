// Sign-in checks in src/worker/session.ts: a nonce is claimed only once every other check has passed, and a nonce that
// was claimed already is refused. The claim store is an in-memory stand-in for the SharedCache object.
import { generateKeyPairSigner, getBase64Decoder, signBytes, type KeyPairSigner } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { clearSessionCookie, issueNonce, NONCE_ALREADY_USED, SESSION_TTL_MS, sessionAddress, sessionClaim, sessionCookie, verifySignIn, type ClaimNonce } from "../src/worker/session";

const SECRET = "unit-session-secret";
const HOST = "chief.example";

async function answer(key: KeyPairSigner, n: Awaited<ReturnType<typeof issueNonce>>, signer: KeyPairSigner = key) {
  const text = `${HOST} wants you to sign in with your Solana account:\n${key.address}\n\nURI: https://${HOST}\nVersion: 1\nChain ID: mainnet\nNonce: ${n.nonce}\nIssued At: ${n.issuedAt}\nExpiration Time: ${n.expirationTime}`;
  const message = new TextEncoder().encode(text);
  const signature = await signBytes(signer.keyPair.privateKey, message);
  const b64 = getBase64Decoder();
  return { address: key.address, signedMessage: b64.decode(message), signature: b64.decode(signature), nonceToken: n.token };
}

/** A claim store like SharedCache.claimOnce, recording each claim. */
function memoryClaims() {
  const held = new Map<string, number>();
  const calls: { nonce: string; expiresAtMs: number }[] = [];
  const claim: ClaimNonce = async (nonce, expiresAtMs) => {
    calls.push({ nonce, expiresAtMs });
    if (held.has(nonce)) return false;
    held.set(nonce, expiresAtMs);
    return true;
  };
  return { claim, calls };
}

describe("verifySignIn with single-use nonces", () => {
  it("accepts a signed answer once and refuses the same answer after that", async () => {
    const key = await generateKeyPairSigner();
    const n = await issueNonce(SECRET);
    const body = await answer(key, n);
    const { claim, calls } = memoryClaims();
    expect(await verifySignIn(SECRET, HOST, body, claim)).toEqual({ ok: true, address: key.address });
    expect(await verifySignIn(SECRET, HOST, body, claim)).toEqual({ ok: false, reason: NONCE_ALREADY_USED });
    expect(calls).toEqual([
      { nonce: n.nonce, expiresAtMs: Date.parse(n.expirationTime) },
      { nonce: n.nonce, expiresAtMs: Date.parse(n.expirationTime) },
    ]);
  });

  it("does not claim the nonce when the answer is refused for any other reason", async () => {
    const key = await generateKeyPairSigner();
    const other = await generateKeyPairSigner();
    const n = await issueNonce(SECRET);
    const { claim, calls } = memoryClaims();
    const forged = await answer(key, n, other);
    expect(await verifySignIn(SECRET, HOST, forged, claim)).toEqual({ ok: false, reason: "signature does not match" });
    expect(await verifySignIn(SECRET, "evil.example", await answer(key, n), claim)).toEqual({ ok: false, reason: "wrong domain" });
    expect(calls).toEqual([]);
    // The wallet's own answer to the same nonce still signs in.
    expect(await verifySignIn(SECRET, HOST, await answer(key, n), claim)).toEqual({ ok: true, address: key.address });
  });
});

describe("the session cookie's claim", () => {
  const SECRET = "test-secret-0123456789abcdef0123456789";
  const A = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
  const req = (setCookie: string) => new Request("http://chief.test/api/me", { headers: { cookie: setCookie.split(";")[0] } });
  it("says which wallet and when it was issued (its expiry less the 7 days), so a sign-out can refuse older ones", async () => {
    const at = Date.parse("2026-12-07T01:00:00Z");
    const c = await sessionCookie(SECRET, A, false, at);
    expect(await sessionClaim(SECRET, req(c), at + 1000)).toEqual({ address: A, issuedAt: at });
    expect(await sessionAddress(SECRET, req(c), at + 1000)).toBe(A);
    // Expired, or signed with another secret: nothing.
    expect(await sessionClaim(SECRET, req(c), at + SESSION_TTL_MS + 1)).toBeNull();
    expect(await sessionClaim("another-secret-0123456789abcdef0123456", req(c), at + 1000)).toBeNull();
    expect(SESSION_TTL_MS).toBe(7 * 24 * 3600_000); // the owner's 7 days, unchanged
  });
  it("over https the cookie is __Host-chief_session (Secure, Path=/, no Domain) and the old name is ignored; plain http keeps chief_session", async () => {
    const at = Date.now();
    const secure = await sessionCookie(SECRET, A, true, at);
    expect(secure).toMatch(/^__Host-chief_session=[^;]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=604800; Secure$/);
    expect(secure).not.toMatch(/Domain=/i);
    const value = secure.split(";")[0].split("=").slice(1).join("=");
    const on = (url: string, cookie: string) => new Request(url, { headers: { cookie } });
    expect(await sessionAddress(SECRET, on("https://chief.bumpwise.trade/api/me", `__Host-chief_session=${value}`))).toBe(A);
    expect(await sessionAddress(SECRET, on("https://chief.bumpwise.trade/api/me", `chief_session=${value}`))).toBeNull(); // the old name, ignored
    const plain = await sessionCookie(SECRET, A, false, at);
    expect(plain).toMatch(/^chief_session=[^;]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=604800$/);
    expect(await sessionAddress(SECRET, on("http://127.0.0.1:8787/api/me", plain.split(";")[0]))).toBe(A);
    expect(clearSessionCookie(true)).toBe("__Host-chief_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Secure");
    expect(clearSessionCookie(false)).toBe("chief_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0");
  });
});
