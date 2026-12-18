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

async function instagramJob({ target, igProxies, preferredHosts }) {
  if (!target || typeof target.originalUrl !== "string") throw new JobError("instagram: no target");
  return resolveInstagram(
    { IG_PROXIES: String(igProxies || "") },
    target,
    { skipOffload: true, ...(Array.isArray(preferredHosts) ? { preferredHosts } : {}) }
  );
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

const MAX_UPLOAD_REDIRECTS = 5;

function isPrivateIpv4(host) {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const o = m.slice(1).map(Number);
  if (o.some((n) => n > 255)) return true;
  const [a, b] = o;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isBlockedHostname(rawHost) {
  const host = String(rawHost || "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".localdomain")) {
    return true;
  }
  if (/^0x[0-9a-f]+$/i.test(host) || /^\d+$/.test(host)) return true;
  if (isPrivateIpv4(host)) return true;
  if (host.includes(":")) {
    if (host === "::" || host === "::1" || host.startsWith("fe8") || host.startsWith("fe9") || host.startsWith("fea") || host.startsWith("feb") || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("ff")) {
      return true;
    }
    const mappedV4 = host.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i);
    if (mappedV4) return isPrivateIpv4(mappedV4[1]);
    if (host.startsWith("::ffff:")) return true;
  }
  return false;
}

export function assertSafeMediaUrl(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl || ""));
  } catch {
    throw new JobError("upload: invalid media URL");
  }
  if (u.protocol !== "https:") throw new JobError("upload: media URL must use https");
  if (u.username || u.password) throw new JobError("upload: credentials in media URL are not allowed");
  if (isBlockedHostname(u.hostname)) throw new JobError("upload: blocked media host");
  return u.toString();
}

async function fetchSafeMedia(initialUrl, signal) {
  let current = assertSafeMediaUrl(initialUrl);
  for (let hop = 0; hop <= MAX_UPLOAD_REDIRECTS; hop++) {
    const res = await fetch(current, {
      headers: { "User-Agent": "TelegramBot (like TwitterBot)" },
      redirect: "manual",
      signal,
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      res.body?.cancel().catch(() => {});
      if (!loc || hop === MAX_UPLOAD_REDIRECTS) {
        return { res: null, error: "Too many redirects" };
      }
      const next = new URL(loc, current).toString();
      current = assertSafeMediaUrl(next);
      continue;
    }
    return { res, error: null };
  }
  return { res: null, error: "Too many redirects" };
}

async function uploadJob({ botToken, endpoint, field, fields, item, maxBytes }) {
  const token = String(process.env?.BOT_TOKEN || botToken || "").trim();
  if (!/^\d+:[\w-]+$/.test(token)) throw new JobError("upload: no bot token");
  if (!["sendVideo", "sendAnimation", "sendPhoto"].includes(endpoint)) throw new JobError("upload: wrong endpoint");
  if (!fields || typeof fields !== "object" || typeof item?.url !== "string") {
    throw new JobError("upload: no file or fields");
  }
  const safeUrl = assertSafeMediaUrl(item.url);
  const limit = Math.min(Number(maxBytes) || MAX_BINARY_UPLOAD_BYTES, MAX_BINARY_UPLOAD_BYTES);
  const limitLabel = `${Math.round(limit / 1048576)} MB`;
  const signal = AbortSignal.timeout(UPLOAD_BUDGET_MS);

  let media;
  let ct;
  let known = null;
  try {
    const fetched = await fetchSafeMedia(safeUrl, signal);
    if (!fetched.res) {
      return { messageId: null, error: fetched.error || "Download failed", stage: "source" };
    }
    media = fetched.res;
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
    if (err instanceof JobError) throw err;
    return { messageId: null, error: err?.message || "Download failed", stage: "source" };
  }

  try {
    const multipart = buildStreamingMultipart(fields, field, mediaFileName(item, ct), ct || "application/octet-stream", media.body, limit);
    const headers = { "Content-Type": multipart.contentType };
    if (known !== null) headers["Content-Length"] = String(known + multipart.overhead);
    const res = await fetch(`https://api.telegram.org/bot${token}/${endpoint}`, {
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
