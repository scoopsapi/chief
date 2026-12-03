// Addresses the landing page offers. The lead replaces the placeholders with the real demo and sample wallets; the
// mock data is keyed by these same strings, so mock mode keeps working either way.
export const DEMO_WALLET = "CHiEF4dvq8sWm3J2kZbY7pXr9TnLcQeVuGhA6oN5RsW1"; // TODO(lead): the real demo wallet

export const SAMPLE_WALLETS: { address: string; title: string; blurb: string; scenario: "dusty" | "approval" | "decaying" }[] = [
  { address: "DusTy7kq2WmV9pR3xYbN8cZ4tH6jLfA5sE1uGoQwKe2M", title: "The dusty one", blurb: "31 dead accounts holding rent", scenario: "dusty" }, // TODO(lead)
  { address: "APPRv3nB8mK2cX7wQ9tZ5yH4jR6sL1fD2gVuNeTo9Pa", title: "The forgotten approval", blurb: "A delegate can still move tokens", scenario: "approval" }, // TODO(lead)
  { address: "DeCAy9pT4wR7mQ2xK8vN3bZ6yH5jF1sL4gCuAeWo3Mk", title: "The fading position", blurb: "A pool draining under a holding", scenario: "decaying" }, // TODO(lead)
];

export const COINGECKO_API_URL = "https://www.coingecko.com/en/api";
export const solscanTx = (sig: string) => `https://solscan.io/tx/${sig}`;
export const solscanAccount = (a: string) => `https://solscan.io/account/${a}`;
