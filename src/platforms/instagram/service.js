import { offload, offloadAvailable } from "../../slave/client.js";
import {
  cleanInstagramCaption,
  extractInstagramDate,
  extractInstagramHandle,
  extractInstagramSensitive,
  fetchBestInstagramLocal,
  mergeInstagramCandidates,
  mergeInstagramStats,
  resolveInstagramShareTarget,
  splitTrailingHashtags,
} from "./fetch.js";

export {
  cleanInstagramCaption,
  extractInstagramDate,
  extractInstagramHandle,
  extractInstagramSensitive,
  fetchBestInstagramLocal,
  mergeInstagramCandidates,
  mergeInstagramStats,
  resolveInstagramShareTarget,
  splitTrailingHashtags,
};

export async function resolveInstagram(envOrTarget, maybeTarget = null, opts = {}) {
  const hasEnv = Boolean(maybeTarget && typeof maybeTarget === "object");
  const target = hasEnv ? maybeTarget : envOrTarget;
  const env = hasEnv ? envOrTarget : {};
  if (!target) return null;

  if (!opts.skipOffload && offloadAvailable("instagram")) {
    const out = await offload(
      "instagram",
      {
        target,
        igProxies: env?.IG_PROXIES || "",
        ...(opts.preferredHosts?.length ? { preferredHosts: opts.preferredHosts } : {}),
      },
      5500
    );
    if (out.ok && out.result) return out.result;
  }
  return fetchBestInstagramLocal(env, target, opts);
}
