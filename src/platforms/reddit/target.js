import { REDDIT_HOSTS, REDDIT_PATH_RE, REDDIT_PROXIES, TRAILING_PUNCT_RE } from "../../config.js";
import { cleanUrl } from "../common/types.js";

export function parseRedditTarget(rawCandidate) {
  const cleaned = String(rawCandidate || "").replace(TRAILING_PUNCT_RE, "");
  const withScheme = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const host = parsed.hostname.toLowerCase();
  if (!REDDIT_HOSTS.has(host)) return null;

  const isShort = host === "redd.it" && /^\/[A-Za-z0-9]+\/?$/.test(parsed.pathname);
  if (!isShort && !REDDIT_PATH_RE.test(parsed.pathname)) return null;

  const originalUrl = cleanUrl(parsed.toString());
  const proxyUrl = cleanUrl(originalUrl, REDDIT_PROXIES[0]);

  return {
    platform: "reddit",
    key: `reddit:${parsed.pathname.replace(/\/+$/, "")}`,
    rawCandidate: cleaned,
    originalUrl,
    proxyUrl,
  };
}
