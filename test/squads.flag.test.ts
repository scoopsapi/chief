// Additions of Dec 5: the stop flag's mint made over SOL someone sent its address (AllocateWithSeed, which only the owner signs),
// and the plain words read() and setup use. On-chain behaviour is in test/chain/flag.chain.ts.
import { describe, expect, it } from "vitest";
import { address, AccountRole, getAddressEncoder } from "@solana/kit";
import { allocateWithSeedIx, FLAG_MISSING, hexOf, SCRATCH_BLOCKED, stopFlagCreateIxs, SYSTEM_PROGRAM, TOKEN_PROGRAM } from "../src/core/squads";

const OWNER = address("6U91aKa8pmMxkJwBCfPTmUEfZi6dHe7DcFq2ALvB2tbB");
const MINT = address("59v2cSbCsnyaWymLnsq6TWzE6cEN5KJYNTBNrcP4smRH");
const FLAG = address("F8hdWz65btXZXDYJQLdAa996omqSBx3rkVr6rsb3cMuN");
const pk = (a: string) => hexOf(getAddressEncoder().encode(a as never));
const u32 = (v: number) => hexOf(new Uint8Array(new Uint32Array([v]).buffer));
const u64 = (v: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, v, true);
  return hexOf(b);
};

describe("the stop flag's mint over a pre-funded address", () => {
  it("AllocateWithSeed: tag 9, base, seed, space, owner program; accounts [the address, the base signing]", () => {
    const ix = allocateWithSeedIx({ account: MINT, base: OWNER, seed: "ab", space: 82, owner: TOKEN_PROGRAM });
    expect(ix.programAddress).toBe(SYSTEM_PROGRAM);
    expect(ix.accounts!.map((a) => [a.address, a.role])).toEqual([
      [MINT, AccountRole.WRITABLE],
      [OWNER, AccountRole.READONLY_SIGNER],
    ]);
    expect(hexOf(ix.data!)).toBe(u32(9) + pk(OWNER) + u64(2n) + "6162" + u64(82n) + pk(TOKEN_PROGRAM));
  });
  it("not pre-funded: CreateAccountWithSeed as before; pre-funded: a top-up (only if short) and AllocateWithSeed", () => {
    const base = { owner: OWNER, mint: MINT, flag: FLAG, seed: "chief-stop:x", rentLamports: 1_461_600n };
    const tags = (ixs: ReturnType<typeof stopFlagCreateIxs>) => ixs.map((i) => (i.programAddress === SYSTEM_PROGRAM ? `system:${new DataView(i.data!.buffer, i.data!.byteOffset).getUint32(0, true)}` : i.programAddress.slice(0, 6)));
    expect(tags(stopFlagCreateIxs(base))).toEqual(["system:3", "Tokenk", "ATokenGP".slice(0, 6)]);
    expect(tags(stopFlagCreateIxs({ ...base, prefundedLamports: 1_000_000n }))).toEqual(["system:2", "system:9", "Tokenk", "ATokenGP".slice(0, 6)]);
    expect(tags(stopFlagCreateIxs({ ...base, prefundedLamports: 2_000_000n }))).toEqual(["system:9", "Tokenk", "ATokenGP".slice(0, 6)]);
    const topUp = stopFlagCreateIxs({ ...base, prefundedLamports: 1_000_000n })[0];
    expect(new DataView(topUp.data!.buffer, topUp.data!.byteOffset).getBigUint64(4, true)).toBe(461_600n);
  });
  it("says what happened and what fixes it, in plain words", () => {
    expect(FLAG_MISSING).toMatch(/closed/);
    expect(FLAG_MISSING).toMatch(/put it back/);
    expect(SCRATCH_BLOCKED).toMatch(/Nothing of yours moved/);
  });
});
