import { MAX_BINARY_UPLOAD_BYTES, applyConfig } from "../config.js";
import { SOURCES } from "../features/prices/catalog.js";
import { fetchAllPriceSources, fetchTgjuHistory } from "../features/prices/sources.js";
import { isSilentVideo } from "../platforms/common/media.js";
import { resolveInstagram } from "../platforms/instagram/service.js";
import { resolveReddit } from "../platforms/reddit/service.js";
import { buildStreamingMultipart, mediaFileName } from "../platforms/telegram/render.js";
import { compareIds, fetchOwnPosts, slimFeed } from "../platforms/x/feed.js";
import { checkSilentVideo } from "../platforms/x/media.js";
import { resolveX } from "../platforms/x/service.js";

const MAX_FEEDS = 50;
const FEED_BATCH_CONCURRENCY = 10;
const MAX_SILENT_URLS = 20;
const UPLOAD_BUDGET_MS = 50_000;
const SILENT_MAX_DURATION_S = 60;
const SLAVE_PRICE_CACHE_MS = 60_000;
let slavePriceCache = { ts: 0, result: null };

export class JobError extends Error {}

export async function runJob(body) {
  switch (body?.job) {
    case "feeds":
      return feedsJob(body);
    case "silent":
      return silentJob(body);
    case "instagram":
      return instagramJob(body);
    case "reddit":
      return redditJob(body);
    case "xResolve":
      return xResolveJob(body);
    case "upload":
      return uploadJob(body);
    case "prices":
      return pricesJob(body);
    case "priceWeeks":
      return priceWeeksJob(body);
    default:
      throw new JobError(`unknown job ${JSON.stringify(body?.job)}`);
  }
}

async function feedsJob({ feeds, maxAgeS, nowS: at }) {
  if (!Array.isArray(feeds) || feeds.length > MAX_FEEDS) throw new JobError("feeds: a list of at most 50");
  const nowS = Number.isFinite(Number(at)) && Number(at) > 0 ? Number(at) : Math.floor(Date.now() / 1000);
  const age = Number(maxAgeS) > 0 ? Number(maxAgeS) : 24 * 3600;
  const out = new Array(feeds.length).fill(null);
  for (let i = 0; i < feeds.length; i += FEED_BATCH_CONCURRENCY) {
    const slice = feeds.slice(i, i + FEED_BATCH_CONCURRENCY);
    const batch = await Promise.all(
      slice.map(async (f) => {
        const handle = String(f?.handle || "").toLowerCase();
        if (!/^[a-z0-9_]{1,15}$/.test(handle)) return null;
        const feed = await fetchOwnPosts(handle, Boolean(f.withReplies)).catch(() => null);
        if (!feed) return null;
        const since = String(f.since || "0");
        return { posts: slimFeed(feed.posts || feed, { since, liked: Boolean(f.liked), maxAgeS: age, nowS }), since };
      })
    );
    for (let j = 0; j < batch.length; j++) out[i + j] = batch[j];
  }

  const urls = new Set();
  for (const feed of out) {
    for (const p of feed?.posts || []) {
      if (compareIds(p.id, feed.since) <= 0) continue;
      for (const node of [p, p.quote]) {
        for (const v of node?.media?.videos || []) {
          const gif = String(v?.type || "").toLowerCase() === "gif" || /\/tweet_video\//i.test(String(v?.url || ""));
          if (v?.url && !gif && (!Number.isFinite(v.duration) || v.duration <= SILENT_MAX_DURATION_S)) urls.add(v.url);
        }
      }
    }
  }
  const list = [...urls].slice(0, MAX_SILENT_URLS);
  const results = await Promise.all(list.map((u) => checkSilentVideo(u).catch(() => false)));
  return {
    feeds: out.map((f) => (f ? { posts: f.posts } : null)),
    silent: Object.fromEntries(list.map((u, i) => [u, results[i]])),
  };
}

async function silentJob({ urls }) {
  if (!Array.isArray(urls) || urls.length > MAX_SILENT_URLS) throw new JobError("silent: a list of at most 20 URLs");
  return Promise.all(urls.map((u) => (/^https:\/\//i.test(String(u)) ? isSilentVideo(String(u)) : false)));
}

async function instagramJob({ target, igProxies }) {
  if (!target || typeof target.originalUrl !== "string") throw new JobError("instagram: no target");
  return resolveInstagram({ IG_PROXIES: String(igProxies || "") }, target, { skipOffload: true });
}

async function redditJob({ target }) {
  if (!target || typeof target.originalUrl !== "string") throw new JobError("reddit: no target");
  const env = {
    REDDIT_CLIENT_ID: process.env?.REDDIT_CLIENT_ID,
    REDDIT_CLIENT_SECRET: process.env?.REDDIT_CLIENT_SECRET,
  };
  return resolveReddit(env, target, { skipOffload: true });
}

async function xResolveJob({ target, opts }) {
  if (!target || !target.id) throw new JobError("xResolve: no target");
  if (opts?.cfg) applyConfig(opts.cfg);
  return resolveX(target, { ...(opts || {}), skipOffload: true });
}

async function pricesJob({ sources, nowMs, plan = null }) {
  if (sources && (!Array.isArray(sources) || sources.some((s) => !(s in SOURCES)))) {
    throw new JobError(`prices: sources must be from ${Object.keys(SOURCES).join(", ")}`);
  }
  const at = Number(nowMs) > 0 ? Number(nowMs) : Date.now();
  if (!plan && slavePriceCache.result && at - slavePriceCache.ts < SLAVE_PRICE_CACHE_MS) {
    return slavePriceCache.result;
  }
  const res = await fetchAllPriceSources(at, { plan });
  const prev = slavePriceCache.result || {};
  const merged = plan
    ? {
        tgju: { ...(prev.tgju || {}), ...(res.tgju || {}) },
        isig: { ...(prev.isig || {}), ...(res.isig || {}) },
        alch: { ...(prev.alch || {}), ...(res.alch || {}) },
        yh: { ...(prev.yh || {}), ...(res.yh || {}) },
        aaa: { ...(prev.aaa || {}), ...(res.aaa || {}) },
      }
    : res;
  slavePriceCache = { ts: at, result: merged };
  return merged;
}

async function priceWeeksJob({ keys, length }) {
  if (!Array.isArray(keys) || keys.length === 0) throw new JobError("priceWeeks: keys array required");
  return fetchTgjuHistory(keys.slice(0, 40), Number(length) || 400);
}

async function uploadJob({ botToken, endpoint, field, fields, item, maxBytes }) {
  if (!/^\d+:[\w-]+$/.test(String(botToken || ""))) throw new JobError("upload: no bot token");
  if (!["sendVideo", "sendAnimation", "sendPhoto"].includes(endpoint)) throw new JobError("upload: wrong endpoint");
  if (!/^https?:\/\//i.test(String(item?.url || "")) || !fields || typeof fields !== "object") {
    throw new JobError("upload: no file or fields");
  }
  const limit = Math.min(Number(maxBytes) || MAX_BINARY_UPLOAD_BYTES, MAX_BINARY_UPLOAD_BYTES);
  const limitLabel = `${Math.round(limit / 1048576)} MB`;
  const signal = AbortSignal.timeout(UPLOAD_BUDGET_MS);

  let media;
  let ct;
  let known = null;
  try {
    media = await fetch(item.url, {
      headers: { "User-Agent": "TelegramBot (like TwitterBot)" },
      redirect: "follow",
      signal,
    });
    if (!media.ok) {
      media.body?.cancel().catch(() => {});
      return { messageId: null, error: `HTTP ${media.status}`, stage: "source" };
    }
    const lenHeader = Number(media.headers.get("content-length"));
    known = Number.isFinite(lenHeader) && lenHeader > 0 ? lenHeader : null;
    if (known !== null && known > limit) {
      media.body?.cancel().catch(() => {});
      return { messageId: null, error: `File exceeds ${limitLabel} upload limit`, stage: "telegram" };
    }
    ct = (media.headers.get("content-type") || "").toLowerCase();
    if (ct.startsWith("text/html") || !media.body) {
      media.body?.cancel().catch(() => {});
      return { messageId: null, error: "Proxy returned HTML instead of media", stage: "source" };
    }
  } catch (err) {
    return { messageId: null, error: err?.message || "Download failed", stage: "source" };
  }

  try {
    const multipart = buildStreamingMultipart(fields, field, mediaFileName(item, ct), ct || "application/octet-stream", media.body, limit);
    const headers = { "Content-Type": multipart.contentType };
    if (known !== null) headers["Content-Length"] = String(known + multipart.overhead);
    const res = await fetch(`https://api.telegram.org/bot${botToken}/${endpoint}`, {
      method: "POST",
      headers,
      body: multipart.stream,
      duplex: "half",
      signal,
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data?.ok && data.result?.message_id) {
      return { messageId: data.result.message_id, message: { message_id: data.result.message_id } };
    }
    return { messageId: null, error: data?.description || `Telegram HTTP ${res.status}`, stage: "telegram" };
  } catch (err) {
    return { messageId: null, error: err?.message || "Upload failed", stage: "telegram" };
  }
}
