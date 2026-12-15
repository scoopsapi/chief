# Real trades on chain

Every Danger Zone trade is a public Solana transaction. The ones below are the builder's own Follow Breakout account,
the account the signed-out [Danger Zone page](https://chief.bumpwise.trade/danger/breakout) shows ("The builder's own
account follows Breakout live, with real money"): a Squads smart account whose money sits at
[`EHKd…TsPB`](https://solscan.io/account/EHKdBj5vVsuMtMZrETTYqJQR2HdrFQxVAaV3s3LETsPB). $10 went in on Dec 4 at
19:19 UTC, and $40 more on Dec 6 at 07:12 UTC, after the first copy below had bought and sold.

Each trade below was read from mainnet on Dec 15, 2026, finalized and without error. In each one:

- the only signer is the account's trading key, not the owner's wallet: Chief made the trade on its own;
- Squads runs the swap through the account's permission, the [swap guard](../programs/swap-guard/README.md) checks it
  before and after, and Jupiter makes the swap (all three programs show in the transaction's log);
- the memo reads `chief-follow:v1 trade=<id> t=<ticket>`, where `<id>` is Breakout's own trade number in Bumpwise
  Traders' public file (`bumpwise.dev/data/site.json`) and `<ticket>` is a short id of Chief's own.

Amounts are the USDC that left or came back to the account, before Solana's network fees (paid in SOL). Breakout's
result is its own published one, on paper and before fees.

| Token | Bought (UTC) | Paid | Sold (UTC) | Back | Copy's result | Breakout's exit and result |
|---|---|---|---|---|---|---|
| ORE | [Dec 6, 03:05](https://solscan.io/tx/5bw63M4KsrgZEdK7hoM6ACqeoi2diQwUxQEAzWgvYqkyh5eNR5NHgZ3MiE29cLaUd9mZsMRTisu7kKkxLTnzgaWJ) | $5.00 | [Dec 6, 07:01](https://solscan.io/tx/2YkxrjfWizJqX2PmybmQGofRE1Y1Hoz78gbNqkRZp99GrND4aq7XGdFNtA5GqC8z1Y9Qd4KFJHyvBL1Ho9Tndvq2) | $5.36 | +7.2% | Hit its target, +7.2% |
| ORE | [Dec 6, 11:06](https://solscan.io/tx/2LTSPd7C9U2L9ZqGkc3NhZUqHV7iprUi8bpoEZiGSuwcyUxWn5Rr1RnSQnx6ReteQ48K1b3wphWdeq8iCT1iKUkP) | $5.00 | [Dec 6, 18:05](https://solscan.io/tx/3USdaHWL98rh6W2TfYx3DPegtcQmK37ZezhX4Bh4GZpPbJ5hjpqddFbUggsbHCBrtQYdP2ZgAZAYJyiVHW4h1itG) | $4.79 | −4.3% | Trailing stop, −4.0% |
| NOS | [Dec 7, 10:06](https://solscan.io/tx/e8LpF7GhnCuw3iegToiqQMfguZRQCe1zPU4fUjb6ELYDZTKsqXZqrZKHMRhdme4xVNw3JeWuVeWbFj8f7CcNecA) | $10.00 | [Dec 7, 22:07](https://solscan.io/tx/Y3wGamQj4xiBbTFBGsEzzKQeSo9uxe9cgKkQtG9qQaiBQrLeSnj1oQ3okTd3pa9psv57UJxz9w5JjdF7UrX1fnw) | $9.51 | −4.9% | Time limit, −4.9% |
| STONK | [Dec 8, 10:06](https://solscan.io/tx/4nphL3GnHtZrFEgMxPS17TqmvcZGyrzQc5kedahCHkr1LumHprvVMcJ9spBPioq4T6o4cREzJYKBuMH6REGKFMnJ) | $10.00 | [Dec 8, 22:06](https://solscan.io/tx/eacmWERbLLtWPZqqnF91UfyfXadEWJtZ8XqUomZBcEGewv5fRLJYq6zAZoPp2i98GSDNcKuHhmXAPCmwv29qRkE) | $10.12 | +1.2% | Time limit, +0.7% |
| STONK | [Dec 10, 00:05](https://solscan.io/tx/3KfJP95pxzqYC9F9FXcpQaCHy5m7ipULMkMkonSwErfR3cikSvapNntCr9wYkr8RVPvsicf96NLWw6dfhuuTeG5Z) | $10.00 | [Dec 10, 00:56](https://solscan.io/tx/4r43daz15PaDY8nL3EtrsbNd88BJxGVwgakxLbDSc7vo4Qege4FJwob46kpBE869VCjR6X2XF9Mt3poUaJTX6No1) | $9.33 | −6.7% | Hit its stop, −7.3% |
| ZEC | [Dec 12, 07:06](https://solscan.io/tx/2c31msnwhBALZ7m6q5VzLd6ucFpF6C5qDcjNTbKYgmoUZPqKkFYairPb2r5dgvUiPRbBMVo5Hnr4tZYpMwAP4j61) | $10.00 | [Dec 12, 18:21](https://solscan.io/tx/46RsGv8FSTtAWLnMifLqtqtg9Gip6gePvwacXpWkQCc3CQDCodPKMtAKEAbmBpcsi1wvBgHjEYrJzu5KfZhLfMAD) | $9.70 | −3.0% | Hit its stop, −3.3% |
| STONK | [Dec 12, 16:06](https://solscan.io/tx/qVGLWAfjwE5SYztjBSRMKKtGciGaqTzrAKBvb4qPqrLn9pxBDK84gACXGggKH4CZRtrnRmZoDTmhH9tMkzESGXC) | $10.00 | [Dec 13, 05:31](https://solscan.io/tx/5rWisMgE2aLepp6rJTYgCh7E2UBmCuaJtTUDca9eNv6D2hs4TzgwCi6rK59DicQdvGFXyoyh3oPcqmPjf5dQB462) | $10.89 | +8.9% | Hit its target, +9.1% |
| JUP | [Dec 12, 19:05](https://solscan.io/tx/P4PhF1YncT7K8SJGodxar6yATmSNHCQdDXhhmBhaygqVtutJRD2tsRxvGkydAKRDW5MSt4vuonQU14pdGQq8MmF) | $10.00 | [Dec 13, 07:06](https://solscan.io/tx/3KPzBCDPjv4yUkixYM5NmqwXst4TqHZBkzM9z6WJ3DiaMH1meYE73akhMLKwAJSN1fHmfgQyYnVSj48yQCu2Uzv2) | $10.42 | +4.2% | Time limit, +4.0% |
| HYPE | [Dec 13, 06:06](https://solscan.io/tx/4U6dpndqu9hDJzdfGK9zHXg8ARjjaYejUDRMtHo3ECRVbHxLyJZifsvBG3xB4dnwdZUHkp5DNtN2sxvBDrqFsfWn) | $10.00 | [Dec 13, 18:06](https://solscan.io/tx/aGFjnDC1yXRKRupSXvP8VqxeSvU2XX27HAWfuco3oKq76vcFaNC7paHDzLKKtLr5RABYMzhhrRhPz168t6h72K1) | $9.94 | −0.6% | Time limit, −0.7% |

In all: $80 of buys and $80.05 back, which is the "Put in $50.00 · now worth $50.05" the Danger Zone page shows.
Each copy bought 1.6 to 2.2 minutes after Breakout's own entry and sold 1.2 to 4.6 minutes after Breakout closed.
Breakout opened 16 trades from Dec 6 to Dec 13 (UTC), the days these copies span; these are the 9 the account copied.

No plan account's trades are listed: plans belong to the people who set them up, and Chief does not publish them.
