# How Solana is used

Moved here from the README, which keeps a short version.

- **Reading the wallet:** every token account (Token and Token-2022, empty ones included) and the SOL balance, through
  Helius RPC.
- **Sign In With Solana,** with a signed-message fallback for wallets without it. Sessions are signed cookies, and
  your wallet's keys never reach the server.
- **Transactions you sign:** built on the server with `@solana/kit` and simulated first. They can:
  - revoke a token approval;
  - exit a position to USDC through Jupiter's route (with its address lookup tables);
  - trade part of a holding against SOL or USDC from the Trade tab. For SOL, the server wraps and unwraps the SOL with
    its own instructions around Jupiter's swap: one transfer of exactly the amount into your own wrapped-SOL account,
    then closed back to you;
  - close empty accounts, or burn dust worth under $1 and then close.

  Each carries a memo receipt (`chief:v1 run=<id> h=<hash>`) tying it to the run that proposed it.
- **Safety checks:** the transaction is checked when it's built and again when you tap, and the signed bytes are
  compared with what was built before anything is sent. The checks allow:
  - only the expected programs;
  - nothing sent to anyone else, and no fees to us;
  - no burn of anything worth $1 or more, or of anything without a price.

  To build a card's transaction the page sends only the card's id; the Trade tab sends the token, the side and the
  amount. Claude never writes an address or an amount: numbers are placeholders that code fills in. It does see token
  addresses when it reads a standing order or a plan rule, so it can name the token you meant.
- **The Danger Zone on chain** (`src/core/squads/`, `programs/swap-guard`):
  - a [Squads](https://github.com/Squads-Protocol/smart-account-program) smart account whose only signer is your
    wallet (threshold 1, no settings authority, no time lock), holding the USDC you put in;
  - two Squads permissions for the account's one trading key (the Chief key for Follow Breakout, a key of its own for
    each plan): buy (USDC into a token, through Jupiter's `shared_accounts_route_v2` only, into a token account the
    account owns, with a daily USDC spending limit) and sell (a token back into the account's own USDC, never capped);
  - the swap guard, a small Rust program, runs before and after every swap through either permission: the swap must be
    a single known Jupiter swap, what it buys must arrive, a buy may not spend more than the per-swap maximum, and
    nothing passes while the stop flag is raised. It is deployed on mainnet at
    `35To1ASpyPs2baVuXvjAcrGCXvkjjAqY6fp9KzhKzSXZ` with its upgrade authority removed, and `scripts/guard-build.sh`
    rebuilds it byte for byte ([its README](../programs/swap-guard/README.md));
  - the stop flag: a token account only your wallet can fill; while it holds anything, every swap is refused.

  Your wallet signs setup, withdrawals, stop, limit changes and removing the key. The trading key signs swaps through
  the two permissions, and for a plan, the return of its leftover fee SOL to your wallet (only to your wallet). Not
  audited.
