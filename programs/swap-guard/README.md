# Swap guard

A small Solana program that checks a Jupiter swap made through a Squads smart-account permission, before and after the
swap runs. Chief's Danger Zone uses it so that the one key allowed to trade an account can only make swaps that pay
the account itself, no bigger than the owner allowed, and never while the owner has pressed stop.

> **Not audited.** Nobody outside the author has reviewed this program. It is shared so others can read it, build it,
> and check that the deployed program is this code. Use it with money you can afford to lose.

Adapted from the author's follow build (a private no-money test of following a trader from a Squads account, Nov 2026).
The code is that build's guard unchanged except the first comment line; the build below reproduces that build's
program byte for byte.

## What it checks

Squads calls it twice per swap, as the permission's **pre-hook** and **post-hook**, with "pass inner instructions" on,
so the guard receives the swap instruction and every account it uses.

Before the swap (pre-hook):

1. It was called by a Squads hook: its second account is Squads' hook authority
   (`2MTRji19YQupkpha1Rki8xvoMtEQUfMn9FB1m93DaHj8`) and is a signer, which only Squads can make it.
2. Exactly one inner instruction, and it is Jupiter (`JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4`) in a known layout:
   `shared_accounts_route_v2` or `route_v2` (the Danger Zone's permissions only ever pass the shared one).
3. The scratch account is this program's account for the swap's taker (the vault): the PDA `["guard", vault]`, owned by
   the guard, writable, at least 96 bytes.
4. The swap's source and destination are token accounts (owned by the token program or Token-2022).
5. **The stop flag** holds 0. The stop flag is a token account the permission pins by address; holding anything stops
   every swap through every permission that names it.
6. **The minimum gap**: if set, enough seconds have passed since the last swap that finished.

It then records the source and destination accounts and their balances, and arms itself.

After the swap (post-hook):

7. It was armed by a pre-hook, and the swap used the same source and destination accounts.
8. **The destination rose.**
9. **The per-swap maximum**: if set, the source fell by no more than that many raw units.

It then disarms and records the time.

What it does **not** check: the price. Jupiter's swap carries its own minimum output, but that minimum is set by
whoever builds the swap, so on chain the guard only knows that something arrived. The per-swap maximum and the
permission's daily cap bound what one bad swap can cost.

## Accounts and data

Hook call (as Squads passes it):

| # | Account | |
|---|---|---|
| 0 | scratch: `PDA("guard", vault)` under this program | writable |
| 1 | Squads' hook authority | signer (Squads signs for it) |
| 2 | the stop flag (a token account that must hold 0) | read |
| 3 | this program | read |
| 4.. | the swap's accounts, in Squads' compiled order | |

Hook data: `[phase u8: 0 pre, 1 post] [bump u8] [max_source_per_swap u64 LE, 0 = none] [min_seconds_between u32 LE, 0 = none]`,
then what Squads appends: `u32 count`, and per instruction `program index u8, account indexes (u32 length + bytes),
data (u32 length + bytes)`.

Init (anyone may call; creates the empty scratch account for a vault, the payer pays its rent): data `[2, bump]`,
accounts `[payer (signer, writable), scratch (writable), vault, system program]`.

Scratch account (96 bytes): `armed u8 | source 32 | destination 32 | source before u64 | destination before u64 |
last swap i64 | spare`.

Errors (custom program error codes):

| Code | Meaning |
|---|---|
| 1 | not called by a Squads hook |
| 2 | wrong scratch account |
| 3 | not exactly one inner instruction |
| 4 | not Jupiter |
| 5 | unknown swap layout |
| 6 | not a token account |
| 7 | post-hook without a pre-hook |
| 8 | the swap's accounts changed between the hooks |
| 9 | the destination did not rise |
| 10 | over the per-swap maximum |
| 11 | too soon after the last swap |
| 12 | bad instruction data |
| 13 | stopped (the stop flag holds something) |

How Chief uses it: the buy permission's hooks carry the per-swap maximum in USDC; the sell permission's carry none (a
sell is never capped); neither sets a minimum gap. The stop flag is the owner's token account for a 0-decimal mint
whose only authority is the owner's wallet: the owner raises it by minting 1 and lowers it by burning it.

## Build it and check it

```bash
scripts/guard-build.sh
```

Builds in Docker with everything pinned: the base image by digest (`node:24.22.2-bookworm-slim`, only its `tar` and
`apt` are used), Anza's platform-tools **v1.57** (linux-aarch64, sha256
`f2f31c9325cb2d00244df23b4a1a0904e51819cec49d39235a3ed3ee2320375d`), and every crate by `Cargo.lock`. The compile runs
with no network. It always builds as linux/arm64 (emulated on an x86 machine) so every machine uses the same compiler.
The crate is built at `/w` with `CARGO_HOME=/w/.cargo-home`, because the compiler writes those paths into the program.

Result, recorded in `swap_guard.so.sha256`:

- `target/deploy/swap_guard.so`: **24,112 bytes, sha256 `bce0b8e95869b6946a6e9e3ea2e7a222950751374cccb7eb30510a78056177e5`**
  (rustc 1.95.0-dev and LLD 22.1.2 from platform-tools v1.57, as the program's own `.comment` section says).

To check a deployed program is this build: `node scripts/guard-deploy.mjs verify --rpc <url> --program <address>`
compares the program's bytes on chain with this build and says whether anyone can still upgrade it. (With the Solana
CLI: `solana program dump <address> out.so`, then the sha256 of its first 24,112 bytes.)

## Deploy

`scripts/guard-deploy.mjs`, one step per command, so nothing happens that was not asked for:

1. `keygen`: a throwaway deployer key in `~/.config/longtail/guard-deployer.json` (mode 600); prints its address only.
2. `status --rpc <url>`: its balance and what the deploy needs, asked of the RPC (0.2479 SOL on the mainnet copy,
   Dec 3: the temporary buffer's rent, which comes back, plus the program's own rent, which stays with the program).
3. `deploy --rpc <url> --cluster mainnet [--wait]`: checks the build's sha256, waits for funding if asked, writes the
   program to a buffer, deploys it, and verifies the bytes on chain.
4. `finalize --rpc <url> --cluster mainnet`: removes the upgrade authority. The program can never change after this.
5. `sweep --rpc <url> --cluster mainnet --to <address>`: sends what is left to the address given.

`--cluster mainnet` only accepts an RPC whose genesis hash is mainnet's; `--cluster local` only one on this machine. The
whole sequence is tested against a local copy of mainnet (`test/chain/deploy.chain.ts`).

It has since been run on mainnet: the guard is deployed at **`35To1ASpyPs2baVuXvjAcrGCXvkjjAqY6fp9KzhKzSXZ`**, and its
upgrade authority has been removed, so the program can no longer change. Read from chain on Dec 6 2026: the program
data account's upgrade authority is none, and the program's first 24,112 bytes have the sha256 above. `verify` (above)
checks both.

## Third-party code

The program depends on [pinocchio](https://github.com/anza-xyz/pinocchio) 0.11.2 and its Solana crates (Apache-2.0),
fetched by Cargo at build time and pinned by `Cargo.lock`; none of their code is copied here.

## Licence

Licensed under the [Apache License, Version 2.0](LICENSE). Copyright 2026 Bumpwise Traders (see [NOTICE](NOTICE)).

It is offered as is, without warranty of any kind, and it is **not audited**. This licence covers this folder only; the
rest of the repository is under the root [LICENSE](../../LICENSE).
