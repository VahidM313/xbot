import { offload, offloadAvailable } from "../../slave/client.js";
import { formatRedditStats, resolveRedditLocal } from "./fetch.js";

export { formatRedditStats, resolveRedditLocal };

export async function resolveReddit(envOrTarget, maybeTarget = null, opts = {}) {
  const hasEnv = Boolean(maybeTarget && typeof maybeTarget === "object");
  const target = hasEnv ? maybeTarget : envOrTarget;
  const env = hasEnv ? envOrTarget : {};
  if (!target) return null;

  if (!opts.skipOffload && offloadAvailable("reddit")) {
    const out = await offload("reddit", { target }, 12000);
    if (out.ok && out.result) return out.result;
  }
  return resolveRedditLocal(env, target);
}
