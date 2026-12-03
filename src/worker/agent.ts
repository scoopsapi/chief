// One ChiefAgent per wallet, named by the wallet address. Its hourly loop (look, decide, act, remember) is built next;
// for now it holds the live state the page subscribes to.
import { Agent } from "agents";
import { DurableObject } from "cloudflare:workers";
import type { AppEnv } from "./env";

export type ChiefState = {
  status: "idle" | "running";
  lastRunAt: string | null;
  runs: number;
};

export class ChiefAgent extends Agent<AppEnv, ChiefState> {
  initialState: ChiefState = { status: "idle", lastRunAt: null, runs: 0 };
}

/** Global spend ledger (Claude dollars, CoinGecko and Helius credits). Filled in with the loop. */
export class Budget extends DurableObject<AppEnv> {}
