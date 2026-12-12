# Deploying your own copy

Moved here from the README's "Run it yourself" section. To run Chief on your own machine, see
[Run it yourself](../README.md#run-it-yourself) in the README; no Cloudflare account is needed for that.

To deploy your own copy (a Cloudflare account with Workers and Durable Objects):
1. Pick your own Worker name and put it everywhere `chief` names the Worker, or the deploy refuses or still deploys as
   `chief`: `name` in `wrangler.jsonc`; `ALLOWED` and the build path `dist/chief/wrangler.json` in
   `scripts/check-target.mjs` (the deploy guard); and `--name chief` in the `deploy` script in `package.json`.
2. Set each secret with `npx wrangler secret put <NAME>`.
3. Run `npm run deploy`.
4. For the Danger Zone, deploy the swap guard too (`programs/swap-guard/README.md`: `scripts/guard-build.sh`, then
   `scripts/guard-deploy.mjs`), or point `FOLLOW_GUARD_PROGRAM` at the deployed one, and set its variables
   (`src/worker/env.ts`). Without the guard's address the desks say the on-chain part is not configured; without
   `FOLLOW_WALLETS` nobody is allowed into Follow Breakout; without `PLAN_KEY_WRAP` there are no plans. With
   `PLAN_BUYS_STOPPED` set to `1`, no plan buys anything (rules that sell, and every money control, go on): set it with
   `wrangler secret put PLAN_BUYS_STOPPED` (value 1) and remove it with `wrangler secret delete PLAN_BUYS_STOPPED`, as
   a plain dashboard variable would be dropped by the next deploy.

## The link preview card

The link preview card (`public/og.png`, named by the Open Graph and X tags in `index.html`) is made from
`scripts/og-card.html` with the real logo files: after changing its wording or look, run `node scripts/make-og.mjs`.
