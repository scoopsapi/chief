// The Chief key: the one key the follow account's two permissions name. Held only as a Worker secret
// (FOLLOW_CHIEF_KEY: a base58 64-byte secret key, as Solana's keygen writes it); its public address is all the page
// ever sees. It signs only what the desk has checked: a swap through the buy or sell permission.
import { createKeyPairSignerFromBytes, getBase58Decoder, getBase58Encoder, getBase64Decoder, getBase64Encoder, getTransactionDecoder, getTransactionEncoder, partiallySignTransaction } from "@solana/kit";

export type ChiefSigner = { address: string; sign(wireBase64: string): Promise<{ wire: string; signature: string }> };

/** The signer from the secret, or null when it is missing or malformed (the error never names the secret). */
export async function chiefSigner(secretBase58: string | undefined): Promise<ChiefSigner | null> {
  if (!secretBase58) return null;
  let signer;
  try {
    const bytes = Uint8Array.from(getBase58Encoder().encode(secretBase58.trim()));
    if (bytes.length !== 64) return null;
    signer = await createKeyPairSignerFromBytes(bytes);
  } catch {
    return null;
  }
  return {
    address: signer.address,
    async sign(wireBase64: string) {
      const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wireBase64));
      const signed = await partiallySignTransaction([signer.keyPair], tx as Parameters<typeof partiallySignTransaction>[1]);
      const sig = signed.signatures[signer.address];
      if (!sig) throw new Error("the Chief key is not a signer of this transaction");
      return { wire: getBase64Decoder().decode(getTransactionEncoder().encode(signed)), signature: getBase58Decoder().decode(sig) };
    },
  };
}
