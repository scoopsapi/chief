// Addresses the landing page offers: the demo wallet (its agent checks it every 4 hours while people visit) and three samples.
export const DEMO_WALLET = "FHpcNSe6tb2n15bAdq4BkeYWGyZKFD7yLYrH92ng7wCT"; // an active public trader's wallet, read-only

// Public wallets chosen on Dec 3 2026 because each tells a different story; shown read-only, by address only. The
// scenario keys name the mock data used under ?mock=1.
export const SAMPLE_WALLETS: { address: string; title: string; blurb: string; scenario: "dusty" | "approval" | "decaying" }[] = [
  { address: "7ANWqbfHRqRr4Y7KgZguXJXoPk3HFoWLqq6ET8e9HRmb", title: "Tokenized stocks", blurb: "Stocks, ETFs and gold on Solana, next to a big SOL position", scenario: "dusty" },
  { address: "BNViKxmXDoEs4heJB2S9fC6fRaQ4dbd3fe3wtsnhfgTR", title: "A memecoin trader", blurb: "Fast movers and thin pools", scenario: "approval" },
  { address: "DGoxevJPE6tCu9rpYt6PAjQ6ZX4gW5agBbW464oJnTRw", title: "One big bet", blurb: "Most of the wallet in a single token", scenario: "decaying" },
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
  return mock ? { demo: MOCK_DEMO_WALLET, samples: SAMPLE_WALLETS.map((s) => ({ ...s, address: MOCK_SAMPLE_ADDRESS[s.scenario] })) } : { demo: DEMO_WALLET, samples: SAMPLE_WALLETS };
}
/** Is this the demo (the made-up one only under ?mock=1)? */
export const isDemoWallet = (address: string | null | undefined, mock = pageMock()) => address === DEMO_WALLET || (mock && address === MOCK_DEMO_WALLET);
/** The sample with this address (made-up ones only under ?mock=1). */
export const sampleFor = (address: string | null | undefined, mock = pageMock()) =>
  SAMPLE_WALLETS.find((s) => s.address === address || (mock && MOCK_SAMPLE_ADDRESS[s.scenario] === address));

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
