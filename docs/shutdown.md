# If Chief shuts down

Moved here in full from the README, which keeps a short version and links here.

The money stays in your account. Each Danger Zone account is your own Squads smart account, your wallet is its only
signer, and the trading key can only swap through Jupiter back into the account. Squads, the swap guard (which can no
longer change) and Jupiter all run without Chief.

What stops is trading, sales included. The trading keys exist only inside Chief's Worker (Chief's key as a Worker
secret, each plan's key encrypted in that plan's own storage), so with Chief's servers off an open holding has no
stop-loss and no exit. Withdrawing and removing the key are transactions Chief's server builds and your wallet signs:
with Chief gone you keep the right to both, but there is no button for them. There is no way yet to withdraw with
Chief completely gone; no page or script for it is built. Whether Squads' own app shows these accounts hasn't been
checked. A plan's trading key also holds a little fee SOL (0.02 SOL at setup, plus any top-ups) that only Chief can
send back to your wallet.

So a shutdown would go in this order:
1. Close new follows and new plans, and stop new buys: an empty `FOLLOW_WALLETS` stops new Breakout copies, an unset
   `PLAN_OPEN` closes new plans, and `PLAN_BUYS_STOPPED=1` stops every plan's buys. Sales and withdrawals go on.
2. Keep the site up for a stated period so owners can take their money out, and tell them.
3. Owners withdraw what their accounts hold (USDC or tokens) and remove the key; each plan sends its fee SOL back.
4. Only then turn off the servers and destroy the keys.
