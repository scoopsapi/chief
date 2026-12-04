// Jupiter Swap API V2, Router path: `GET /swap/v2/build` returns a quote plus the swap as separate instructions, so we
// assemble the transaction ourselves (the user stays the only signer, our compute settings apply, and the policy reads
// every instruction). Read from https://developers.jup.ag/docs/swap/build on Dec 3. Keyless works at 0.5 requests per
// second; with JUPITER_API_KEY the key goes in the `x-api-key` header. Nothing here signs or sends.
import { AccountRole, address, getBase64Encoder, type Instruction } from "@solana/kit";
import { CallLog, fetchJson, noCache } from "./calls";

/**
 * Jupiter's aggregator program. No program library for it is installed, so this is the one address typed here: it is
 * the program of every swap instruction /build returned in our Dec 3 checks, and the LIVE test re-checks it.
 */
export const JUPITER_PROGRAM = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
/** Circle's USDC mint on Solana, the only thing an exit card swaps into (also re-checked by the LIVE test). */
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDC_DECIMALS = 6;

export const JUPITER_BASE = "https://api.jup.ag/swap/v2";

/**
 * The two exact-in swap instructions with no token ledger that we decode, by Anchor discriminator (the first 8 bytes
 * of sha256("global:<name>")). Their data after the discriminator: (shared only: id u8), in_amount u64,
 * quoted_out_amount u64, slippage_bps u16, platform_fee_bps u16, positive_slippage_bps u16, then the route plan.
 * Account layouts below were matched against live /build answers on Dec 3 (the source and destination were the
 * taker's own associated token accounts). Only shared_accounts_route_v2 is accepted: there the route's steps run on
 * Jupiter's own accounts and your wallet only authorises the swap. In route_v2 your wallet signs for the route's pool
 * steps directly, through programs we don't list, so the policy refuses it; we ask Jupiter for shared accounts.
 */
export const SHARED_ACCOUNTS_ROUTE_V2 = Uint8Array.from([0xd1, 0x98, 0x53, 0x93, 0x7c, 0xfe, 0xd8, 0xe9]);
export const ROUTE_V2 = Uint8Array.from([0xbb, 0x64, 0xfa, 0xcc, 0x31, 0xc4, 0xaf, 0x14]);

type RouteLayout = {
  authority: number;
  source: number;
  destination: number;
  sourceMint: number;
  destinationMint: number;
  sourceTokenProgram: number;
  destinationTokenProgram: number;
  program: number;
  destinationOverride?: number; // route_v2 only: an optional second destination; unused when it names Jupiter itself
};
/** shared_accounts_route_v2: 0 program authority, 3 and 4 Jupiter's own token accounts, 10 event authority. */
export const ROUTE_ACCOUNTS = {
  authority: 1,
  source: 2,
  destination: 5,
  sourceMint: 6,
  destinationMint: 7,
  sourceTokenProgram: 8,
  destinationTokenProgram: 9,
  program: 11,
} as const satisfies RouteLayout;
/** route_v2: 8 event authority; the route's own accounts follow 9. */
export const ROUTE_V2_ACCOUNTS = {
  authority: 0,
  source: 1,
  destination: 2,
  sourceMint: 3,
  destinationMint: 4,
  sourceTokenProgram: 5,
  destinationTokenProgram: 6,
  destinationOverride: 7,
  program: 9,
} as const satisfies RouteLayout;

export type JupInstruction = { programId: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: string };

export type JupBuild = {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  otherAmountThreshold: string;
  swapMode: string;
  slippageBps: number;
  priceImpactPct: number; // a fraction: 0.001 is 0.1%
  routeLabels: string[];
  computeBudgetInstructions: JupInstruction[];
  setupInstructions: JupInstruction[];
  swapInstruction: JupInstruction;
  cleanupInstruction: JupInstruction | null;
  otherInstructions: JupInstruction[];
  tipInstruction: JupInstruction | null;
  lookupTables: string[]; // only the table addresses: their contents are always read from Solana, never from Jupiter
  transactionVersion: number;
};

const str = (v: unknown, name: string): string => {
  if (typeof v !== "string" || !v) throw new Error(`Jupiter answer: ${name} missing`);
  return v;
};
const ix = (v: unknown, name: string): JupInstruction => {
  const o = v as JupInstruction;
  if (!o || typeof o.programId !== "string" || typeof o.data !== "string" || !Array.isArray(o.accounts)) throw new Error(`Jupiter answer: ${name} malformed`);
  for (const a of o.accounts) {
    if (typeof a?.pubkey !== "string" || typeof a.isSigner !== "boolean" || typeof a.isWritable !== "boolean") throw new Error(`Jupiter answer: ${name} account malformed`);
  }
  return { programId: o.programId, data: o.data, accounts: o.accounts.map((a) => ({ pubkey: a.pubkey, isSigner: a.isSigner, isWritable: a.isWritable })) };
};
const ixList = (v: unknown, name: string): JupInstruction[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v.map((x, i) => ix(x, `${name}[${i}]`)) : (() => { throw new Error(`Jupiter answer: ${name} malformed`); })());

/** Parses a /build answer strictly: anything missing or malformed throws, so a half-answer never becomes a card. */
export function parseBuild(body: unknown): JupBuild {
  const b = body as Record<string, unknown>;
  if (!b || typeof b !== "object") throw new Error("Jupiter answer: not an object");
  const impact = Number(b.priceImpactPct);
  if (!Number.isFinite(impact)) throw new Error("Jupiter answer: priceImpactPct missing");
  const slippage = Number(b.slippageBps);
  if (!Number.isInteger(slippage)) throw new Error("Jupiter answer: slippageBps missing");
  const alts = b.addressesByLookupTableAddress;
  return {
    inputMint: str(b.inputMint, "inputMint"),
    outputMint: str(b.outputMint, "outputMint"),
    inAmount: str(b.inAmount, "inAmount"),
    outAmount: str(b.outAmount, "outAmount"),
    otherAmountThreshold: str(b.otherAmountThreshold, "otherAmountThreshold"),
    swapMode: str(b.swapMode, "swapMode"),
    slippageBps: slippage,
    priceImpactPct: impact,
    routeLabels: Array.isArray(b.routePlan) ? b.routePlan.map((r) => String((r as { swapInfo?: { label?: unknown } })?.swapInfo?.label ?? "")) : [],
    computeBudgetInstructions: ixList(b.computeBudgetInstructions, "computeBudgetInstructions"),
    setupInstructions: ixList(b.setupInstructions, "setupInstructions"),
    swapInstruction: ix(b.swapInstruction, "swapInstruction"),
    cleanupInstruction: b.cleanupInstruction ? ix(b.cleanupInstruction, "cleanupInstruction") : null,
    otherInstructions: ixList(b.otherInstructions, "otherInstructions"),
    tipInstruction: b.tipInstruction ? ix(b.tipInstruction, "tipInstruction") : null,
    lookupTables: alts && typeof alts === "object" ? Object.keys(alts) : [],
    transactionVersion: Number(b.transactionVersion ?? 0),
  };
}

/** A Jupiter instruction as a kit instruction (addresses validated, data decoded from base64). */
export function toKitInstruction(j: JupInstruction): Instruction {
  return {
    programAddress: address(j.programId),
    accounts: j.accounts.map((a) => ({
      address: address(a.pubkey),
      role: a.isSigner ? (a.isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER) : a.isWritable ? AccountRole.WRITABLE : AccountRole.READONLY,
    })),
    data: getBase64Encoder().encode(j.data),
  };
}

export type RouteArgs = {
  kind: "shared_accounts_route_v2" | "route_v2";
  layout: RouteLayout;
  inAmount: bigint;
  quotedOutAmount: bigint;
  slippageBps: number;
  platformFeeBps: number;
  positiveSlippageBps: number;
};

/**
 * The least the swap can pay out, as Jupiter's program enforces it from the swap instruction itself: the quoted output
 * less the instruction's slippage, rounded down. This, not the answer's `otherAmountThreshold`, is the "at least" we
 * show, since it is the figure in the bytes you sign.
 */
export function chainMinOut(args: Pick<RouteArgs, "quotedOutAmount" | "slippageBps">): bigint {
  if (args.slippageBps >= 10_000) return 0n; // never shown: the quote checks cap slippage far below this
  return (args.quotedOutAmount * BigInt(10_000 - args.slippageBps)) / 10_000n;
}

const startsWith = (d: Uint8Array, prefix: Uint8Array) => d.length >= prefix.length && prefix.every((b, i) => d[i] === b);

/** The fixed head of either swap instruction's data (only the shared kind is accepted), or null for any other. */
export function decodeRouteArgs(data: Uint8Array | ArrayLike<number>): RouteArgs | null {
  const d = Uint8Array.from(data as ArrayLike<number>);
  const shared = startsWith(d, SHARED_ACCOUNTS_ROUTE_V2);
  if (!shared && !startsWith(d, ROUTE_V2)) return null;
  const at = shared ? 9 : 8; // the shared variant carries an id byte first
  if (d.length < at + 8 + 8 + 2 + 2 + 2) return null;
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  return {
    kind: shared ? "shared_accounts_route_v2" : "route_v2",
    layout: shared ? ROUTE_ACCOUNTS : ROUTE_V2_ACCOUNTS,
    inAmount: v.getBigUint64(at, true),
    quotedOutAmount: v.getBigUint64(at + 8, true),
    slippageBps: v.getUint16(at + 16, true),
    platformFeeBps: v.getUint16(at + 18, true),
    positiveSlippageBps: v.getUint16(at + 20, true),
  };
}

export type BuildParams = { inputMint: string; outputMint?: string; amount: string; taker: string; slippageBps: number; maxAccounts?: number; maxBytes?: number; sharedAccounts?: boolean; excludeDexes?: string[] };

/**
 * The Jupiter client. Keyless it waits 2 s between calls in this isolate (the documented 0.5 requests per second);
 * with a key it does not wait. Each call lands in the run's call log as "jup-N".
 */
export class Jupiter {
  private nextAt = 0;
  constructor(
    private readonly log: CallLog = new CallLog(2),
    private readonly apiKey?: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly minGapMs = apiKey ? 0 : 2_000,
  ) {}

  async build(p: BuildParams): Promise<{ build: JupBuild; callId: string }> {
    const wait = this.nextAt - Date.now();
    this.nextAt = Math.max(Date.now(), this.nextAt) + this.minGapMs;
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const qs = new URLSearchParams({
      inputMint: p.inputMint,
      outputMint: p.outputMint ?? USDC_MINT, // exit cards: USDC; the trade tab: SOL (wrapped SOL), USDC or the held token
      amount: p.amount,
      taker: p.taker,
      slippageBps: String(p.slippageBps),
      wrapAndUnwrapSol: "false", // never Jupiter's own SOL wrapping: trades with SOL wrap and unwrap with instructions we build
      ...(p.maxAccounts ? { maxAccounts: String(p.maxAccounts) } : {}),
      ...(p.maxBytes ? { maxBytes: String(p.maxBytes) } : {}),
      // Exit cards and trades both ask for Jupiter's shared-accounts route, the only swap the policy accepts: hops stay in
      // Jupiter's own accounts, and your wallet (or your wrapped SOL account) is never a pool step's authority.
      ...(p.sharedAccounts ? { useSharedAccounts: "true" } : {}),
      ...(p.excludeDexes?.length ? { excludeDexes: p.excludeDexes.join(",") } : {}),
    });
    const r = await fetchJson<unknown>(
      this.log,
      noCache,
      {
        source: "jupiter",
        label: p.outputMint && p.outputMint !== USDC_MINT ? "a swap route" : "a swap route to USDC",
        path: "/swap/v2/build",
        url: `${JUPITER_BASE}/build?${qs}`,
        init: { headers: { accept: "application/json", ...(this.apiKey ? { "x-api-key": this.apiKey } : {}) } },
        timeoutMs: 10_000,
        retries: 1,
      },
      this.fetchImpl,
    );
    return { build: parseBuild(r.data), callId: r.call.id };
  }
}
