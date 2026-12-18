import { MAX_IG_CAROUSEL, REDDIT_PROXIES, TOP_REDDIT_COMMENTS, config } from "../../config.js";
import { fetchJson, fetchWithTimeout, discardBody, formatCount } from "../../util.js";
import { checkSilentVideoCached } from "../common/media.js";
import { BAD_MEDIA_URL_RE, extractAllMetaContents, extractMetaContent, resolveAbsoluteUrl } from "../common/og.js";
import { isProxyFailureStatus, pickHealthyProxies, recordProxyResult } from "../common/proxy-pool.js";

let cachedRedditToken = null;
let cachedRedditTokenExp = 0;

async function getRedditOAuthToken(env) {
  if (!env?.REDDIT_CLIENT_ID || !env?.REDDIT_CLIENT_SECRET) return null;
  if (cachedRedditToken && Date.now() < cachedRedditTokenExp) return cachedRedditToken;

  try {
    const creds = btoa(`${env.REDDIT_CLIENT_ID}:${env.REDDIT_CLIENT_SECRET}`);
    const res = await fetchWithTimeout("https://www.reddit.com/api/v1/access_token", {
      method: "POST",
      headers: {
        Authorization: `Basic ${creds}`,
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": config.redditUserAgent,
      },
      body: "grant_type=client_credentials",
    });
    if (!res.ok) {
      discardBody(res);
      return null;
    }
    const data = await res.json();
    if (data?.access_token) {
      cachedRedditToken = data.access_token;
      cachedRedditTokenExp = Date.now() + Math.max(60, (data.expires_in || 3600) - 60) * 1000;
      return cachedRedditToken;
    }
  } catch {
    return null;
  }
  return null;
}

async function resolveRedditShareUrl(url) {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    let res;
    try {
      res = await fetchWithTimeout(current, {
        method: "GET",
        redirect: "manual",
        headers: { "User-Agent": config.redditUserAgent },
      });
    } catch {
      return current;
    }
    const location = res.headers.get("location");
    await res.body?.cancel().catch(() => {});
    if (res.status < 300 || res.status >= 400 || !location) return current;
    current = new URL(location, current).toString();
    if (/\/comments\/[A-Za-z0-9]+/i.test(new URL(current).pathname)) return current;
  }
  return current;
}

export async function fetchRedditPostAndComments(env, target) {
  try {
    let canonicalUrl = target.originalUrl;
    if (/\/s\/[A-Za-z0-9]+/i.test(canonicalUrl) || canonicalUrl.includes("redd.it/")) {
      canonicalUrl = await resolveRedditShareUrl(canonicalUrl);
    }

    const parsed = new URL(canonicalUrl);
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    if (!/\/comments\/[A-Za-z0-9]+/i.test(cleanPath)) return { post: null, topComments: [] };

    const query = "?sort=top&limit=15&raw_json=1";
    const oauthToken = await getRedditOAuthToken(env);
    const data = oauthToken
      ? await fetchJson(`https://oauth.reddit.com${cleanPath}.json${query}`, {
          Authorization: `Bearer ${oauthToken}`,
          "User-Agent": config.redditUserAgent,
        })
      : await fetchJson(`https://www.reddit.com${cleanPath}.json${query}`, {
          "User-Agent": config.redditUserAgent,
        });

    if (!Array.isArray(data)) return { post: null, topComments: [] };

    const post = data[0]?.data?.children?.[0]?.data || null;
    const rawComments = data[1]?.data?.children || [];
    const topComments = rawComments
      .filter((c) => {
        if (c?.kind !== "t1" || !c.data) return false;
        const d = c.data;
        if (d.stickied) return false;
        if (!d.body || d.body === "[deleted]" || d.body === "[removed]") return false;
        if (String(d.author || "").toLowerCase() === "automoderator") return false;
        return true;
      })
      .map((c) => c.data)
      .sort((a, b) => (b.score || 0) - (a.score || 0))
      .slice(0, TOP_REDDIT_COMMENTS);

    return { post, topComments };
  } catch {
    return { post: null, topComments: [] };
  }
}

async function queryRedditProxy(target, host) {
  const u = new URL(target.originalUrl);
  u.hostname = host;
  const proxyUrl = u.toString();

  let res;
  try {
    res = await fetchWithTimeout(proxyUrl, {
      headers: { "User-Agent": "TelegramBot (like TwitterBot)", Accept: "text/html" },
      redirect: "follow",
    });
  } catch {
    recordProxyResult(host, false);
    return null;
  }
  if (!res.ok) {
    discardBody(res);
    if (isProxyFailureStatus(res.status)) recordProxyResult(host, false);
    return null;
  }
  recordProxyResult(host, true);

  const html = await res.text();
  const ogSite = extractMetaContent(html, "og:site_name");
  const ogTitle = extractMetaContent(html, "og:title") || extractMetaContent(html, "twitter:title");
  const ogDesc = extractMetaContent(html, "og:description") || extractMetaContent(html, "twitter:description");

  const rawVideos = [
    ...extractAllMetaContents(html, "og:video:secure_url"),
    ...extractAllMetaContents(html, "og:video:url"),
    ...extractAllMetaContents(html, "og:video"),
  ];
  const rawImages = [
    ...extractAllMetaContents(html, "og:image:secure_url"),
    ...extractAllMetaContents(html, "og:image"),
    ...extractAllMetaContents(html, "twitter:image"),
  ];

  const videoUrls = [...new Set(rawVideos.map((v) => resolveAbsoluteUrl(v, proxyUrl)).filter(Boolean))].filter((url) => !BAD_MEDIA_URL_RE.test(url));
  const imageUrls = [...new Set(rawImages.map((img) => resolveAbsoluteUrl(img, proxyUrl)).filter(Boolean))].filter((url) => !BAD_MEDIA_URL_RE.test(url));

  if (!ogTitle && !ogDesc && videoUrls.length === 0 && imageUrls.length === 0) return null;

  let subreddit = "";
  let author = "";
  let statsLine = "";
  if (ogSite) {
    const authorSub = ogSite.match(/(u\/[^\s]+)\s+on\s+(r\/[^\s-]+)/i);
    if (authorSub) {
      author = authorSub[1];
      subreddit = authorSub[2];
    }
    const nums = ogSite.match(/(\d[\d.,KMB]*)\s*\|\s*[^\d]*(\d[\d.,KMB]*)/i);
    if (nums) statsLine = `${nums[1]} Upvotes · ${nums[2]} Comments`;
  }

  let media = [];
  if (videoUrls.length > 0) {
    media = [{ type: "video", url: videoUrls[0] }];
  } else if (imageUrls.length > 0) {
    media = imageUrls.slice(0, MAX_IG_CAROUSEL).map((url) => ({
      type: /\.gif(?:\?|$)/i.test(url) ? "animation" : "photo",
      url,
    }));
  }

  let score = videoUrls.length > 0 ? 120 : media.length > 1 ? 90 + media.length * 2 : media.length === 1 ? 60 : 20;
  if (statsLine) score += 20;
  if (ogTitle) score += 10;
  if (ogDesc) score += 10;

  return { score, subreddit, author, title: ogTitle, body: ogDesc, statsLine, media, proxyUrl, proxyHost: host };
}

export async function fetchBestRedditProxy(target) {
  const settled = await Promise.allSettled(pickHealthyProxies(REDDIT_PROXIES).map((host) => queryRedditProxy(target, host)));
  return (
    settled
      .flatMap((r) => (r.status === "fulfilled" && r.value ? [r.value] : []))
      .sort((a, b) => b.score - a.score)[0] || null
  );
}

export function extractRedditMedia(post) {
  if (!post) return { media: [], isVideo: false, fallbackVideoUrl: null };
  const src =
    post.crosspost_parent_list?.[0] && !post.is_gallery && !post.is_video && !post.media?.reddit_video
      ? post.crosspost_parent_list[0]
      : post;

  const isVideo =
    Boolean(src.is_video) ||
    Boolean(src.media?.reddit_video) ||
    Boolean(src.secure_media?.reddit_video) ||
    src.post_hint === "hosted:video" ||
    src.post_hint === "rich:video";

  const redditVideo = src.secure_media?.reddit_video || src.media?.reddit_video || src.preview?.reddit_video_preview || null;
  const fallbackVideoUrl = redditVideo?.fallback_url || null;

  if (isVideo) {
    return {
      media: [],
      isVideo: true,
      videoIsGif: Boolean(redditVideo?.is_gif) || redditVideo?.has_audio === false,
      fallbackVideoUrl: fallbackVideoUrl ? fallbackVideoUrl.replace(/&amp;/g, "&") : null,
    };
  }

  const media = [];
  if (src.is_gallery && src.media_metadata && src.gallery_data?.items) {
    for (const item of src.gallery_data.items) {
      const meta = src.media_metadata[item.media_id];
      if (!meta || meta.status !== "valid") continue;
      if (meta.e === "AnimatedImage") {
        const mp4 = meta?.s?.mp4;
        const gif = meta?.s?.gif;
        if (mp4) media.push({ type: "animation", url: mp4.replace(/&amp;/g, "&") });
        else if (gif) media.push({ type: "animation", url: gif.replace(/&amp;/g, "&") });
      } else {
        const img = meta?.s?.u || meta?.s?.gif;
        if (img) media.push({ type: "photo", url: img.replace(/&amp;/g, "&") });
      }
    }
    return { media: media.slice(0, MAX_IG_CAROUSEL), isVideo: false, fallbackVideoUrl: null };
  }

  const mp4Variant = src.preview?.images?.[0]?.variants?.mp4?.source?.url;
  const gifVariant = src.preview?.images?.[0]?.variants?.gif?.source?.url;
  if (mp4Variant) return { media: [{ type: "animation", url: mp4Variant.replace(/&amp;/g, "&") }], isVideo: false, fallbackVideoUrl: null };
  if (gifVariant || (src.url && /\.gif(?:\?|$)/i.test(src.url))) {
    return { media: [{ type: "animation", url: (gifVariant || src.url).replace(/&amp;/g, "&") }], isVideo: false, fallbackVideoUrl: null };
  }

  if (src.post_hint === "image" && src.url) {
    media.push({ type: "photo", url: src.url.replace(/&amp;/g, "&") });
  } else if (src.preview?.images?.[0]?.source?.url && !src.is_self) {
    media.push({ type: "photo", url: src.preview.images[0].source.url.replace(/&amp;/g, "&") });
  }
  return { media: media.slice(0, MAX_IG_CAROUSEL), isVideo: false, fallbackVideoUrl: null };
}

export function formatRedditStats(post) {
  const parts = [];
  const score = formatCount(post.score);
  const comments = formatCount(post.num_comments);
  if (score !== null) parts.push(`${score} Upvotes`);
  if (comments !== null) parts.push(`${comments} Comments`);
  if (typeof post.upvote_ratio === "number") parts.push(`${Math.round(post.upvote_ratio * 100)}% Upvoted`);
  return parts.join(" · ");
}

export async function resolveRedditLocal(env, target) {
  const { post, topComments } = await fetchRedditPostAndComments(env, target);

  if (!post) {
    const bestProxy = await fetchBestRedditProxy(target);
    if (!bestProxy) return null;
    const proxyVideo = (bestProxy.media || []).find((m) => m.type === "video");
    if (proxyVideo && (await checkSilentVideoCached(proxyVideo.url))) {
      bestProxy.media = bestProxy.media.map((m) => (m === proxyVideo ? { ...m, type: "animation" } : m));
    }
    return { platform: "reddit", kind: "proxy", bestProxy, media: bestProxy.media || [], target };
  }

  const { media, isVideo, videoIsGif, fallbackVideoUrl } = extractRedditMedia(post);
  let bestProxy = null;
  let effectiveMedia = media;
  if (isVideo) {
    bestProxy = await fetchBestRedditProxy(target);
    if (bestProxy?.media?.length) effectiveMedia = bestProxy.media;
    else if (fallbackVideoUrl) effectiveMedia = [{ type: "video", url: fallbackVideoUrl }];
    if (videoIsGif) {
      effectiveMedia = effectiveMedia.map((m) => (m.type === "video" ? { ...m, type: "animation" } : m));
    }
  }
  return { platform: "reddit", kind: "api", post, topComments, bestProxy, media: effectiveMedia, target };
}
