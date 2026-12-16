import { fetchJson, fetchWithTimeout } from "../../util.js";
import { FX_ATTEMPTS, repliedToId } from "./fetch.js";

const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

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

export async function fetchOwnPosts(handle, withReplies = false) {
  const url = `https://api.fxtwitter.com/2/profile/${encodeURIComponent(handle)}/statuses${withReplies ? "?with_replies=true" : ""}`;
  let data = null;
  for (let attempt = 0; attempt < Math.min(FX_ATTEMPTS, 2) && !data; attempt++) {
    const d = await fetchJson(url);
    if (d && Array.isArray(d.results) && d.results.length > 0 && (d.code == null || d.code === 200)) data = d;
  }
  let own;
  if (data) {
    own = data.results.filter(
      (s) => s?.id && String(s.author?.screen_name || "").toLowerCase() === handle && !s.reposted_by
    );
  } else {
    const res = await fetchWithTimeout(
      `https://syndication.twitter.com/srv/timeline-profile/screen-name/${encodeURIComponent(handle)}`,
      { headers: { "User-Agent": BROWSER_UA } },
      5000
    ).catch(() => null);
    if (!res?.ok) {
      res?.body?.cancel().catch(() => {});
      return null;
    }
    own = parseSyndicationPosts(await res.text().catch(() => ""), handle);
    if (!own) return null;
  }
  return { posts: own.filter((s) => !repliedToId(s) || (withReplies && isReplyToOther(s))) };
}

export function slimFeed(posts, { since = "0", liked = false, maxAgeS, nowS }) {
  const newest = posts.reduce((a, p) => (compareIds(p.id, a) > 0 ? String(p.id) : a), "0");
  return posts.map((p) => {
    const young = !p.created_timestamp || nowS - p.created_timestamp <= maxAgeS;
    const keep = String(p.id) === newest || (young && (liked || compareIds(p.id, since) > 0));
    return keep ? p : { id: p.id, created_timestamp: p.created_timestamp };
  });
}

export async function fetchXUser(handle) {
  const clean = String(handle || "").replace(/^@/, "").trim();
  if (!clean) return null;
  for (const url of [
    `https://api.fxtwitter.com/${encodeURIComponent(clean)}`,
    `https://api.vxtwitter.com/${encodeURIComponent(clean)}`,
  ]) {
    const data = await fetchJson(url).catch(() => null);
    const user = data?.user || data;
    if (user?.screen_name || user?.id) return user;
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
