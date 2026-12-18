import { DEFAULT_IG_PROXIES, IG_HOSTS, IG_PATH_RE, MAX_IG_CAROUSEL, TRAILING_PUNCT_RE } from "../../config.js";
import { cleanUrl } from "../common/types.js";

function parseImgIndex(searchParams) {
  const raw = searchParams.get("img_index");
  if (!raw || !/^\d{1,2}$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= MAX_IG_CAROUSEL ? n : null;
}

function withImgIndex(url, imgIndex) {
  if (!imgIndex) return url;
  const u = new URL(url);
  u.searchParams.set("img_index", String(imgIndex));
  return u.toString();
}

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

  const isShare = /^\/share\//i.test(parsed.pathname);
  const isStory = /^\/stories\//i.test(parsed.pathname);
  const kind = (match[1] || match[5] || (isStory ? "stories" : "p")).toLowerCase();
  const isReel = kind === "reel" || kind === "reels" || kind === "tv";
  const imgIndex = !isReel && !isStory ? parseImgIndex(parsed.searchParams) : null;
  const canonicalPath = parsed.pathname.replace(/\/+$/, "");

  const originalUrl = withImgIndex(cleanUrl(parsed.toString(), "www.instagram.com"), imgIndex);
  const proxyUrl = withImgIndex(cleanUrl(originalUrl, DEFAULT_IG_PROXIES[0]), imgIndex);

  return {
    platform: "instagram",
    key: `ig:${canonicalPath}${imgIndex ? `?img_index=${imgIndex}` : ""}`,
    isReel,
    isShare,
    isStory,
    ...(imgIndex ? { imgIndex } : {}),
    rawCandidate: cleaned,
    originalUrl,
    proxyUrl,
  };
}
