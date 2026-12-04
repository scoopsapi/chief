// Helpers for the Surfpool copy of mainnet: throwaway keys, pretend balances (Surfpool's cheat calls), signing and
// sending, reading why a transaction was refused, and real Jupiter routes (keyless /swap/v2/build, paced).
// Adapted from the author's follow build (its raw / setLamports / setToken / errName / route / PROP list).
import { readFileSync } from "node:fs";
import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createSolanaRpc,
  createTransactionMessage,
  fetchAddressesForLookupTables,
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
  getTransactionEncoder,
  partiallySignTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Instruction,
  type KeyPairSigner,
  type Transaction,
} from "@solana/kit";
import { getRequestHeapFrameInstruction, getSetComputeUnitLimitInstruction, getSetComputeUnitPriceInstruction } from "@solana-program/compute-budget";
import { inject } from "vitest";
import { JUPITER_BUILD_HINTS, TOKEN_PROGRAM } from "../../../src/core/squads";

export const rpcUrl = () => inject("rpcUrl");
export const rpc = () => createSolanaRpc(rpcUrl());

let rid = 0;
/** One JSON-RPC call to the copy, with two more tries when it fails to fetch from the public chain. */
export async function raw<T = unknown>(method: string, params: unknown[] = []): Promise<T> {
  for (let i = 0; ; i++) {
    const r = await fetch(rpcUrl(), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++rid, method, params }) });
    const j = (await r.json()) as { result?: T; error?: unknown };
    if (!j.error) return j.result as T;
    if (i < 2 && /error sending request|Internal error/.test(JSON.stringify(j.error))) {
      await new Promise((res) => setTimeout(res, 3000));
      continue;
    }
    throw new Error(`${method}: ${JSON.stringify(j.error)}`);
  }
}
export const setLamports = (who: string, lamports: bigint) => raw("surfnet_setAccount", [who, { lamports: Number(lamports) }]);
export const setToken = (owner: string, mint: string, amount: bigint, program: string = TOKEN_PROGRAM) =>
  raw("surfnet_setTokenAccount", [owner, mint, { amount: Number(amount) }, program]);
export const writeProgram = (programId: string, soPath: string) => raw("surfnet_writeProgram", [programId, readFileSync(soPath).toString("hex"), 0]);

export async function newKey(sol = 10n): Promise<KeyPairSigner> {
  const k = await generateKeyPairSigner();
  await setLamports(k.address, sol * 1_000_000_000n);
  return k;
}

export async function tokenAmount(account: string): Promise<bigint | null> {
  const v = (await rpc().getAccountInfo(address(account), { encoding: "base64" }).send()).value;
  if (!v) return null;
  return Buffer.from(v.data[0], "base64").readBigUInt64LE(64);
}

/** Why a transaction failed, from its logs: Squads' (Anchor) error name, or the program and its custom code. */
export function errName(logs: readonly string[] | null | undefined): string | null {
  const l = (logs ?? []).find((x) => /Error Code: /.test(x));
  if (l) return /Error Code: (\w+)/.exec(l)![1];
  const f = (logs ?? []).find((x) => / failed: /.test(x));
  return f ? f.replace(/^Program (\S+) failed: /, "$1: ") : null;
}

export type Outcome = { status: "executed" | "failed"; error: string | null; logs: string[]; signature: string; size: number; units: bigint | null };

/** Signs an unsigned wire transaction with the given keys and sends it as is, without the node's own check first, so
 * a refusal is the chain's (the transaction lands, failed). Then reads how it ended. */
export async function signAndSend(wire: string, signers: KeyPairSigner[]): Promise<Outcome> {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wire)) as Transaction;
  const signed = await partiallySignTransaction(signers.map((s) => s.keyPair), tx);
  return send(signed);
}

export async function send(signed: Transaction): Promise<Outcome> {
  const b64 = getBase64EncodedWireTransaction(signed);
  const size = getTransactionEncoder().encode(signed).length;
  const signature = getSignatureFromTransaction(signed);
  await raw("sendTransaction", [b64, { encoding: "base64", skipPreflight: true }]); // raw: the node's own words if it refuses
  for (let i = 0; i < 60; i++) {
    const t = await rpc().getTransaction(signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 0 }).send().catch(() => null);
    if (t) {
      const logs = [...(t.meta?.logMessages ?? [])];
      return { status: t.meta?.err ? "failed" : "executed", error: t.meta?.err ? (errName(logs) ?? JSON.stringify(t.meta.err, (_, v) => (typeof v === "bigint" ? String(v) : v))) : null, logs, signature, size, units: t.meta?.computeUnitsConsumed ?? null };
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`transaction ${signature} not found`);
}

let unique = 0;
/** Builds, signs and sends instructions with `payer` paying (version 0, lookup tables when given). The priority fee
 * counts up by one micro-lamport each time, so two identical sends are two different transactions. */
export async function sendIxs(payer: KeyPairSigner, ixs: Instruction[], o: { signers?: KeyPairSigner[]; tables?: string[]; units?: number } = {}): Promise<Outcome> {
  const { value: bh } = await rpc().getLatestBlockhash().send();
  let msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(payer.address, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
    (m) => appendTransactionMessageInstructions([getSetComputeUnitLimitInstruction({ units: o.units ?? 1_400_000 }), getSetComputeUnitPriceInstruction({ microLamports: ++unique }), getRequestHeapFrameInstruction({ bytes: 256 * 1024 }), ...ixs], m),
  );
  if (o.tables?.length) msg = compressTransactionMessageUsingAddressLookupTables(msg, await fetchAddressesForLookupTables(o.tables.map((t) => address(t)), rpc())) as typeof msg;
  const tx = compileTransaction(msg);
  return send(await partiallySignTransaction([payer, ...(o.signers ?? [])].map((s) => s.keyPair), tx));
}

// ------------------------------------------------------------------------------------------------ Jupiter

/**
 * Pools left out of every route on the copy: proprietary market makers, whose pools do not work on a Surfpool copy
 * (the follow build's finding), and Manifest, which the follow build found refused through a Squads permission
 * (probe.chain.ts records what it does today).
 */
export const COPY_EXCLUDED = "Manifest,BisonFi,ZeroFi,Kipseli,Scorch,HumidiFi,SolFi,SolFi V2,TesseraV,GoonFi V2,Obric V2,Aquifer,AlphaQ,Quantum,BinaryFi,Hadron,Archer";

let nextJup = 0;
export let jupiterCalls = 0;
/** Keyless Jupiter /swap/v2/build, at most one call every 2.5 seconds (Jupiter allows 0.5 a second without a key). */
export async function jupBuild(p: { inputMint: string; outputMint: string; amount: bigint; taker: string; shared?: boolean; exclude?: string[]; slippageBps?: number; maxAccounts?: number; dexes?: string[] }): Promise<Record<string, unknown>> {
  const wait = nextJup - Date.now();
  nextJup = Math.max(Date.now(), nextJup) + 2_500;
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  const q = new URLSearchParams({
    inputMint: p.inputMint,
    outputMint: p.outputMint,
    amount: String(p.amount),
    taker: p.taker,
    slippageBps: String(p.slippageBps ?? 100),
    wrapAndUnwrapSol: "false",
    maxAccounts: String(p.maxAccounts ?? JUPITER_BUILD_HINTS.maxAccounts),
    ...(p.dexes ? { dexes: p.dexes.join(",") } : { excludeDexes: [COPY_EXCLUDED, ...(p.exclude ?? [])].join(",") }),
    useSharedAccounts: p.shared === false ? "false" : "true",
  });
  for (let i = 0; i < 4; i++) {
    jupiterCalls++;
    const r = await fetch(`https://api.jup.ag/swap/v2/build?${q}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
    if (r.status === 429 || r.status >= 500) {
      await new Promise((res) => setTimeout(res, 5_000 * (i + 1)));
      continue;
    }
    const body = (await r.json()) as Record<string, unknown>;
    if (r.status !== 200) throw new Error(`Jupiter ${r.status}: ${JSON.stringify(body).slice(0, 300)}`);
    return body;
  }
  throw new Error("Jupiter kept refusing for rate");
}
export const routeLabels = (b: Record<string, unknown>) => ((b.routePlan as { swapInfo: { label: string } }[]) ?? []).map((s) => s.swapInfo.label);
