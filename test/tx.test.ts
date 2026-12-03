import { describe, expect, it } from "vitest";
import { AccountRole } from "@solana/kit";
import { parseBurnCheckedInstruction, parseCloseAccountInstruction, parseRevokeInstruction, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { TOKEN_2022_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import {
  buildAction,
  buildActionInstructions,
  estimateComputeUnits,
  fitsOneTransaction,
  MAX_PER_TX,
  measureActionBytes,
  packAccounts,
  RECEIPT_MEMO_MAX_BYTES,
  receiptMemoText,
  TX_SIZE_LIMIT,
  WALLET_GUARD_CU,
  WALLET_GUARD_RESERVE_BYTES,
} from "../src/core/tx";
import type { AccountRef, CandidateAction } from "../src/core/types";
import { addr, OWNER, RENT } from "./support/wallet";

const ref = (label: string, o: Partial<AccountRef> = {}): AccountRef => ({
  account: addr(label),
  mint: addr(`${label}-mint`),
  program: "token",
  amountRaw: "0",
  decimals: 6,
  lamports: RENT,
  ...o,
});

describe("builders", () => {
  it("close: burns exactly the listed amount first, then closes to the owner, with each account's own program", () => {
    const action: CandidateAction = {
      type: "close_accounts",
      accounts: [ref("empty"), ref("dust22", { program: "token-2022", amountRaw: "123456789", decimals: 9 })],
    };
    const ixs = buildActionInstructions(action, OWNER);
    expect(ixs.map((i) => i.programAddress)).toEqual([TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS]);
    const close0 = parseCloseAccountInstruction(ixs[0] as never);
    expect(close0.accounts.account.address).toBe(addr("empty"));
    expect(close0.accounts.destination.address).toBe(OWNER);
    expect(close0.accounts.owner.address).toBe(OWNER);
    const burn = parseBurnCheckedInstruction(ixs[1] as never);
    expect(burn.data.amount).toBe(123456789n);
    expect(burn.data.decimals).toBe(9);
    expect(burn.accounts.mint.address).toBe(addr("dust22-mint"));
    expect(burn.accounts.authority.address).toBe(OWNER);
    expect(parseCloseAccountInstruction(ixs[2] as never).accounts.destination.address).toBe(OWNER);
    // The owner signs every instruction; nobody else does.
    for (const ix of ixs) {
      const signers = (ix.accounts ?? []).filter((a) => a.role === AccountRole.READONLY_SIGNER || a.role === AccountRole.WRITABLE_SIGNER);
      expect(signers.map((s) => s.address)).toEqual([OWNER]);
    }
  });

  it("revoke: one revoke per account, signed by the owner", () => {
    const ixs = buildActionInstructions({ type: "revoke", accounts: [ref("a"), ref("b", { program: "token-2022" })] }, OWNER);
    expect(ixs).toHaveLength(2);
    expect(ixs[1].programAddress).toBe(TOKEN_2022_PROGRAM_ADDRESS);
    const p = parseRevokeInstruction(ixs[0] as never);
    expect(p.accounts.source.address).toBe(addr("a"));
    expect(p.accounts.owner.address).toBe(OWNER);
  });

  it("refuses what it does not build", () => {
    expect(() => buildActionInstructions({ type: "swap_to_usdc", mint: addr("m"), amountRaw: "1", decimals: 6, maxSlippageBps: 50 }, OWNER)).toThrow();
    expect(() => buildActionInstructions({ type: "close_accounts", accounts: [ref("neg", { amountRaw: "-1" })] }, OWNER)).toThrow();
  });

  it("budgets compute generously with at least 5,000 units left for wallet guards", () => {
    const one = estimateComputeUnits({ type: "close_accounts", accounts: [ref("x")] });
    expect(one).toBeGreaterThanOrEqual(2_900 + 1_000 + WALLET_GUARD_CU);
    const big = buildAction({ type: "close_accounts", accounts: Array.from({ length: 9 }, (_, i) => ref(`d${i}`, { program: "token-2022", amountRaw: "5" })) }, OWNER);
    expect(big.computeUnits).toBeGreaterThan(9 * (6_000 + 3_000) + WALLET_GUARD_CU);
    expect(big.computeUnits).toBeLessThanOrEqual(1_400_000);
    expect(big.instructions).toHaveLength(18);
  });
});

describe("per-transaction limits, measured by compiling with @solana/kit", () => {
  // Worst case: every account and mint distinct (no shared keys), both token programs present.
  let n = 0;
  const distinct = (o: Partial<AccountRef> = {}) => ref(`limit-${n++}`, { program: n % 2 ? "token" : "token-2022", ...o });
  const largestFitting = (make: () => AccountRef, type: "close_accounts" | "revoke", reserve: number) => {
    const refs: AccountRef[] = [];
    for (;;) {
      refs.push(make());
      if (measureActionBytes({ type, accounts: refs }, OWNER) + reserve > TX_SIZE_LIMIT) return refs.length - 1;
    }
  };

  it("holds the caps with room for the wallet's guard instruction", () => {
    const closes = largestFitting(() => distinct(), "close_accounts", WALLET_GUARD_RESERVE_BYTES);
    const pairs = largestFitting(() => distinct({ amountRaw: "18446744073709551615" }), "close_accounts", WALLET_GUARD_RESERVE_BYTES);
    const revokes = largestFitting(() => distinct(), "revoke", WALLET_GUARD_RESERVE_BYTES);
    const raw = {
      closes: largestFitting(() => distinct(), "close_accounts", 0),
      pairs: largestFitting(() => distinct({ amountRaw: "1" }), "close_accounts", 0),
      revokes: largestFitting(() => distinct(), "revoke", 0),
    };
    console.log(`measured per transaction with ${WALLET_GUARD_RESERVE_BYTES} bytes reserved: ${closes} closes, ${pairs} burn+close pairs, ${revokes} revokes; with no reserve: ${raw.closes}, ${raw.pairs}, ${raw.revokes}`);
    expect(closes).toBeGreaterThanOrEqual(MAX_PER_TX.closes);
    expect(pairs).toBeGreaterThanOrEqual(MAX_PER_TX.burnClosePairs);
    expect(revokes).toBeGreaterThanOrEqual(MAX_PER_TX.revokes);
    // The caps are not needlessly low either.
    expect(closes).toBe(MAX_PER_TX.closes);
    expect(pairs).toBe(MAX_PER_TX.burnClosePairs);
  });

  it("packs a long mixed list into a batch that compiles within the limit and keeps the order", () => {
    const refs = [...Array.from({ length: 12 }, () => distinct()), ...Array.from({ length: 12 }, () => distinct({ amountRaw: "77" }))];
    const { taken, rest } = packAccounts("close_accounts", refs, OWNER);
    expect([...taken, ...rest]).toEqual(refs);
    expect(taken.length).toBeGreaterThan(12);
    expect(taken.length).toBeLessThanOrEqual(MAX_PER_TX.closes);
    expect(taken.filter((r) => r.amountRaw !== "0").length).toBeLessThanOrEqual(MAX_PER_TX.burnClosePairs);
    expect(fitsOneTransaction({ type: "close_accounts", accounts: taken }, OWNER)).toBe(true);
    expect(measureActionBytes({ type: "close_accounts", accounts: taken }, OWNER)).toBeLessThanOrEqual(TX_SIZE_LIMIT - WALLET_GUARD_RESERVE_BYTES);
  });


  it("counts the receipt memo at its largest", () => {
    const longest = receiptMemoText("x".repeat(80) + "<script>", "F".repeat(64));
    expect(longest).toBe(`chief:v1 run=${"x".repeat(24)} h=${"f".repeat(16)}`);
    expect(new TextEncoder().encode(longest).length).toBeLessThanOrEqual(RECEIPT_MEMO_MAX_BYTES);
    expect(receiptMemoText("run 1; drop", "zz12")).toBe("chief:v1 run=run1drop h=12");
  });
});
