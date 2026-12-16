import { decodeHtmlEntities, discardBody, fetchWithTimeout } from "../../util.js";

export function extractMetaContent(html, key) {
  const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]+content=["']([^"']*)["']`, "i");
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${key}["']`, "i");
  const m = html.match(re1) || html.match(re2);
  return m ? decodeHtmlEntities(m[1]).trim() : "";
}

export function extractAllMetaContents(html, key) {
  const results = [];
  const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]+content=["']([^"']*)["']`, "gi");
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${key}["']`, "gi");

  for (const m of html.matchAll(re1)) {
    const val = decodeHtmlEntities(m[1]).trim();
    if (val) results.push(val);
  }
  for (const m of html.matchAll(re2)) {
    const val = decodeHtmlEntities(m[1]).trim();
    if (val) results.push(val);
  }
  return results;
}

export function resolveAbsoluteUrl(maybeRelative, baseUrl) {
  if (!maybeRelative) return "";
  try {
    return new URL(maybeRelative, baseUrl).toString();
  } catch {
    return "";
  }
}

export const BAD_MEDIA_URL_RE = /(?:favicon|logo|placeholder|error|avatar|default[_-]?image|\.svg(?:\?|$))/i;

export async function validateMediaUrl(url, expectedType, signal = undefined) {
  if (!url || BAD_MEDIA_URL_RE.test(url)) return false;

  let res;
  try {
    res = await fetchWithTimeout(
      url,
      { method: "HEAD", redirect: "follow", headers: { "User-Agent": "TelegramBot (like TwitterBot)" }, signal },
      3500
    );

    if (res.status === 405 || res.status === 403) {
      discardBody(res);
      res = await fetchWithTimeout(
        url,
        {
          method: "GET",
          redirect: "follow",
          headers: { "User-Agent": "TelegramBot (like TwitterBot)", Range: "bytes=0-0" },
          signal,
        },
        3500
      );
    }

    if (res.status === 403 || res.status === 429) return true;
    if (!res.ok) return false;

    const ct = (res.headers.get("content-type") || "").toLowerCase();
    const totalFromRange = (res.headers.get("content-range") || "").match(/\/(\d+)\s*$/);
    const lenHeader = res.headers.get("content-length");
    const len = totalFromRange
      ? Number(totalFromRange[1])
      : lenHeader && res.status !== 206
        ? Number(lenHeader)
        : null;

    if (expectedType === "video") {
      if (ct && !ct.startsWith("video/") && !ct.startsWith("application/octet-stream")) return false;
      if (len !== null && len < 10_000) return false;
      return true;
    }

    if (expectedType === "photo") {
      if (
        ct &&
        !ct.startsWith("image/jpeg") &&
        !ct.startsWith("image/jpg") &&
        !ct.startsWith("image/png") &&
        !ct.startsWith("image/webp")
      ) {
        return false;
      }
      if (len !== null && len < 5_000) return false;
      return true;
    }

    return false;
  } catch {
    return false;
  } finally {
    discardBody(res);
  }
}
