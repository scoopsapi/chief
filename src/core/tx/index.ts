// Transaction builders for cards A (Reclaim SOL) and B (Revoke a forgotten approval). From a candidate's action and the
// owner's address they return the exact instructions to sign; nothing here talks to the network. Program addresses and
// instruction layouts come from the program libraries, never typed by hand.
import {
  address,
  appendTransactionMessageInstructions,
  blockhash,
  compileTransaction,
  createNoopSigner,
  createTransactionMessage,
  getTransactionSize,
  LEGACY_TRANSACTION_SIZE_LIMIT,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Instruction,
} from "@solana/kit";
import { getSetComputeUnitLimitInstruction, getSetComputeUnitPriceInstruction } from "@solana-program/compute-budget";
import { getAddMemoInstruction } from "@solana-program/memo";
import {
  getBurnCheckedInstruction,
  getCloseAccountInstruction,
  getRevokeInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import { TOKEN_2022_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import type { AccountRef, CandidateAction } from "../types";

/** The token program that owns an account, from the library constants. */
export function programFor(ref: Pick<AccountRef, "program">): Address {
  return ref.program === "token-2022" ? TOKEN_2022_PROGRAM_ADDRESS : TOKEN_PROGRAM_ADDRESS;
}

/**
 * The instructions for one action, without the compute budget ones (`buildForUser` in `solana.ts` adds those).
 * - close_accounts: for each account, `burnChecked` of exactly the listed raw amount when it is above zero, then
 *   `closeAccount` with the owner as destination and authority. Wrapped SOL is listed with amount "0": closing it
 *   unwraps it, since its lamports go to the owner.
 * - revoke: `revoke` for each account, signed by the owner.
 * Swaps are not built here.
 */
export function buildActionInstructions(action: CandidateAction, owner: string): Instruction[] {
  const ownerAddr = address(owner);
  // A signer stand-in: it makes the owner a signer of each instruction without holding any key.
  const signer = createNoopSigner(ownerAddr);
  if (action.type === "close_accounts") {
    const out: Instruction[] = [];
    for (const ref of action.accounts) {
      const programAddress = programFor(ref);
      const account = address(ref.account);
      const amount = BigInt(ref.amountRaw);
      if (amount < 0n) throw new Error(`negative burn amount for ${ref.account}`);
      if (amount > 0n) {
        out.push(
          getBurnCheckedInstruction(
            { account, mint: address(ref.mint), authority: signer, amount, decimals: ref.decimals },
            { programAddress },
          ),
        );
      }
      out.push(getCloseAccountInstruction({ account, destination: ownerAddr, owner: signer }, { programAddress }));
    }
    return out;
  }
  if (action.type === "revoke") {
    return action.accounts.map((ref) =>
      getRevokeInstruction({ source: address(ref.account), owner: signer }, { programAddress: programFor(ref) }),
    );
  }
  throw new Error(`no builder for ${action.type} in this module`);
}

// ------------------------------------------------------------------------------------------------- compute units

/**
 * Compute units each instruction is budgeted, set generously above what the programs use (classic Token: about 2,900
 * for close and revoke, about 4,700 for burnChecked; Token-2022 costs more with extensions).
 */
export const CU_COST = {
  close: { token: 5_000, "token-2022": 8_000 },
  burn: { token: 7_000, "token-2022": 12_000 },
  revoke: { token: 4_000, "token-2022": 7_000 },
  computeBudget: 1_000, // the two compute budget instructions
} as const;
/** Room left for instructions the wallet adds when signing (Phantom's Lighthouse uses about 1,800). */
export const WALLET_GUARD_CU = 5_000;
export const MAX_CU = 1_400_000;

export function estimateComputeUnits(action: CandidateAction): number {
  let units = CU_COST.computeBudget + WALLET_GUARD_CU;
  if (action.type === "close_accounts") {
    for (const ref of action.accounts) {
      units += CU_COST.close[ref.program];
      if (BigInt(ref.amountRaw) > 0n) units += CU_COST.burn[ref.program];
    }
  } else if (action.type === "revoke") {
    for (const ref of action.accounts) units += CU_COST.revoke[ref.program];
  } else {
    throw new Error(`no compute estimate for ${action.type} in this module`);
  }
  return Math.min(MAX_CU, Math.ceil(units * 1.2));
}

/** The instructions and compute budget for one action, ready for `buildForUser(rpc, url, owner, instructions, units)`. */
export function buildAction(action: CandidateAction, owner: string): { instructions: Instruction[]; computeUnits: number } {
  return { instructions: buildActionInstructions(action, owner), computeUnits: estimateComputeUnits(action) };
}

// ------------------------------------------------------------------------------------------------- size

/** The v0 limit: 1,232 bytes for the whole signed transaction. */
export const TX_SIZE_LIMIT: number = LEGACY_TRANSACTION_SIZE_LIMIT;
/**
 * Bytes kept free for an instruction a wallet appends when signing. Phantom adds a Lighthouse assertion: one new
 * program address (32 bytes) plus its accounts and data. 200 bytes covers the program, two new accounts and about
 * 130 bytes of instruction.
 */
export const WALLET_GUARD_RESERVE_BYTES = 200;

const SIZE_BLOCKHASH = blockhash("EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N");

/** The receipt memo every card transaction carries is at most this many bytes. */
export const RECEIPT_MEMO_MAX_BYTES = 60;

/**
 * The receipt memo: `chief:v1 run=<run id, up to 24 characters> h=<first 16 hex characters of the run log hash>`.
 * The run id keeps only letters, digits, "-" and "_"; the result is at most 56 bytes.
 */
export function receiptMemoText(runId: string, logHash: string): string {
  const run = runId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24);
  const h = logHash.toLowerCase().replace(/[^0-9a-f]/g, "").slice(0, 16);
  return `chief:v1 run=${run} h=${h}`;
}

/**
 * The size in bytes of the signed transaction `buildForUser` would make for this action (same instruction layout:
 * compute unit limit, compute unit price, the action, then the receipt memo at its largest), with the signature slot
 * counted.
 */
export function measureActionBytes(action: CandidateAction, owner: string): number {
  const ownerAddr = address(owner);
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(ownerAddr, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: SIZE_BLOCKHASH, lastValidBlockHeight: 0n }, m),
    (m) =>
      appendTransactionMessageInstructions(
        [
          getSetComputeUnitLimitInstruction({ units: estimateComputeUnits(action) }),
          getSetComputeUnitPriceInstruction({ microLamports: 1_000_000n }),
          ...buildActionInstructions(action, owner),
          getAddMemoInstruction({ memo: "m".repeat(RECEIPT_MEMO_MAX_BYTES) }),
        ],
        m,
      ),
  );
  return getTransactionSize(compileTransaction(msg));
}

/** True when the action and its receipt memo fit one transaction with room left for the wallet's guard instruction. */
export function fitsOneTransaction(action: CandidateAction, owner: string): boolean {
  return measureActionBytes(action, owner) + WALLET_GUARD_RESERVE_BYTES <= TX_SIZE_LIMIT;
}

/**
 * Accounts per transaction, measured by compiling worst-case transactions (every account and mint distinct, both token
 * programs present, the receipt memo at its largest) against 1,232 bytes minus the wallet guard reserve. Measured on
 * Dec 3 with @solana/kit 8.6: 17 closes, 7 burn-and-close pairs, 18 revokes (with no reserve: 22, 10, 23).
 * `test/tx.test.ts` re-measures them. Packing still compiles each batch, so a batch never exceeds the limit.
 */
export const MAX_PER_TX = { closes: 17, burnClosePairs: 7, revokes: 18 } as const;

/**
 * Takes accounts in order into one action until the next one would not fit, by compiled size and by the caps above
 * (at most `closes` accounts in all, of which at most `burnClosePairs` are burned first). Returns the accounts taken
 * and the rest, in order.
 */
export function packAccounts(
  type: "close_accounts" | "revoke",
  refs: AccountRef[],
  owner: string,
): { taken: AccountRef[]; rest: AccountRef[] } {
  const taken: AccountRef[] = [];
  const cap = type === "revoke" ? MAX_PER_TX.revokes : MAX_PER_TX.closes;
  let burns = 0;
  let i = 0;
  for (; i < refs.length; i++) {
    const burn = type === "close_accounts" && BigInt(refs[i].amountRaw) > 0n;
    if (taken.length + 1 > cap || (burn && burns + 1 > MAX_PER_TX.burnClosePairs)) break;
    if (!fitsOneTransaction({ type, accounts: [...taken, refs[i]] }, owner)) break;
    taken.push(refs[i]);
    if (burn) burns++;
  }
  return { taken, rest: refs.slice(i) };
}
