// The Worker's bindings plus its secrets. Secrets are set with `wrangler secret put` (or .dev.vars locally) and
// never reach the browser.
export interface AppEnv extends Env {
  COINGECKO_API_KEY: string;
  HELIUS_API_KEY: string;
  ANTHROPIC_API_KEY: string;
  JUPITER_API_KEY?: string;
  SESSION_SECRET: string;
}

export function heliusRpcUrl(env: AppEnv): string {
  // Local development before the Helius key is in: Solana's public endpoint (rate-limited, no priority fee estimate).
  if (!env.HELIUS_API_KEY) return "https://api.mainnet-beta.solana.com";
  return `https://mainnet.helius-rpc.com/?api-key=${env.HELIUS_API_KEY}`;
}
