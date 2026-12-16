// Deploys the repo root to Vercel as the project "xbot" (slave compute + card renderer).
//   - RENDER_SECRET: taken from .dev.vars, or generated here and saved there when missing.
//   - RENDER_URL: the production address + /api/card, saved in .dev.vars.
//   - VERCEL_TEAM_ID: the team in .vercel/project.json, for /status.
// Usage: bun run slave:deploy   (log in once first: bunx vercel login)
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const VARS = ".dev.vars";
let text;
try {
  text = readFileSync(VARS, "utf8").replace(/\r\n?/g, "\n");
} catch {
  console.error("error: .dev.vars not found (copy .dev.vars.example and fill it in)");
  process.exit(1);
}

const read = (key) => text.match(new RegExp(`^\\s*${key}\\s*=\\s*(.*?)\\s*$`, "m"))?.[1]?.replace(/^(['"])(.*)\1$/, "$2") || "";
const write = (key, value) => {
  const line = `${key}=${value}`;
  const re = new RegExp(`^\\s*${key}\\s*=.*$`, "m");
  text = re.test(text) ? text.replace(re, line) : `${text.replace(/\n?$/, "\n")}${line}\n`;
  writeFileSync(VARS, text);
};

let secret = read("RENDER_SECRET");
if (!secret) {
  secret = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
  write("RENDER_SECRET", secret);
  console.log("Made RENDER_SECRET and saved it in .dev.vars.");
}

const vercel = (args) => {
  const proc = Bun.spawnSync([process.execPath, "x", "vercel", ...args], { stdout: "pipe", stderr: "pipe" });
  const out = `${proc.stdout.toString()}${proc.stderr.toString()}`;
  process.stdout.write(out);
  return { ok: proc.exitCode === 0, out };
};

if (!existsSync(".vercel/project.json")) {
  if (!vercel(["link", "--yes", "--project", "xbot"]).ok) process.exit(1);
}
const deploy = vercel(["deploy", "--prod", "--yes", "--env", `RENDER_SECRET=${secret}`]);
if (!deploy.ok) process.exit(1);

const url = deploy.out.match(/Aliased:?\s+(https:\/\/\S+)/)?.[1] || deploy.out.match(/Production URL:\s+(https:\/\/[^\s"]+)/)?.[1];
if (!url) {
  console.error("\nDeployed, but the address wasn't found in Vercel's answer: set RENDER_URL in .dev.vars to https://<the project's domain>/api/card.");
  process.exit(1);
}
write("RENDER_URL", `${url.replace(/\/$/, "")}/api/card`);
try {
  const team = JSON.parse(readFileSync(".vercel/project.json", "utf8")).orgId;
  if (team && !read("VERCEL_TEAM_ID")) write("VERCEL_TEAM_ID", team);
} catch {}
console.log(`\nRENDER_URL=${url.replace(/\/$/, "")}/api/card saved in .dev.vars.\nNow run: bun run secrets:push`);
