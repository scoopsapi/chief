// Live check of the exit card's swap path. Runs only with LIVE=1. It only quotes: Jupiter's keyless /build for a
// throwaway taker (a fresh random address that holds nothing), lookup tables read from mainnet through Helius (key from
// ~/.config/longtail, never printed), then our quote caps, assembly, size and policy. Nothing is signed or sent.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { describe, expect, it } from "vitest";
import { address, blockhash, createSolanaRpc, fetchAddressesForLookupTables, generateKeyPairSigner, getBase64EncodedWireTransaction, getTransactionSize } from "@solana/kit";
import { findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { decodeRouteArgs, Jupiter, JUPITER_PROGRAM, USDC_MINT } from "../src/core/jupiter";
import { checkSwapQuote, checkTransaction, swapContextFrom } from "../src/core/policy";
import { compileSwap, ROUTE_MAX_BYTES } from "../src/core/tx/swap";
import { getAddMemoInstruction } from "@solana-program/memo";
import { TX_SIZE_LIMIT, WALLET_GUARD_RESERVE_BYTES } from "../src/core/tx";
import type { CandidateAction } from "../src/core/types";
import { market, snapshot } from "./support/wallet";

const PAIRS = [
  { mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP", amount: "1000000" },
  { mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", symbol: "WIF", amount: "5000000" },
];

describe.runIf(process.env.LIVE === "1")("Jupiter /build, live (quote only)", () => {
  it("returns the swap we accept, which fits one transaction and passes our policy", { timeout: 60_000 }, async () => {
    const rpc = createSolanaRpc(`https://mainnet.helius-rpc.com/?api-key=${readFileSync(`${homedir()}/.config/longtail/helius.key`, "utf8").trim()}`);
    const jupiter = new Jupiter();
    const taker = (await generateKeyPairSigner()).address;
    const [usdcAta] = await findAssociatedTokenPda({ owner: taker, mint: address(USDC_MINT), tokenProgram: TOKEN_PROGRAM_ADDRESS });
    for (const p of PAIRS) {
      // Asked as the exit card asks: Jupiter's shared-accounts route, the only swap the policy accepts.
      const { build } = await jupiter.build({ inputMint: p.mint, amount: p.amount, taker, slippageBps: 100, maxBytes: ROUTE_MAX_BYTES[0], sharedAccounts: true });
      expect(build.swapInstruction.programId).toBe(JUPITER_PROGRAM);
      expect(build.outputMint).toBe(USDC_MINT);
      const args = decodeRouteArgs(Buffer.from(build.swapInstruction.data, "base64"));
      expect(args?.kind, "the swap instruction is the shared-accounts route we accept").toBe("shared_accounts_route_v2");
      expect(args!.inAmount).toBe(BigInt(p.amount));
      const accounts = build.swapInstruction.accounts;
      expect(accounts[args!.layout.authority].pubkey).toBe(taker);
      expect(accounts[args!.layout.destination].pubkey).toBe(usdcAta);
      expect(accounts[args!.layout.destinationMint].pubkey).toBe(USDC_MINT);

      // Price CoinGecko's way would need a CoinGecko call; Jupiter's own implied price stands in, so this checks the
      // structure and caps, not the price gap.
      const implied = Number(build.outAmount) / 1e6 / (Number(build.inAmount) / 1e6);
      const holding = { label: p.symbol, address: accounts[args!.layout.source].pubkey, mint: p.mint, amount: BigInt(p.amount), owner: taker };
      const snap = snapshot([holding], { wallet: taker, markets: [market(p.mint, p.symbol, implied, 1e9)] });
      const action: Extract<CandidateAction, { type: "swap_to_usdc" }> = { type: "swap_to_usdc", mint: p.mint, amountRaw: p.amount, decimals: 6, maxSlippageBps: 100 };
      expect(checkSwapQuote(build, action, snap)).toEqual([]);

      const tables = await fetchAddressesForLookupTables(build.lookupTables.map((t) => address(t)), rpc);
      const tx = compileSwap(build, tables, taker, { blockhash: blockhash("EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N"), lastValidBlockHeight: 1n }, 300_000, 1_000, [getAddMemoInstruction({ memo: "m".repeat(60) })]);
      const bytes = getTransactionSize(tx);
      expect(bytes + WALLET_GUARD_RESERVE_BYTES, "fits with room for the wallet's checks and our receipt memo").toBeLessThanOrEqual(TX_SIZE_LIMIT);
      console.log(`${p.symbol}: ${args!.kind}, route ${build.routeLabels.join(" > ")}, ${build.swapInstruction.accounts.length} accounts, ${build.lookupTables.length} lookup tables, ${bytes} bytes (fits with the wallet's room: ${bytes + WALLET_GUARD_RESERVE_BYTES <= TX_SIZE_LIMIT})`);
      const ctx = await swapContextFrom(tables, taker, action, snap);
      expect(checkTransaction(getBase64EncodedWireTransaction(tx), taker, action, ctx)).toEqual({ ok: true, reasons: [] });
    }
  });
});
