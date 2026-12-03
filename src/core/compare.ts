// Comparing the transaction a wallet signed with the one the server built.
import { getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { WALLET_GUARD_PROGRAMS } from "./policy";

type FlatIx = { program: string; accounts: string[]; data: string };

/** The instructions of a v0 transaction as plain values, plus its blockhash. */
function flatten(wireBase64: string): { blockhash: string; ixs: FlatIx[] } {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wireBase64));
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  if (msg.version !== 0) throw new Error("unexpected transaction version");
  const keys = msg.staticAccounts as string[];
  return {
    blockhash: String(msg.lifetimeToken),
    ixs: msg.instructions.map((ix) => ({
      program: keys[ix.programAddressIndex],
      accounts: (ix.accountIndices ?? []).map((i) => keys[i]),
      data: Array.from(ix.data ?? new Uint8Array()).join(","),
    })),
  };
}

/**
 * The signed transaction must be exactly the one we built: same blockhash, same instructions in the same order, with
 * only the wallet's guard instructions added. Anything else a page or wallet slipped in is refused.
 */
export function matchesBuilt(builtWire: string, signedWire: string): string | null {
  const a = flatten(builtWire);
  const b = flatten(signedWire);
  if (a.blockhash !== b.blockhash) return "the signed transaction has a different blockhash from the one we built";
  const guards = new Set(WALLET_GUARD_PROGRAMS);
  const ours = b.ixs.filter((ix) => !guards.has(ix.program));
  if (ours.length !== a.ixs.length) return "the signed transaction has different instructions from the one we built";
  for (let i = 0; i < a.ixs.length; i++) {
    const x = a.ixs[i];
    const y = ours[i];
    if (x.program !== y.program || x.data !== y.data || x.accounts.join() !== y.accounts.join()) return `instruction ${i + 1} differs from the one we built`;
  }
  return null;
}
