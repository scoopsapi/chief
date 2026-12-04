// Which on-chain part the Worker uses. The real one (SquadsFollowChain, src/core/squads/) needs the deployed swap
// guard's address (the Worker variable FOLLOW_GUARD_PROGRAM); without it there is none, and the desk says plainly that
// the on-chain part isn't configured. The tests' stand-in is used only when the test-only variable FOLLOW_FAKE_CHAIN is
// "1" (never set on Cloudflare). Kept apart from the Durable Object so it runs in Node tests.
import { type Rpc, type SolanaRpcApi } from "@solana/kit";
import { SquadsFollowChain } from "../squads/chain";
import type { FollowChain } from "./contract";
import { FAKE_SQUADS_CONFIG_LABEL, fakeAddress, FakeFollowChain } from "./fakeChain";

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

type Parsed = { parsed?: { info?: { mint?: string; tokenAmount?: { amount?: string } } } };

export function pickFollowChain(vars: { guardProgram?: string; fake?: string }, rpc: Rpc<SolanaRpcApi>): FollowChain | null {
  if (vars.fake === "1") return fakeChainOver(rpc);
  const guard = vars.guardProgram?.trim();
  if (!guard || !ADDRESS.test(guard)) return null;
  return new SquadsFollowChain({ rpc, guardProgram: guard });
}

/** The stand-in, reading the fake world's balances and flags through Solana RPC. */
function fakeChainOver(rpc: Rpc<SolanaRpcApi>): FakeFollowChain {
  const accounts = async (owner: string, programId: string) => (await rpc.getTokenAccountsByOwner(owner as never, { programId: programId as never }, { encoding: "jsonParsed" }).send()).value;
  return new FakeFollowChain({
    async blockhash() {
      const { value } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
      return { blockhash: value.blockhash, lastValidBlockHeight: value.lastValidBlockHeight };
    },
    async balances(owner) {
      const out: Record<string, string> = {};
      for (const programId of [TOKEN, TOKEN_2022]) {
        for (const a of await accounts(owner, programId)) {
          const info = (a.account.data as Parsed).parsed?.info;
          if (info?.mint) out[info.mint] = (BigInt(out[info.mint] ?? "0") + BigInt(info.tokenAmount?.amount ?? "0")).toString();
        }
      }
      return out;
    },
    async flagged(addr) {
      return (await accounts(addr, TOKEN)).some((a) => BigInt((a.account.data as Parsed).parsed?.info?.tokenAmount?.amount ?? "0") > 0n);
    },
    async squadsIndex() {
      // The fake Squads config: 8 bytes, the counter (little-endian), served by the test world.
      const v = (await rpc.getAccountInfo((await fakeAddress(FAKE_SQUADS_CONFIG_LABEL)) as never, { encoding: "base64" }).send()).value;
      if (!v) return 0n;
      const bytes = Uint8Array.from(atob((v.data as unknown as [string, string])[0]), (c) => c.charCodeAt(0));
      return bytes.length >= 8 ? new DataView(bytes.buffer).getBigUint64(0, true) : 0n;
    },
  });
}
