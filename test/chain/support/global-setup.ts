// Starts a Surfpool copy of mainnet in Docker for the on-chain tests and removes it after. Surfpool runs mainnet's
// rules and fetches any account it has not seen from the public chain on first use (its default public RPC); nothing
// it does is ever sent to mainnet. Image pinned by digest (surfpool/surfpool 1.7.0, the digest the author's follow
// build pinned). The container gets its own Docker network (outbound only, for those reads) and publishes its RPC on
// 127.0.0.1 only. The guard is built from source first (scripts/guard-build.sh) if its build is missing.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { TestProject } from "vitest/node";

export const SURFPOOL_IMAGE = "surfpool/surfpool@sha256:88d8c8a938cd41780caf1b52ecd6b97e863580aa97d52b9964ed4544631bf445";
const ROOT = join(import.meta.dirname, "../../..");
// Per run: several runs of the chain tests may happen at once on this machine, and a fixed name made each run remove the
// other's copy of mainnet half way (seen: "fetch failed", "Internal JSON-RPC error" across unrelated suites).
const RUN = `${process.pid}-${Date.now().toString(36)}`;
const NAME = `longtail-chain-surfpool-${RUN}`;
const NET = `longtail-chain-net-${RUN}`;
const LABEL = "longtail=chain-test";
/** A free port on this machine, chosen by the system (or CHAIN_RPC_PORT). */
async function freePort(): Promise<number> {
  if (process.env.CHAIN_RPC_PORT) return Number(process.env.CHAIN_RPC_PORT);
  const { createServer } = await import("node:net");
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as { port: number }).port;
      srv.close(() => resolve(port));
    });
  });
}
export const GUARD_SO = join(ROOT, "programs/swap-guard/target/deploy/swap_guard.so");

const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const quiet = (...args: string[]) => {
  try {
    docker(...args);
  } catch {
    /* already gone */
  }
};

declare module "vitest" {
  export interface ProvidedContext {
    rpcUrl: string;
    guardSoPath: string;
  }
}

export default async function setup(project: TestProject) {
  // The guard, built from source, must match the recorded checksum.
  const want = readFileSync(join(ROOT, "programs/swap-guard/swap_guard.so.sha256"), "utf8").split(/\s+/)[0];
  const sum = () => createHash("sha256").update(readFileSync(GUARD_SO)).digest("hex");
  if (!existsSync(GUARD_SO) || sum() !== want) execFileSync("bash", [join(ROOT, "scripts/guard-build.sh")], { cwd: ROOT, stdio: "inherit" });
  if (sum() !== want) throw new Error("the guard build does not match programs/swap-guard/swap_guard.so.sha256");

  const PORT = await freePort();
  docker("network", "create", "--label", LABEL, NET);
  docker(
    "run", "-d", "--name", NAME, "--label", LABEL, "--network", NET, "-p", `127.0.0.1:${PORT}:8899`,
    "--read-only", "--tmpfs", "/tmp", "--tmpfs", "/workspace", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    SURFPOOL_IMAGE, "start", "--no-tui", "--no-studio", "--no-deploy", "--network", "mainnet", "--host", "0.0.0.0",
  );
  const url = `http://127.0.0.1:${PORT}`;
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot" }), signal: AbortSignal.timeout(3000) });
      if (((await r.json()) as { result?: unknown }).result !== undefined) break;
    } catch {
      /* not up yet */
    }
    if (i > 90) throw new Error(`Surfpool did not answer: ${docker("logs", "--tail", "20", NAME)}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  project.provide("rpcUrl", url);
  project.provide("guardSoPath", GUARD_SO);
  return () => {
    if (process.env.CHAIN_KEEP === "1") return;
    quiet("rm", "-f", NAME);
    quiet("network", "rm", NET);
  };
}
