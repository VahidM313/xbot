import { TRAILING_PUNCT_RE, X_HOSTS, X_PATH_RE } from "../../config.js";
import { cleanUrl } from "../common/types.js";

export function parseXTarget(rawCandidate) {
  const cleaned = String(rawCandidate || "").replace(TRAILING_PUNCT_RE, "");
  const withScheme = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (!X_HOSTS.has(parsed.hostname.toLowerCase())) return null;

  const match = parsed.pathname.match(X_PATH_RE);
  if (!match) return null;

  const username = match[1] || "i";
  const kind = (match[2] || match[4] || "status").toLowerCase();
  const id = match[3] || match[5];
  const xUrl = cleanUrl(parsed.toString(), "x.com");
  const fixupUrl = cleanUrl(xUrl, "fixupx.com");

  return {
    platform: "x",
    key: `x:${kind}:${id}`,
    kind,
    id,
    username,
    rawCandidate: cleaned,
    xUrl,
    fixupUrl,
  };
}

export function normalizeXHandle(raw) {
  let s = String(raw || "").trim();
  const fromUrl = s.match(/(?:x|twitter)\.com\/(?:#!\/)?([A-Za-z0-9_]{1,15})(?:[/?#]|$)/i);
  if (fromUrl) s = fromUrl[1];
  s = s.replace(/^@/, "");
  return /^[A-Za-z0-9_]{1,15}$/.test(s) ? s.toLowerCase() : null;
}

export function xUrlOf(node, fallbackTarget = null) {
  const raw = node?.url || fallbackTarget?.xUrl;
  if (!raw) return null;
  try {
    return cleanUrl(raw);
  } catch {
    return fallbackTarget?.xUrl || null;
  }
}

export function badgeOf(author) {
  const v = author?.verification;
  if (!v?.verified) return null;
  const type = String(v.type || "").toLowerCase();
  return /business|organi[sz]ation/.test(type) ? "gold" : /government/.test(type) ? "grey" : "blue";
}
