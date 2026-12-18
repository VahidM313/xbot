import { DEFAULT_IG_PROXIES, REDDIT_PROXIES, config } from "../config.js";
import { globalRepo } from "../data/repos.js";
import { BAD_MEDIA_URL_RE, extractAllMetaContents, extractMetaContent, resolveAbsoluteUrl } from "../platforms/common/og.js";
import { cleanInstagramCaption, extractInstagramDate } from "../platforms/instagram/fetch.js";
import { parseInstagramTarget } from "../platforms/instagram/target.js";
import { parseRedditTarget } from "../platforms/reddit/target.js";
import { fetchXUser, parseSyndicationPosts } from "../platforms/x/feed.js";
import { normalizeXHandle } from "../platforms/x/target.js";
import { offload, offloadAvailable, slaveStatus } from "../slave/client.js";
import { discardBody, escapeHtml, fetchWithTimeout } from "../util.js";

const PROBE_TIMEOUT_MS = 5000;
const DEFAULT_X_STATUS_ID = "20";
const DEFAULT_X_HANDLE = "elonmusk";
const DEFAULT_X_FEED_HANDLES = ["sentdefender", "centcom"];
const DEFAULT_REDDIT_URL = "https://www.reddit.com/r/pics/comments/92dd8/test_post_please_ignore/";
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const STATE_ICONS = {
  ok: "✅",
  warn: "⚠️",
  fail: "❌",
  skip: "➖",
};

function shortError(err) {
  if (!err) return "error";
  if (err.name === "AbortError" || err.name === "TimeoutError") return "timeout";
  const msg = String(err.message || err).trim();
  if (/enotfound|dns/i.test(msg)) return "DNS error";
  if (/econnrefused/i.test(msg)) return "connection refused";
  if (/timed? ?out/i.test(msg)) return "timeout";
  return msg.slice(0, 48);
}

function httpHint(status) {
  if (status === 429) return "429 rate limit";
  if (status === 403) return "403 blocked";
  if (status === 401) return "401 unauthorized";
  if (status === 404) return "404 not found";
  if (status === 410) return "410 gone";
  if (status === 451) return "451 blocked";
  return `HTTP ${status}`;
}

function isCfChallenge(html) {
  return /<title>\s*(?:Just a moment|Attention Required)/i.test(String(html || ""));
}

async function timedProbe(fn) {
  const started = Date.now();
  try {
    const out = await fn();
    return { ...out, ms: Date.now() - started };
  } catch (err) {
    return { state: "fail", detail: shortError(err), ms: Date.now() - started };
  }
}

async function probeHttp(url, { method = "GET", headers = {}, body, timeoutMs = PROBE_TIMEOUT_MS, parse } = {}) {
  return timedProbe(async () => {
    const res = await fetchWithTimeout(url, { method, headers, body, redirect: "follow" }, timeoutMs);
    if (!res.ok) {
      discardBody(res);
      return { state: "fail", status: res.status, detail: httpHint(res.status) };
    }
    if (!parse) {
      discardBody(res);
      return { state: "ok", status: res.status, detail: String(res.status) };
    }
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (ct.startsWith("video/") || ct.startsWith("image/")) {
      discardBody(res);
      return parse(res, "", ct);
    }
    const text = await res.text();
    return parse(res, text, ct);
  });
}

function parseJsonSafe(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function getInstagramProxies(env) {
  const custom = String(env?.IG_PROXIES || "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter((h) => /^[a-z0-9.-]+$/.test(h));
  return custom.length > 0 ? custom : DEFAULT_IG_PROXIES;
}

async function probeX(env, { handle = null, statusId = null, includeSlave = true } = {}) {
  const cleanHandle = normalizeXHandle(handle) || null;
  const profileHandle = cleanHandle || DEFAULT_X_HANDLE;
  const feedHandles = cleanHandle ? [cleanHandle] : DEFAULT_X_FEED_HANDLES;
  const sid = statusId || DEFAULT_X_STATUS_ID;

  const statusProbe = probeHttp(`https://api.fxtwitter.com/2/status/${encodeURIComponent(sid)}`, {
    parse: (_res, text) => {
      const d = parseJsonSafe(text);
      const t = d?.status || d?.tweet;
      return t?.id ? { state: "ok", detail: "200" } : { state: "fail", detail: "empty status" };
    },
  });

  const profileProbe = probeHttp(`https://api.fxtwitter.com/2/profile/${encodeURIComponent(profileHandle)}`, {
    parse: (_res, text) => {
      const d = parseJsonSafe(text);
      return d?.user?.screen_name ? { state: "ok", detail: "200" } : { state: "fail", detail: "missing user" };
    },
  });

  const probeFxFeed = async (h) => {
    const parseFeed = (_res, text) => {
      const d = parseJsonSafe(text);
      if (Array.isArray(d?.results) && d.results.length > 0 && (d.code == null || d.code === 200)) {
        return { state: "ok", detail: `${d.results.length} posts` };
      }
      return { state: "fail", detail: d?.code ? `code ${d.code}` : "empty results" };
    };
    const direct = await probeHttp(`https://api.fxtwitter.com/2/profile/${encodeURIComponent(h)}/statuses?with_replies=true`, {
      timeoutMs: 8000,
      parse: parseFeed,
    });
    if (direct.state === "ok") return direct;
    const user = await fetchXUser(h).catch(() => null);
    if (user?.id) {
      const byId = await probeHttp(`https://api.fxtwitter.com/2/profile/id:${encodeURIComponent(user.id)}/statuses?with_replies=true`, {
        timeoutMs: 8000,
        parse: parseFeed,
      });
      if (byId.state === "ok") return { ...byId, detail: `${byId.detail} (via id)` };
    }
    return direct;
  };

  const feedProbes = Promise.all(
    feedHandles.map(async (h) => ({
      handle: h,
      res: await probeFxFeed(h),
    }))
  );

  const vxProbe = probeHttp(`https://api.vxtwitter.com/${encodeURIComponent(profileHandle)}`, {
    parse: (_res, text) => {
      const d = parseJsonSafe(text);
      return d?.screen_name ? { state: "ok", detail: "200" } : { state: "fail", detail: "invalid JSON" };
    },
  });

  const synProbe = probeHttp(
    `https://syndication.twitter.com/srv/timeline-profile/screen-name/${encodeURIComponent(profileHandle)}`,
    {
      headers: { "User-Agent": BROWSER_UA },
      parse: (_res, text) => {
        const posts = parseSyndicationPosts(text, profileHandle);
        if (!posts) return { state: "fail", detail: "no timeline data" };
        return posts.length > 0
          ? { state: "ok", detail: `200 (${posts.length} posts)` }
          : { state: "warn", detail: "200 (0 posts)" };
      },
    }
  );

  const slaveFeedProbe =
    includeSlave && offloadAvailable("feeds")
      ? timedProbe(async () => {
          const out = await offload(
            "feeds",
            { feeds: feedHandles.map((h) => ({ handle: h, withReplies: false, since: "0" })), maxAgeS: 86400 },
            8000
          );
          if (!out.ok) return { state: "fail", detail: "offload failed" };
          const feeds = out.result?.feeds || [];
          const okCount = feeds.filter((f) => Array.isArray(f?.posts) && f.posts.length > 0).length;
          if (okCount === feedHandles.length) return { state: "ok", detail: `${okCount}/${feedHandles.length} ok` };
          if (okCount > 0) return { state: "warn", detail: `${okCount}/${feedHandles.length} ok` };
          return { state: "fail", detail: `0/${feedHandles.length} ok` };
        })
      : null;

  const [statusRes, profileRes, feedResults, vxRes, synRes, slaveRes] = await Promise.all([
    statusProbe,
    profileProbe,
    feedProbes,
    vxProbe,
    synProbe,
    slaveFeedProbe,
  ]);

  const feedOk = feedResults.filter((x) => x.res.state === "ok").length;
  const maxFeedMs = Math.max(...feedResults.map((x) => x.res.ms || 0));
  let feedSummary;
  if (feedResults.length === 1) {
    feedSummary = { ...feedResults[0].res, label: `FxTwitter Feed (@${feedResults[0].handle})` };
  } else {
    const failedNotes = feedResults
      .filter((x) => x.res.state !== "ok")
      .map((x) => `${x.handle}: ${x.res.detail}`)
      .join(", ");
    const state = feedOk === feedResults.length ? "ok" : feedOk > 0 ? "warn" : "fail";
    const detail = `${feedOk}/${feedResults.length} ok${failedNotes ? ` (${failedNotes})` : ""}`;
    feedSummary = { state, detail, ms: maxFeedMs, label: "FxTwitter Feed" };
  }

  const items = [
    { label: `FxTwitter Status${statusId ? ` (${sid})` : ""}`, ...statusRes },
    { label: `FxTwitter Profile (@${profileHandle})`, ...profileRes },
    feedSummary,
    { label: `VxTwitter (@${profileHandle})`, ...vxRes },
    { label: `X Syndication (@${profileHandle})`, ...synRes },
  ];
  if (slaveRes) items.push({ label: "Vercel Feeds", ...slaveRes });

  return { title: "𝕏 X / Twitter", items };
}

function parseIgMirrorHtml(html, proxyUrl, isReel) {
  if (isCfChallenge(html)) return { state: "warn", detail: "CF challenge" };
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
  const videos = rawVideos.map((v) => resolveAbsoluteUrl(v, proxyUrl)).filter((u) => u && !BAD_MEDIA_URL_RE.test(u));
  const images = rawImages.map((v) => resolveAbsoluteUrl(v, proxyUrl)).filter((u) => u && !BAD_MEDIA_URL_RE.test(u));
  const ogTitle = extractMetaContent(html, "og:title");
  const ogDesc = extractMetaContent(html, "og:description") || extractMetaContent(html, "twitter:description");
  const extras = [];
  if (cleanInstagramCaption(ogDesc)) extras.push("cap");
  if (/likes?|comments?|views?|plays?|❤️|💬|👁/i.test(`${ogTitle} ${ogDesc}`)) extras.push("stats");
  if (extractInstagramDate(html, ogDesc)) extras.push("date");
  if (extractMetaContent(html, "og:audio:secure_url") || extractMetaContent(html, "og:audio")) extras.push("audio");
  const suffix = extras.length ? `, ${extras.join("+")}` : "";

  if (videos.length > 0) return { state: "ok", detail: `200 (${videos.length} video${suffix})` };
  if (!isReel && images.length > 0) return { state: "ok", detail: `200 (${images.length} photo${suffix})` };
  return { state: "fail", detail: ogTitle ? `200 (${ogTitle.slice(0, 32)})` : "200 (no media)" };
}

async function probeIgSampleUrl(label, rawUrl, hosts) {
  const sampleTarget = parseInstagramTarget(rawUrl);
  if (!sampleTarget) return { label, state: "warn", detail: "invalid URL", ms: null };
  return timedProbe(async () => {
    let bestDetail = "no media";
    let okCount = 0;
    await Promise.all(
      hosts.slice(0, 3).map(async (host) => {
        const u = new URL(sampleTarget.originalUrl);
        u.hostname = host;
        const res = await fetchWithTimeout(
          u.toString(),
          { headers: { "User-Agent": "TelegramBot (like TwitterBot)", Accept: "text/html" }, redirect: "follow" },
          PROBE_TIMEOUT_MS
        ).catch(() => null);
        if (!res || !res.ok) {
          discardBody(res);
          return;
        }
        const ct = (res.headers.get("content-type") || "").toLowerCase();
        if (ct.startsWith("video/") || ct.startsWith("image/")) {
          discardBody(res);
          okCount++;
          if (bestDetail === "no media") bestDetail = `${host} (${ct.split("/")[0]})`;
          return;
        }
        const text = await res.text().catch(() => "");
        const parsed = parseIgMirrorHtml(text, u.toString(), sampleTarget.isReel);
        if (parsed.state === "ok") {
          okCount++;
          if (bestDetail === "no media") bestDetail = `${host} ${parsed.detail.replace(/^200\s*/, "")}`;
        }
      })
    );
    if (okCount === 0) return { state: "fail", detail: bestDetail };
    return { state: okCount >= 2 ? "ok" : "warn", detail: `${okCount}/${Math.min(hosts.length, 3)} ok · ${bestDetail}` };
  });
}

async function probeInstagram(env, { target = null, includeSlave = true } = {}) {
  const baseHosts = getInstagramProxies(env);
  const persistedOrder = await globalRepo.getIgMirrorOrder(env).catch(() => []);
  const hosts = [
    ...persistedOrder.filter((h) => baseHosts.includes(h)),
    ...baseHosts.filter((h) => !persistedOrder.includes(h)),
  ];
  const mirrorChecks = await Promise.all(
    hosts.map(async (host) => {
      if (target?.originalUrl) {
        const u = new URL(target.originalUrl);
        u.hostname = host;
        const proxyUrl = u.toString();
        const res = await probeHttp(proxyUrl, {
          headers: { "User-Agent": "TelegramBot (like TwitterBot)", Accept: "text/html" },
          parse: (_r, text, ct) => {
            if (ct.startsWith("video/") || ct.startsWith("image/")) {
              return { state: "ok", detail: `200 (${ct.split("/")[0]})` };
            }
            return parseIgMirrorHtml(text, proxyUrl, Boolean(target.isReel));
          },
        });
        return { label: host, ...res };
      }

      const res = await probeHttp(`https://${host}/`, {
        headers: { "User-Agent": "TelegramBot (like TwitterBot)", Accept: "text/html" },
        parse: (_r, text) => {
          if (isCfChallenge(text)) return { state: "warn", detail: "CF challenge" };
          return text.trim().length > 0 ? { state: "ok", detail: "200" } : { state: "warn", detail: "200 (empty)" };
        },
      });
      return { label: host, ...res };
    })
  );

  const items = [...mirrorChecks];

  if (!target) {
    const sampleConfigs = [
      ["Sample Reel", env?.HEALTH_IG_REEL_URL],
      ["Sample Carousel", env?.HEALTH_IG_CAROUSEL_URL],
      ["Sample Story", env?.HEALTH_IG_STORY_URL],
    ].filter(([, url]) => Boolean(url));
    if (sampleConfigs.length > 0) {
      const sampleResults = await Promise.all(
        sampleConfigs.map(([label, url]) => probeIgSampleUrl(label, url, hosts).then((r) => ({ label, ...r })))
      );
      items.push(...sampleResults);
    }
  }

  if (target && includeSlave && offloadAvailable("instagram")) {
    const slaveRes = await timedProbe(async () => {
      const out = await offload("instagram", { target, igProxies: env?.IG_PROXIES || "", preferredHosts: persistedOrder }, 8000);
      if (!out.ok) return { state: "fail", detail: "offload failed" };
      if (!out.result) return { state: "fail", detail: "no media" };
      return { state: "ok", detail: out.result.proxyHost || "resolved" };
    });
    items.push({ label: "Vercel IG", ...slaveRes });
  }

  const notes = [];
  if (persistedOrder.length > 0) notes.push(`Saved order: ${persistedOrder.slice(0, 3).join(" → ")}`);
  if (!target) notes.push("Tip: pass an IG post/reel/story URL (/health <ig_url>) to test media extraction.");

  return {
    title: "📷 Instagram",
    items,
    note: notes.join(" · "),
  };
}

async function probeRedditOAuth(env, cleanPath) {
  if (!env?.REDDIT_CLIENT_ID || !env?.REDDIT_CLIENT_SECRET) {
    return { state: "skip", detail: "not configured", ms: null };
  }
  return timedProbe(async () => {
    const creds = btoa(`${env.REDDIT_CLIENT_ID}:${env.REDDIT_CLIENT_SECRET}`);
    const tokRes = await fetchWithTimeout(
      "https://www.reddit.com/api/v1/access_token",
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${creds}`,
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": config.redditUserAgent,
        },
        body: "grant_type=client_credentials",
      },
      PROBE_TIMEOUT_MS
    );
    if (!tokRes.ok) {
      discardBody(tokRes);
      return { state: "fail", detail: `token ${httpHint(tokRes.status)}` };
    }
    const tokData = await tokRes.json().catch(() => null);
    if (!tokData?.access_token) return { state: "fail", detail: "no token" };

    const apiRes = await fetchWithTimeout(
      `https://oauth.reddit.com${cleanPath}.json?limit=1&raw_json=1`,
      {
        headers: {
          Authorization: `Bearer ${tokData.access_token}`,
          "User-Agent": config.redditUserAgent,
        },
      },
      PROBE_TIMEOUT_MS
    );
    if (!apiRes.ok) {
      discardBody(apiRes);
      return { state: "fail", detail: httpHint(apiRes.status) };
    }
    const data = await apiRes.json().catch(() => null);
    return Array.isArray(data) && data[0]?.data?.children?.[0]?.data
      ? { state: "ok", detail: "200" }
      : { state: "fail", detail: "invalid JSON" };
  });
}

async function probeReddit(env, { target = null, includeSlave = true } = {}) {
  const rdTarget = target || parseRedditTarget(DEFAULT_REDDIT_URL);
  const parsed = new URL(rdTarget.originalUrl);
  const cleanPath = parsed.pathname.replace(/\/+$/, "");

  const oauthProbe = probeRedditOAuth(env, cleanPath);
  const jsonProbe = probeHttp(`https://www.reddit.com${cleanPath}.json?limit=1&raw_json=1`, {
    headers: { "User-Agent": config.redditUserAgent },
    parse: (_r, text) => {
      const data = parseJsonSafe(text);
      return Array.isArray(data) && data[0]?.data?.children?.[0]?.data
        ? { state: "ok", detail: "200" }
        : { state: "fail", detail: "invalid JSON" };
    },
  });

  const mirrorProbes = Promise.all(
    REDDIT_PROXIES.map(async (host) => {
      const u = new URL(rdTarget.originalUrl);
      u.hostname = host;
      const res = await probeHttp(u.toString(), {
        headers: { "User-Agent": "TelegramBot (like TwitterBot)", Accept: "text/html" },
        parse: (_r, text) => {
          if (isCfChallenge(text)) return { state: "warn", detail: "CF challenge" };
          const hasOg = Boolean(
            extractMetaContent(text, "og:title") ||
              extractMetaContent(text, "og:description") ||
              extractMetaContent(text, "og:image") ||
              extractMetaContent(text, "og:video")
          );
          return hasOg ? { state: "ok", detail: "200" } : { state: "warn", detail: "200 (empty OG)" };
        },
      });
      return { label: host, ...res };
    })
  );

  const slaveProbe =
    includeSlave && offloadAvailable("reddit")
      ? timedProbe(async () => {
          const out = await offload("reddit", { target: rdTarget }, 8000);
          if (!out.ok) return { state: "fail", detail: "offload failed" };
          if (!out.result) return { state: "fail", detail: "unresolved" };
          const via = out.result.bestProxy?.proxyHost ? `proxy: ${out.result.bestProxy.proxyHost}` : out.result.kind || "ok";
          return { state: "ok", detail: via };
        })
      : null;

  const [oauthRes, jsonRes, mirrorResults, slaveRes] = await Promise.all([
    oauthProbe,
    jsonProbe,
    mirrorProbes,
    slaveProbe,
  ]);

  const items = [
    { label: "Reddit OAuth", ...oauthRes },
    { label: "Reddit JSON", ...jsonRes },
    ...mirrorResults,
  ];
  if (slaveRes) items.push({ label: "Vercel Reddit", ...slaveRes });

  return { title: "🤖 Reddit", items };
}

export async function runHealthChecks(env, { platforms = ["x", "ig", "reddit"], handle = null, target = null } = {}) {
  const set = new Set(platforms);
  const jobs = [];
  if (set.has("x")) jobs.push(probeX(env, { handle, statusId: target?.platform === "x" ? target.id : null }));
  if (set.has("ig")) jobs.push(probeInstagram(env, { target: target?.platform === "instagram" ? target : null }));
  if (set.has("reddit")) jobs.push(probeReddit(env, { target: target?.platform === "reddit" ? target : null }));
  const sections = await Promise.all(jobs);
  const slave = slaveStatus();
  return { sections, slave };
}

export function formatHealthReport({ sections, slave }) {
  const lines = [];
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i];
    if (i > 0) lines.push("");
    lines.push(`<b>${escapeHtml(s.title)}</b>`);
    for (const item of s.items) {
      const icon = STATE_ICONS[item.state] || "•";
      const timing = typeof item.ms === "number" ? ` · ${item.ms}ms` : "";
      lines.push(`${icon} <b>${escapeHtml(item.label)}:</b> <code>${escapeHtml(item.detail)}${timing}</code>`);
    }
    if (s.note) lines.push(`<i>${escapeHtml(s.note)}</i>`);
  }

  if (slave?.configured) {
    lines.push("");
    lines.push(`<i>Vercel Slave: ${escapeHtml(slave.state)}</i>`);
  }
  return lines;
}
