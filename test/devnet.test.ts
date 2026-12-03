// End to end on DEVNET only, with a throwaway keypair made for the run: creates real token accounts (empty, dust,
// Token-2022, wrapped SOL, one with an approval), runs the detectors on what the chain returns, builds the cards'
// transactions with the real builders and `buildForUser`, checks them with the policy, signs, sends and confirms.
// Runs only with DEVNET=1. Uses DEVNET_RPC if set, else Helius devnet with the key from ~/.config/longtail (never
// printed). Never mainnet: the RPC address is checked before anything is sent. Funding: an airdrop to a fresh keypair,
// or, when the faucets refuse (both did on Dec 3), DEVNET_KEYPAIR=<path to a funded throwaway devnet keypair JSON>.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { describe, expect, it } from "vitest";
import {
  AccountRole,
  appendTransactionMessageInstructions,
  compileTransaction,
  createSolanaRpc,
  createTransactionMessage,
  createKeyPairSignerFromBytes,
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getAddressEncoder,
  getTransactionDecoder,
  lamports,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransaction,
  type Address,
  type Base64EncodedWireTransaction,
  type Instruction,
  type KeyPairSigner,
  type Signature,
} from "@solana/kit";
import { getSetComputeUnitLimitInstruction } from "@solana-program/compute-budget";
import * as token from "@solana-program/token";
import * as token2022 from "@solana-program/token-2022";
import { parseTokenAccounts } from "../src/core/helius";
import { reclaim, revoke } from "../src/core/detectors";
import { checkProposal, checkTransaction } from "../src/core/policy";
import { buildForUser, simulate } from "../src/core/solana";
import { buildAction } from "../src/core/tx";
import { DEFAULT_THRESHOLDS, type Candidate, type WalletSnapshot } from "../src/core/types";

const SYSTEM = "11111111111111111111111111111111" as Address;
const WSOL = "So11111111111111111111111111111111111111112" as Address;

function rpcUrl(): string {
  const url = process.env.DEVNET_RPC ?? `https://devnet.helius-rpc.com/?api-key=${readFileSync(`${homedir()}/.config/longtail/helius.key`, "utf8").trim()}`;
  if (!/devnet/.test(url) || /mainnet/.test(url)) throw new Error("refusing: not a devnet RPC");
  return url;
}

// System program instructions, built by hand only in this devnet test to set the stage (our cards never use them).
function createAccountIx(payer: KeyPairSigner, account: KeyPairSigner, rent: bigint, space: number, owner: Address): Instruction {
  const data = new Uint8Array(52);
  const v = new DataView(data.buffer);
  v.setUint32(0, 0, true);
  v.setBigUint64(4, rent, true);
  v.setBigUint64(12, BigInt(space), true);
  data.set(getAddressEncoder().encode(owner), 20);
  return {
    programAddress: SYSTEM,
    accounts: [
      { address: payer.address, role: AccountRole.WRITABLE_SIGNER },
      { address: account.address, role: AccountRole.WRITABLE_SIGNER },
    ],
    data,
  };
}
function transferIx(from: KeyPairSigner, to: Address, amount: bigint): Instruction {
  const data = new Uint8Array(12);
  new DataView(data.buffer).setUint32(0, 2, true);
  new DataView(data.buffer).setBigUint64(4, amount, true);
  return {
    programAddress: SYSTEM,
    accounts: [
      { address: from.address, role: AccountRole.WRITABLE_SIGNER },
      { address: to, role: AccountRole.WRITABLE },
    ],
    data,
  };
}

describe.runIf(process.env.DEVNET === "1")("devnet end to end", () => {
  it("creates accounts, then reclaims and revokes them with the cards' own transactions", { timeout: 180_000 }, async () => {
    const url = rpcUrl();
    const rpc = createSolanaRpc(url);
    const me = process.env.DEVNET_KEYPAIR
      ? await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(process.env.DEVNET_KEYPAIR, "utf8"))))
      : await generateKeyPairSigner();
    const wait = async (sig: Signature) => {
      for (let i = 0; i < 60; i++) {
        const { value } = await rpc.getSignatureStatuses([sig]).send();
        const s = value[0];
        if (s?.err) throw new Error(`transaction failed: ${JSON.stringify(s.err)}`);
        if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) return;
        await new Promise((r) => setTimeout(r, 1000));
      }
      throw new Error("not confirmed in time");
    };
    const send = async (wire: Base64EncodedWireTransaction, signers: KeyPairSigner[]) => {
      const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wire));
      const signed = await signTransaction(signers.map((s) => s.keyPair), tx);
      const sig = await rpc.sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: "base64" }).send();
      await wait(sig);
      return { sig, wire: getBase64EncodedWireTransaction(signed) };
    };
    const setup = async (ixs: Instruction[], extra: KeyPairSigner[] = []) => {
      const { value: bh } = await rpc.getLatestBlockhash().send();
      const msg = pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayer(me.address, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
        (m) => appendTransactionMessageInstructions([getSetComputeUnitLimitInstruction({ units: 400_000 }), ...ixs], m),
      );
      return send(getBase64EncodedWireTransaction(compileTransaction(msg)), [me, ...extra]);
    };

    if (!process.env.DEVNET_KEYPAIR) await wait(await rpc.requestAirdrop(me.address, lamports(200_000_000n)).send());

    // Three mints: A (classic, left empty), B (classic, 5,000 raw units of dust, approved to a delegate), C (Token-2022).
    const [mintA, mintB, mintC] = await Promise.all([generateKeyPairSigner(), generateKeyPairSigner(), generateKeyPairSigner()]);
    const mintRent = await rpc.getMinimumBalanceForRentExemption(82n).send();
    const ata = async (mint: Address, program: Address) => (await token.findAssociatedTokenPda({ owner: me.address, mint, tokenProgram: program }))[0];
    const [ataA, ataB, ataC, ataW] = await Promise.all([
      ata(mintA.address, token.TOKEN_PROGRAM_ADDRESS),
      ata(mintB.address, token.TOKEN_PROGRAM_ADDRESS),
      ata(mintC.address, token2022.TOKEN_2022_PROGRAM_ADDRESS),
      ata(WSOL, token.TOKEN_PROGRAM_ADDRESS),
    ]);
    const delegate = (await generateKeyPairSigner()).address;
    await setup(
      [
        createAccountIx(me, mintA, mintRent, 82, token.TOKEN_PROGRAM_ADDRESS),
        token.getInitializeMint2Instruction({ mint: mintA.address, decimals: 6, mintAuthority: me.address }),
        createAccountIx(me, mintB, mintRent, 82, token.TOKEN_PROGRAM_ADDRESS),
        token.getInitializeMint2Instruction({ mint: mintB.address, decimals: 6, mintAuthority: me.address }),
        createAccountIx(me, mintC, mintRent, 82, token2022.TOKEN_2022_PROGRAM_ADDRESS),
        token2022.getInitializeMint2Instruction({ mint: mintC.address, decimals: 6, mintAuthority: me.address }),
      ],
      [mintA, mintB, mintC],
    );
    await setup([
      await token.getCreateAssociatedTokenIdempotentInstructionAsync({ payer: me, owner: me.address, mint: mintA.address }),
      await token.getCreateAssociatedTokenIdempotentInstructionAsync({ payer: me, owner: me.address, mint: mintB.address }),
      await token2022.getCreateAssociatedTokenIdempotentInstructionAsync({ payer: me, owner: me.address, mint: mintC.address }),
      await token.getCreateAssociatedTokenIdempotentInstructionAsync({ payer: me, owner: me.address, mint: WSOL }),
      token.getMintToInstruction({ mint: mintB.address, token: ataB, mintAuthority: me, amount: 5_000n }),
      token.getApproveInstruction({ source: ataB, delegate, owner: me, amount: 2_000n }),
      transferIx(me, ataW, 10_000_000n),
      token.getSyncNativeInstruction({ account: ataW }),
    ]);

    // Look: what the chain says now, through the same parser the agent uses.
    // Devnet has no CoinGecko data. With `dustMarket`, B gets a market entry with no price and a known $0 reserve: the
    // positive evidence a burn needs. Without it B is unknown, so reclaim keeps it and the revoke card may list it.
    const look = async (dustMarket = false): Promise<WalletSnapshot> => {
      const read = async (programId: Address, kind: "token" | "token-2022") => {
        const { value } = await rpc.getTokenAccountsByOwner(me.address, { programId }, { encoding: "jsonParsed", commitment: "confirmed" }).send();
        return parseTokenAccounts(value as never, kind);
      };
      const accounts = [...(await read(token.TOKEN_PROGRAM_ADDRESS, "token")), ...(await read(token2022.TOKEN_2022_PROGRAM_ADDRESS, "token-2022"))];
      const { value: sol } = await rpc.getBalance(me.address, { commitment: "confirmed" }).send();
      return {
        wallet: me.address, asOf: new Date().toISOString(), solLamports: Number(sol), solUsd: null, accounts,
        markets: dustMarket
          ? { [mintB.address]: { mint: mintB.address, symbol: "DUST", name: "devnet dust", priceUsd: null, reserveUsd: 0, volume24hUsd: null, marketCapUsd: null, fdvUsd: null, coinId: null, topPool: null } }
          : {},
        pnl: {}, info: {}, pools: {},
        callIds: { accounts: ["devnet-1", "devnet-2"], sol: null, solUsd: null, markets: dustMarket ? { [mintB.address]: "devnet-cg" } : {}, pnl: null, info: {}, pools: {} },
        unpriced: dustMarket ? [] : [mintB.address],
      };
    };
    const before = await look();
    expect(before.accounts.map((a) => a.account).sort()).toEqual([ataA, ataB, ataC, ataW].sort()); // use an otherwise empty keypair

    const act = async (c: Candidate, snap: WalletSnapshot) => {
      expect(checkProposal(c, snap, DEFAULT_THRESHOLDS)).toEqual({ ok: true, blocks: [] });
      const { instructions, computeUnits } = buildAction(c.action, me.address);
      const built = await buildForUser(rpc, url, me.address, instructions, computeUnits);
      expect(checkTransaction(built.wire, me.address, c.action)).toEqual({ ok: true, reasons: [] });
      const sim = await simulate(rpc, built.wire);
      expect(sim.ok, JSON.stringify(sim)).toBe(true);
      expect(sim.unitsConsumed).toBeLessThan(computeUnits - 5_000);
      const sent = await send(built.wire, [me]);
      expect(checkTransaction(sent.wire, me.address, c.action).ok).toBe(true); // the signed bytes pass too
      return { sim, computeUnits };
    };

    // Card B first: the approval on B.
    const rv = revoke(before, DEFAULT_THRESHOLDS).candidates[0];
    expect(rv.action.type === "revoke" && rv.action.accounts.map((a) => a.account)).toEqual([ataB]);
    const rvRun = await act(rv, before);
    const mid = await look(true);
    expect(mid.accounts.find((a) => a.account === ataB)!.delegate).toBeNull();

    // Card A: unwrap wSOL, close A and C, burn B's dust and close it.
    const rc = reclaim(mid, DEFAULT_THRESHOLDS).candidates[0];
    expect(rc.action.type === "close_accounts" && rc.action.accounts.length).toBe(4);
    const expected = mid.accounts.reduce((s, a) => s + a.lamports, 0);
    const rcRun = await act(rc, mid);
    const after = await look(true);
    expect(after.accounts).toEqual([]);
    const gained = after.solLamports - mid.solLamports;
    expect(gained).toBeGreaterThan(expected - 100_000); // all rent and the wrapped SOL back, less the fee
    expect(gained).toBeLessThanOrEqual(expected);
    console.log(
      `devnet: revoke used ${rvRun.sim.unitsConsumed}/${rvRun.computeUnits} CU; reclaim of 4 used ${rcRun.sim.unitsConsumed}/${rcRun.computeUnits} CU; got back ${gained} of ${expected} lamports`,
    );
  });
});
