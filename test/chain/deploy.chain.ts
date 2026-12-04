// A dry run of scripts/guard-deploy.mjs against the Surfpool copy only (--cluster local, keys in a temporary folder,
// never ~/.config/longtail): make the throwaway key, refuse while unfunded, deploy the reproducible build and verify
// its bytes on chain, call the deployed guard, make it immutable, then send the leftover SOL away.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, inject, it } from "vitest";
import { address, generateKeyPairSigner } from "@solana/kit";
import { guardInitIx, guardScratchPda } from "../../src/core/squads";
import { newKey, rpc, sendIxs, setLamports } from "./support/fork";

const ROOT = join(import.meta.dirname, "../..");
const keys = mkdtempSync(join(tmpdir(), "guard-deploy-dry-"));
const SHA = readFileSync(join(ROOT, "programs/swap-guard/swap_guard.so.sha256"), "utf8").split(/\s+/)[0];

function run(...a: string[]): { ok: boolean; out: string } {
  try {
    return { ok: true, out: execFileSync(process.execPath, [join(ROOT, "scripts/guard-deploy.mjs"), ...a, "--keys", keys], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 300_000 }) };
  } catch (e) {
    const x = e as { stdout?: string; stderr?: string };
    return { ok: false, out: `${x.stdout ?? ""}${x.stderr ?? ""}` };
  }
}
const local = () => ["--rpc", inject("rpcUrl"), "--cluster", "local"];

describe("scripts/guard-deploy.mjs on the mainnet copy", () => {
  let deployer = "";
  let program = "";

  it("makes the throwaway key (mode 600), prints only its address, never overwrites it", () => {
    const k = run("keygen");
    expect(k.ok).toBe(true);
    deployer = /deployer address: (\w+)/.exec(k.out)![1];
    const file = join(keys, "guard-deployer.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const secret = JSON.parse(readFileSync(file, "utf8")) as number[];
    expect(secret).toHaveLength(64);
    expect(k.out).not.toContain(secret.slice(0, 8).join(","));
    expect(run("keygen").out).toMatch(/refusing to overwrite/);
  });

  it("refuses a cluster that does not match its RPC, and a build that is not the recorded one", () => {
    expect(run("deploy", "--rpc", "https://example.invalid", "--cluster", "local").out).toMatch(/needs an RPC on this machine/);
    expect(run("deploy", "--rpc", inject("rpcUrl")).out).toMatch(/--cluster mainnet or --cluster local is required/);
    const bad = join(keys, "tampered.so");
    const so = readFileSync(inject("guardSoPath"));
    so[so.length - 1] ^= 1;
    writeFileSync(bad, so);
    expect(run("deploy", ...local(), "--so", bad).out).toMatch(/not the recorded build/);
  });

  it("waits for funding: refuses to start until the deployer holds what the deploy needs", async () => {
    const r = run("deploy", ...local());
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/needs [\d.]+ SOL/);
    const status = JSON.parse(run("status", "--rpc", inject("rpcUrl")).out) as { needs: string };
    console.log(`deploy needs ${status.needs}`);
    await setLamports(deployer, BigInt(Math.ceil(parseFloat(status.needs) * 1e9)) + 10_000_000n);
  });

  it("deploys the build and verifies the program's bytes on chain", async () => {
    const r = run("deploy", ...local());
    expect(r.ok, r.out).toBe(true);
    program = /program address: (\w+)/.exec(r.out)![1];
    const v = JSON.parse(run("verify", "--rpc", inject("rpcUrl")).out) as { programSha256: string; upgradeAuthority: string | null; immutable: boolean; onChainBytes: number };
    expect(v.programSha256).toBe(SHA);
    expect(v.programSha256).toBe(createHash("sha256").update(readFileSync(inject("guardSoPath"))).digest("hex"));
    expect(v.onChainBytes).toBe(24_112);
    expect(v.upgradeAuthority).toBe(deployer);
    expect(v.immutable).toBe(false);
  });

  it("the deployed guard runs: it creates a scratch account for a vault", async () => {
    const payer = await newKey(1n);
    const vault = (await generateKeyPairSigner()).address;
    const [scratch, bump] = await guardScratchPda(address(program), vault);
    const r = await sendIxs(payer, [guardInitIx({ guardProgram: address(program), payer: payer.address, scratch, bump, vault })]);
    expect(r.error).toBe(null);
    const acct = (await rpc().getAccountInfo(scratch, { encoding: "base64" }).send()).value!;
    expect(acct.owner).toBe(program);
    expect(Buffer.from(acct.data[0], "base64").length).toBe(96);
  });

  it("makes it immutable; a second time is refused", () => {
    const f = run("finalize", ...local());
    expect(f.ok, f.out).toBe(true);
    const v = JSON.parse(run("verify", "--rpc", inject("rpcUrl")).out) as { immutable: boolean; upgradeAuthority: string | null; programSha256: string };
    expect(v.immutable).toBe(true);
    expect(v.upgradeAuthority).toBe(null);
    expect(v.programSha256).toBe(SHA);
    expect(run("finalize", ...local()).out).toMatch(/already immutable/);
  });

  it("sends the leftover SOL to the address given", async () => {
    const to = (await generateKeyPairSigner()).address;
    const before = (await rpc().getBalance(address(deployer)).send()).value;
    const s = run("sweep", ...local(), "--to", to);
    expect(s.ok, s.out).toBe(true);
    expect((await rpc().getBalance(address(deployer)).send()).value).toBe(0n);
    expect((await rpc().getBalance(to).send()).value).toBe(before - 5_000n);
  });
});
