export const X_HOSTS = new Set([
  "x.com",
  "www.x.com",
  "mobile.x.com",
  "twitter.com",
  "www.twitter.com",
  "mobile.twitter.com",
  "m.twitter.com",
]);

export const IG_HOSTS = new Set([
  "instagram.com",
  "www.instagram.com",
  "m.instagram.com",
  "instagr.am",
  "www.instagr.am",
]);

export const REDDIT_HOSTS = new Set([
  "reddit.com",
  "www.reddit.com",
  "old.reddit.com",
  "new.reddit.com",
  "m.reddit.com",
  "np.reddit.com",
  "redd.it",
]);

// Fastest first, as timed from Cloudflare in Dec 2026. vxinstagram (404) and ddinstagram
// (530) were dropped as dead.
export const DEFAULT_IG_PROXIES = [
  "oginstagram.com",
  "fxig.seria.moe",
  "zzinstagram.com",
  "eeinstagram.com",
  "uuinstagram.com",
  "kkinstagram.com",
];

export const REDDIT_PROXIES = [
  "vxreddit.com",
  "rxddit.com",
  "redditez.com",
];

export const X_PATH_RE =
  /^\/(?:([^/\s]+)\/(status|article)\/(\d+)|i\/(?:web\/)?(status|article)\/(\d+))(?:\/.*)?$/i;

export const IG_PATH_RE =
  /^\/(?:(p|reel|reels|tv)\/([A-Za-z0-9_-]+)|stories\/([^/\s]+)\/(\d+)|share\/(?:(p|reel|reels)\/)?([A-Za-z0-9_-]+))(?:\/.*)?$/i;

export const REDDIT_PATH_RE =
  /^\/(?:r\/[^/\s]+\/(?:comments\/[A-Za-z0-9]+|s\/[A-Za-z0-9]+)|(?:u|user)\/[^/\s]+\/(?:comments\/[A-Za-z0-9]+|s\/[A-Za-z0-9]+)|comments\/[A-Za-z0-9]+)(?:\/.*)?$/i;

// The lookbehind stops matches inside other domains (netflix.com, dropbox.com, notreddit.com,
// vxtwitter.com) and e-mail addresses.
export const CANDIDATE_URL_RE =
  /(?<![\w.@-])(?:https?:\/\/)?(?:(?:www|m|mobile|old|new|np)\.)?(?:x\.com|twitter\.com|instagram\.com|instagr\.am|reddit\.com|redd\.it)(?:\/[^\s<>"']*)?/gi;

export const LINK_HINT_RE = /x\.com|twitter\.com|instagram\.com|instagr\.am|reddit\.com|redd\.it/i;

export const TRAILING_PUNCT_RE = /[)\],.!?]+$/;

export const MAX_QUOTE_DEPTH = 3;

export const MAX_THREAD_LENGTH = 15;

export const MAX_IG_CAROUSEL = 20;

export const MAX_TARGETS_PER_MESSAGE = 5;

export const TOP_REDDIT_COMMENTS = 5;

export const PROXY_TIMEOUT_MS = 4500;

// After the first Instagram mirror answers with working media, how long the others get to
// send a better answer before they are cancelled.
export const IG_GRACE_MS = 300;

// How many Instagram mirrors are asked at the same time (leave headroom in CF's 6-connection pool for media validation).
export const IG_PARALLEL_MIRRORS = 3;


// Telegram's limit for uploaded files (photos 10 MB); links it fetches itself stop at 20 MB.
export const MAX_BINARY_UPLOAD_BYTES = 50 * 1024 * 1024;

export const TELEGRAM_MESSAGE_MAX = 4096;

export const TELEGRAM_TEXT_LIMIT = 3800;

export const TELEGRAM_CAPTION_LIMIT = 980;

// Telegram's caption limit (1024) counts the text people see, without the HTML tags. A little
// is kept back as a margin.
export const TELEGRAM_CAPTION_VISIBLE_LIMIT = 1000;

export const MAX_PLAIN_TEXT_CHUNKS = 4;

export const TG_TIMEOUT_MS = 20000;

export const TG_UPLOAD_TIMEOUT_MS = 60000;

export const MAX_RETRY_AFTER_S = 10;

export const RICH_MESSAGE_CHAR_LIMIT = 30000;

export const RICH_MESSAGE_MEDIA_LIMIT = 40;

// Telegram's cap is 500 blocks (paragraphs, list items, details, media...); keep a margin.
export const RICH_MESSAGE_BLOCK_LIMIT = 480;

export const IG_GROUP_KEY_PREFIX = "ig:";


export const UPDATE_DEDUPE_PREFIX = "upd:";

export const UPDATE_DEDUPE_TTL_S = 3600;

export const TELEGRAPH_TOKEN_KV_KEY = "cfg:telegraph_token";

export const PROXY_FAILURE_THRESHOLD = 3;

export const PROXY_COOLDOWN_MS = 10 * 60 * 1000;

const DEFAULT_REDDIT_USER_AGENT = "cloudflare-workers:xbot:v2.1";

export const GENERIC_USER_AGENT = "XBot/2.1";

// Display settings, refreshed from env on every request (see applyConfig).
export const config = {
  timezone: "Asia/Tehran",
  redditUserAgent: DEFAULT_REDDIT_USER_AGENT,
  translateTo: "en",
  translateSkip: new Set(["fa"]),
  geminiApiKey: "",
  geminiModel: "gemini-3.1-flash-lite",
  platformIcons: { x: "𝕏", instagram: "📷", reddit: "🤖" },
  xBadgeEmojiIds: {},
  // The Vercel function heavy work goes to (src/slave/client.js); empty: the worker does it all.
  offloadUrl: "",
  offloadSecret: "",
};

function parsePairs(raw) {
  const s = String(raw || "").trim();
  if (!s) return {};
  if (s.startsWith("{")) {
    try {
      return JSON.parse(s) || {};
    } catch {
      return {};
    }
  }
  const out = {};
  for (const part of s.split(",")) {
    const [k, v] = part.split("=").map((x) => x.trim());
    if (k && v) out[k.toLowerCase()] = v;
  }
  return out;
}

export function applyConfig(env) {
  // The calendar follows the post's language (Persian -> Jalali, otherwise Gregorian);
  // the time zone is shared by both.
  config.timezone = env?.DISPLAY_TIMEZONE || "Asia/Tehran";
  config.redditUserAgent = env?.REDDIT_USER_AGENT || DEFAULT_REDDIT_USER_AGENT;

  const icons = parsePairs(env?.PLATFORM_ICONS);
  config.platformIcons = {
    x: icons.x || "𝕏",
    instagram: icons.ig || icons.instagram || "📷",
    reddit: icons.reddit || "🤖",
  };
  config.xBadgeEmojiIds = parsePairs(env?.X_BADGE_EMOJI_IDS);

  // TRANSLATE_TO: target language for X posts (default "en"; "off" disables translation).
  // TRANSLATE_SKIP_LANGS: languages shown as-is (default "fa"). The target is always skipped.
  const target = String(env?.TRANSLATE_TO ?? "en").trim().toLowerCase();
  config.translateTo = ["", "off", "none", "false", "0"].includes(target) ? "" : target;
  config.translateSkip = new Set(
    String(env?.TRANSLATE_SKIP_LANGS ?? "fa")
      .split(",")
      .map((l) => l.trim().toLowerCase())
      .filter(Boolean)
  );
  config.geminiApiKey = String(env?.GEMINI_API_KEY || "").trim();
  config.geminiModel = String(env?.GEMINI_MODEL || "gemini-3.1-flash-lite").trim() || "gemini-3.1-flash-lite";
  // OFFLOAD_URL: the Vercel function's address; by default the /img renderer's project
  // (RENDER_URL, .../api/card) at /api/work. OFFLOAD=off keeps all the work here.
  const off = ["off", "false", "0", "no"].includes(String(env?.OFFLOAD ?? "").trim().toLowerCase());
  const fromRender = String(env?.RENDER_URL || "").replace(/\/api\/card\/?$/, "/api/work");
  config.offloadUrl = off ? "" : String(env?.OFFLOAD_URL || (fromRender.endsWith("/api/work") ? fromRender : "")).trim();
  config.offloadSecret = String(env?.RENDER_SECRET || "");
}

