// Each plan account's own trading key ("Set your plan", contract.ts). Made by the plan's desk when its setup starts,
// from a random 32-byte seed (WebCrypto); its secret is kept only encrypted, with AES-GCM under the Worker secret
// PLAN_KEY_WRAP, in that plan's own desk, bound to the owner's address (so a stored key copied into another owner's desk
// can't be opened there). The secret is never returned, logged or sent anywhere; only the address is shown. The key
// signs only that plan's swaps (the desk checks every transaction before it signs, as it does for Chief's key).
import { createKeyPairSignerFromBytes, getBase58Decoder } from "@solana/kit";
import { chiefSigner, type ChiefSigner } from "./chief";
import { PLANS_NOT_CONFIGURED, type KeyRing } from "./desk";

const enc = new TextEncoder();
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** The wrapping key from the Worker secret (base64 of 32 bytes); null when unset or malformed (plans then say so). */
export async function wrapKeyFrom(secret: string | undefined): Promise<CryptoKey | null> {
  if (!secret) return null;
  let raw: Uint8Array;
  try {
    raw = unb64(secret.trim());
  } catch {
    return null;
  }
  if (raw.length !== 32) return null;
  return crypto.subtle.importKey("raw", new Uint8Array(raw), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

/** What a desk stores: the key's address and its secret, encrypted (base64 iv and ciphertext). */
export type WrappedKey = { v: 1; address: string; iv: string; ct: string };

const aad = (owner: string, address: string) => enc.encode(`plan-key:v1:${owner}:${address}`);

/** A new trading key for `owner`'s plan, wrapped. The secret exists unencrypted only inside this call and the signer. */
export async function newPlanKey(wrap: CryptoKey, owner: string): Promise<{ wrapped: WrappedKey; signer: ChiefSigner }> {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  // Ed25519's public key from the seed: import the seed as a PKCS#8 private key and read its public half.
  const pkcs8 = new Uint8Array([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20, ...seed]);
  const priv = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, true, ["sign"]);
  const jwk = await crypto.subtle.exportKey("jwk", priv);
  const pub = Uint8Array.from(atob((jwk.x as string).replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - ((jwk.x as string).length % 4)) % 4)), (c) => c.charCodeAt(0));
  const secret = new Uint8Array(64);
  secret.set(seed, 0);
  secret.set(pub, 32);
  const kp = await createKeyPairSignerFromBytes(secret);
  const address = kp.address as string;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(owner, address) }, wrap, secret));
  const signer = (await chiefSigner(getBase58Decoder().decode(secret)))!;
  secret.fill(0);
  seed.fill(0);
  return { wrapped: { v: 1, address, iv: b64(iv), ct: b64(ct) }, signer };
}

/** Opens a stored key for `owner`'s plan; null if it isn't this owner's or the wrapping key is another. */
export async function openPlanKey(wrap: CryptoKey, owner: string, w: WrappedKey): Promise<ChiefSigner | null> {
  try {
    const secret = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(w.iv), additionalData: aad(owner, w.address) }, wrap, unb64(w.ct)));
    const signer = await chiefSigner(getBase58Decoder().decode(secret));
    secret.fill(0);
    return signer && signer.address === w.address ? signer : null;
  } catch {
    return null;
  }
}

/**
 * A plan desk's key ring over its own storage (key "planKey"): `current` opens the stored key (null before setup, or
 * when PLAN_KEY_WRAP is unset or another); `ensure` makes the key on the first setup start. Shared by the Durable Object
 * and the tests, so both run the same code.
 */
export function planKeyRing(store: { get(k: string): string | null; put(k: string, v: string): void }, wrapSecret: string | undefined, owner: string): KeyRing {
  let cached: ChiefSigner | null = null;
  const current = async () => {
    if (cached) return cached;
    const raw = store.get("planKey");
    const wrap = await wrapKeyFrom(wrapSecret);
    if (!raw || !wrap) return null;
    cached = await openPlanKey(wrap, owner, JSON.parse(raw) as WrappedKey);
    return cached;
  };
  return {
    current,
    async ensure() {
      const have = await current();
      if (have) return have;
      if (store.get("planKey")) throw new Error("the plan's key could not be opened");
      const wrap = await wrapKeyFrom(wrapSecret);
      if (!wrap) throw new Error(PLANS_NOT_CONFIGURED);
      const k = await newPlanKey(wrap, owner);
      store.put("planKey", JSON.stringify(k.wrapped));
      cached = k.signer;
      return k.signer;
    },
  };
}
