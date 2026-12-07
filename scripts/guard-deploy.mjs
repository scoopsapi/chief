#!/usr/bin/env node
// Deploys the swap guard (programs/swap-guard) with a throwaway deployer key, verifies it, makes it immutable, and
// sends the leftover SOL away. Run on mainnet for Chief's guard (programs/swap-guard/README.md). Each step is its own command,
// so nothing happens that was not asked for:
//
//   node scripts/guard-deploy.mjs keygen                      make the throwaway deployer key; prints its address only
//   node scripts/guard-deploy.mjs status   --rpc URL           the deployer's balance and what the deploy needs
//   node scripts/guard-deploy.mjs deploy   --rpc URL --cluster mainnet|local [--wait]
//                                                             checks the build's sha256, deploys it (buffer, then the
//                                                             program), then verifies the program's bytes on chain
//   node scripts/guard-deploy.mjs verify   --rpc URL           the program on chain is this build, and who can upgrade it
//   node scripts/guard-deploy.mjs finalize --rpc URL --cluster mainnet|local
//                                                             removes the upgrade authority: the program can never change
//   node scripts/guard-deploy.mjs sweep    --rpc URL --cluster mainnet|local --to ADDRESS
//                                                             sends the deployer's leftover SOL to ADDRESS
//   node scripts/guard-deploy.mjs close-buffer --rpc URL --cluster ... --buffer ADDRESS
//                                                             only if a deploy stopped half way: its buffer's rent back
//
// Keys: ~/.config/longtail/guard-deployer.json and guard-program.json (Solana CLI format, mode 600), or --keys DIR.
// The keys are never printed. --cluster local accepts only an RPC on this machine (127.0.0.1 or localhost); --cluster
// mainnet accepts only an RPC whose genesis hash is mainnet's. The build checked is programs/swap-guard/target/deploy/
// swap_guard.so against programs/swap-guard/swap_guard.so.sha256 (scripts/guard-build.sh makes both match), or --so.
// Uses the upgradeable BPF loader: InitializeBuffer, Write, DeployWithMaxDataLen, SetAuthority (to none).
import { createHash, webcrypto } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  address,
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createKeyPairSignerFromPrivateKeyBytes,
  createSolanaRpc,
  createTransactionMessage,
  getAddressDecoder,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getProgramDerivedAddress,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from "@solana/kit";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LOADER = address("BPFLoaderUpgradeab1e11111111111111111111111");
const SYSTEM = address("11111111111111111111111111111111");
const RENT_SYSVAR = address("SysvarRent111111111111111111111111111111111");
const CLOCK_SYSVAR = address("SysvarC1ock11111111111111111111111111111111");
const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const BUFFER_HEADER = 37; // UpgradeableLoaderState::Buffer { authority: Option<Pubkey> }
const PROGRAM_SIZE = 36; // UpgradeableLoaderState::Program { programdata_address }
const PROGRAMDATA_HEADER = 45; // UpgradeableLoaderState::ProgramData { slot, upgrade_authority: Option<Pubkey> }
const CHUNK = 900; // bytes of program per Write transaction (keeps each well under 1232 bytes)

// ------------------------------------------------------------------------------------------------ arguments

const [cmd, ...rest] = process.argv.slice(2);
const args = {};
for (let i = 0; i < rest.length; i++) {
  const k = rest[i];
  if (!k.startsWith("--")) fail(`unexpected argument ${k}`);
  const name = k.slice(2);
  if (name === "wait") args.wait = true;
  else args[name] = rest[++i] ?? fail(`${k} needs a value`);
}
function fail(msg) {
  console.error(`guard-deploy: ${msg}`);
  process.exit(1);
}
const keysDir = args.keys ?? join(homedir(), ".config/longtail");
const deployerFile = join(keysDir, "guard-deployer.json");
const programFile = join(keysDir, "guard-program.json");

// ------------------------------------------------------------------------------------------------ keys

async function makeKey(file) {
  if (existsSync(file)) fail(`${file} already exists; refusing to overwrite a key`);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const seed = webcrypto.getRandomValues(new Uint8Array(32));
  const signer = await createKeyPairSignerFromPrivateKeyBytes(seed);
  const pub = getAddressEncoder().encode(signer.address);
  writeFileSync(file, JSON.stringify([...seed, ...pub]), { mode: 0o600 });
  chmodSync(file, 0o600);
  return signer.address;
}
async function loadKey(file) {
  if (!existsSync(file)) fail(`${file} not found (run keygen first)`);
  if (statSync(file).mode & 0o077) fail(`${file} must be readable by you only (chmod 600)`);
  return createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(file, "utf8"))));
}

// ------------------------------------------------------------------------------------------------ chain

function rpcFor() {
  if (!args.rpc) fail("--rpc URL is required");
  return createSolanaRpc(args.rpc);
}
/** Sending commands name the cluster, and the RPC must be that cluster. */
async function checkCluster(rpc) {
  const want = args.cluster;
  if (want !== "mainnet" && want !== "local") fail("--cluster mainnet or --cluster local is required for this step");
  const host = new URL(args.rpc).hostname;
  if (want === "local" && host !== "127.0.0.1" && host !== "localhost") fail(`--cluster local needs an RPC on this machine, not ${host}`);
  if (want === "mainnet") {
    const g = await rpc.getGenesisHash().send();
    if (g !== MAINNET_GENESIS) fail(`this RPC's genesis hash is ${g}, not mainnet's`);
  }
}

function soBytes() {
  const path = args.so ?? join(ROOT, "programs/swap-guard/target/deploy/swap_guard.so");
  const want = readFileSync(join(ROOT, "programs/swap-guard/swap_guard.so.sha256"), "utf8").split(/\s+/)[0];
  if (!existsSync(path)) fail(`${path} not found (run scripts/guard-build.sh)`);
  const so = readFileSync(path);
  const got = createHash("sha256").update(so).digest("hex");
  if (got !== want) fail(`${path} has sha256 ${got}, not the recorded build ${want}`);
  return { so: Uint8Array.from(so), sha256: got };
}

const u32 = (v) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v, true); return b; };
const u64 = (v) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(v), true); return b; };
const cat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
const ro = (a) => ({ address: a, role: 0 });
const w = (a) => ({ address: a, role: 1 });
const rs = (s) => ({ address: s.address, role: 2, signer: s });
const ws = (s) => ({ address: s.address, role: 3, signer: s });

const createAccount = (payer, acct, lamports, space, owner) => ({
  programAddress: SYSTEM, accounts: [ws(payer), ws(acct)], data: cat(u32(0), u64(lamports), u64(space), getAddressEncoder().encode(owner)),
});
const transferSol = (from, to, lamports) => ({ programAddress: SYSTEM, accounts: [ws(from), w(to)], data: cat(u32(2), u64(lamports)) });
const loader = {
  initializeBuffer: (buffer, authority) => ({ programAddress: LOADER, accounts: [w(buffer), ro(authority)], data: u32(0) }),
  write: (buffer, authority, offset, bytes) => ({ programAddress: LOADER, accounts: [w(buffer), rs(authority)], data: cat(u32(1), u32(offset), u64(bytes.length), bytes) }),
  deploy: (payer, programdata, program, buffer, authority, maxLen) => ({
    programAddress: LOADER,
    accounts: [ws(payer), w(programdata), w(program), w(buffer), ro(RENT_SYSVAR), ro(CLOCK_SYSVAR), ro(SYSTEM), rs(authority)],
    data: cat(u32(2), u64(maxLen)),
  }),
  setAuthorityNone: (programdata, authority) => ({ programAddress: LOADER, accounts: [w(programdata), rs(authority)], data: u32(4) }),
  closeBuffer: (buffer, recipient, authority) => ({ programAddress: LOADER, accounts: [w(buffer), w(recipient), rs(authority)], data: u32(5) }),
};

async function send(rpc, payer, ixs) {
  const { value: bh } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const msg = pipe(createTransactionMessage({ version: 0 }), (m) => setTransactionMessageFeePayerSigner(payer, m), (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m), (m) => appendTransactionMessageInstructions(ixs, m));
  const tx = await signTransactionMessageWithSigners(msg);
  const sig = getSignatureFromTransaction(tx);
  await rpc.sendTransaction(getBase64EncodedWireTransaction(tx), { encoding: "base64", preflightCommitment: "confirmed" }).send();
  for (let i = 0; i < 90; i++) {
    const { value } = await rpc.getSignatureStatuses([sig]).send();
    const s = value[0];
    if (s?.err) fail(`transaction ${sig} failed: ${JSON.stringify(s.err)}`);
    if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) return sig;
    await new Promise((r) => setTimeout(r, 1000));
  }
  fail(`transaction ${sig} not confirmed in 90 seconds; look it up before trying again`);
}

async function programdataOf(program) {
  return (await getProgramDerivedAddress({ programAddress: LOADER, seeds: [getAddressEncoder().encode(program)] }))[0];
}

async function needed(rpc, soLen) {
  const rent = async (n) => BigInt(await rpc.getMinimumBalanceForRentExemption(BigInt(n)).send());
  const buffer = await rent(BUFFER_HEADER + soLen);
  const programdata = await rent(PROGRAMDATA_HEADER + soLen);
  const program = await rent(PROGRAM_SIZE);
  const writes = Math.ceil(soLen / CHUNK);
  const fees = BigInt(writes + 10) * 10_000n;
  // The buffer's rent comes back when the deploy closes it, but must be there first.
  return { total: buffer + programdata + program + fees, buffer, programdata, program, fees, writes };
}
const sol = (l) => `${(Number(l) / 1e9).toFixed(6)} SOL`;

async function verify(rpc, program, sha256, soLen) {
  const p = (await rpc.getAccountInfo(program, { encoding: "base64" }).send()).value;
  if (!p) return { ok: false, why: "no program account" };
  if (p.owner !== LOADER || !p.executable) return { ok: false, why: "not an executable upgradeable program" };
  const pd = await programdataOf(program);
  const d = (await rpc.getAccountInfo(pd, { encoding: "base64" }).send()).value;
  if (!d) return { ok: false, why: "no program data account" };
  const data = Buffer.from(d.data[0], "base64");
  const hasAuthority = data[12] === 1;
  const authority = hasAuthority ? getAddressDecoder().decode(data.subarray(13, 45)) : null;
  const body = data.subarray(PROGRAMDATA_HEADER);
  const got = createHash("sha256").update(body.subarray(0, soLen)).digest("hex");
  const tailClean = body.subarray(soLen).every((b) => b === 0);
  return { ok: got === sha256 && tailClean, programSha256: got, onChainBytes: body.length, upgradeAuthority: authority, why: got === sha256 ? (tailClean ? null : "extra bytes after the program") : "the program's bytes are not this build" };
}

// ------------------------------------------------------------------------------------------------ commands

async function main() {
  if (cmd === "keygen") {
    console.log(`deployer address: ${await makeKey(deployerFile)}`);
    console.log(`saved to ${deployerFile} (mode 600). Fund it, then: node scripts/guard-deploy.mjs status --rpc URL`);
    return;
  }
  const rpc = rpcFor();
  const { so, sha256 } = soBytes();
  if (cmd === "status") {
    const deployer = await loadKey(deployerFile);
    const bal = (await rpc.getBalance(deployer.address).send()).value;
    const n = await needed(rpc, so.length);
    console.log(JSON.stringify({ deployer: deployer.address, balance: sol(bal), needs: sol(n.total), program: existsSync(programFile) ? (await loadKey(programFile)).address : null, build: { bytes: so.length, sha256 } }, null, 2));
    return;
  }
  if (cmd === "deploy") {
    await checkCluster(rpc);
    const deployer = await loadKey(deployerFile);
    const n = await needed(rpc, so.length);
    for (;;) {
      const bal = (await rpc.getBalance(deployer.address).send()).value;
      if (bal >= n.total) break;
      if (!args.wait) fail(`the deployer ${deployer.address} has ${sol(bal)}; it needs ${sol(n.total)} (add --wait to wait for funding)`);
      console.log(`waiting for funding: ${sol(bal)} of ${sol(n.total)} at ${deployer.address}`);
      await new Promise((r) => setTimeout(r, 15_000));
    }
    if (!existsSync(programFile)) await makeKey(programFile);
    const program = await loadKey(programFile);
    if ((await rpc.getAccountInfo(program.address).send()).value) fail(`${program.address} already exists; use verify`);
    const bufferSeed = webcrypto.getRandomValues(new Uint8Array(32));
    const buffer = await createKeyPairSignerFromPrivateKeyBytes(bufferSeed);
    console.log(`program address: ${program.address}`);
    console.log(`buffer address: ${buffer.address} (if this stops before "deployed", get its rent back with close-buffer --buffer this)`);
    await send(rpc, deployer, [createAccount(deployer, buffer, n.buffer, BUFFER_HEADER + so.length, LOADER), loader.initializeBuffer(buffer.address, deployer.address)]);
    for (let off = 0, i = 1; off < so.length; off += CHUNK, i++) {
      await send(rpc, deployer, [loader.write(buffer.address, deployer, off, so.subarray(off, off + CHUNK))]);
      if (i % 5 === 0) console.log(`written ${Math.min(off + CHUNK, so.length)} of ${so.length} bytes`);
    }
    const pd = await programdataOf(program.address);
    const sig = await send(rpc, deployer, [createAccount(deployer, program, n.program, PROGRAM_SIZE, LOADER), loader.deploy(deployer, pd, program.address, buffer.address, deployer, so.length)]);
    console.log(`deployed: ${sig}`);
    const v = await verify(rpc, program.address, sha256, so.length);
    console.log(JSON.stringify({ program: program.address, ...v }, null, 2));
    if (!v.ok) fail(`verification failed: ${v.why}`);
    console.log("verified. Next, to make it immutable: node scripts/guard-deploy.mjs finalize --rpc URL --cluster ...");
    return;
  }
  if (cmd === "verify") {
    const program = args.program ? address(args.program) : (await loadKey(programFile)).address;
    const v = await verify(rpc, program, sha256, so.length);
    console.log(JSON.stringify({ program, buildSha256: sha256, immutable: v.ok && v.upgradeAuthority === null, ...v }, null, 2));
    if (!v.ok) process.exit(1);
    return;
  }
  if (cmd === "finalize") {
    await checkCluster(rpc);
    const deployer = await loadKey(deployerFile);
    const program = (await loadKey(programFile)).address;
    const before = await verify(rpc, program, sha256, so.length);
    if (!before.ok) fail(`refusing to finalize: ${before.why}`);
    if (before.upgradeAuthority === null) fail("already immutable");
    if (before.upgradeAuthority !== deployer.address) fail(`the upgrade authority is ${before.upgradeAuthority}, not the deployer`);
    console.log(`made immutable: ${await send(rpc, deployer, [loader.setAuthorityNone(await programdataOf(program), deployer)])}`);
    const after = await verify(rpc, program, sha256, so.length);
    if (!after.ok || after.upgradeAuthority !== null) fail("the program still has an upgrade authority");
    console.log(JSON.stringify({ program, immutable: true, programSha256: after.programSha256 }, null, 2));
    return;
  }
  if (cmd === "close-buffer") {
    await checkCluster(rpc);
    if (!args.buffer) fail("--buffer ADDRESS is required");
    const deployer = await loadKey(deployerFile);
    console.log(`closed: ${await send(rpc, deployer, [loader.closeBuffer(address(args.buffer), deployer.address, deployer)])}`);
    return;
  }
  if (cmd === "sweep") {
    await checkCluster(rpc);
    if (!args.to) fail("--to ADDRESS is required");
    const to = address(args.to);
    const deployer = await loadKey(deployerFile);
    if (to === deployer.address) fail("--to is the deployer itself");
    const bal = (await rpc.getBalance(deployer.address).send()).value;
    const fee = 5_000n;
    if (bal <= fee) fail(`nothing to sweep (${sol(bal)})`);
    console.log(`swept ${sol(bal - fee)} to ${to}: ${await send(rpc, deployer, [transferSol(deployer, to, bal - fee)])}`);
    return;
  }
  fail("usage: keygen | status | deploy | verify | finalize | sweep | close-buffer (see the top of this file)");
}

main().catch((e) => fail(String(e?.message ?? e)));
