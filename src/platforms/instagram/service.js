import { offload, offloadAvailable } from "../../slave/client.js";
import { cleanInstagramCaption, fetchBestInstagramLocal } from "./fetch.js";

export { cleanInstagramCaption, fetchBestInstagramLocal };

export async function resolveInstagram(envOrTarget, maybeTarget = null, opts = {}) {
  const hasEnv = Boolean(maybeTarget && typeof maybeTarget === "object");
  const target = hasEnv ? maybeTarget : envOrTarget;
  const env = hasEnv ? envOrTarget : {};
  if (!target) return null;

  if (!opts.skipOffload && offloadAvailable("instagram")) {
    const out = await offload("instagram", { target, igProxies: env?.IG_PROXIES || "" }, 5500);
    if (out.ok && out.result) return out.result;
  }
  return fetchBestInstagramLocal(env, target);
}
