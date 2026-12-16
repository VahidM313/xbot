// Uploads every filled-in value from .dev.vars to the deployed worker as encrypted secrets,
// in one `wrangler secret bulk` call.
// Usage: bun run secrets:push            (upload)
//        bun run secrets:push --dry-run  (only list the names that would be uploaded)
import { readFileSync } from "node:fs";

// Used only by local scripts, not by the worker.
const SKIP = new Set(["WEBHOOK_URL"]);
const dryRun = process.argv.includes("--dry-run");

let text;
try {
  text = readFileSync(".dev.vars", "utf8");
} catch {
  console.error("error: .dev.vars not found (copy .dev.vars.example and fill it in)");
  process.exit(1);
}

const secrets = {};
for (const line of text.split(/\r\n|\r|\n/)) {
  const m = line.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
  if (!m) continue;
  const key = m[1];
  const value = m[2].replace(/^(['"])(.*)\1$/, "$2");
  if (!value || SKIP.has(key)) continue;
  secrets[key] = value;
}

for (const required of ["BOT_TOKEN", "WEBHOOK_SECRET"]) {
  if (!secrets[required]) {
    console.error(`error: ${required} is empty in .dev.vars`);
    process.exit(1);
  }
}

const names = Object.keys(secrets);
console.log(`${dryRun ? "Would upload" : "Uploading"} ${names.length} values: ${names.join(", ")}`);
if (dryRun) process.exit(0);

// wrangler reads the JSON from stdin when no file is given, so nothing is written to disk.
const proc = Bun.spawn([process.execPath, "x", "wrangler", "secret", "bulk"], {
  stdin: new Blob([JSON.stringify(secrets)]),
  stdout: "inherit",
  stderr: "inherit",
});
process.exit(await proc.exited);
