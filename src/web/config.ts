// Addresses the landing page offers: the demo wallet (its agent checks it every 4 hours while people visit) and three
// samples. Chosen on Dec 12 2026 from the findings evaluation (chief-eval/findings.md, "Recommended examples"): public,
// ordinary-sized wallets found from public trades, each showing a different kind of finding; shown read-only, by
// address only. Titles and blurbs name the kind of finding, never a figure that goes stale.
//
// The previous examples (FHpc…7wCT, 7ANW…HRmb, BNVi…fgTR, DGox…nTRw) are no longer listed. Their agents stay as they
// are: no longer public (only that wallet's own signed-in owner could open one), never started again by a visit, and
// asleep after a week without visits like any agent.
//
// Dec 13 2026: the default and one sample changed places. The active trader (2yhk…wN15) sold nearly everything, so the
// default example opened on a $26 wallet; a wallet that holds its tokens (9K2h…mKoX) makes a steadier first screen.
// Both stay examples, so both agents keep their history and keep checking.
export const DEMO_WALLET = "9K2hYKANAxrFUWcGvqjd1vwdreVAJC7rCB2whzBsmKoX"; // most of it in one token, read-only
/** What the demo shows, in the page's label for it ("Example: one big bet"): plain words. */
export const DEMO_TITLE = "One big bet";
/** Under ?mock=1 the demo's made-up data is an active trader's, so it keeps that name there. */
export const MOCK_DEMO_TITLE = "An active trader";

// The scenario keys name the mock data used under ?mock=1. `mock`: the title and blurb the made-up data of that scenario
// carries under ?mock=1, where it differs from the real wallet's.
export const SAMPLE_WALLETS: { address: string; title: string; blurb: string; scenario: "dusty" | "approval" | "decaying"; mock?: { title: string; blurb: string } }[] = [
  { address: "845fgxjLvGpdW3Wj8A6t94NCgvSPhBqpmhujkS62igpv", title: "A tokenized stock", blurb: "A company's shares, held as a token: what it paid against what it's worth now", scenario: "decaying" },
  {
    address: "2yhkZpKMvDtv2HBu8cc8qnhHuxeUtANXFKFtefChwN15",
    title: "An active trader",
    blurb: "Trading habits, in dollars",
    scenario: "approval",
    mock: { title: "One big bet", blurb: "Most of the wallet in one token, and what that cost" },
  },
  { address: "D7MimX4E2NxPftz53TqjFfQ5c751FZQ3wEGszkRsYNH6", title: "Dusty and thin", blurb: "SOL stuck in empty accounts, and a token that's hard to sell", scenario: "dusty" },
];

/**
 * Under ?mock=1 the page shows made-up holdings and cards, so its examples carry made-up addresses (valid in form,
 * plainly fake), never a real wallet's.
 */
export const MOCK_DEMO_WALLET = "MockDemoWa11et11111111111111111111111111111";
export const MOCK_SAMPLE_ADDRESS: Record<(typeof SAMPLE_WALLETS)[number]["scenario"], string> = {
  dusty: "MockSamp1eStocks111111111111111111111111111",
  approval: "MockSamp1eMemes1111111111111111111111111111",
  decaying: "MockSamp1eBigBet111111111111111111111111111",
};
const pageMock = () => typeof location !== "undefined" && new URLSearchParams(location.search).get("mock") === "1";
/** The examples the page offers: the real demo and samples, or under ?mock=1 the made-up ones. */
export function exampleWallets(mock = pageMock()): { demo: string; samples: typeof SAMPLE_WALLETS } {
  return mock ? { demo: MOCK_DEMO_WALLET, samples: SAMPLE_WALLETS.map((s) => ({ ...s, ...s.mock, address: MOCK_SAMPLE_ADDRESS[s.scenario] })) } : { demo: DEMO_WALLET, samples: SAMPLE_WALLETS };
}
/** The demo's title: its own, or under ?mock=1 the made-up demo's. */
export const demoTitle = (mock = pageMock()) => (mock ? MOCK_DEMO_TITLE : DEMO_TITLE);
/** Is this the demo (the made-up one only under ?mock=1)? */
export const isDemoWallet = (address: string | null | undefined, mock = pageMock()) => address === DEMO_WALLET || (mock && address === MOCK_DEMO_WALLET);
/** The sample with this address (made-up ones only under ?mock=1). */
export const sampleFor = (address: string | null | undefined, mock = pageMock()) => {
  const s = SAMPLE_WALLETS.find((x) => x.address === address || (mock && MOCK_SAMPLE_ADDRESS[x.scenario] === address));
  return s && mock && MOCK_SAMPLE_ADDRESS[s.scenario] === address ? { ...s, ...s.mock } : s;
};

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
