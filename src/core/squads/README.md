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

## Setup: four transactions the owner signs

1. Create the smart account (owner the only signer, threshold 1, no settings authority, no time lock), create its USDC
   account, deposit the owner's USDC, create the guard's scratch account, create the stop flag (a 0-decimal mint at an
   address derived from the owner's wallet, the owner its only authority, and the owner's token account for it). All in
   one transaction: the account's address is taken from Squads' counter when it is built, and if another account takes
   that index first, the whole transaction fails, the deposit included. Then setup is simply built again.
2. The buy permission (Squads numbers it 1).
3. The sell permission (numbered 2).
4. The account's lookup table (`FollowAccount.lookupTable`): the owner creates it (payer and only authority) and fills
   it with the account's fixed addresses: the vault, its USDC account, both permissions, the guard's scratch account,
   Squads' hook authority, the stop flag, the guard, USDC, the token and system programs. Every swap and the sell probe
   take those addresses from it (1 byte each instead of 32). Its address comes from a recent slot, so it must land
   within a few minutes of being built. The Chief key can never change or close it.

`policySwap` and `policyProbe` use the table only when it is exactly as created and usable (they wait briefly for the
slot after its last extension); otherwise they build without it, which is safe but may not fit. `read()` reports a
missing, changed, closing or re-authorised table as a problem.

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

## Measured on the mainnet copy (`npm run test:chain`, Dec 4, two full runs)

| Transaction | Bytes (limit 1,232) |
|---|---|
| setup 1 (account, deposit, scratch, stop flag) | 945 |
| setup 2 (buy permission; its creation data is 591 bytes) | 985 |
| setup 3 (sell permission; 626 bytes) | 1,020 |
| setup 4 (the account's lookup table) | 676 |
| buy through the permission (`policySwap`, 14 accounts, the account's table) | 800 to 850 |
| sell through the permission (`policySwap`, 14 accounts, the account's table) | 790 to 804 |
| the sell probe (`policyProbe`, one hop each way, the account's table) | 1,129 |
| owner withdraw | 531 |
| owner revoke | 438 |

Without the account's table (Dec 3, 20 to 24 accounts) a buy measured up to 1,226 bytes and the probe up to 1,692. A buy
used about 98,000 to 148,000 compute units and a sale about 114,000 to 130,000 (route dependent); the probe about
262,000. A swap through a permission carries a 256 KiB heap request; the memo goes in exactly once, as given.

## The sell probe (`policyProbe`)

One transaction, for simulation only: the buy through the buy permission, then the sale of (at most) what the buy
quotes through the sell permission, each inside the guard, paid by the Chief key with no priority fee. It refuses to
build a probe whose sale sells another token or more than the buy quotes (not the swap's own minimum: Jupiter's
`otherAmountThreshold`, which the desk sells, is rounded up and can be one unit over it), and throws "too large" over
1,232 bytes.

Measured on the copy (JUP, real routes): one hop each way came to 1,006 to 1,137 bytes with the account's lookup table
(1,278 to 1,382 without it); two hops each way came to 1,319 to 1,447 even with it. So `JUPITER_BUILD_HINTS` asks
Jupiter for at most 14 accounts, at which it gave one-hop routes, and `JUPITER_RETRY_MAX_ACCOUNTS` (10) is what to ask
for after "too large". A probe whose two routes still do not fit cannot be built, and the desk then refuses the buy.

## Plans ("Set your plan", `feature: "plan"`)

A plan account is built the same way, with three differences, and Breakout accounts are unchanged byte for byte
(`test/squads.breakout-golden.test.ts` compares a Breakout setup and both permissions with the bytes the Breakout
setup built before plans were added):

- **The buy permission** is the Breakout one plus one rule: the route's destination mint (account 7) must be one of the
  plan's `buyMints` (1 to 7 distinct tokens, never USDC; `PLAN_MAX_BUY_MINTS`). The sell permission is the same as Breakout's.
- **The trading key** the permissions name is the plan's own key; setup step 1 also sends it `gasLamports` (at least
  0.001 SOL) from the owner, in the same transaction as the account, so "step 1 on chain" means the gas landed.
- **Owner actions** `gas` (SOL to the trading key) and `tokens` (a new token list). A new buy permission gets the next
  policy number, so a new address: `tokens` returns the account as it is once it lands. The old permission's removal
  and the new one go as two settings changes in one transaction when they fit (Squads refuses both in one change: "sum
  of account balances before and after instruction do not match"); otherwise the removal first (`more: true`, no buy
  permission meanwhile, the safe side) and the new one on the next call. The lookup table keeps the first buy
  permission's address; a later one is written out in full (about 31 bytes more per buy).

Sizes measured on the copy: setup steps 994 (with gas), 1,024 (buy permission, 1 token), 1,020, 676; a plan buy 763 to
835 bytes and a sale 689 to 792; a token change to 1 token 1,112 (one transaction), to 7 tokens 372 + 1,216 (two);
gas 269. The buy permission's step grows 32 bytes a token: 7 tokens fit (1,216), **8 do not (1,248)**, so setup refuses
8 before step 1 (computed with the stand-in chain in `test/squads.plan.test.ts`). By the same arithmetic a token change
fits one transaction up to 4 tokens (computed, not measured).

## Additions of Dec 5: the stop flag in the owner's wallet, and addresses others can fund

- **Closed flag.** The flag is an empty token account in the owner's own wallet, so a "close empty accounts" tool can
  close it. Then every trade, sells included, fails (the guard's error 6), `read()` says so in plain words
  (`FLAG_MISSING`), stop and resume refuse, and the owner action `flag` puts it back at the same address, empty.
- **Burned flag.** A "burn" tool can burn a raised flag: on chain that is the same as a resume (`read()` shows not
  stopped, no problem). Only the desk, which knows the owner pressed stop, can tell.
- **Funded stop-flag mint address.** Anyone may send SOL to it first; setup then makes the mint with AllocateWithSeed,
  which only the owner can sign, so this never blocks a setup.
- **Funded guard scratch address.** Anyone may send SOL to it first; the guard's init (CreateAccount) then always fails
  there and the guard is immutable. The address depends only on Squads' next account index, so this blocks every Chief
  setup at that index until anyone else makes a Squads account; step 1 refuses with `SCRATCH_BLOCKED` instead of a
  failing transaction.
- **Compute for steps 2 and 3** is 120,000 units (`GRANT_UNITS`): measured 44,799 to 59,799 against the old 60,000.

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
