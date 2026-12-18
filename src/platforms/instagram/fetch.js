import { DEFAULT_IG_PROXIES, IG_GRACE_MS, IG_PARALLEL_MIRRORS, MAX_IG_CAROUSEL, config } from "../../config.js";
import { discardBody, fetchWithTimeout } from "../../util.js";
import { checkSilentVideoCached } from "../common/media.js";
import { BAD_MEDIA_URL_RE, extractAllMetaContents, extractMetaContent, resolveAbsoluteUrl, validateMediaUrl } from "../common/og.js";
import { isProxyFailureStatus, pickHealthyProxies, recordProxyResult } from "../common/proxy-pool.js";
import { googleTranslateWithLang, isTranslatedLang, languageName } from "../common/translate.js";
import { parseInstagramTarget } from "./target.js";

const RESERVED_IG_HANDLES = new Set(["p", "reel", "reels", "tv", "stories", "share", "explore", "accounts", "instagram"]);
const IG_HANDLE_RE = /^[A-Za-z0-9._]{1,30}$/;
const IG_STAT_EMOJI_RE = /[❤️❤♥🤍🖤💙💚💛💜🧡💬🗨👁👀▶▶️🔁🔄👍🖼️🖼📷📸🎬🎞📹🎥🎵🎶📊🔥\uFE0F]/gu;
const TRAILING_HASHTAGS_MIN = 5;
const SHARE_RESOLVE_TIMEOUT_MS = 3000;
const SHARE_MAX_REDIRECTS = 3;

export function getInstagramProxies(env) {
  const custom = String(env?.IG_PROXIES || "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter((h) => /^[a-z0-9.-]+$/.test(h));
  return custom.length > 0 ? custom : DEFAULT_IG_PROXIES;
}

function normalizeHandle(raw) {
  const clean = String(raw || "").trim().replace(/^@+/, "").replace(/\.+$/, "");
  if (!clean || !IG_HANDLE_RE.test(clean)) return "";
  if (RESERVED_IG_HANDLES.has(clean.toLowerCase())) return "";
  return clean;
}

function parseInstagramSlideCount(text) {
  if (!text) return null;
  const m = text.match(/(?:🖼️|🖼|📷|📸)\s*(\d{1,2})\b/u);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n >= 1 && n <= MAX_IG_CAROUSEL ? n : null;
}

function parseInstagramStatsParts(text) {
  if (!text) return {};
  const out = {};
  const likesMatch =
    text.match(/([0-9][0-9.,]*[KMB]?)\s*likes?\b/i) ||
    text.match(/(?:❤️|❤|♥|🤍|👍)\s*([0-9][0-9.,]*[KMB]?)/u);
  const commentsMatch =
    text.match(/([0-9][0-9.,]*[KMB]?)\s*comments?\b/i) ||
    text.match(/(?:💬|🗨️|🗨)\s*([0-9][0-9.,]*[KMB]?)/u);
  const viewsMatch =
    text.match(/([0-9][0-9.,]*[KMB]?)\s*(?:views?|plays?)\b/i) ||
    text.match(/(?:👁|👀|▶|▶️)\s*([0-9][0-9.,]*[KMB]?)/u);

  if (likesMatch) out.likes = likesMatch[1];
  if (commentsMatch) out.comments = commentsMatch[1];
  if (viewsMatch) out.views = viewsMatch[1];
  return out;
}

function formatStatsParts(parts) {
  if (!parts) return "";
  const out = [];
  if (parts.likes) out.push(`${parts.likes} Likes`);
  if (parts.comments) out.push(`${parts.comments} Comments`);
  if (parts.views) out.push(`${parts.views} Views`);
  return out.join(" · ");
}

function parseInstagramStats(text) {
  return formatStatsParts(parseInstagramStatsParts(text));
}

export function mergeInstagramStats(statsList) {
  const merged = {};
  for (const raw of statsList) {
    if (!raw) continue;
    const parts = typeof raw === "string" ? parseInstagramStatsParts(raw) : raw;
    if (!merged.likes && parts.likes) merged.likes = parts.likes;
    if (!merged.comments && parts.comments) merged.comments = parts.comments;
    if (!merged.views && parts.views) merged.views = parts.views;
  }
  return formatStatsParts(merged);
}

function isPureStatsLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return true;
  const remainder = trimmed
    .replace(IG_STAT_EMOJI_RE, "")
    .replace(/\b(?:likes?|comments?|views?|plays?|reposts?|shares?|photos?|videos?|slides?)\b/gi, "")
    .replace(/[0-9.,]+[KMBkmb]?/g, "")
    .replace(/[\s·•|,:\-\/()]+/g, "");
  return remainder.length === 0;
}

function cleanInstagramAuthor(ogTitle) {
  if (!ogTitle) return "";
  return ogTitle
    .replace(/\s*\(@[A-Za-z0-9._]{1,30}\)\s*/g, " ")
    .replace(/\s*on Instagram.*$/i, "")
    .replace(/(?:❤️|❤|♥|🤍|👍|💬|🗨️|🗨|👁|👀|▶|▶️|🖼️|🖼|📷|📸)\s*[0-9][0-9.,]*[KMB]?/gu, "")
    .replace(/[0-9][0-9.,]*[KMB]?\s*(?:likes?|comments?|views?|plays?)\b/gi, "")
    .replace(IG_STAT_EMOJI_RE, "")
    .replace(/[\s·•|\-]+$/g, "")
    .replace(/^[\s·•|\-]+/g, "")
    .trim();
}

export function extractInstagramHandle(ogTitle, ogDesc, originalUrl = "") {
  const storyMatch = String(originalUrl || "").match(/instagram\.com\/stories\/([A-Za-z0-9._]{1,30})\//i);
  if (storyMatch) {
    const h = normalizeHandle(storyMatch[1]);
    if (h) return h;
  }
  const titleParen = String(ogTitle || "").match(/\(@([A-Za-z0-9._]{1,30})\)/);
  if (titleParen) {
    const h = normalizeHandle(titleParen[1]);
    if (h) return h;
  }
  const titleAt = String(ogTitle || "").match(/^\s*@([A-Za-z0-9._]{1,30})(?![A-Za-z0-9._])/);
  if (titleAt) {
    const h = normalizeHandle(titleAt[1]);
    if (h) return h;
  }
  const descAuthor = String(ogDesc || "").match(/^[0-9.,KMB]+\s*likes?,?\s*[0-9.,KMB]+\s*comments?\s*[-–—·•]\s*@?([A-Za-z0-9._]{1,30})\s*(?:on\s+[A-Za-z]+\s+\d+,\s+\d{4})?:/i);
  if (descAuthor) {
    const h = normalizeHandle(descAuthor[1]);
    if (h) return h;
  }
  const cleanedTitle = cleanInstagramAuthor(ogTitle);
  if (cleanedTitle && cleanedTitle.startsWith("@")) {
    return normalizeHandle(cleanedTitle);
  }
  return "";
}

export function cleanInstagramCaption(ogDesc) {
  if (!ogDesc) return "";
  let text = ogDesc.replace(/^[0-9.,KMB]+\s*likes?,?\s*[0-9.,KMB]+\s*comments?\s*[-–—·•]\s*[^:]+:\s*/i, "").trim();
  const lines = text.split(/\r?\n/);
  while (lines.length > 0 && isPureStatsLine(lines[0])) lines.shift();
  while (lines.length > 0 && isPureStatsLine(lines[lines.length - 1])) lines.pop();
  text = lines
    .join("\n")
    .trim()
    .replace(/^(?:(?:🖼️|🖼|📷|📸|❤️|❤|♥|🤍|👍|💬|🗨️|🗨|👁|👀|▶|▶️)\s*[0-9][0-9.,]*[KMB]?\s*[·•|,\-]?\s*)+/gu, "")
    .trim();
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("“") && text.endsWith("”"))) {
    text = text.slice(1, -1).trim();
  }
  return text;
}

export function splitTrailingHashtags(caption) {
  const raw = String(caption || "").trim();
  if (!raw) return { main: "", hashtags: "" };
  const lines = raw.split(/\r?\n/);
  const tailLines = [];
  let i = lines.length - 1;
  while (i >= 0) {
    const t = lines[i].trim();
    if (!t) {
      if (tailLines.length > 0) tailLines.unshift(lines[i]);
      i--;
      continue;
    }
    const stripped = t.replace(/#[\p{L}\p{N}_]+/gu, "").replace(/[\s·•|,.\-–—]+/g, "");
    if (stripped.length === 0 && /#[\p{L}\p{N}_]+/u.test(t)) {
      tailLines.unshift(lines[i]);
      i--;
    } else {
      break;
    }
  }
  const tagText = tailLines.join("\n").trim();
  const tagCount = (tagText.match(/#[\p{L}\p{N}_]+/gu) || []).length;
  if (tagCount < TRAILING_HASHTAGS_MIN) return { main: raw, hashtags: "" };
  const main = lines.slice(0, i + 1).join("\n").trim();
  return { main, hashtags: tagText };
}

function parseValidDate(raw) {
  if (!raw) return "";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return "";
  const year = d.getUTCFullYear();
  if (year < 2010 || year > new Date().getUTCFullYear() + 1) return "";
  return d.toISOString();
}

export function extractInstagramDate(html, ogDesc = "") {
  const metaKeys = ["article:published_time", "og:video:release_date", "og:article:published_time", "date", "publish_date"];
  for (const key of metaKeys) {
    const val = parseValidDate(extractMetaContent(html, key));
    if (val) return val;
  }
  for (const m of String(html || "").matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const json = JSON.parse(m[1]);
      const items = Array.isArray(json) ? json : [json];
      for (const item of items) {
        const val = parseValidDate(item?.uploadDate || item?.datePublished || item?.dateCreated);
        if (val) return val;
      }
    } catch {
      // ignore malformed JSON-LD
    }
  }
  const descDate = String(ogDesc || "").match(/\bon\s+([A-Z][a-z]+\s+\d{1,2},\s+\d{4})\s*:/);
  if (descDate) {
    const val = parseValidDate(`${descDate[1]} 12:00:00 UTC`);
    if (val) return val;
  }
  return "";
}

export function extractInstagramSensitive(html, combinedMeta = "") {
  const rating = extractMetaContent(html, "rating");
  if (/\b(?:adult|mature|nsfw|restricted|18\+)\b/i.test(rating)) return true;
  const age = Number(extractMetaContent(html, "og:restrictions:age"));
  if (Number.isFinite(age) && age >= 18) return true;
  return /\b(?:sensitive content|graphic content|viewer discretion advised|nsfw)\b/i.test(String(combinedMeta || ""));
}

function canonicalFromRedirect(url, fallbackImgIndex = null) {
  const parsed = parseInstagramTarget(url);
  if (!parsed || parsed.isShare) return null;
  if (fallbackImgIndex && !parsed.imgIndex && !parsed.isReel && !parsed.isStory) {
    const u = new URL(parsed.originalUrl);
    u.searchParams.set("img_index", String(fallbackImgIndex));
    return parseInstagramTarget(u.toString()) || parsed;
  }
  return parsed;
}

export async function resolveInstagramShareTarget(target) {
  if (!target?.isShare) return target;
  let current = target.originalUrl;
  for (let hop = 0; hop < SHARE_MAX_REDIRECTS; hop++) {
    let res;
    try {
      res = await fetchWithTimeout(
        current,
        {
          method: "HEAD",
          redirect: "manual",
          headers: { "User-Agent": "TelegramBot (like TwitterBot)" },
        },
        SHARE_RESOLVE_TIMEOUT_MS
      );
      if (res.status === 405 || res.status === 403) {
        discardBody(res);
        res = await fetchWithTimeout(
          current,
          {
            method: "GET",
            redirect: "manual",
            headers: { "User-Agent": "TelegramBot (like TwitterBot)" },
          },
          SHARE_RESOLVE_TIMEOUT_MS
        );
      }
    } catch {
      return target;
    }
    const loc = res.status >= 300 && res.status < 400 ? res.headers.get("location") : "";
    discardBody(res);
    if (!loc) return target;
    let next;
    try {
      next = new URL(loc, current).toString();
    } catch {
      return target;
    }
    const canonical = canonicalFromRedirect(next, target.imgIndex || null);
    if (canonical) return canonical;
    current = next;
  }
  return target;
}

function buildProxyUrl(originalUrl, host, imgIndex = null) {
  const u = new URL(originalUrl);
  u.hostname = host;
  if (imgIndex) u.searchParams.set("img_index", String(imgIndex));
  return u.toString();
}

async function queryInstagramProxyRaw(target, host, signal = undefined) {
  const proxyUrl = buildProxyUrl(target.originalUrl, host, target.imgIndex || null);

  let res;
  try {
    res = await fetchWithTimeout(
      proxyUrl,
      { headers: { "User-Agent": "TelegramBot (like TwitterBot)", Accept: "text/html" }, redirect: "follow", signal }
    );
  } catch {
    if (!signal?.aborted) recordProxyResult(host, false);
    return null;
  }
  if (!res.ok) {
    discardBody(res);
    if (isProxyFailureStatus(res.status)) recordProxyResult(host, false);
    return null;
  }
  recordProxyResult(host, true);

  let canonicalUrl = "";
  if (target.isShare && res.url) {
    const redirected = canonicalFromRedirect(res.url.replace(host, "www.instagram.com"), target.imgIndex || null);
    if (redirected) canonicalUrl = redirected.originalUrl;
  }

  const contentType = (res.headers.get("content-type") || "").toLowerCase();
  if (contentType.startsWith("video/") || contentType.startsWith("image/")) {
    discardBody(res);
    const isVideo = contentType.startsWith("video/");
    const mediaUrl = res.url || proxyUrl;
    if ((!isVideo && target.isReel) || BAD_MEDIA_URL_RE.test(mediaUrl)) return null;
    return {
      score: isVideo ? 100 : 30,
      author: "",
      authorHandle: "",
      caption: "",
      stats: "",
      expectedSlideCount: null,
      audioUrl: "",
      createdAt: "",
      sensitive: false,
      canonicalUrl,
      videoUrls: isVideo ? [mediaUrl] : [],
      imageUrls: isVideo ? [] : [mediaUrl],
      direct: true,
      proxyUrl,
      proxyHost: host,
    };
  }

  let html;
  try {
    html = await res.text();
  } catch {
    return null;
  }

  const rawVideos = [
    ...extractAllMetaContents(html, "og:video:secure_url"),
    ...extractAllMetaContents(html, "og:video:url"),
    ...extractAllMetaContents(html, "og:video"),
    ...extractAllMetaContents(html, "twitter:player:stream"),
  ];
  const rawImages = [
    ...extractAllMetaContents(html, "og:image:secure_url"),
    ...extractAllMetaContents(html, "og:image"),
    ...extractAllMetaContents(html, "twitter:image"),
  ];
  const rawAudio = extractMetaContent(html, "og:audio:secure_url") || extractMetaContent(html, "og:audio:url") || extractMetaContent(html, "og:audio");

  const videoUrls = [...new Set(rawVideos.map((v) => resolveAbsoluteUrl(v, proxyUrl)).filter(Boolean))].filter((url) => !BAD_MEDIA_URL_RE.test(url));
  const imageUrls = [...new Set(rawImages.map((img) => resolveAbsoluteUrl(img, proxyUrl)).filter(Boolean))].filter((url) => !BAD_MEDIA_URL_RE.test(url));
  const audioUrl = resolveAbsoluteUrl(rawAudio, proxyUrl);

  if (videoUrls.length === 0 && (target.isReel || imageUrls.length === 0)) return null;

  const ogTitle = extractMetaContent(html, "og:title") || extractMetaContent(html, "twitter:title");
  const ogDesc = extractMetaContent(html, "og:description") || extractMetaContent(html, "twitter:description");
  const combinedMeta = `${ogTitle}\n${ogDesc}`;
  const expectedSlideCount = parseInstagramSlideCount(combinedMeta);
  const stats = parseInstagramStats(combinedMeta);
  const rawAuthor = cleanInstagramAuthor(ogTitle);
  const author = /^(?:[a-z]{0,3}instagram|fxig|instafix)$/i.test(rawAuthor) ? "" : rawAuthor;
  const authorHandle = extractInstagramHandle(ogTitle, ogDesc, canonicalUrl || target.originalUrl);
  const caption = cleanInstagramCaption(ogDesc);
  const createdAt = extractInstagramDate(html, ogDesc);
  const sensitive = extractInstagramSensitive(html, combinedMeta);

  let score = videoUrls.length > 0 ? 120 : imageUrls.length > 1 ? 95 + Math.min(imageUrls.length, MAX_IG_CAROUSEL) * 5 : 50;
  if (expectedSlideCount && expectedSlideCount > 1) score += 10;
  if (audioUrl) score += 10;
  if (stats) score += 15;
  if (caption) score += 10;
  if (author) score += 5;
  if (createdAt) score += 5;

  return {
    score,
    author,
    authorHandle,
    caption,
    stats,
    expectedSlideCount,
    audioUrl,
    createdAt,
    sensitive,
    canonicalUrl,
    videoUrls: videoUrls.slice(0, MAX_IG_CAROUSEL),
    imageUrls: imageUrls.slice(0, MAX_IG_CAROUSEL),
    proxyUrl,
    proxyHost: host,
  };
}

async function probeInstagramCarouselSlides(proxyUrl, firstItem, expectedCount, { startIndex = 1, extraSeenUrls = [] } = {}) {
  if (expectedCount === 1) return [firstItem];
  const maxIndex = expectedCount ? Math.min(expectedCount, MAX_IG_CAROUSEL) : MAX_IG_CAROUSEL;
  const entries = [{ idx: startIndex, item: firstItem }];
  const seenUrls = new Set([firstItem.url, ...extraSeenUrls.filter(Boolean)]);
  const batchSize = expectedCount ? 5 : 4;
  let rateLimited = false;

  const remaining = [];
  for (let i = 1; i <= maxIndex; i++) {
    if (i !== startIndex) remaining.push(i);
  }

  for (let offset = 0; offset < remaining.length && !rateLimited; offset += batchSize) {
    const indices = remaining.slice(offset, offset + batchSize);
    const settled = await Promise.allSettled(
      indices.map(async (idx) => {
        const u = new URL(proxyUrl);
        u.searchParams.set("img_index", String(idx));
        const res = await fetchWithTimeout(
          u.toString(),
          { headers: { "User-Agent": "TelegramBot (like TwitterBot)", Accept: "text/html" }, redirect: "follow" },
          3500
        );
        if (!res.ok) {
          discardBody(res);
          if (res.status === 403 || res.status === 429) rateLimited = true;
          return null;
        }
        const html = await res.text();
        const rawVid = extractMetaContent(html, "og:video:secure_url") || extractMetaContent(html, "og:video:url") || extractMetaContent(html, "og:video");
        const rawImg = extractMetaContent(html, "og:image:secure_url") || extractMetaContent(html, "og:image") || extractMetaContent(html, "twitter:image");
        const vidUrl = resolveAbsoluteUrl(rawVid, u.toString());
        const imgUrl = resolveAbsoluteUrl(rawImg, u.toString());
        if (vidUrl && !BAD_MEDIA_URL_RE.test(vidUrl)) return { idx, type: "video", url: vidUrl };
        if (imgUrl && !BAD_MEDIA_URL_RE.test(imgUrl)) return { idx, type: "photo", url: imgUrl };
        return null;
      })
    );

    const batchFound = settled.flatMap((r) => (r.status === "fulfilled" && r.value ? [r.value] : [])).sort((a, b) => a.idx - b.idx);
    let addedInBatch = 0;
    for (const found of batchFound) {
      if (!seenUrls.has(found.url)) {
        seenUrls.add(found.url);
        entries.push({ idx: found.idx, item: { type: found.type, url: found.url } });
        addedInBatch++;
      }
    }
    if (addedInBatch === 0 || (!expectedCount && addedInBatch < indices.length)) break;
  }

  return entries
    .sort((a, b) => a.idx - b.idx)
    .map((e) => e.item)
    .slice(0, MAX_IG_CAROUSEL);
}

async function validateInstagramCandidate(cand, target, signal) {
  const canProbeCarousel = !target.isReel && !target.isStory && !cand.direct && cand.expectedSlideCount !== 1;
  for (const vUrl of cand.videoUrls) {
    if (await validateMediaUrl(vUrl, "video", signal)) {
      const multiDirectVideos = cand.videoUrls.length > 1;
      return {
        ...cand,
        media: multiDirectVideos ? cand.videoUrls.map((url) => ({ type: "video", url })) : [{ type: "video", url: vUrl }],
        probeCarousel: canProbeCarousel && !multiDirectVideos,
        extraSeenUrls: cand.imageUrls.slice(0, 1),
      };
    }
  }
  if (!target.isReel && cand.imageUrls.length > 0 && (await validateMediaUrl(cand.imageUrls[0], "photo", signal))) {
    return {
      ...cand,
      media: cand.imageUrls.map((url) => ({ type: "photo", url })),
      probeCarousel: canProbeCarousel && cand.imageUrls.length === 1,
      extraSeenUrls: [],
    };
  }
  return null;
}

export function mergeInstagramCandidates(sorted) {
  const best = sorted[0];
  let author = "";
  let authorHandle = "";
  let caption = "";
  let audioUrl = "";
  let createdAt = "";
  let canonicalUrl = "";
  let expectedSlideCount = null;
  let sensitive = false;
  const statsList = [];

  for (const c of sorted) {
    if (!author && c.author) author = c.author;
    if (!authorHandle && c.authorHandle) authorHandle = c.authorHandle;
    if (c.caption && c.caption.length > caption.length) caption = c.caption;
    if (!audioUrl && c.audioUrl) audioUrl = c.audioUrl;
    if (!createdAt && c.createdAt) createdAt = c.createdAt;
    if (!canonicalUrl && c.canonicalUrl) canonicalUrl = c.canonicalUrl;
    if (c.expectedSlideCount && (!expectedSlideCount || c.expectedSlideCount > expectedSlideCount)) {
      expectedSlideCount = c.expectedSlideCount;
    }
    if (c.sensitive) sensitive = true;
    if (c.stats) statsList.push(c.stats);
  }

  return {
    ...best,
    author,
    authorHandle,
    caption,
    stats: mergeInstagramStats(statsList),
    audioUrl,
    createdAt,
    canonicalUrl,
    expectedSlideCount,
    sensitive,
  };
}

function captionForTranslation(caption) {
  const { main } = splitTrailingHashtags(caption);
  const prose = main
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/@[A-Za-z0-9._]{1,30}/g, " ")
    .replace(/#[\p{L}\p{N}_]+/gu, " ")
    .trim();
  const letters = prose.match(/\p{L}/gu) || [];
  return letters.length >= 4 ? main : "";
}

async function maybeTranslateCaption(caption) {
  if (!config.translateTo) return null;
  const textToTranslate = captionForTranslation(caption);
  if (!textToTranslate) return null;
  const res = await googleTranslateWithLang(textToTranslate, config.translateTo, { timeoutMs: 4000 });
  if (!res?.text || !res.sourceLang || !isTranslatedLang(res.sourceLang)) return null;
  return {
    text: res.text,
    sourceLang: res.sourceLang,
    sourceName: languageName(res.sourceLang),
  };
}

async function markSilentVideos(media, prober) {
  const hasVideo = media.some((m) => m.type === "video");
  if (!hasVideo) return media;
  return Promise.all(
    media.map(async (item) => {
      if (item.type !== "video") return item;
      const silent = await Promise.resolve(prober(item.url)).catch(() => false);
      return silent ? { ...item, type: "animation" } : item;
    })
  );
}

let igRecentWinners = [];

export function orderInstagramHosts(hosts, preferredHosts = []) {
  const validPreferred = (Array.isArray(preferredHosts) ? preferredHosts : []).filter((h) => hosts.includes(h));
  const recent = igRecentWinners.filter((h) => hosts.includes(h) && !validPreferred.includes(h));
  const rest = hosts.filter((h) => !validPreferred.includes(h) && !recent.includes(h));
  return [...validPreferred, ...recent, ...rest];
}

export async function fetchBestInstagramLocal(env, rawTarget, opts = {}) {
  const target = rawTarget?.isShare ? await resolveInstagramShareTarget(rawTarget) : rawTarget;
  const hosts = pickHealthyProxies(getInstagramProxies(env));
  const queue = orderInstagramHosts(hosts, opts.preferredHosts);
  const controller = new AbortController();
  const { signal } = controller;
  const usable = [];
  const checks = [];
  let markFirst;
  const firstUsable = new Promise((resolve) => (markFirst = resolve));

  const hasPriorWinner =
    (Array.isArray(opts.preferredHosts) && opts.preferredHosts.some((h) => hosts.includes(h))) ||
    (igRecentWinners.length > 0 && hosts.includes(igRecentWinners[0]));

  const runner = async (idx) => {
    // Give the winning mirror a short head start before waking backup mirrors.
    if (hasPriorWinner && idx > 0) {
      await new Promise((resolve) => {
        let onAbort = null;
        const timer = setTimeout(() => {
          if (onAbort) signal.removeEventListener("abort", onAbort);
          resolve();
        }, 250);
        onAbort = () => {
          clearTimeout(timer);
          resolve();
        };
        if (signal.aborted) {
          clearTimeout(timer);
          resolve();
        } else {
          signal.addEventListener("abort", onAbort, { once: true });
        }
      });
    }
    while (queue.length > 0 && !signal.aborted) {
      const host = queue.shift();
      const cand = await queryInstagramProxyRaw(target, host, signal).catch(() => null);
      if (!cand || signal.aborted) continue;
      checks.push(
        validateInstagramCandidate(cand, target, signal)
          .catch(() => null)
          .then((found) => {
            if (!found || signal.aborted) return;
            usable.push(found);
            markFirst();
          })
      );
    }
  };
  const runners = Array.from({ length: Math.min(IG_PARALLEL_MIRRORS, queue.length) }, (_, idx) => runner(idx));
  const allDone = Promise.all(runners).then(() => Promise.all(checks));

  await Promise.race([firstUsable, allDone]);
  const hasCompleteMeta = () =>
    usable.some((f) => f.author) && usable.some((f) => f.caption) && usable.some((f) => f.stats);
  if (usable.length > 0 && !hasCompleteMeta()) {
    let graceTimer;
    await Promise.race([allDone, new Promise((resolve) => (graceTimer = setTimeout(resolve, IG_GRACE_MS)))]);
    clearTimeout(graceTimer);
  }
  controller.abort();

  if (usable.length === 0) return null;
  const sorted = usable.sort((a, b) => b.score - a.score);
  const merged = mergeInstagramCandidates(sorted);
  igRecentWinners = [merged.proxyHost, ...igRecentWinners.filter((h) => h !== merged.proxyHost)];

  const rawMedia = merged.probeCarousel
    ? await probeInstagramCarouselSlides(merged.proxyUrl, merged.media[0], merged.expectedSlideCount, {
        startIndex: target.imgIndex || 1,
        extraSeenUrls: merged.extraSeenUrls,
      })
    : merged.media;

  const silentProber = opts.silentProber || checkSilentVideoCached;
  const [media, translation] = await Promise.all([
    markSilentVideos(rawMedia.slice(0, MAX_IG_CAROUSEL), silentProber),
    opts.translate === false ? Promise.resolve(null) : maybeTranslateCaption(merged.caption),
  ]);

  const finalOriginalUrl = merged.canonicalUrl || target.originalUrl;

  return {
    platform: "instagram",
    author: merged.author,
    ...(merged.authorHandle ? { authorHandle: merged.authorHandle } : {}),
    caption: merged.caption,
    ...(translation ? { translation } : {}),
    stats: merged.stats,
    audioUrl: merged.audioUrl,
    ...(merged.createdAt ? { created_at: merged.createdAt } : {}),
    ...(merged.sensitive ? { sensitive: true } : {}),
    ...(target.imgIndex ? { imgIndex: target.imgIndex } : {}),
    media,
    originalUrl: finalOriginalUrl,
    proxyUrl: merged.proxyUrl,
    proxyHost: merged.proxyHost,
  };
}
