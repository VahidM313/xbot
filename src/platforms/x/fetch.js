import { MAX_QUOTE_DEPTH, MAX_THREAD_LENGTH } from "../../config.js";
import { fetchJson, sleep } from "../../util.js";
import { ownText } from "./translate.js";

export const FX_ATTEMPTS = 2;
const THREAD_MARKER_RE = /(?:^|\s)(?:\d+\s*\/\s*\d*|\d+\.)(?:\s|$)|🧵|\bthread\b/i;

const statusCache = new Map();
const threadCache = new Map();
const STATUS_CACHE_MS = 10 * 60 * 1000;
const STATUS_CACHE_MAX = 200;

function seedStatusCache(posts) {
  const now = Date.now();
  for (const post of posts || []) {
    const id = post?.id ? String(post.id) : "";
    if (!id || statusCache.has(id)) continue;
    statusCache.set(id, { at: now, value: Promise.resolve(post) });
    if (statusCache.size > STATUS_CACHE_MAX) statusCache.delete(statusCache.keys().next().value);
  }
}

export function fetchStatus(tweetId) {
  const key = String(tweetId);
  const hit = statusCache.get(key);
  if (hit && Date.now() - hit.at < STATUS_CACHE_MS) return hit.value;
  const value = fetchStatusUncached(key).then((status) => {
    if (!status) statusCache.delete(key);
    return status;
  });
  statusCache.set(key, { at: Date.now(), value });
  if (statusCache.size > STATUS_CACHE_MAX) statusCache.delete(statusCache.keys().next().value);
  return value;
}

export function clearStatusCache() {
  statusCache.clear();
  threadCache.clear();
}

async function fetchStatusUncached(tweetId) {
  const v2Url = `https://api.fxtwitter.com/2/status/${tweetId}`;
  const v1Url = `https://api.fxtwitter.com/status/${tweetId}`;
  const pick = (d) => d?.status || d?.tweet || null;

  for (let attempt = 0; attempt < FX_ATTEMPTS; attempt++) {
    if (attempt === 0) {
      const p2 = fetchJson(v2Url).then(pick);
      const fast = await Promise.race([
        p2.then((r) => ({ done: true, r })),
        sleep(400).then(() => ({ done: false, r: null })),
      ]);
      if (fast.done && fast.r) return fast.r;
      const p1 = fetchJson(v1Url).then(pick);
      const first = await Promise.any(
        [p2, p1].map((p) => p.then((val) => (val ? val : Promise.reject(new Error("empty")))))
      ).catch(() => null);
      if (first) return first;
    } else {
      const t2 = pick(await fetchJson(v2Url));
      if (t2) return t2;
    }
  }
  return null;
}

export function repliedToId(post) {
  const id = post?.replying_to?.status ?? post?.replying_to?.post ?? post?.replying_to_status ?? null;
  return id ? String(id) : null;
}

export function fetchThread(tweetId, { attempts = 2, cache = false } = {}) {
  const key = String(tweetId);
  const hit = threadCache.get(key);
  if (hit && Date.now() - hit.at < STATUS_CACHE_MS) return hit.value;
  const value = fetchThreadUncached(key, attempts).then((res) => {
    if (!res.length) threadCache.delete(key);
    else if (cache) seedStatusCache(res);
    return res;
  });
  if (cache) {
    threadCache.set(key, { at: Date.now(), value });
    if (threadCache.size > STATUS_CACHE_MAX) threadCache.delete(threadCache.keys().next().value);
  }
  return value;
}

async function fetchThreadUncached(tweetId, attempts = 2) {
  let data = null;
  for (let attempt = 0; attempt < attempts && !(data?.thread || data?.status || data?.tweet); attempt++) {
    data = await fetchJson(`https://api.fxtwitter.com/2/thread/${tweetId}`);
  }
  const list = data?.thread || data?.statuses || data?.tweets || null;

  if (Array.isArray(list) && list.length > 0) {
    const at = list.findIndex((post) => String(post?.id) === String(tweetId));
    if (list.length === 1) return [list[0]];
    if (at > 0) return [list[at]];
    if (at === 0) return selfReplyChain(list).slice(0, MAX_THREAD_LENGTH);
  }

  const leaf = data?.status || data?.tweet || (await fetchStatus(tweetId));
  return leaf ? [leaf] : [];
}

export async function fetchReplies(tweetId, { want = 5, maxPages = 3, author = "" } = {}) {
  const id = String(tweetId);
  const own = String(author).toLowerCase();
  const replies = [];
  const seen = new Set();
  let cursor = null;
  let answered = false;
  for (let page = 0; page < maxPages && replies.length < want; page++) {
    const url = `https://api.fxtwitter.com/2/conversation/${encodeURIComponent(id)}?ranking_mode=likes${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    let data = null;
    for (let attempt = 0; attempt < 2 && !Array.isArray(data?.replies); attempt++) data = await fetchJson(url);
    if (!Array.isArray(data?.replies)) break;
    answered = true;
    for (const reply of data.replies) {
      const rid = String(reply?.id || "");
      if (!rid || seen.has(rid) || repliedToId(reply) !== id) continue;
      if (own && String(reply.author?.screen_name || "").toLowerCase() === own) continue;
      seen.add(rid);
      replies.push(reply);
    }
    cursor = data.cursor?.bottom || null;
    if (!cursor) break;
  }
  return answered ? replies : null;
}

function timestampSec(post) {
  if (typeof post?.created_timestamp === "number") return post.created_timestamp;
  if (post?.created_at) {
    const ms = Date.parse(post.created_at);
    if (!Number.isNaN(ms)) return Math.floor(ms / 1000);
  }
  return null;
}

export function selfReplyChain(list) {
  if (!Array.isArray(list) || list.length === 0) return [];
  const root = list[0];
  if (repliedToId(root)) return [root];

  const chain = [root];
  const author = String(root?.author?.screen_name || "").toLowerCase();
  const selfMentionRe = author ? new RegExp(`^@${author}\\b`, "i") : null;

  for (const post of list.slice(1)) {
    const prev = chain[chain.length - 1];
    if (!post?.id || repliedToId(post) !== String(prev.id)) break;
    if (String(post.author?.screen_name || "").toLowerCase() !== author) break;
    const shownText = post?.raw_text ? ownText(post) : String(post?.text || "").trim();
    if (selfMentionRe && selfMentionRe.test(shownText)) break;
    chain.push(post);
  }

  return chain;
}

export async function fetchFullArticle(articleStub, parentTweet = null, fallbackTarget = null) {
  const articleId = articleStub?.id || fallbackTarget?.id;
  const username = parentTweet?.author?.screen_name || articleStub?.author?.screen_name || fallbackTarget?.username || "i";

  const endpoints = [];
  if (parentTweet?.id) endpoints.push(`https://api.fxtwitter.com/2/status/${parentTweet.id}`);
  if (articleId) {
    endpoints.push(`https://api.fxtwitter.com/2/article/${articleId}`);
    endpoints.push(`https://api.fxtwitter.com/${encodeURIComponent(username)}/article/${articleId}`);
    endpoints.push(`https://api.fxtwitter.com/i/article/${articleId}`);
  }

  const pickHydrated = (data) => {
    const h = data?.article || data?.status?.article || data?.tweet?.article || null;
    return h && (h.content?.blocks?.length || h.text || h.body || h.preview_text) ? { ...articleStub, ...h } : null;
  };
  const firstBatch = endpoints.slice(0, 2);
  const restBatch = endpoints.slice(2);
  for (const batch of [firstBatch, restBatch]) {
    if (!batch.length) continue;
    const hit = await Promise.any(
      batch.map((url) =>
        fetchJson(url).then((data) => {
          const found = pickHydrated(data);
          return found || Promise.reject(new Error("empty"));
        })
      )
    ).catch(() => null);
    if (hit) return hit;
  }
  return articleStub;
}

export async function resolveQuoteChain(rootTweet, { resolveQuotedThreads = true, maxDepth = MAX_QUOTE_DEPTH } = {}) {
  const chain = [rootTweet];
  const seen = new Set([String(rootTweet.id || "")]);
  let current = rootTweet;

  while (chain.length < maxDepth && current?.quote) {
    let nextNode = current.quote;
    const nextId = String(nextNode.id || "");
    if (nextId && seen.has(nextId)) break;

    if (nextId) {
      const isDirectQuote = resolveQuotedThreads && chain.length === 1;
      const hasContent = Boolean(nextNode.text || nextNode.media || nextNode.article);
      const hasMoreRoom = chain.length + 1 < maxDepth;
      if (isDirectQuote) {
        const qThread = await fetchThread(nextId, { attempts: 1, cache: true }).catch(() => []);
        if (qThread.length > 1) {
          const head = qThread[0];
          const rest = await Promise.all(
            qThread.slice(1).map(async (p) => {
              if (!p?.quote) return p;
              const qc = await resolveQuoteChain(p, { resolveQuotedThreads: false, maxDepth: 2 }).catch(() => [p]);
              return qc.length > 1 ? { ...p, _quoteChain: qc } : p;
            })
          );
          nextNode = { ...head, ...(!head?.quote && nextNode?.quote ? { quote: nextNode.quote } : {}), _thread: [head, ...rest] };
        } else if (!hasContent || (!nextNode.quote && hasMoreRoom)) {
          const hydrated = qThread[0] || (await fetchStatus(nextId));
          if (hydrated) nextNode = hydrated;
        }
      } else if (!hasContent || (!nextNode.quote && hasMoreRoom)) {
        const hydrated = await fetchStatus(nextId);
        if (hydrated) nextNode = hydrated;
      }
    }
    if (nextNode?.article) {
      nextNode = { ...nextNode, article: await fetchFullArticle(nextNode.article, nextNode) };
    }
    if (nextId) seen.add(nextId);
    chain.push(nextNode);
    current = nextNode;
  }
  return chain;
}
