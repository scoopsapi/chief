// Deploy guard: this project may only ever deploy the Worker named "chief". The same Cloudflare account holds other
// projects' Workers, and this repo must never touch them.
import { readFileSync } from "node:fs";

const ALLOWED = "chief";
const files = ["wrangler.jsonc", "dist/chief/wrangler.json"];
for (const f of files) {
  let text;
  try {
    text = readFileSync(f, "utf8");
  } catch {
    continue; // the build output does not exist before the first build
  }
  const names = [...text.matchAll(/"name"\s*:\s*"([^"]+)"/g)].map((m) => m[1]);
  const scriptName = names[0];
  if (scriptName !== ALLOWED) {
    console.error(`Refusing to deploy: ${f} names the Worker "${scriptName}", but this project may only deploy "${ALLOWED}".`);
    process.exit(1);
  }
}
console.log(`Deploy target checked: "${ALLOWED}" only.`);
