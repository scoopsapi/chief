// Addresses and instruction tags the Danger Zone uses on chain. Squads values are from Squads' public source
// (github.com/Squads-Protocol/smart-account-program, programs/squads_smart_account_program, commit c1e23c5, Nov 13 2026);
// discriminators are Anchor's: the first 8 bytes of sha256("global:<instruction>") or sha256("account:<Account>"),
// re-derived in test/squads.test.ts.
import { address } from "@solana/kit";
import { JUPITER_PROGRAM, USDC_MINT } from "../jupiter";
import { fromHex } from "./bytes";

/** The Squads Smart Account program on mainnet. */
export const SQUADS_PROGRAM = address("SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG");
/** Squads' hook authority (PDA of seed "hook_authority" under Squads): the account Squads signs for when it calls a hook. */
export const HOOK_AUTHORITY = address("2MTRji19YQupkpha1Rki8xvoMtEQUfMn9FB1m93DaHj8");
export const JUPITER = address(JUPITER_PROGRAM);
export const USDC = address(USDC_MINT);
export const SYSTEM_PROGRAM = address("11111111111111111111111111111111");
export const TOKEN_PROGRAM = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const TOKEN_2022_PROGRAM = address("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
export const ATA_PROGRAM = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

export const DISC = {
  /** create_smart_account */
  createSmartAccount: fromHex("c566fde74d543211"),
  /** execute_settings_transaction_sync */
  executeSettingsTransactionSync: fromHex("8ad140a34f43e94c"),
  /** execute_transaction_sync_v2 (smart account or policy as the consensus account) */
  executeTransactionSyncV2: fromHex("5a51bb512746804e"),
  /** account:Settings */
  settings: fromHex("dfb3a3beb1e043ad"),
  /** account:ProgramConfig */
  programConfig: fromHex("c4d25ae790958c3f"),
  /** account:Policy */
  policy: fromHex("de8707a3ebb12144"),
};

/** SettingsAction variant tags (state/settings_transaction.rs). */
export const SETTINGS_ACTION = { addSigner: 0, removeSigner: 1, changeThreshold: 2, policyCreate: 7, policyRemove: 9 } as const;
/** PolicyCreationPayload / PolicyState variant tag of a program interaction policy. */
export const PROGRAM_INTERACTION = 3;
/** SyncPayload variants (instructions/transaction_execute_sync.rs). */
export const SYNC_PAYLOAD = { transaction: 0, policy: 1 } as const;
/** PolicyPayload::ProgramInteraction and ProgramInteractionTransactionPayload::SyncTransaction. */
export const POLICY_PAYLOAD_PROGRAM_INTERACTION = 1;
export const PI_SYNC_TRANSACTION = 1;
/** Signer permission bits: initiate 1, vote 2, execute 4. */
export const ALL_PERMISSIONS = 7;

/** PeriodV2 tags (state/policies/utils/spending_limit_v2.rs). */
export const PERIOD = { oneTime: 0, daily: 1, weekly: 2, monthly: 3 } as const;
/** DataOperator tags. */
export const OP = { eq: 0, ne: 1, gt: 2, gte: 3, lt: 4, lte: 5 } as const;

/** The swap guard's instruction data tags and custom error codes (programs/swap-guard/src/lib.rs). */
export const GUARD = {
  pre: 0,
  post: 1,
  init: 2,
  scratchLen: 96,
  errors: {
    1: "not called by a Squads hook",
    2: "wrong scratch account",
    3: "not exactly one swap",
    4: "not Jupiter",
    5: "unknown swap layout",
    6: "not a token account",
    7: "post hook without pre hook",
    8: "swap accounts changed",
    9: "output did not rise",
    10: "over the per-swap maximum",
    11: "too soon after the last swap",
    12: "bad instruction data",
    13: "stopped (the stop flag is raised)",
  } as Record<number, string>,
} as const;

/**
 * Jupiter's shared_accounts_route_v2: where each account sits (matches ../jupiter.ts ROUTE_ACCOUNTS) and where each
 * number sits in the data (8 discriminator, 1 id, then in_amount u64 at 9, quoted_out u64 at 17, slippage_bps u16 at 25,
 * platform_fee_bps u16 at 27, positive_slippage_bps u16 at 29).
 */
export const SHARED_ROUTE = {
  authority: 1,
  source: 2,
  destination: 5,
  sourceMint: 6,
  destinationMint: 7,
  sourceTokenProgram: 8,
  destinationTokenProgram: 9,
  dataOffset: { inAmount: 9, quotedOut: 17, slippageBps: 25, platformFeeBps: 27, positiveSlippageBps: 29 },
} as const;

/** The offset of the owner field in an SPL token account (mint 0..32, owner 32..64, amount 64..72). */
export const TOKEN_ACCOUNT_OWNER_OFFSET = 32;
export const TOKEN_ACCOUNT_MINT_OFFSET = 0;

/** The largest version 0 transaction Solana accepts. */
export const TX_LIMIT_V0 = 1232;
