// The desk's checks on a swap before the Chief key signs anything. Two layers:
//   1. Jupiter's answer (`/swap/v2/build`, the vault as taker, shared accounts): the trade rules' quote checks
//      (src/core/trade.ts checkTradeQuote), adapted to the vault. Every check on where the tokens go applies to buys
//      and sells alike; the market checks (price impact, distance from CoinGecko's price) apply to buys only, since a
//      sell is never blocked by our own software (a strange sell price is held twice, then sold anyway).
//   2. The transaction the on-chain part built around it (FollowChain.policySwap): Chief's key pays and is the only
//      signer, it carries this ticket's memo exactly once, and its priority fee is within the sell ladder's top step.
import { address, getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder, type Address } from "@solana/kit";
import { MEMO_PROGRAM_ADDRESS } from "@solana-program/memo";
import { COMPUTE_BUDGET_PROGRAM_ADDRESS } from "@solana-program/compute-budget";
import { findAssociatedTokenPda } from "@solana-program/token";
import { decodeRouteArgs, JUPITER_PROGRAM, type JupBuild } from "../jupiter";
import { MAX_PRICE_GAP, MAX_PRICE_IMPACT } from "../policy";
import { PRIORITY_LADDER, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "./rules";

const ASSOCIATED_TOKEN = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const SYSTEM = "11111111111111111111111111111111";

/** The vault's associated account for a mint. */
export async function vaultAccount(vault: string, mint: string, tokenProgram: string): Promise<string> {
  return (await findAssociatedTokenPda({ owner: address(vault), mint: address(mint), tokenProgram: address(tokenProgram) as Address }))[0] as string;
}

export type SwapExpect = {
  side: "buy" | "sell";
  vault: string;
  inputMint: string;
  outputMint: string;
  amountRaw: bigint;
  slippageCapBps: number;
  inputAccount: string;
  outputAccount: string;
  /** Buys only: dollars per whole token of each side, to compare Jupiter's price with CoinGecko's. */
  prices?: { inputUsd: number; outputUsd: number; inputDecimals: number; outputDecimals: number };
};

const big = (v: string) => {
  try {
    return BigInt(v);
  } catch {
    return -1n;
  }
};

/** Jupiter's answer against the swap the desk asked for. Plain-words reasons; empty when fine. */
export function checkFollowSwap(b: JupBuild, x: SwapExpect): string[] {
  const r: string[] = [];
  if (b.inputMint !== x.inputMint || b.outputMint !== x.outputMint) r.push("Jupiter quoted a different pair of tokens.");
  if (b.swapMode !== "ExactIn" || big(b.inAmount) !== x.amountRaw) r.push("Jupiter quoted a different amount.");
  if (b.slippageBps > x.slippageCapBps) r.push(`Jupiter's route allows ${b.slippageBps / 100}% slippage, above the ${x.slippageCapBps / 100}% asked for.`);
  const quoted = big(b.outAmount);
  if (!(quoted > 0n)) r.push("Jupiter's route pays out nothing.");
  if (big(b.otherAmountThreshold) * 10_000n < quoted * BigInt(10_000 - x.slippageCapBps)) r.push("Jupiter's minimum output is lower than the slippage asked for allows.");
  if (x.side === "buy") {
    if (!(b.priceImpactPct <= MAX_PRICE_IMPACT)) r.push(`This buy would move the price ${(b.priceImpactPct * 100).toFixed(1)}%, above the 5% limit.`);
    const p = x.prices;
    if (!p || !(p.inputUsd > 0) || !(p.outputUsd > 0)) r.push("There is no CoinGecko price to compare Jupiter's quote with.");
    else {
      const valueIn = (Number(x.amountRaw) / 10 ** p.inputDecimals) * p.inputUsd;
      const valueOut = (Number(quoted) / 10 ** p.outputDecimals) * p.outputUsd;
      const gap = Math.abs(valueOut - valueIn) / valueIn;
      if (!(gap <= MAX_PRICE_GAP)) r.push(`Jupiter's price is ${Math.round(gap * 100)}% away from CoinGecko's, above the 10% limit.`);
    }
  }
  if (b.cleanupInstruction || b.otherInstructions.length || b.tipInstruction) r.push("Jupiter's route adds instructions we don't accept (cleanup, extras or a tip).");
  if (b.transactionVersion !== 0) r.push("Jupiter's route is not for a version 0 transaction.");
  for (const s of b.setupInstructions) {
    // Only the vault's own token account for the output, created idempotently (instruction 1).
    const data = getBase64Encoder().encode(s.data);
    const owner = s.accounts[2]?.pubkey;
    const ata = s.accounts[1]?.pubkey;
    if (s.programId !== ASSOCIATED_TOKEN || data.length !== 1 || data[0] !== 1 || owner !== x.vault || ata !== x.outputAccount) r.push("Jupiter's route sets up something other than the vault's own token account.");
  }
  if (b.swapInstruction.programId !== JUPITER_PROGRAM) r.push("Jupiter's swap instruction is for another program.");
  const args = decodeRouteArgs(getBase64Encoder().encode(b.swapInstruction.data));
  if (!args) return [...r, "Jupiter's swap instruction is not the exact-in swap we accept."];
  if (args.kind !== "shared_accounts_route_v2") r.push("Jupiter's swap is not its shared-accounts route, the only kind we accept.");
  if (args.inAmount !== x.amountRaw) r.push("Jupiter's swap instruction trades a different amount than its quote.");
  if (args.quotedOutAmount !== quoted) r.push("Jupiter's swap instruction quotes a different output than its answer.");
  if (args.slippageBps !== b.slippageBps || args.slippageBps > x.slippageCapBps) r.push("Jupiter's swap instruction allows different slippage than asked for.");
  if (args.positiveSlippageBps !== 0) r.push("Jupiter's swap instruction would keep part of any better price than quoted.");
  if (args.platformFeeBps !== 0) r.push("Jupiter's swap instruction pays a platform fee.");
  const L = args.layout;
  const acct = (k: number) => b.swapInstruction.accounts[k]?.pubkey;
  if (b.swapInstruction.accounts.length <= L.program) return [...r, "Jupiter's swap instruction is missing accounts."];
  if (acct(L.authority) !== x.vault) r.push("Its swap is authorised by someone other than the vault.");
  if (acct(L.source) !== x.inputAccount) r.push("Its swap takes tokens from an account other than the vault's own.");
  if (acct(L.destination) !== x.outputAccount) r.push("Its swap would send the tokens to an account that isn't the vault's.");
  if (acct(L.sourceMint) !== x.inputMint || acct(L.destinationMint) !== x.outputMint) r.push("Its swap names different tokens than asked for.");
  if (![TOKEN_PROGRAM, TOKEN_2022_PROGRAM].includes(acct(L.sourceTokenProgram) ?? "") || ![TOKEN_PROGRAM, TOKEN_2022_PROGRAM].includes(acct(L.destinationTokenProgram) ?? "")) r.push("Its swap names a token program we don't know.");
  if (acct(L.program) !== JUPITER_PROGRAM) r.push("Its Jupiter instruction names another program as Jupiter.");
  b.swapInstruction.accounts.forEach((a, k) => {
    if (a.pubkey === x.vault && k !== L.authority) r.push("Its swap route uses the vault beyond authorising the swap.");
    if (a.pubkey === SYSTEM) r.push("Its swap route names the System program, which could move SOL.");
  });
  return [...new Set(r)];
}

/** The transaction the on-chain part built: what Chief checks before its key signs. */
export function checkChainTx(wireBase64: string, chiefKey: string, memo: string): string[] {
  let msg;
  try {
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wireBase64));
    msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  } catch {
    return ["The on-chain part's transaction could not be read."];
  }
  const r: string[] = [];
  if (msg.version !== 0) return ["The on-chain part's transaction is not version 0."];
  const keys = msg.staticAccounts as string[];
  if (keys[0] !== chiefKey) r.push("Chief's key is not the one paying for it.");
  if (msg.header.numSignerAccounts !== 1) r.push("It needs a signature other than Chief's key.");
  let memos = 0;
  let limit: number | null = null;
  let price: bigint | null = null;
  for (const ix of msg.instructions) {
    const program = keys[ix.programAddressIndex];
    const data = ix.data ?? new Uint8Array();
    if (program === MEMO_PROGRAM_ADDRESS) {
      if (new TextDecoder().decode(data) === memo) memos++;
    } else if (program === COMPUTE_BUDGET_PROGRAM_ADDRESS && data.length >= 5) {
      const v = new DataView(Uint8Array.from(data).buffer);
      if (data[0] === 2) limit = v.getUint32(1, true);
      if (data[0] === 3 && data.length >= 9) price = v.getBigUint64(1, true);
    }
  }
  if (memos !== 1) r.push("It does not carry this ticket's memo exactly once.");
  if (limit !== null && price !== null && (price * BigInt(limit)) / 1_000_000n > BigInt(PRIORITY_LADDER[PRIORITY_LADDER.length - 1])) r.push("Its priority fee is above the sell ladder's top step.");
  return r;
}

/** The priority fee for one try, as a compute unit price: the ladder's lamports spread over the units. */
export const microLamportsFor = (lamports: number, computeUnits: number) => (computeUnits > 0 ? Math.floor((lamports * 1_000_000) / computeUnits) : 0);
