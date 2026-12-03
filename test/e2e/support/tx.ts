// Reading the transactions the Worker builds, and the ways a hostile page or wallet might change one after it was built.
import {
  address,
  appendTransactionMessageInstruction,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  decompileTransactionMessage,
  getBase58Decoder,
  getBase64Decoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  getTransactionDecoder,
  getTransactionEncoder,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  signBytes,
  verifySignature,
  type Address,
  type Blockhash,
  type Instruction,
  type SignatureBytes,
  type TransactionMessageBytes,
} from "@solana/kit";
import { SUPPORTED_MEMO_PROGRAM_ADDRESSES } from "@solana-program/memo";
import { getTransferSolInstruction } from "@solana-program/system";
import { identifyTokenInstruction, TOKEN_PROGRAM_ADDRESS, TokenInstruction } from "@solana-program/token";
import { b64, type TestKey } from "./keys";

export type DecodedIx = { program: string; name: string; accounts: string[]; data: Uint8Array };

const TOKEN_NAMES = Object.fromEntries(Object.entries(TokenInstruction).filter(([, v]) => typeof v === "number").map(([k, v]) => [v, k])) as Record<number, string>;
const MEMOS: readonly string[] = SUPPORTED_MEMO_PROGRAM_ADDRESSES;

/** A compiled version 0 message (the only version Chief builds). */
export function v0Message(messageBytes: Uint8Array) {
  const msg = getCompiledTransactionMessageDecoder().decode(messageBytes);
  if (msg.version !== 0) throw new Error(`not a version 0 message (${msg.version})`);
  return msg;
}

function decode(wire: string) {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wire));
  return { tx, msg: v0Message(Uint8Array.from(tx.messageBytes)) };
}

/** Every instruction with its program and resolved accounts (lookup table entries from `tables`). */
export function describeTx(wire: string, tables: Record<string, readonly string[]> = {}) {
  const { tx, msg } = decode(wire);
  const lookups = msg.addressTableLookups ?? [];
  const w: string[] = [];
  const r: string[] = [];
  for (const l of lookups) {
    for (const i of l.writableIndexes) w.push(tables[l.lookupTableAddress]?.[i] ?? `?${i}`);
    for (const i of l.readonlyIndexes) r.push(tables[l.lookupTableAddress]?.[i] ?? `?${i}`);
  }
  const keys = [...(msg.staticAccounts as string[]), ...w, ...r];
  const ixs: DecodedIx[] = msg.instructions.map((ix) => {
    const program = keys[ix.programAddressIndex];
    const data = Uint8Array.from(ix.data ?? new Uint8Array());
    let name = program;
    if (program === TOKEN_PROGRAM_ADDRESS || program === "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb") {
      try {
        name = TOKEN_NAMES[identifyTokenInstruction(data)] ?? "token?";
      } catch {
        name = "token?";
      }
    } else if (MEMOS.includes(program)) name = "Memo";
    else if (program === "ComputeBudget111111111111111111111111111111") name = "ComputeBudget";
    else if (program === "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4") name = "Jupiter";
    else if (program === "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL") name = "CreateATA";
    return { program, name, accounts: (ix.accountIndices ?? []).map((i) => keys[i]), data };
  });
  return {
    feePayer: msg.staticAccounts[0] as string,
    blockhash: String(msg.lifetimeToken),
    lookupTables: lookups.map((l) => l.lookupTableAddress as string),
    signers: Object.keys(tx.signatures),
    ixs,
    memo: ixs.filter((i) => i.name === "Memo").map((i) => new TextDecoder().decode(i.data)),
  };
}

/** True when the transaction carries a valid signature by `key` over its message. */
export async function signedBy(wire: string, key: TestKey): Promise<boolean> {
  const { tx } = decode(wire);
  const sig = tx.signatures[key.address as Address];
  return !!sig && verifySignature(key.keyPair.publicKey, sig as SignatureBytes, tx.messageBytes);
}

// ------------------------------------------------------------------------------------------------ tampering

type Tables = Record<string, readonly string[]>;
const asTables = (t: Tables) => Object.fromEntries(Object.entries(t).map(([k, v]) => [address(k), v.map((x) => address(x))]));

/** Rebuilds the message with `change`, compiles it again (re-using the lookup tables if any) and signs with `keys`. */
async function rebuild(wire: string, tables: Tables, change: (m: ReturnType<typeof decompileTransactionMessage>) => ReturnType<typeof decompileTransactionMessage>, keys: TestKey[]) {
  const { msg } = decode(wire);
  const m = decompileTransactionMessage(msg, { addressesByLookupTableAddress: asTables(tables) as never });
  let next = change(m);
  if ((msg.addressTableLookups ?? []).length) next = compressTransactionMessageUsingAddressLookupTables(next as never, asTables(tables) as never) as never;
  const compiled = compileTransaction(next as never) as { messageBytes: Uint8Array };
  return signMessageBytes(Uint8Array.from(compiled.messageBytes), keys);
}

async function signMessageBytes(messageBytes: Uint8Array, keys: TestKey[]): Promise<string> {
  const msg = v0Message(messageBytes);
  const signerCount = msg.header.numSignerAccounts;
  const signatures: Record<string, SignatureBytes | null> = {};
  for (const a of msg.staticAccounts.slice(0, signerCount)) {
    const k = keys.find((x) => x.address === a);
    signatures[a] = k ? await signBytes(k.keyPair.privateKey, messageBytes) : null;
  }
  return getBase64Decoder().decode(getTransactionEncoder().encode({ messageBytes: messageBytes as unknown as TransactionMessageBytes, signatures: signatures as never }));
}

/** What a wallet does before signing: drops our compute budget and sets its own limit and priority fee, at the front. */
export async function withWalletComputeBudget(wire: string, key: TestKey, units: number, microLamports: number, tables: Tables = {}) {
  const { getSetComputeUnitLimitInstruction, getSetComputeUnitPriceInstruction, COMPUTE_BUDGET_PROGRAM_ADDRESS } = await import("@solana-program/compute-budget");
  return rebuild(
    wire,
    tables,
    (m) => {
      const kept = (m.instructions as unknown as { programAddress: string }[]).filter((ix) => ix.programAddress !== COMPUTE_BUDGET_PROGRAM_ADDRESS);
      return { ...m, instructions: [getSetComputeUnitLimitInstruction({ units }), getSetComputeUnitPriceInstruction({ microLamports }), ...kept] } as never;
    },
    [key],
  );
}

/** Adds an instruction at the end: by default a System transfer of 1 SOL from the owner to `to`. */
export function withExtraInstruction(wire: string, key: TestKey, to: string, tables: Tables = {}, ix?: Instruction) {
  const extra = ix ?? getTransferSolInstruction({ source: key as never, destination: address(to), amount: 1_000_000_000n });
  return rebuild(wire, tables, (m) => appendTransactionMessageInstruction(extra, m as never) as never, [key]);
}

/** The same transaction with its instructions changed by `change` (each instruction as @solana/kit decompiles it). */
export function withInstructions(wire: string, key: TestKey, tables: Tables, change: (ixs: Instruction[]) => Instruction[]) {
  return rebuild(wire, tables, (m) => ({ ...m, instructions: change([...(m.instructions as unknown as Instruction[])]) }) as never, [key]);
}

/** The same instructions with another recent blockhash. */
export function withBlockhash(wire: string, key: TestKey, blockhash: string, tables: Tables = {}) {
  return rebuild(wire, tables, (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash as Blockhash, lastValidBlockHeight: 999n }, m as never) as never, [key]);
}

/** The same instructions with someone else paying the fee (both sign, so the transaction is complete). */
export function withFeePayer(wire: string, key: TestKey, payer: TestKey, tables: Tables = {}) {
  return rebuild(wire, tables, (m) => setTransactionMessageFeePayer(payer.address, m as never) as never, [key, payer]);
}

/** The same compiled message with one lookup table address swapped for another (the indexes are unchanged). */
export function withLookupTable(wire: string, key: TestKey, from: string, to: string) {
  const { msg } = decode(wire);
  const changed = { ...msg, addressTableLookups: (msg.addressTableLookups ?? []).map((l) => (l.lookupTableAddress === from ? { ...l, lookupTableAddress: address(to) } : l)) };
  const bytes = getCompiledTransactionMessageEncoder().encode(changed as never);
  return signMessageBytes(Uint8Array.from(bytes), [key]);
}

/** The same compiled message with one lookup index moved to another entry of the same table. */
export function withLookupIndex(wire: string, key: TestKey, shift = 1) {
  const { msg } = decode(wire);
  const lookups = (msg.addressTableLookups ?? []).map((l, i) => (i === 0 ? { ...l, readonlyIndexes: l.readonlyIndexes.map((x, j) => (j === 0 ? x + shift : x)) } : l));
  const bytes = getCompiledTransactionMessageEncoder().encode({ ...msg, addressTableLookups: lookups } as never);
  return signMessageBytes(Uint8Array.from(bytes), [key]);
}

/** A wallet guard instruction as Phantom adds one (Lighthouse, an assertion: discriminator above 1, no program accounts). */
export function lighthouseAssertion(owner: string): Instruction {
  return { programAddress: address("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95"), accounts: [{ address: address(owner), role: 0 }], data: Uint8Array.from([5, 0, 0, 0, 0, 0, 0, 0, 0, 1]) };
}

export const base58 = (bytes: Uint8Array) => getBase58Decoder().decode(bytes);
export { b64 };
