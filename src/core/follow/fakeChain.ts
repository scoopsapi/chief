// A stand-in for the on-chain part (FollowChain), for tests only. It builds real version 0 transactions of the right
// shape (who pays, who signs, the ticket's memo) but no Squads or swap instructions: each carries a second memo that
// says what the real one would do ("fake-follow-chain swap side=buy in=... out=..."), which the test world reads to
// move the fake balances. It holds no keys and never touches mainnet. The Worker uses it only when the test-only
// variable FOLLOW_FAKE_CHAIN is "1" (see pickChain.ts); the real FollowChain lives in src/core/squads/.
import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getAddressDecoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Blockhash,
  type Instruction,
} from "@solana/kit";
import { getSetComputeUnitLimitInstruction, getSetComputeUnitPriceInstruction } from "@solana-program/compute-budget";
import { getAddMemoInstruction, MEMO_PROGRAM_ADDRESS } from "@solana-program/memo";
import type { JupBuild } from "../jupiter";
import type { FollowAccount, FollowChain } from "./contract";

export const FAKE_TAG = "fake-follow-chain";

export type FakeChainDeps = {
  blockhash(): Promise<{ blockhash: string; lastValidBlockHeight: bigint }>;
  /** Balances by mint for an address (the vault). */
  balances(owner: string): Promise<Record<string, string>>;
  /** Whether a flag address is raised: the stop flag, or (on a permission's address) a revoke. */
  flagged(addr: string): Promise<boolean>;
};

/** A made-up but valid address for a label (sha256 of the label). */
export async function fakeAddress(label: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${FAKE_TAG}:${label}`)));
  return getAddressDecoder().decode(digest);
}

export class FakeFollowChain implements FollowChain {
  constructor(private readonly deps: FakeChainDeps) {}

  private async tx(payer: string, ixs: Instruction[]): Promise<string> {
    const { blockhash, lastValidBlockHeight } = await this.deps.blockhash();
    const msg = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(address(payer), m),
      (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash as Blockhash, lastValidBlockHeight }, m),
      (m) => appendTransactionMessageInstructions(ixs, m),
    );
    return getBase64EncodedWireTransaction(compileTransaction(msg));
  }

  async setup(o: { owner: string; chiefKey: string; depositUsdcRaw: bigint; usdcDailyCapUsd: number; perSwapMaxUsd: number }) {
    const a = async (what: string) => fakeAddress(`${o.owner}:${what}`);
    const account: FollowAccount = {
      owner: o.owner,
      settings: await a("settings"),
      vault: await a("vault"),
      chiefKey: o.chiefKey,
      buyPolicy: await a("buy"),
      sellPolicy: await a("sell"),
      guardProgram: await fakeAddress("guard-program"),
      stopFlag: await a("stop"),
      lookupTable: await a("lookup-table"),
      usdcDailyCapUsd: o.usdcDailyCapUsd,
      perSwapMaxUsd: o.perSwapMaxUsd,
      createdAt: new Date().toISOString(),
      createdSignatures: [],
    };
    const transactions = [
      await this.tx(o.owner, [getAddMemoInstruction({ memo: `${FAKE_TAG} setup step=1 vault=${account.vault}` })]),
      await this.tx(o.owner, [getAddMemoInstruction({ memo: `${FAKE_TAG} setup step=2 vault=${account.vault} deposit=${o.depositUsdcRaw}` })]),
    ];
    return { account, transactions };
  }

  async policySwap(o: { account: FollowAccount; side: "buy" | "sell"; swap: unknown; memo: string; computeUnits: number; microLamports: number }) {
    const b = o.swap as JupBuild;
    const ixs = [
      getSetComputeUnitLimitInstruction({ units: o.computeUnits }),
      getSetComputeUnitPriceInstruction({ microLamports: o.microLamports }),
      getAddMemoInstruction({ memo: o.memo }),
      getAddMemoInstruction({ memo: `${FAKE_TAG} swap side=${o.side} vault=${o.account.vault} in=${b.inputMint} out=${b.outputMint} in_amount=${b.inAmount} out_amount=${b.outAmount}` }),
    ];
    return { transaction: await this.tx(o.account.chiefKey, ixs), lookupTables: {} };
  }

  async policyProbe(o: { account: FollowAccount; buy: unknown; sell: unknown; memo: string; computeUnits: number }) {
    const buy = o.buy as JupBuild;
    const sell = o.sell as JupBuild;
    const ixs = [
      getSetComputeUnitLimitInstruction({ units: o.computeUnits }),
      getAddMemoInstruction({ memo: o.memo }),
      getAddMemoInstruction({ memo: `${FAKE_TAG} probe vault=${o.account.vault} mint=${buy.outputMint} buy_in=${buy.inAmount} sell_in=${sell.inAmount}` }),
    ];
    return { transaction: await this.tx(o.account.chiefKey, ixs), lookupTables: {} };
  }

  async ownerAction(o: { account: FollowAccount; kind: "withdraw" | "revoke" | "stop" | "resume"; mint?: string; amountRaw?: bigint }) {
    // stop and resume move the stop flag; revoke raises a flag on the buy permission's address (the fake's way to say
    // both permissions are gone).
    const flag = o.kind === "revoke" ? ` flag=${o.account.buyPolicy}` : o.kind === "stop" || o.kind === "resume" ? ` flag=${o.account.stopFlag}` : "";
    const memo = `${FAKE_TAG} owner action=${o.kind} vault=${o.account.vault}${flag}${o.mint ? ` mint=${o.mint}` : ""}${o.amountRaw !== undefined ? ` amount=${o.amountRaw}` : ""}`;
    return { transaction: await this.tx(o.account.owner, [getAddMemoInstruction({ memo })]) };
  }

  async read(account: FollowAccount) {
    const [balancesRaw, stopped, revoked] = await Promise.all([this.deps.balances(account.vault), this.deps.flagged(account.stopFlag), this.deps.flagged(account.buyPolicy)]);
    return { ok: !revoked, stopped, balancesRaw, problems: revoked ? ["both permissions were revoked"] : [] };
  }
}

/** What a fake transaction would do, read from its fake-follow-chain memo: for the test world to move balances. */
export function fakeEffect(wireBase64: string): Record<string, string> | null {
  try {
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wireBase64));
    const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    if (msg.version !== 0) return null;
    for (const ix of msg.instructions) {
      if (msg.staticAccounts[ix.programAddressIndex] !== MEMO_PROGRAM_ADDRESS) continue;
      const text = new TextDecoder().decode(ix.data ?? new Uint8Array());
      if (!text.startsWith(`${FAKE_TAG} `)) continue;
      const [, kind, ...pairs] = text.split(" ");
      return { kind, ...Object.fromEntries(pairs.map((p) => p.split("=") as [string, string])) };
    }
  } catch {
    /* not a transaction */
  }
  return null;
}
