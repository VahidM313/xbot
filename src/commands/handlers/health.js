import { formatHealthReport, runHealthChecks } from "../../features/health.js";
import { extractTargets } from "../../platforms/target-router.js";
import { normalizeXHandle } from "../../platforms/x/target.js";
import { escapeHtml } from "../../util.js";

const PLATFORM_ALIASES = {
  x: "x",
  twitter: "x",
  ig: "ig",
  insta: "ig",
  instagram: "ig",
  reddit: "reddit",
  rd: "reddit",
  all: "all",
};

function parseHealthArgs(args = []) {
  if (!args.length) return { platforms: ["x", "ig", "reddit"], handle: null, target: null };

  const joined = args.join(" ");
  const targets = extractTargets(joined, [], { x: true, ig: true, instagram: true, reddit: true });
  if (targets.length > 0) {
    const target = targets[0];
    const platform = target.platform === "instagram" ? "ig" : target.platform;
    return {
      platforms: [platform],
      handle: target.platform === "x" ? target.username || null : null,
      target,
    };
  }

  const platforms = new Set();
  let handle = null;
  for (const raw of args) {
    const w = String(raw || "").trim().toLowerCase();
    if (!w) continue;
    const mapped = PLATFORM_ALIASES[w];
    if (mapped === "all") {
      platforms.add("x");
      platforms.add("ig");
      platforms.add("reddit");
      continue;
    }
    if (mapped) {
      platforms.add(mapped);
      continue;
    }
    if (w.startsWith("@")) {
      const h = normalizeXHandle(w);
      if (h) {
        handle = h;
        platforms.add("x");
        continue;
      }
    }
    return { error: raw };
  }

  return {
    platforms: platforms.size ? [...platforms] : ["x", "ig", "reddit"],
    handle,
    target: null,
  };
}

export async function handleHealthCommand(ctx) {
  if (!ctx.isOwner) return ctx.reply("Owner only.");

  const parsed = parseHealthArgs(ctx.args);
  if (parsed.error) {
    return ctx.reply([
      `Unknown option <code>${escapeHtml(parsed.error)}</code>.`,
      "Usage: <code>/health [x|ig|reddit] [@handle|url]</code>",
    ]);
  }

  const report = await runHealthChecks(ctx.env, parsed);
  return ctx.reply(formatHealthReport(report));
}
