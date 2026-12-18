import { GENERIC_USER_AGENT } from "../../config.js";
import { discardBody, fetchJson, fetchWithTimeout } from "../../util.js";
import { repliedToId } from "./fetch.js";

const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const USER_ID_CACHE_MAX = 500;
const userIdCache = new Map();

function rememberUserId(handle, id) {
  const h = String(handle || "").replace(/^@/, "").trim().toLowerCase();
  const uid = String(id || "").trim();
  if (!h || !/^\d+$/.test(uid)) return;
  userIdCache.delete(h);
  userIdCache.set(h, uid);
  if (userIdCache.size > USER_ID_CACHE_MAX) userIdCache.delete(userIdCache.keys().next().value);
}

export function clearUserIdCache() {
  userIdCache.clear();
}

export function seedUserIds(map) {
  if (!map || typeof map !== "object") return;
  for (const [h, id] of Object.entries(map)) rememberUserId(h, id);
}

export function exportUserIds() {
  return Object.fromEntries(userIdCache.entries());
}

export function isReplyToOther(post) {
  const to = post?.replying_to?.screen_name;
  return Boolean(repliedToId(post)) && Boolean(to) && to.toLowerCase() !== String(post?.author?.screen_name || "").toLowerCase();
}

export function parseSyndicationPosts(html, handle) {
  const m = String(html || "").match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return null;
  let data;
  try {
    data = JSON.parse(m[1]);
  } catch {
    return null;
  }
  const entries = data?.props?.pageProps?.timeline?.entries;
  if (!Array.isArray(entries)) return null;

  const out = [];
  for (const e of entries) {
    const t = e?.content?.tweet;
    if (!t?.id_str || t.retweeted_status) continue;
    const sn = String(t.user?.screen_name || "").toLowerCase();
    if (sn !== handle) continue;
    const ts = t.created_at ? Math.floor(Date.parse(t.created_at) / 1000) : 0;
    const mediaList = Array.isArray(t.extended_entities?.media) ? t.extended_entities.media : [];
    const photos = mediaList.filter((x) => x.type === "photo").map((x) => ({ url: x.media_url_https || x.media_url, type: "photo" }));
    const videos = mediaList
      .filter((x) => x.type === "video" || x.type === "animated_gif")
      .map((x) => {
        const mp4 = (x.video_info?.variants || []).filter((v) => v.content_type === "video/mp4").sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
        return mp4 ? { url: mp4.url, type: x.type === "animated_gif" ? "gif" : "video" } : null;
      })
      .filter(Boolean);
    out.push({
      id: t.id_str,
      text: t.full_text || t.text || "",
      created_timestamp: Number.isFinite(ts) && ts > 0 ? ts : undefined,
      likes: Number(t.favorite_count || 0) || 0,
      author: { screen_name: t.user?.screen_name, name: t.user?.name },
      replying_to: t.in_reply_to_status_id_str
        ? { status: t.in_reply_to_status_id_str, screen_name: t.in_reply_to_screen_name || null }
        : null,
      ...(t.quoted_status_id_str ? { quote: { id: t.quoted_status_id_str } } : {}),
      ...(photos.length || videos.length ? { media: { photos, videos } } : {}),
    });
  }
  return out;
}

const FX_FEED_TIMEOUT_MS = 8000;

async function fetchFxProfileFeed(path, withRepliesParam = true, cursor = null) {
  const suffix = withRepliesParam ? "?with_replies=true" : "";
  const join = cursor ? `${suffix ? "&" : "?"}cursor=${encodeURIComponent(cursor)}` : "";
  const url = `https://api.fxtwitter.com/2/profile/${path}/statuses${suffix}${join}`;
  const d = await fetchJson(url, {}, FX_FEED_TIMEOUT_MS);
  return d && Array.isArray(d.results) && d.results.length > 0 && (d.code == null || d.code === 200) ? d : null;
}

export async function fetchOwnPosts(handle, withReplies = false) {
  const h = String(handle || "").replace(/^@/, "").trim().toLowerCase();
  if (!h) return null;

  const handlePath = encodeURIComponent(h);
  let uid = userIdCache.get(h) || null;
  let usedPath = uid ? `id:${uid}` : handlePath;
  let data = await fetchFxProfileFeed(usedPath, true);

  if (!data && uid) {
    data = await fetchFxProfileFeed(handlePath, true);
    if (data) usedPath = handlePath;
  }

  if (data) {
    const authorId = data.results.find((s) => String(s?.author?.screen_name || "").toLowerCase() === h && s.author?.id)?.author?.id;
    if (authorId) rememberUserId(h, authorId);
  } else {
    if (!uid) {
      const user = await fetchXUser(h);
      if (user?.id) {
        uid = String(user.id);
        usedPath = `id:${uid}`;
        data = await fetchFxProfileFeed(usedPath, true);
      }
    }
    if (!data && !withReplies) {
      const fallbackPath = uid ? `id:${uid}` : handlePath;
      data = await fetchFxProfileFeed(fallbackPath, false);
      if (data) usedPath = fallbackPath;
    }
  }

  const ownOf = (results) =>
    results.filter((s) => s?.id && String(s.author?.screen_name || "").toLowerCase() === h && !s.reposted_by);
  const visibleOf = (list) => list.filter((s) => !repliedToId(s) || (withReplies && isReplyToOther(s)));

  if (data) {
    let posts = visibleOf(ownOf(data.results));
    if (!withReplies && posts.length === 0 && data.cursor?.bottom && usedPath) {
      const page2 = await fetchFxProfileFeed(usedPath, true, data.cursor.bottom);
      if (page2) posts = visibleOf(ownOf([...data.results, ...page2.results]));
    }
    return { posts };
  }

  const res = await fetchWithTimeout(
    `https://syndication.twitter.com/srv/timeline-profile/screen-name/${encodeURIComponent(h)}`,
    { headers: { "User-Agent": BROWSER_UA } },
    5000
  ).catch(() => null);
  if (!res?.ok) {
    discardBody(res);
    return null;
  }
  const own = parseSyndicationPosts(await res.text().catch(() => ""), h);
  if (!own) return null;
  return { posts: visibleOf(own) };
}

export function slimFeed(posts, { since = "0", liked = false, maxAgeS, nowS }) {
  const newest = posts.reduce((a, p) => (compareIds(p.id, a) > 0 ? String(p.id) : a), "0");
  return posts.map((p) => {
    const young = !p.created_timestamp || nowS - p.created_timestamp <= maxAgeS;
    const keep = String(p.id) === newest || (young && (liked || compareIds(p.id, since) > 0));
    return keep ? p : { id: p.id, created_timestamp: p.created_timestamp };
  });
}

async function fetchUserEndpoint(url) {
  try {
    const res = await fetchWithTimeout(url, {
      headers: { "User-Agent": GENERIC_USER_AGENT, Accept: "application/json" },
    });
    if (!res.ok) {
      discardBody(res);
      return null;
    }
    const text = await res.text();
    const data = JSON.parse(text);
    const user = data?.user || data;
    if (!user?.screen_name && !user?.id) return null;
    // Preserve exact 64-bit numeric IDs (vxtwitter emits unquoted integers that overflow JS float53).
    const rawId = typeof user.id === "number" ? text.match(/"id"\s*:\s*(\d+)/)?.[1] : null;
    const id = rawId || (user.id != null ? String(user.id) : undefined);
    return id ? { ...user, id } : user;
  } catch {
    return null;
  }
}

export async function fetchXUser(handle) {
  const clean = String(handle || "").replace(/^@/, "").trim();
  if (!clean) return null;
  for (const url of [
    `https://api.vxtwitter.com/${encodeURIComponent(clean)}`,
    `https://api.fxtwitter.com/${encodeURIComponent(clean)}`,
    `https://api.fxtwitter.com/2/profile/${encodeURIComponent(clean)}`,
  ]) {
    const user = await fetchUserEndpoint(url);
    if (user?.screen_name || user?.id) {
      if (user.id) rememberUserId(user.screen_name || clean, user.id);
      return user;
    }
  }
  return null;
}

const X_EPOCH_MS = 1288834974657n;

export function snowflakeIdAt(ms = Date.now()) {
  const n = Number(ms);
  if (!Number.isFinite(n)) return "0";
  const delta = BigInt(Math.max(0, Math.floor(n))) - X_EPOCH_MS;
  return delta > 0n ? (delta << 22n).toString() : "0";
}

export function snowflakeTimeS(id) {
  try {
    const v = BigInt(id);
    if (v <= 0n) return 0;
    const ms = Number((v >> 22n) + X_EPOCH_MS);
    return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
  } catch {
    return 0;
  }
}

export function compareIds(a, b) {
  try {
    const x = BigInt(a);
    const y = BigInt(b);
    return x > y ? 1 : x < y ? -1 : 0;
  } catch {
    return String(a).localeCompare(String(b));
  }
}
