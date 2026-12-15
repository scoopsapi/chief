# Run it yourself

You need Node 22.12 or later (`engines` in `package.json`; developed and tested on Node 24). No keys and no Cloudflare
account are needed to try it: `npm run dev` runs the Worker and its Durable Objects locally. Times measured on a
laptop on Dec 12:

```bash
npm install                 # about 10 s
npm test                    # about 14 s: 1,204 unit tests, no network
cp .env.example .dev.vars   # leave it empty to try it; add keys for real data
npm run dev                 # http://localhost:5173
```

Then open http://localhost:5173/?mock=1 and tap **See an example wallet**: a sample wallet with made-up holdings, its
headline findings, a "Chief caught this" strip, its cards and the why, every signature simulated and nothing sent.
http://localhost:5173/danger?mock=1 shows the Danger Zone with a switch for each of its states.

Without `?mock=1` and without keys, no real wallet can be read, and the page says so in one line at the top ("No
CoinGecko or Helius key is set here, so Chief can't read real wallets"), with a link to the sample data.

For real data, each feature needs its key in `.dev.vars` ([.env.example](../.env.example) lists them, with no values):
- `COINGECKO_API_KEY` (a paid plan with the onchain wallet, holders, trades and tokenized-stock endpoints): every look
  at a wallet, the why, prices and the watcher.
- `HELIUS_API_KEY`: reading wallets and sending transactions (without it, reading a wallet fails; building and
  sending transactions and the Danger Zone's reads fall back to Solana's public RPC, which is rate-limited).
- `ANTHROPIC_API_KEY`: Claude's wording, card choices and reading plain-word orders and rules (without it, the
  cards and the brief fall back to plain template wording; the headline findings never use Claude).
- `SESSION_SECRET`: signing in.
- The Danger Zone's optional variables (listed in `.env.example`, explained in `src/worker/env.ts`): the deployed swap
  guard's address, the allowlist and trading key for Follow Breakout, Bumpwise's push key, and the plans' settings.

Tests:

```bash
npm test             # 1,204 unit tests, no network (9 more need live keys and are skipped)
npm run test:e2e     # 388 end-to-end tests: the real Worker and agents in workerd, a fake outside world, and Chrome if installed
npx tsc --noEmit     # type check
npm run test:chain   # the Danger Zone on a local copy of mainnet (needs Docker: starts Surfpool, builds the guard)
```

The browser tests use the Chrome installed on the machine, and are skipped when there is none. To use Playwright's own
Chromium instead (`--maxWorkers=2` runs fewer test files at once, for a smaller machine; `E2E_HEADED=1` shows the
browser):

```bash
npx playwright-core install chromium
E2E_BROWSER=chromium npm run test:e2e -- --maxWorkers=2
```

`npm run test:e2e` takes about 11 minutes and can stay silent until the end. Deploying your own copy, and the link
preview card: [docs/deploy.md](deploy.md).
