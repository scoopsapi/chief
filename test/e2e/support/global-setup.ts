// Builds the Worker and the page once before the end-to-end suites, exactly as `npm run build` does (vite with the
// Cloudflare plugin), so the tests run the bundle that would be deployed. E2E_SKIP_BUILD=1 reuses an existing dist/.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./harness";

export default function setup() {
  if (process.env.E2E_SKIP_BUILD === "1" && existsSync(join(ROOT, "dist/chief/wrangler.json"))) return;
  execFileSync(process.execPath, [join(ROOT, "node_modules/vite/bin/vite.js"), "build", "--logLevel", "warn"], { cwd: ROOT, stdio: "inherit" });
}
