import { DEFAULT_IG_PROXIES, IG_GRACE_MS, IG_PARALLEL_MIRRORS, MAX_IG_CAROUSEL } from "../../config.js";
import { discardBody, fetchWithTimeout } from "../../util.js";
import { BAD_MEDIA_URL_RE, extractAllMetaContents, extractMetaContent, resolveAbsoluteUrl, validateMediaUrl } from "../common/og.js";
import { isProxyFailureStatus, pickHealthyProxies, recordProxyResult } from "../common/proxy-pool.js";

function getInstagramProxies(env) {
  const custom = String(env?.IG_PROXIES || "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter((h) => /^[a-z0-9.-]+$/.test(h));
  return custom.length > 0 ? custom : DEFAULT_IG_PROXIES;
}

const IG_STAT_EMOJI_RE = /[❤️❤♥🤍🖤💙💚💛💜🧡💬🗨👁👀▶▶️🔁🔄👍🖼️🖼📷📸🎬🎞📹🎥🎵🎶📊🔥\uFE0F]/gu;

function parseInstagramSlideCount(text) {
  if (!text) return null;
  const m = text.match(/(?:🖼️|🖼|📷|📸)\s*(\d{1,2})\b/u);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n >= 1 && n <= MAX_IG_CAROUSEL ? n : null;
}

function parseInstagramStats(text) {
  if (!text) return "";
  const parts = [];
  const likesMatch =
    text.match(/([0-9][0-9.,]*[KMB]?)\s*likes?\b/i) ||
    text.match(/(?:❤️|❤|♥|🤍|👍)\s*([0-9][0-9.,]*[KMB]?)/u);
  const commentsMatch =
    text.match(/([0-9][0-9.,]*[KMB]?)\s*comments?\b/i) ||
    text.match(/(?:💬|🗨️|🗨)\s*([0-9][0-9.,]*[KMB]?)/u);
  const viewsMatch =
    text.match(/([0-9][0-9.,]*[KMB]?)\s*(?:views?|plays?)\b/i) ||
    text.match(/(?:👁|👀|▶|▶️)\s*([0-9][0-9.,]*[KMB]?)/u);

  if (likesMatch) parts.push(`${likesMatch[1]} Likes`);
  if (commentsMatch) parts.push(`${commentsMatch[1]} Comments`);
  if (viewsMatch) parts.push(`${viewsMatch[1]} Views`);
  return parts.join(" · ");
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
    .replace(/\s*on Instagram.*$/i, "")
    .replace(/(?:❤️|❤|♥|🤍|👍|💬|🗨️|🗨|👁|👀|▶|▶️|🖼️|🖼|📷|📸)\s*[0-9][0-9.,]*[KMB]?/gu, "")
    .replace(/[0-9][0-9.,]*[KMB]?\s*(?:likes?|comments?|views?|plays?)\b/gi, "")
    .replace(IG_STAT_EMOJI_RE, "")
    .replace(/[\s·•|\-]+$/g, "")
    .replace(/^[\s·•|\-]+/g, "")
    .trim();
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

async function queryInstagramProxyRaw(target, host, signal = undefined) {
  const u = new URL(target.originalUrl);
  u.hostname = host;
  const proxyUrl = u.toString();

  let res;
  try {
    res = await fetchWithTimeout(proxyUrl, { headers: { "User-Agent": "TelegramBot (like TwitterBot)", Accept: "text/html" }, redirect: "follow", signal });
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

  const contentType = (res.headers.get("content-type") || "").toLowerCase();
  if (contentType.startsWith("video/") || contentType.startsWith("image/")) {
    discardBody(res);
    const isVideo = contentType.startsWith("video/");
    const mediaUrl = res.url || proxyUrl;
    if ((!isVideo && target.isReel) || BAD_MEDIA_URL_RE.test(mediaUrl)) return null;
    return {
      score: isVideo ? 100 : 30,
      author: "",
      caption: "",
      stats: "",
      expectedSlideCount: null,
      audioUrl: "",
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
  const caption = cleanInstagramCaption(ogDesc);

  let score = videoUrls.length > 0 ? 120 : imageUrls.length > 1 ? 95 + Math.min(imageUrls.length, MAX_IG_CAROUSEL) * 5 : 50;
  if (expectedSlideCount && expectedSlideCount > 1) score += 10;
  if (audioUrl) score += 10;
  if (stats) score += 15;
  if (caption) score += 10;
  if (author) score += 5;

  return {
    score,
    author,
    caption,
    stats,
    expectedSlideCount,
    audioUrl,
    videoUrls: videoUrls.slice(0, 3),
    imageUrls: imageUrls.slice(0, MAX_IG_CAROUSEL),
    proxyUrl,
    proxyHost: host,
  };
}

async function probeInstagramCarouselSlides(proxyUrl, firstItem, expectedCount) {
  if (expectedCount === 1) return [firstItem];
  const maxIndex = expectedCount ? Math.min(expectedCount, MAX_IG_CAROUSEL) : MAX_IG_CAROUSEL;
  const collected = [firstItem];
  const seenUrls = new Set([firstItem.url]);
  const batchSize = expectedCount ? 5 : 4;
  let rateLimited = false;

  for (let start = 2; start <= maxIndex && !rateLimited; start += batchSize) {
    const end = Math.min(start + batchSize - 1, maxIndex);
    const indices = [];
    for (let i = start; i <= end; i++) indices.push(i);

    const settled = await Promise.allSettled(
      indices.map(async (idx) => {
        const u = new URL(proxyUrl);
        u.searchParams.set("img_index", String(idx));
        const res = await fetchWithTimeout(u.toString(), { headers: { "User-Agent": "TelegramBot (like TwitterBot)", Accept: "text/html" }, redirect: "follow" }, 3500);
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
    for (const item of batchFound) {
      if (!seenUrls.has(item.url)) {
        seenUrls.add(item.url);
        collected.push({ type: item.type, url: item.url });
        addedInBatch++;
      }
    }
    if (addedInBatch === 0 || (!expectedCount && addedInBatch < indices.length)) break;
  }

  return collected.slice(0, MAX_IG_CAROUSEL);
}

async function validateInstagramCandidate(cand, target, signal) {
  for (const vUrl of cand.videoUrls) {
    if (await validateMediaUrl(vUrl, "video", signal)) {
      return { ...cand, media: [{ type: "video", url: vUrl }], probeCarousel: false };
    }
  }
  if (!target.isReel && cand.imageUrls.length > 0 && (await validateMediaUrl(cand.imageUrls[0], "photo", signal))) {
    return {
      ...cand,
      media: cand.imageUrls.map((url) => ({ type: "photo", url })),
      probeCarousel: cand.imageUrls.length === 1 && !cand.direct,
    };
  }
  return null;
}

let igRecentWinners = [];

export async function fetchBestInstagramLocal(env, target) {
  const hosts = pickHealthyProxies(getInstagramProxies(env));
  const queue = [...igRecentWinners.filter((h) => hosts.includes(h)), ...hosts.filter((h) => !igRecentWinners.includes(h))];
  const controller = new AbortController();
  const { signal } = controller;
  const usable = [];
  const checks = [];
  let markFirst;
  const firstUsable = new Promise((resolve) => (markFirst = resolve));

  const hasWinner = igRecentWinners.length > 0 && hosts.includes(igRecentWinners[0]);
  const runner = async (idx) => {
    // Give the last winning mirror a short head start before waking backup mirrors.
    if (hasWinner && idx > 0) {
      await new Promise((resolve) => {
        let onAbort = null;
        const timer = setTimeout(() => {
          if (onAbort) signal.removeEventListener("abort", onAbort);
          resolve();
        }, 250);
        onAbort = () => { clearTimeout(timer); resolve(); };
        if (signal.aborted) { clearTimeout(timer); resolve(); }
        else signal.addEventListener("abort", onAbort, { once: true });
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
  const complete = usable.some((f) => f.author && f.caption && f.stats);
  if (usable.length > 0 && !complete) {
    let graceTimer;
    await Promise.race([allDone, new Promise((resolve) => (graceTimer = setTimeout(resolve, IG_GRACE_MS)))]);
    clearTimeout(graceTimer);
  }
  controller.abort();

  if (usable.length === 0) return null;
  const best = usable.sort((a, b) => b.score - a.score)[0];
  igRecentWinners = [best.proxyHost, ...igRecentWinners.filter((h) => h !== best.proxyHost)];
  const media = best.probeCarousel
    ? await probeInstagramCarouselSlides(best.proxyUrl, best.media[0], best.expectedSlideCount)
    : best.media;

  return {
    platform: "instagram",
    author: best.author,
    caption: best.caption,
    stats: best.stats,
    audioUrl: best.audioUrl,
    media: media.slice(0, MAX_IG_CAROUSEL),
    originalUrl: target.originalUrl,
    proxyUrl: best.proxyUrl,
    proxyHost: best.proxyHost,
  };
}
