// Addresses the landing page offers: the demo wallet (its agent checks it every 4 hours while people visit) and three
// samples. Chosen on Dec 12 2026 from the findings evaluation (chief-eval/findings.md, "Recommended examples"): public,
// ordinary-sized wallets found from public trades, each showing a different kind of finding; shown read-only, by
// address only. Titles and blurbs name the kind of finding, never a figure that goes stale.
//
// The previous examples (FHpc…7wCT, 7ANW…HRmb, BNVi…fgTR, DGox…nTRw) are no longer listed. Their agents stay as they
// are: no longer public (only that wallet's own signed-in owner could open one), never started again by a visit, and
// asleep after a week without visits like any agent.
//
// Dec 13 2026: a new default. The active trader (2yhk…wN15, the default since Dec 12) sold nearly everything, so the
// default example opened on a $26 wallet. The default is now 48FZ…2E6Q, from the same Dec 12 evaluation set: about
// $27,000 across some 25 priced tokens, none more than a quarter of it, with a real trading history, so its first screen
// stays steady and its headline (what it paid against what that is worth now) agrees with its total. The active trader
// stays as a sample, so every listed agent keeps its history and keeps checking.
export const DEMO_WALLET = "48FZjmBsM1xpbwf2A36DWVLVJ6SkmAgmQca9y2NY2E6Q"; // a spread of well-known tokens, read-only
/** What the demo shows, in the page's label for it ("Example: a mixed portfolio"): plain words. */
export const DEMO_TITLE = "A mixed portfolio";
/** Under ?mock=1 the demo's made-up data is an active trader's, so it keeps that name there. */
export const MOCK_DEMO_TITLE = "An active trader";

// The scenario keys name the mock data used under ?mock=1; a sample with none is not offered there.
export const SAMPLE_WALLETS: { address: string; title: string; blurb: string; scenario?: "dusty" | "approval" | "decaying" }[] = [
  { address: "845fgxjLvGpdW3Wj8A6t94NCgvSPhBqpmhujkS62igpv", title: "A tokenized stock", blurb: "A company's shares, held as a token: what it paid against what it's worth now", scenario: "decaying" },
  { address: "9K2hYKANAxrFUWcGvqjd1vwdreVAJC7rCB2whzBsmKoX", title: "One big bet", blurb: "Most of the wallet in one token, and what that cost", scenario: "approval" },
  { address: "2yhkZpKMvDtv2HBu8cc8qnhHuxeUtANXFKFtefChwN15", title: "An active trader", blurb: "Trading habits, in dollars" },
  { address: "D7MimX4E2NxPftz53TqjFfQ5c751FZQ3wEGszkRsYNH6", title: "Dusty and thin", blurb: "SOL stuck in empty accounts, and a token that's hard to sell", scenario: "dusty" },
];

/**
 * Under ?mock=1 the page shows made-up holdings and cards, so its examples carry made-up addresses (valid in form,
 * plainly fake), never a real wallet's.
 */
export const MOCK_DEMO_WALLET = "MockDemoWa11et11111111111111111111111111111";
export const MOCK_SAMPLE_ADDRESS: Record<NonNullable<(typeof SAMPLE_WALLETS)[number]["scenario"]>, string> = {
  dusty: "MockSamp1eStocks111111111111111111111111111",
  approval: "MockSamp1eMemes1111111111111111111111111111",
  decaying: "MockSamp1eBigBet111111111111111111111111111",
};
const pageMock = () => typeof location !== "undefined" && new URLSearchParams(location.search).get("mock") === "1";
/** The examples the page offers: the real demo and samples, or under ?mock=1 the made-up ones. */
export function exampleWallets(mock = pageMock()): { demo: string; samples: typeof SAMPLE_WALLETS } {
  return mock ? { demo: MOCK_DEMO_WALLET, samples: SAMPLE_WALLETS.flatMap((s) => (s.scenario ? [{ ...s, address: MOCK_SAMPLE_ADDRESS[s.scenario] }] : [])) } : { demo: DEMO_WALLET, samples: SAMPLE_WALLETS };
}
/** The demo's title: its own, or under ?mock=1 the made-up demo's. */
export const demoTitle = (mock = pageMock()) => (mock ? MOCK_DEMO_TITLE : DEMO_TITLE);
/** Is this the demo (the made-up one only under ?mock=1)? */
export const isDemoWallet = (address: string | null | undefined, mock = pageMock()) => address === DEMO_WALLET || (mock && address === MOCK_DEMO_WALLET);
/** The sample with this address (made-up ones only under ?mock=1). */
export const sampleFor = (address: string | null | undefined, mock = pageMock()) =>
  SAMPLE_WALLETS.find((s) => s.address === address || (mock && !!s.scenario && MOCK_SAMPLE_ADDRESS[s.scenario] === address));

export const COINGECKO_API_URL = "https://www.coingecko.com/en/api";
/** Phantom's and Solflare's official marks (Phantom's dapp icon from its "Logos and assets" page; Solflare's own site
 * icon), shown only to say "works with". A wallet found in the browser shows the icon it hands over itself. */
export const WALLET_LOGO: Record<"phantom" | "solflare", string> = { phantom: "/wallets/phantom.svg", solflare: "/wallets/solflare.svg" };
/** The logo for a wallet found in the browser: its own icon, or ours by name when it gives none. */
export const walletLogo = (w: { name: string; icon?: string }): string | null =>
  w.icon || (/phantom/i.test(w.name) ? WALLET_LOGO.phantom : /solflare/i.test(w.name) ? WALLET_LOGO.solflare : null);
export const solscanTx = (sig: string) => `https://solscan.io/tx/${sig}`;
export const solscanAccount = (a: string) => `https://solscan.io/account/${a}`;
export const solscanToken = (mint: string) => `https://solscan.io/token/${mint}`;

/** An example wallet (the demo or a sample): free to open, never counted against anyone's looks (the Worker's exampleLook). */
export const isExampleWallet = (address: string | null | undefined) => !!address && (isDemoWallet(address) || !!sampleFor(address));
