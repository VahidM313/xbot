import { DEFAULT_IG_PROXIES, IG_HOSTS, IG_PATH_RE, TRAILING_PUNCT_RE } from "../../config.js";
import { cleanUrl } from "../common/types.js";

export function parseInstagramTarget(rawCandidate) {
  const cleaned = String(rawCandidate || "").replace(TRAILING_PUNCT_RE, "");
  const withScheme = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (!IG_HOSTS.has(parsed.hostname.toLowerCase())) return null;

  const match = parsed.pathname.match(IG_PATH_RE);
  if (!match) return null;

  const kind = (match[1] || match[5] || "p").toLowerCase();
  const isReel = kind === "reel" || kind === "reels" || kind === "tv";
  const originalUrl = cleanUrl(parsed.toString(), "www.instagram.com");
  const proxyUrl = cleanUrl(originalUrl, DEFAULT_IG_PROXIES[0]);

  return {
    platform: "instagram",
    key: `ig:${parsed.pathname.replace(/\/+$/, "")}`,
    isReel,
    rawCandidate: cleaned,
    originalUrl,
    proxyUrl,
  };
}
