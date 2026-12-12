// The Worker's bindings plus its secrets. Secrets are set with `wrangler secret put` (or .dev.vars locally) and
// never reach the browser.
export interface AppEnv extends Env {
  COINGECKO_API_KEY: string;
  HELIUS_API_KEY: string;
  ANTHROPIC_API_KEY: string;
  JUPITER_API_KEY?: string;
  SESSION_SECRET: string;
  // The Danger Zone (src/worker/follow.ts, followDesk.ts). Variables and secrets, none of them in the repository:
  /** Comma-separated wallet addresses allowed into the Danger Zone. Unset: nobody. */
  FOLLOW_WALLETS?: string;
  /** Bumpwise's push key: its id and its Ed25519 public key (base58, 32 bytes). Unset: every push is refused. */
  FOLLOW_PUSH_KEY_ID?: string;
  FOLLOW_PUSH_PUBKEY?: string;
  /** Secret: the Chief key (base58, 64-byte secret key) the follow account's permissions name. */
  FOLLOW_CHIEF_KEY?: string;
  /** The deployed swap guard's program address (base58). Unset: the on-chain part isn't configured and the desk says so. */
  FOLLOW_GUARD_PROGRAM?: string;
  /** Tests only, never set on Cloudflare: "1" plugs in the stand-in for the on-chain part. */
  FOLLOW_FAKE_CHAIN?: string;
  FollowDesk: DurableObjectNamespace<import("./followDesk").FollowDesk>;
  PriceWatch: DurableObjectNamespace<import("./priceWatch").PriceWatch>;
  /** The owner wallet whose Breakout follow account the public Breakout view shows (its public addresses, status and
   * value; contract BreakoutBuilder). Unset: nothing is shown. No deploy needed to change it. */
  BUILDER_FOLLOW_OWNER?: string;
  /** "Set your plan": "1" opens new plan setups (existing plans always keep working). */
  PLAN_OPEN?: string;
  /** "1" stops new buys for every plan (rules that sell, and every money control, go on; Breakout never reads it). Unset
   * or anything else: plans buy as their rules say (planOpen.ts planBuysStopped). Set it as PLAN_OPEN is, with
   * `wrangler secret put PLAN_BUYS_STOPPED` (value 1); remove it with `wrangler secret delete PLAN_BUYS_STOPPED`. A plain
   * dashboard variable would be dropped by the next deploy. No code deploy needed. */
  PLAN_BUYS_STOPPED?: string;
  /** How many plan accounts may exist (a whole number; unset: 25, contract PLAN_ACCOUNT_CAP_DEFAULT). No deploy needed. */
  PLAN_ACCOUNT_CAP?: string;
  /** Secret: base64 of 32 bytes, the AES-GCM key each plan's trading key is stored encrypted under. Unset: no plans. */
  PLAN_KEY_WRAP?: string;
}

export function heliusRpcUrl(env: AppEnv): string {
  // Local development before the Helius key is in: Solana's public endpoint (rate-limited, no priority fee estimate).
  if (!env.HELIUS_API_KEY) return "https://api.mainnet-beta.solana.com";
  return `https://mainnet.helius-rpc.com/?api-key=${env.HELIUS_API_KEY}`;
}

/** Neither a CoinGecko nor a Helius key is set: no real wallet can be read here (a fresh copy with an empty .dev.vars).
 * Whether they are set, and nothing else about them. */
export const noDataKeys = (env: Pick<AppEnv, "COINGECKO_API_KEY" | "HELIUS_API_KEY">): boolean => !env.COINGECKO_API_KEY?.trim() && !env.HELIUS_API_KEY?.trim();
