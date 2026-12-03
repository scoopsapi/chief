// Comparing the transaction a wallet signed with the one the server built.
import { getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { COMPUTE_BUDGET_PROGRAM_ADDRESS } from "@solana-program/compute-budget";
import { WALLET_GUARD_PROGRAMS } from "./policy";

type FlatIx = { program: string; accounts: string[]; data: string };

/**
 * The instructions of a v0 transaction as plain values, with every account resolved to its address: static accounts
 * first, then each lookup table's writable entries, then their read-only entries (Solana's own order). Table contents
 * come from `tables` (read from Solana when the transaction was built), never from the transaction itself.
 */
function flatten(wireBase64: string, tables: Record<string, readonly string[]>): { blockhash: string; tables: string; ixs: FlatIx[] } {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wireBase64));
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  if (msg.version !== 0) throw new Error("unexpected transaction version");
  const lookups = msg.addressTableLookups ?? [];
  const writable: string[] = [];
  const readonly: string[] = [];
  for (const l of lookups) {
    const entries = tables[l.lookupTableAddress];
    if (!entries) throw new Error(`the transaction uses a lookup table we did not build with (${l.lookupTableAddress})`);
    for (const i of l.writableIndexes) writable.push(entries[i] ?? `missing:${l.lookupTableAddress}:${i}`);
    for (const i of l.readonlyIndexes) readonly.push(entries[i] ?? `missing:${l.lookupTableAddress}:${i}`);
  }
  const keys = [...(msg.staticAccounts as string[]), ...writable, ...readonly];
  return {
    blockhash: String(msg.lifetimeToken),
    tables: lookups.map((l) => l.lookupTableAddress).sort().join(","),
    ixs: msg.instructions.map((ix) => ({
      program: keys[ix.programAddressIndex],
      accounts: (ix.accountIndices ?? []).map((i) => keys[i]),
      data: Array.from(ix.data ?? new Uint8Array()).join(","),
    })),
  };
}

/**
 * The signed transaction must be exactly the one we built: same blockhash, same lookup tables, same instructions in the
 * same order acting on the same addresses. Two things a wallet may change are set aside here: its own guard
 * instructions, and the compute budget (wallets re-estimate the compute limit and priority fee before signing; a
 * cleanup signed in a wallet was refused on Dec 3 for exactly that). checkTransaction still checks the signed compute
 * budget on its own: one limit, one price, and a priority fee under our cap. Anything else is refused.
 */
export function matchesBuilt(builtWire: string, signedWire: string, tables: Record<string, readonly string[]> = {}): string | null {
  let a, b;
  try {
    a = flatten(builtWire, tables);
    b = flatten(signedWire, tables);
  } catch (e) {
    return (e as Error).message;
  }
  if (a.blockhash !== b.blockhash) return "the signed transaction has a different blockhash from the one we built";
  if (a.tables !== b.tables) return "the signed transaction uses different lookup tables from the one we built";
  const walletMay = new Set<string>([...WALLET_GUARD_PROGRAMS, COMPUTE_BUDGET_PROGRAM_ADDRESS]);
  const built = a.ixs.filter((ix) => ix.program !== COMPUTE_BUDGET_PROGRAM_ADDRESS);
  const ours = b.ixs.filter((ix) => !walletMay.has(ix.program));
  if (ours.length !== built.length) return "the signed transaction has different instructions from the one we built";
  for (let i = 0; i < built.length; i++) {
    const x = built[i];
    const y = ours[i];
    if (x.program !== y.program || x.data !== y.data || x.accounts.join() !== y.accounts.join()) return `instruction ${i + 1} differs from the one we built`;
  }
  return null;
}
