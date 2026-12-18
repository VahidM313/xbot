import { config } from "../../config.js";
import { primaryLang } from "../common/translate.js";
import { badgeOf } from "./target.js";
import { getTranslation, ownText } from "./translate.js";

const THEMES = new Set(["dark", "dim", "light"]);

export function cardTheme(args = []) {
  return args.map((a) => String(a).toLowerCase()).find((w) => THEMES.has(w)) || "dark";
}

function postDate(node) {
  const ts = node?.created_timestamp;
  const date = typeof ts === "number" ? new Date(ts * 1000) : node?.created_at ? new Date(node.created_at) : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

function fmt(date, options) {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: config.timezone, ...options }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...options }).format(date);
  }
}

function longDate(node) {
  const d = postDate(node);
  return d ? `${fmt(d, { hour: "numeric", minute: "2-digit" })} · ${fmt(d, { month: "short", day: "numeric", year: "numeric" })}` : "";
}

function shortDate(node) {
  const d = postDate(node);
  if (!d) return "";
  const sameYear = fmt(d, { year: "numeric" }) === fmt(new Date(), { year: "numeric" });
  return fmt(d, sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
}

const TOKEN_RE = /(https?:\/\/[^\s]+)|(@[A-Za-z0-9_]{1,15})|([#$][\p{L}\p{N}_]*\p{L}[\p{L}\p{N}_]*)/gu;

export function postTextSegments(node) {
  let text = getTranslation(node, { xOnly: true })?.text ?? ownText(node);
  const quoteId = node?.quote?.id ? String(node.quote.id) : "";
  if (quoteId) {
    text = text.replace(new RegExp(`\\s*https?://(?:[\\w.-]+)/[^\\s]*/status/${quoteId}[^\\s]*\\s*$`), "");
  }
  text = text.trim();
  const displays = new Map(
    (node?.raw_text?.facets || []).filter((f) => f?.type === "url" && f.replacement).map((f) => [f.replacement, f.display])
  );
  const out = [];
  const plain = (t) => {
    if (t) out.push({ t });
  };
  let at = 0;
  for (const m of text.matchAll(TOKEN_RE)) {
    plain(text.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[1]) {
      const url = m[1].replace(/[),.!?]+$/, "");
      at -= m[1].length - url.length;
      out.push({ t: displays.get(url) || shortUrl(url), link: true });
    } else {
      out.push({ t: m[0], link: true });
    }
  }
  plain(text.slice(at));
  return out;
}

function shortUrl(url) {
  const bare = url.replace(/^https?:\/\/(?:www\.)?/, "");
  return bare.length > 26 ? `${bare.slice(0, 25)}…` : bare;
}

function sizedPhoto(url) {
  try {
    const u = new URL(url);
    if (u.hostname === "pbs.twimg.com" && u.pathname.startsWith("/media/")) u.searchParams.set("name", "medium");
    return u.toString();
  } catch {
    return url;
  }
}

function mediaItems(node) {
  const all = node?.media?.all;
  const list = Array.isArray(all) && all.length > 0 ? all : [...(node?.media?.photos || []), ...(node?.media?.videos || [])];
  return list
    .map((m) => {
      const type = m?.type === "gif" ? "gif" : m?.type === "video" ? "video" : "photo";
      const src = type === "photo" ? sizedPhoto(m?.url) : m?.thumbnail_url;
      return src ? { type, src, width: Number(m.width) || 0, height: Number(m.height) || 0, duration: Number(m.duration) || 0 } : null;
    })
    .filter(Boolean);
}

function avatarUrl(author) {
  return String(author?.avatar_url || "").replace(/_normal(\.\w+)$/, "_200x200$1") || null;
}

function articleOf(node) {
  const a = node?.article;
  if (!a) return null;
  const cover = a.cover_media?.media_info?.original_img_url || a.cover_media?.url || a.cover_image || null;
  return { title: a.title || "Article", preview: String(a.preview_text || "").trim(), cover };
}

function pollOf(node) {
  const poll = node?.poll;
  if (!Array.isArray(poll?.choices) || poll.choices.length === 0) return null;
  const top = Math.max(...poll.choices.map((c) => Number(c.percentage) || 0));
  const votes = Number(poll.total_votes) || 0;
  return {
    choices: poll.choices.map((c) => ({ label: c.label || "", pct: Number(c.percentage) || 0, lead: (Number(c.percentage) || 0) === top })),
    footer: `${votes.toLocaleString("en-US")} votes · ${poll.time_left_en || "Final results"}`,
  };
}

function replyingTo(node) {
  const to = node?.replying_to?.screen_name || node?.replying_to_screen_name;
  if (!to || String(to).toLowerCase() === String(node?.author?.screen_name || "").toLowerCase()) return null;
  return String(to);
}

function cardPost(node, { large = false, isQuote = false } = {}) {
  return {
    name: node?.author?.name || node?.author?.screen_name || "",
    handle: node?.author?.screen_name || "",
    avatar: avatarUrl(node?.author),
    badge: badgeOf(node?.author),
    date: large ? longDate(node) : shortDate(node),
    replyingTo: large ? replyingTo(node) : null,
    text: postTextSegments(node),
    translatedFrom: getTranslation(node, { xOnly: true })?.sourceName || null,
    media: mediaItems(node),
    article: articleOf(node),
    poll: pollOf(node),
    quote: !isQuote && node?.quote ? cardPost(node.quote, { isQuote: true }) : null,
  };
}

export function buildCard(posts, { theme = "dark", above = [], replies = [] } = {}) {
  const list = posts.filter(Boolean);
  const over = above.filter(Boolean);
  const under = replies.filter(Boolean);
  const large = list.length === 1;
  const first = list[0] || under[0];
  const firstTr = first ? getTranslation(first, { xOnly: true }) : null;
  return {
    theme: THEMES.has(theme) ? theme : "dark",
    lang: firstTr && first.translation?.target_lang ? primaryLang(first.translation.target_lang) : first?.lang || null,
    above: over.map((p) => cardPost(p)),
    posts: list.map((p) => {
      const card = cardPost(p, { large });
      return over.length ? { ...card, replyingTo: null } : card;
    }),
    replies: under.map((p) => cardPost(p)),
  };
}

export function estimatePostHeight(node) {
  const lines = (text) => String(text || "").split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 55)), 0);
  const mediaH = (n) => (mediaItems(n).length === 0 ? 0 : mediaItems(n).length === 1 ? 420 : 300);
  let h = 60 + lines(node?.text) * 20 + mediaH(node);
  if (node?.article) h += 300;
  if (node?.poll) h += 40 * (node.poll.choices?.length || 0) + 30;
  if (node?.quote) h += 60 + lines(node.quote.text) * 20 + mediaH(node.quote);
  return h;
}

export function splitForImages(posts, maxHeight = 5000) {
  const groups = [];
  let current = [];
  let height = 0;
  for (const post of posts) {
    const h = estimatePostHeight(post);
    if (current.length > 0 && height + h > maxHeight) {
      groups.push(current);
      current = [];
      height = 0;
    }
    current.push(post);
    height += h;
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

export function cardParts(thread, { above = null, replies = [], maxHeight = 5000 } = {}) {
  const cards = splitForImages(thread, maxHeight).map((posts) => ({ posts, above: [], replies: [] }));
  if (above && cards.length > 0) cards[0].above = [above];
  let last = cards[cards.length - 1];
  let height = last ? [...last.above, ...last.posts].reduce((n, p) => n + estimatePostHeight(p), 0) : 0;
  for (const reply of replies) {
    const h = estimatePostHeight(reply);
    if (!last || (height + h > maxHeight && (last.posts.length > 0 || last.replies.length > 0))) {
      last = { posts: [], above: [], replies: [] };
      cards.push(last);
      height = 0;
    }
    last.replies.push(reply);
    height += h;
  }
  return cards;
}
