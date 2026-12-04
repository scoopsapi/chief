// The Trade tab: buy or sell part of a position you already hold, against SOL or USDC, through one Jupiter swap that
// you sign. These are the rules for it, kept apart from the cards' rules so the exit card's swap is untouched.
//
// What a trade transaction may contain, and nothing else:
// - our compute limit and price (the fee capped as everywhere), and your wallet's assertion-only guard checks;
// - at most one idempotent creation each of your own account for the output token and of your wrapped SOL account;
// - one Jupiter exact-in swap from your account for the input token into your account for the output token;
// - when buying with SOL: one System transfer of exactly the trade's amount from you to your own wrapped SOL account,
//   then a sync of that account, before the swap;
// - when SOL is one side: after the swap, a close of your wrapped SOL account back to you (unwrapping it).
import { AccountRole, address, createNoopSigner, getBase64Encoder, type Instruction } from "@solana/kit";
import { COMPUTE_BUDGET_PROGRAM_ADDRESS, ComputeBudgetInstruction, identifyComputeBudgetInstruction, parseSetComputeUnitLimitInstruction, parseSetComputeUnitPriceInstruction } from "@solana-program/compute-budget";
import { MEMO_PROGRAM_ADDRESS } from "@solana-program/memo";
import * as token from "@solana-program/token";
import { decodeRouteArgs, JUPITER_PROGRAM, USDC_DECIMALS, USDC_MINT, type JupBuild } from "./jupiter";
import { decodeForCheck, guardLimit, MAX_PRICE_GAP, MAX_PRICE_IMPACT, swapSlippageCapBps, unsellable, type DecodedIx } from "./policy";
import { MAX_PRIORITY_FEE_LAMPORTS, WALLET_GUARD_PROGRAMS } from "./solana";
import { uiScale } from "./policy";
import type { WalletSnapshot } from "./types";

export const WSOL = "So11111111111111111111111111111111111111112";
const SYSTEM = "11111111111111111111111111111111";
const TOKEN = token.TOKEN_PROGRAM_ADDRESS as string;
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const ASSOCIATED_TOKEN = token.ASSOCIATED_TOKEN_PROGRAM_ADDRESS as string;

/** SOL a buy always leaves in the wallet for fees and rent. Our rule. */
export const KEEP_SOL_LAMPORTS = 10_000_000n;
/** Rent for a wrapped SOL account, which a SOL buy opens for the moment of the swap (returned when it closes). */
export const WSOL_RENT_LAMPORTS = 2_039_280n;

export type TradeSide = "sell" | "buy";
export type TradeQuote = "SOL" | "USDC";
/** One trade: the input amount is exact (what you sell, or what you spend). */
export type TradeAction = { type: "trade"; side: TradeSide; mint: string; quote: TradeQuote; amountRaw: string; maxSlippageBps: number };

const quoteMint = (q: TradeQuote) => (q === "SOL" ? WSOL : USDC_MINT);
export const inputMintOf = (a: TradeAction) => (a.side === "sell" ? a.mint : quoteMint(a.quote));
export const outputMintOf = (a: TradeAction) => (a.side === "sell" ? quoteMint(a.quote) : a.mint);

/** What a trade check needs that the bytes alone don't say: read fresh at build time, kept server-side for the submit. */
export type TradeContext = {
  lookupTables: Record<string, readonly string[]>;
  inputAccounts: string[]; // your accounts the swap may take from (your wrapped SOL account when spending SOL)
  outputAccount: string; // your associated account for the output token (your wrapped SOL account when selling into SOL)
  outputTokenProgram: string;
  wsolAccount: string;
  ownerTokenAccounts: string[];
  inputDecimals: number;
  outputDecimals: number;
  inputPriceUsd: number;
  outputPriceUsd: number;
  tokenUiScale: number; // above 1 only for scaled Token-2022 tokens
  slippageCapBps: number;
  wsolHeldRaw?: string; // wrapped SOL already in your wrapped SOL account, which a SOL trade's close unwraps too (lamports)
};

const toBig = (v: string | bigint | number) => {
  try {
    return BigInt(v);
  } catch {
    return -1n;
  }
};

/** Your accounts for one mint, largest balance first. */
function accountsOf(snapshot: WalletSnapshot, mint: string) {
  return snapshot.accounts.filter((a) => a.mint === mint && a.owner === snapshot.wallet).sort((x, y) => (toBig(y.amountRaw) > toBig(x.amountRaw) ? 1 : -1));
}

/**
 * Whether this trade may be built at all, in plain words (empty when fine): the token is one you hold and CoinGecko
 * prices; a sale is no more than one of your accounts holds and the holding can be sold; a buy has the SOL or USDC
 * to spend, always leaving some SOL for fees.
 */
export function checkTradeProposal(a: TradeAction, snapshot: WalletSnapshot): string[] {
  const reasons: string[] = [];
  const amount = toBig(a.amountRaw);
  if (amount <= 0n) reasons.push("The amount must be more than zero.");
  if (a.mint === WSOL || a.mint === USDC_MINT) reasons.push("Trade SOL and USDC against other tokens, not against each other.");
  if (a.side !== "sell" && a.side !== "buy") reasons.push("A trade is a sell or a buy.");
  if (a.quote !== "SOL" && a.quote !== "USDC") reasons.push("Trades are against SOL or USDC.");
  const mine = accountsOf(snapshot, a.mint);
  if (!mine.some((x) => toBig(x.amountRaw) > 0n)) reasons.push("You don't hold this token; the trade tab works only on what you hold.");
  if (snapshot.markets[a.mint]?.priceUsd == null) reasons.push("CoinGecko has no price for this token, so a trade can't be checked against it.");
  if (a.side === "sell") {
    const from = mine[0];
    if (from && toBig(from.amountRaw) < amount) reasons.push("You don't hold that much in one account.");
    const why = from ? unsellable(from, snapshot) : null;
    if (why) reasons.push(`This holding can't be sold here: ${why}.`);
  } else if (a.quote === "SOL") {
    const wrapped = accountsOf(snapshot, WSOL).reduce((n, x) => n + toBig(x.amountRaw), 0n);
    const spendable = BigInt(snapshot.solLamports) + wrapped - KEEP_SOL_LAMPORTS - WSOL_RENT_LAMPORTS;
    if (amount > spendable) reasons.push("That's more SOL than you can spend while keeping 0.01 SOL for fees.");
    if (snapshot.solUsd == null) reasons.push("There is no SOL price to check the trade against.");
  } else {
    const usdc = accountsOf(snapshot, USDC_MINT)[0];
    if (!usdc || toBig(usdc.amountRaw) < amount) reasons.push("You don't have that much USDC.");
  }
  return reasons;
}

/** Prices and decimals for both sides of the trade, from the snapshot. */
function sides(a: TradeAction, snapshot: WalletSnapshot) {
  const tokenAcct = accountsOf(snapshot, a.mint)[0];
  const tokenDecimals = tokenAcct?.decimals ?? 0; // a held token: its account knows its decimals
  const tokenPrice = snapshot.markets[a.mint]?.priceUsd ?? Number.NaN;
  const qDec = a.quote === "SOL" ? 9 : USDC_DECIMALS;
  const qPrice = a.quote === "SOL" ? (snapshot.solUsd ?? Number.NaN) : 1;
  return a.side === "sell"
    ? { inputDecimals: tokenDecimals, outputDecimals: qDec, inputPriceUsd: tokenPrice, outputPriceUsd: qPrice, tokenUiScale: tokenAcct ? uiScale(tokenAcct) : 1 }
    : { inputDecimals: qDec, outputDecimals: tokenDecimals, inputPriceUsd: qPrice, outputPriceUsd: tokenPrice, tokenUiScale: tokenAcct ? uiScale(tokenAcct) : 1 };
}

/** How far the trade's two sides are apart in dollars, at CoinGecko's prices: 0.03 is 3%. Null when a price is missing. */
export function tradeGap(a: TradeAction, inRaw: bigint, outRaw: bigint, c: Pick<TradeContext, "inputDecimals" | "outputDecimals" | "inputPriceUsd" | "outputPriceUsd" | "tokenUiScale">): number | null {
  const inScale = a.side === "sell" ? c.tokenUiScale : 1;
  const outScale = a.side === "buy" ? c.tokenUiScale : 1;
  const valueIn = (Number(inRaw) / 10 ** c.inputDecimals) * inScale * c.inputPriceUsd;
  const valueOut = (Number(outRaw) / 10 ** c.outputDecimals) * outScale * c.outputPriceUsd;
  if (!(valueIn > 0) || !Number.isFinite(valueOut)) return null;
  return Math.abs(valueOut - valueIn) / valueIn;
}

/** The context for checking a trade, from lookup table contents just read from Solana. */
export async function tradeContextFrom(lookupTables: Record<string, readonly string[]>, owner: string, a: TradeAction, snapshot: WalletSnapshot): Promise<TradeContext> {
  const ata = async (mint: string, program: string) => (await token.findAssociatedTokenPda({ owner: address(owner), mint: address(mint), tokenProgram: address(program) }))[0] as string;
  const tokenProgram = accountsOf(snapshot, a.mint)[0]?.program === "token-2022" ? TOKEN_2022 : TOKEN;
  const wsolAccount = await ata(WSOL, TOKEN);
  const outputMint = outputMintOf(a);
  const outputTokenProgram = outputMint === a.mint ? tokenProgram : TOKEN;
  const outputAccount = outputMint === WSOL ? wsolAccount : await ata(outputMint, outputTokenProgram);
  const inputMint = inputMintOf(a);
  const inputAccounts = inputMint === WSOL ? [wsolAccount] : accountsOf(snapshot, inputMint).map((x) => x.account);
  const wsolHeld = snapshot.accounts.filter((x) => x.account === wsolAccount && x.owner === owner && x.mint === WSOL).reduce((n, x) => n + (toBig(x.amountRaw) > 0n ? toBig(x.amountRaw) : 0n), 0n);
  return {
    lookupTables,
    inputAccounts,
    outputAccount,
    outputTokenProgram,
    wsolAccount,
    ownerTokenAccounts: [...new Set([...snapshot.accounts.filter((x) => x.owner === owner).map((x) => x.account), wsolAccount, outputAccount])],
    ...sides(a, snapshot),
    slippageCapBps: Math.min(swapSlippageCapBps(a.mint, snapshot), a.maxSlippageBps),
    wsolHeldRaw: wsolHeld.toString(),
  };
}

/** Checks Jupiter's answer before anything is built from it. Plain-words reasons; empty when fine. */
export function checkTradeQuote(b: JupBuild, a: TradeAction, c: TradeContext): string[] {
  const reasons: string[] = [];
  if (b.inputMint !== inputMintOf(a) || b.outputMint !== outputMintOf(a)) reasons.push("Jupiter quoted a different pair of tokens.");
  if (b.swapMode !== "ExactIn" || b.inAmount !== a.amountRaw) reasons.push("Jupiter quoted a different amount.");
  if (b.slippageBps > c.slippageCapBps) reasons.push(`Jupiter's route allows ${b.slippageBps / 100}% slippage, above our ${c.slippageCapBps / 100}% cap.`);
  if (!(b.priceImpactPct <= MAX_PRICE_IMPACT)) reasons.push(`This trade would move the price ${(b.priceImpactPct * 100).toFixed(1)}%, above our 5% limit.`);
  const gap = tradeGap(a, toBig(b.inAmount), toBig(b.outAmount), c);
  if (gap === null) reasons.push("There is no CoinGecko price to compare Jupiter's quote with.");
  else if (gap > MAX_PRICE_GAP) reasons.push(`Jupiter's price is ${Math.round(gap * 100)}% away from CoinGecko's, above our 10% limit.`);
  const minOut = toBig(b.otherAmountThreshold);
  const quoted = toBig(b.outAmount);
  if (minOut * 10_000n < quoted * BigInt(10_000 - c.slippageCapBps)) reasons.push("Jupiter's minimum output is lower than our slippage cap allows.");
  if (b.cleanupInstruction || b.otherInstructions.length || b.tipInstruction) reasons.push("Jupiter's route adds instructions we don't accept (cleanup, extras or a tip).");
  if (b.transactionVersion !== 0) reasons.push("Jupiter's route is not for a version 0 transaction.");
  if (b.setupInstructions.some((i) => i.programId !== ASSOCIATED_TOKEN)) reasons.push("Jupiter's route sets up something other than your token account.");
  if (b.swapInstruction.programId !== JUPITER_PROGRAM) reasons.push("Jupiter's swap instruction is for another program.");
  const args = decodeRouteArgs(getBase64Encoder().encode(b.swapInstruction.data));
  if (!args) reasons.push("Jupiter's swap instruction is not the exact-in swap we accept.");
  else {
    if (args.kind !== "shared_accounts_route_v2") reasons.push("Jupiter's swap is not its shared-accounts route, the only kind we accept (in the other your wallet signs for each pool step).");
    if (args.inAmount !== toBig(a.amountRaw)) reasons.push("Jupiter's swap instruction trades a different amount than its quote.");
    if (args.quotedOutAmount !== quoted) reasons.push("Jupiter's swap instruction quotes a different output than its answer.");
    if (args.slippageBps > c.slippageCapBps) reasons.push("Jupiter's swap instruction allows more slippage than our cap.");
    if (args.slippageBps !== b.slippageBps) reasons.push("Jupiter's swap instruction allows different slippage than its answer says.");
    if (args.positiveSlippageBps !== 0) reasons.push("Jupiter's swap instruction would keep part of any better price than quoted; we take none of it.");
    if (args.platformFeeBps !== 0) reasons.push("Jupiter's swap instruction pays a platform fee.");
  }
  return reasons;
}

// ----------------------------------------------------------------------------------------------- SOL wrapping

/** The instructions we build around Jupiter's swap when SOL is one side (Jupiter's own wrapping is always off). */
export function solWrapping(a: TradeAction, owner: string, wsolAccount: string): { before: Instruction[]; after: Instruction[] } {
  if (a.quote !== "SOL") return { before: [], after: [] };
  const me = address(owner);
  const wsol = address(wsolAccount);
  const create = token.getCreateAssociatedTokenIdempotentInstruction({ payer: createNoopSigner(me), ata: wsol, owner: me, mint: address(WSOL), tokenProgram: address(TOKEN) });
  const close: Instruction = { programAddress: address(TOKEN), accounts: [{ address: wsol, role: AccountRole.WRITABLE }, { address: me, role: AccountRole.WRITABLE }, { address: me, role: AccountRole.READONLY_SIGNER }], data: Uint8Array.from([9]) };
  if (a.side === "sell") return { before: [create], after: [close] };
  const lamports = toBig(a.amountRaw);
  const data = new Uint8Array(12);
  const v = new DataView(data.buffer);
  v.setUint32(0, 2, true); // System program: Transfer
  v.setBigUint64(4, lamports, true);
  const transfer: Instruction = { programAddress: address(SYSTEM), accounts: [{ address: me, role: AccountRole.WRITABLE_SIGNER }, { address: wsol, role: AccountRole.WRITABLE }], data };
  const sync: Instruction = { programAddress: address(TOKEN), accounts: [{ address: wsol, role: AccountRole.WRITABLE }], data: Uint8Array.from([17]) };
  return { before: [create, transfer, sync], after: [close] };
}

// ----------------------------------------------------------------------------------------------- the transaction

/**
 * Checks a built or signed trade transaction against the rules at the top of this file. `ok` only when every rule
 * holds; `reasons` in plain words otherwise.
 */
export function checkTradeTransaction(wireBase64: string, owner: string, a: TradeAction, c: TradeContext): { ok: boolean; reasons: string[] } {
  const decoded = decodeForCheck(wireBase64, owner, c.lookupTables, true);
  if (!decoded.ok) return decoded;
  const reasons = [...decoded.reasons];
  const refuse = (r: string) => {
    if (!reasons.includes(r)) reasons.push(r);
  };
  const ixs: DecodedIx[] = decoded.ixs;
  const inputMint = inputMintOf(a);
  const outputMint = outputMintOf(a);
  const solLeg = a.quote === "SOL";
  const buyWithSol = solLeg && a.side === "buy";
  const PROGRAM_ACCOUNTS = [SYSTEM, TOKEN, TOKEN_2022, ASSOCIATED_TOKEN];
  const at = { jupiter: -1, transfer: -1, sync: -1, close: -1, wsolCreate: -1 };
  let cuLimit: number | null = null;
  let cuPrice: bigint | null = null;
  let guards = 0;
  let outCreate = 0;

  ixs.forEach((ix, i) => {
    const program = ix.programAddress as string;
    if (program === COMPUTE_BUDGET_PROGRAM_ADDRESS) {
      try {
        const kind = identifyComputeBudgetInstruction(ix);
        if (kind === ComputeBudgetInstruction.SetComputeUnitLimit) {
          if (cuLimit !== null) refuse("It sets the compute limit twice.");
          cuLimit = parseSetComputeUnitLimitInstruction(ix).data.units;
        } else if (kind === ComputeBudgetInstruction.SetComputeUnitPrice) {
          if (cuPrice !== null) refuse("It sets the priority fee twice.");
          cuPrice = BigInt(parseSetComputeUnitPriceInstruction(ix).data.microLamports);
        } else if (kind !== ComputeBudgetInstruction.SetLoadedAccountsDataSizeLimit && kind !== ComputeBudgetInstruction.RequestHeapFrame) refuse("It uses a compute budget instruction we don't build.");
      } catch {
        refuse("It has a compute budget instruction we could not read.");
      }
      return;
    }
    if (WALLET_GUARD_PROGRAMS.includes(program)) {
      if (++guards === guardLimit(4) + 1) refuse(`It has more than ${guardLimit(4)} wallet guard instructions.`);
      if (ix.data.length === 0 || ix.data[0] === 0 || ix.data[0] === 1) refuse("It has a wallet guard instruction that writes or closes accounts instead of only checking them.");
      if (ix.accounts.some((x) => PROGRAM_ACCOUNTS.includes(x.address))) refuse("It has a wallet guard instruction that names the System or a token program.");
      return;
    }
    if (program === ASSOCIATED_TOKEN) {
      try {
        if (token.identifyAssociatedTokenInstruction(ix) !== token.AssociatedTokenInstruction.CreateAssociatedTokenIdempotent) {
          refuse("It uses an associated token instruction other than creating your own account.");
          return;
        }
        const p = token.parseCreateAssociatedTokenIdempotentInstruction(ix);
        if (p.accounts.payer.address !== owner || p.accounts.owner.address !== owner) refuse("It creates a token account for someone other than you.");
        const mint = p.accounts.mint.address as string;
        const ata = p.accounts.ata.address as string;
        const prog = p.accounts.tokenProgram.address as string;
        if (solLeg && mint === WSOL && ata === c.wsolAccount && prog === TOKEN) {
          if (at.wsolCreate !== -1) refuse("It creates your wrapped SOL account twice.");
          at.wsolCreate = i;
        } else if (mint === outputMint && ata === c.outputAccount && prog === c.outputTokenProgram) {
          if (++outCreate > 1) refuse("It creates your account for the token twice.");
        } else refuse("It creates a token account other than your own account for this trade.");
      } catch {
        refuse("It has an associated token instruction we could not read.");
      }
      return;
    }
    if (program === SYSTEM) {
      // Only when buying with SOL: one transfer of exactly the trade's amount, from you to your own wrapped SOL account.
      const d = ix.data;
      const isTransfer = d.length === 12 && d[0] === 2 && d[1] === 0 && d[2] === 0 && d[3] === 0;
      const lamports = isTransfer ? new DataView(Uint8Array.from(d).buffer).getBigUint64(4, true) : -1n;
      if (!buyWithSol || !isTransfer || ix.accounts.length !== 2 || ix.accounts[0].address !== owner || ix.accounts[1].address !== c.wsolAccount || lamports !== toBig(a.amountRaw)) {
        refuse("It sends SOL somewhere other than your own wrapped SOL account for this trade, or a different amount.");
        return;
      }
      if (at.transfer !== -1) refuse("It sends SOL twice.");
      at.transfer = i;
      return;
    }
    if (program === TOKEN || program === TOKEN_2022) {
      const d0 = ix.data[0];
      if (program === TOKEN && d0 === 17 && ix.data.length === 1 && buyWithSol && ix.accounts[0]?.address === c.wsolAccount) {
        if (at.sync !== -1) refuse("It syncs your wrapped SOL twice.");
        at.sync = i;
        return;
      }
      if (program === TOKEN && d0 === 9 && ix.data.length === 1 && solLeg && ix.accounts.length >= 3 && ix.accounts[0].address === c.wsolAccount && ix.accounts[1].address === owner && ix.accounts[2].address === owner) {
        if (at.close !== -1) refuse("It closes your wrapped SOL account twice.");
        at.close = i;
        return;
      }
      refuse("It has a token instruction outside the trade; only the swap moves your tokens.");
      return;
    }
    if (program === JUPITER_PROGRAM) {
      if (at.jupiter !== -1) refuse("It has more than one Jupiter instruction.");
      at.jupiter = i;
      checkRoute(ix);
      return;
    }
    refuse(program === MEMO_PROGRAM_ADDRESS ? "It carries a memo; trades carry none." : "It calls a program a trade never uses.");
  });

  function checkRoute(ix: DecodedIx) {
    const args = decodeRouteArgs(ix.data);
    if (!args) return refuse("It has a Jupiter instruction other than the exact-in swap we accept.");
    if (args.kind !== "shared_accounts_route_v2") refuse("Its swap is not Jupiter's shared-accounts route, the only kind we accept.");
    const L = args.layout;
    if (ix.accounts.length <= L.program) return refuse("Its Jupiter instruction is missing accounts.");
    const acct = (k: number): string => ix.accounts[k].address;
    if (acct(L.authority) !== owner) refuse("Its swap is authorised by someone other than you.");
    if (acct(L.destination) !== c.outputAccount) refuse("Its swap would send the tokens to an account that isn't yours.");
    if (L.destinationOverride !== undefined && ![JUPITER_PROGRAM, c.outputAccount].includes(acct(L.destinationOverride))) refuse("Its swap would send the tokens to an account that isn't yours.");
    if (acct(L.destinationMint) !== outputMint) refuse("Its swap buys a different token than the trade.");
    if (acct(L.sourceMint) !== inputMint) refuse("Its swap sells a different token than the trade.");
    if (!c.inputAccounts.includes(acct(L.source))) refuse("Its swap takes tokens from an account that isn't yours for this trade.");
    if (![TOKEN, TOKEN_2022].includes(acct(L.sourceTokenProgram)) || ![TOKEN, TOKEN_2022].includes(acct(L.destinationTokenProgram))) refuse("Its swap names a token program we don't know.");
    if (acct(L.program) !== JUPITER_PROGRAM) refuse("Its Jupiter instruction names another program as Jupiter.");
    const yours = new Set([acct(L.source), acct(L.destination)]);
    ix.accounts.forEach((x, k) => {
      if (x.address === owner && k !== L.authority) refuse("Its swap route uses your wallet beyond authorising the swap.");
      if (x.address === SYSTEM) refuse("Its swap route names the System program, which could move your SOL.");
      if (c.ownerTokenAccounts.includes(x.address) && !yours.has(x.address)) refuse("Its swap route touches another of your token accounts.");
    });
    if (args.inAmount !== toBig(a.amountRaw)) refuse("Its swap trades a different amount than the trade.");
    if (args.slippageBps > c.slippageCapBps) refuse(`Its swap allows ${args.slippageBps / 100}% slippage, above our ${c.slippageCapBps / 100}% cap.`);
    if (args.positiveSlippageBps !== 0) refuse("Its swap keeps part of any better price than quoted; we take none of it.");
    if (args.platformFeeBps !== 0) refuse("Its swap pays a platform fee; we take no fees.");
    const gap = tradeGap(a, args.inAmount, args.quotedOutAmount, c);
    if (gap === null || gap > MAX_PRICE_GAP) refuse("Its swap's quoted price is more than 10% away from CoinGecko's price.");
  }

  // Exactly one swap, and the SOL wrapping in the only order that can't strand your SOL.
  if (at.jupiter === -1) refuse("It has no swap.");
  if (buyWithSol) {
    if (at.transfer === -1 || at.sync === -1 || at.close === -1) refuse("A SOL buy must wrap exactly the SOL it spends and unwrap what's left.");
    else if (!(at.transfer < at.sync && at.sync < at.jupiter && at.jupiter < at.close)) refuse("Its SOL wrapping is out of order.");
    if (at.wsolCreate !== -1 && at.wsolCreate > at.transfer) refuse("Its SOL wrapping is out of order.");
  } else if (solLeg) {
    if (at.close === -1) refuse("A sale into SOL must unwrap the SOL back to you.");
    else if (at.close < at.jupiter) refuse("Its SOL unwrapping is out of order.");
  }
  if (cuLimit === null) refuse("It doesn't set a compute limit; we always set one.");
  if (cuLimit !== null && cuPrice !== null && (cuPrice * BigInt(cuLimit)) / 1_000_000n > MAX_PRIORITY_FEE_LAMPORTS) refuse("Its priority fee is far above anything we would set.");
  return { ok: reasons.length === 0, reasons };
}

/** A trade's input amount in plain units, for the page. */
export function tradeAmountUi(a: TradeAction, c: Pick<TradeContext, "inputDecimals">): number {
  return Number(toBig(a.amountRaw)) / 10 ** c.inputDecimals;
}
