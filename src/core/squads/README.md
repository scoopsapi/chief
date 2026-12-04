# The Danger Zone on chain

`SquadsFollowChain` (`chain.ts`) implements `FollowChain` from `../follow/contract.ts`: a
[Squads smart account](https://github.com/Squads-Protocol/smart-account-program) owned by the owner's wallet alone,
two narrow permissions for one Chief key, the swap guard (`programs/swap-guard`) before and after every swap, and a
stop flag. Every transaction comes back unsigned (version 0): the owner signs setup and owner actions in their own
wallet, the Chief key signs swaps. It runs in Cloudflare Workers (fetch RPC, Web Crypto, no Node APIs) and never
signs or sends.

The Squads encoders are written from Squads' public source (`programs/squads_smart_account_program`, commit `c1e23c5`,
Nov 13 2026) and adapted from the author's follow build, which tested the same shapes on a copy of mainnet. No Squads
package is used.

## Setup: three transactions the owner signs

1. Create the smart account (owner the only signer, threshold 1, no settings authority, no time lock), create its USDC
   account, deposit the owner's USDC, create the guard's scratch account, create the stop flag (a 0-decimal mint at an
   address derived from the owner's wallet, the owner its only authority, and the owner's token account for it). All in
   one transaction: the account's address is taken from Squads' counter when it is built, and if another account takes
   that index first, the whole transaction fails, the deposit included. Then setup is simply built again.
2. The buy permission (Squads numbers it 1).
3. The sell permission (numbered 2).

The owner pays every rent, including both permissions'. Squads returns a removed permission's rent to whoever paid it
and requires that payer to be the one removing it, and only the smart account's own signer (the owner) can change its
settings at all.

## The rules, as created

Both permissions: Squads program-interaction policies, the Chief key alone (1 of 1, all permissions), no time lock, no
expiry, one instruction constraint, the guard as pre-hook and post-hook with inner instructions passed, the stop flag
pinned as the hooks' third account.

**Buy** (Jupiter `shared_accounts_route_v2`, account positions as in `../jupiter.ts`):

| Where | Rule |
|---|---|
| program | Jupiter (`JUP6Lkb…`) only |
| account 1 (authority) | the vault |
| account 2 (source) | the vault's USDC account |
| account 6 (source mint) | USDC |
| account 5 (destination) | its data at offset 32 (an SPL token account's owner field) equals the vault |
| account 9 (destination token program) | the token program or Token-2022 |
| data 0..8 | the `shared_accounts_route_v2` discriminator (`d19853937cfed8e9`) |
| data 27 (platform fee bps) | 0 |
| data 29 (positive slippage fee bps) | 0 |
| data 25 (slippage bps) | at most 1000 |
| spending limit | USDC, daily, the owner's daily cap (Squads also refuses any decrease of the vault's SOL or other tokens) |
| guard | per-swap maximum = the owner's per-swap maximum in USDC; no minimum gap |

**Sell**:

| Where | Rule |
|---|---|
| program | Jupiter only |
| account 1 (authority) | the vault |
| account 2 (source) | data at offset 32 equals the vault, and data at offset 0 (the mint) is not USDC |
| account 5 (destination) | the vault's USDC account |
| account 7 (destination mint) | USDC |
| account 8 (source token program) | the token program or Token-2022 |
| account 9 (destination token program) | the token program |
| data | the same four checks as the buy |
| spending limit | none (a sell is never capped; Squads checks balances only when a policy has one) |
| guard | no per-swap maximum; no minimum gap |

A swap through a permission also carries a 256 KiB heap request: without it Squads ran out of heap on heavier routes
(`Access violation … in heap region`, seen on the mainnet copy).

## Owner actions

`withdraw` (a transfer from the vault through the smart account's own signer, the owner), `revoke` (removes both
permissions; their rent comes back to the owner), `stop` (mint 1 to the stop flag), `resume` (burn it). Each is one
transaction signed by the owner alone.

## Measured on the mainnet copy (`npm run test:chain`, Dec 3)

| Transaction | Bytes (limit 1,232) |
|---|---|
| setup 1 (account, deposit, scratch, stop flag) | 945 |
| setup 2 (buy permission; its creation data is 591 bytes) | 985 |
| setup 3 (sell permission; 626 bytes) | 1,020 |
| buy through the permission (`policySwap`, 1 to 3.5 USDC into JUP), 4 runs at 24 accounts | 1,026 to 1,226 |
| sell through the permission (`policySwap`, JUP into USDC), 4 runs at 24 accounts | 871 to 1,106 |
| buy through the permission at 20 accounts, with a 33-byte memo (final runs) | 983 to 1,058 |
| sell through the permission at 20 accounts, with a 33-byte memo (final runs) | 973 to 1,176 |
| owner withdraw | 531 |
| owner revoke | 438 |

A buy used about 105,000 to 233,000 compute units, a sell about 37,000 (refused early) to 208,000 (route dependent).
With Jupiter asked for at most 24 accounts a buy measured 1,226 of 1,232 bytes, so `JUPITER_BUILD_HINTS` asks for at
most 20 and the memo is capped at 40 bytes. To save more, `policySwap` creates the output token account only when it
does not exist yet, and leaves the memo out (returning `memoIncluded: false`) when the memo alone is what does not fit.
It throws rather than return a transaction over 1,232 bytes: then ask Jupiter again with at most
`JUPITER_RETRY_MAX_ACCOUNTS` (14).

## The sell probe (`policyProbe`)

One transaction, for simulation only: the buy through the buy permission, then the sale of the buy's guaranteed
minimum through the sell permission, each inside the guard, paid by the Chief key with no priority fee. It refuses to
build a probe whose sale sells another token or more than the buy is sure to get, and throws "too large" when the two
calls do not fit in 1,232 bytes.

**They mostly do not fit as the contract stands.** Measured on the copy (JUP, real routes): one hop each way came to
1,302 bytes; with a two-hop sale, 1,564. With a lookup table of the account's own fixed addresses (vault, its USDC
account, both permissions, the scratch account, the hook authority, the stop flag, the guard, USDC, the token and system
programs; `accountTableAddresses`) the same probes came to 1,102 (fits; simulated, the guard ran four times) and 1,319
(too large; with Jupiter asked for 14 accounts, it fits). The table also takes a single buy from 1,027 to 813 bytes.

PROPOSED (needs a contract change, the lead's call): `FollowAccount.lookupTable`, made by a fourth setup transaction
signed by the owner (create and extend; the owner is its authority, so the Chief key cannot change or close it), and
passed by policySwap and policyProbe. Until then `policySwap` and `policyProbe` take it as an optional
`accountTables` argument. Alternatives considered: a version 1 transaction (4,096 bytes) for the probe alone, which
would only work where the RPC simulates version 1 transactions (not checked for mainnet); simulating the sale alone with
the vault's balance replaced, which standard Solana RPCs do not offer (Surfpool can, mainnet RPCs cannot).

## Known limits

- **Manifest**: the follow build found Manifest routes refused through a permission ("unauthorized signer or writable
  account", Nov 24). On Dec 3 a Manifest-only wSOL sale passed through the sell permission in simulation on the copy.
  Not understood yet, so `JUPITER_BUILD_HINTS` still leaves Manifest out.
- **Only one swap per call**: the guard requires exactly one inner instruction, so the output account is created first,
  in the same transaction, by the Chief key.
- **Price is not checked on chain.** Jupiter's minimum output is set by whoever builds the swap; on chain only
  "something arrived" is known. The per-swap maximum and the daily cap bound a bad buy; a sell has no bound beyond the
  guard's "the account's USDC rose".
- **Setup can lose a race** for the next Squads account index; it then fails as a whole and is built again.
- **Anyone may create a vault's (empty) guard scratch account**, and the next vault's address is known in advance; setup
  reuses one that exists instead of creating it.
- **The guard is not audited.**
