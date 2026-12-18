import { globalRepo } from "../../data/repos.js";
import { discardBody, fetchJson, fetchWithTimeout } from "../../util.js";
import { extractXMediaItems } from "../x/media.js";
import { xUrlOf } from "../x/target.js";
import { displayText, getTranslation } from "../x/translate.js";
import { ensureRtlText } from "./render.js";

let cachedTelegraphToken = null;
const telegraphPageCache = new Map();
const TELEGRAPH_CACHE_MAX = 200;

async function getTelegraphToken(env) {
  if (env?.TELEGRAPH_TOKEN) return env.TELEGRAPH_TOKEN;
  if (cachedTelegraphToken) return cachedTelegraphToken;

  const stored = await globalRepo.getTelegraphToken(env).catch(() => null);
  if (stored) {
    cachedTelegraphToken = stored;
    return stored;
  }

  const data = await fetchJson("https://api.telegra.ph/createAccount?short_name=XBot&author_name=xbot");
  if (data?.ok && data.result?.access_token) {
    cachedTelegraphToken = data.result.access_token;
    await globalRepo.setTelegraphToken(env, cachedTelegraphToken).catch(() => {});
    return cachedTelegraphToken;
  }
  return null;
}

function buildArticleNodes(article, parentTweet, urls) {
  const nodes = [];
  const coverUrl = article?.cover_media?.media_info?.original_img_url || article?.cover_media?.url || article?.cover_image || null;
  if (coverUrl) nodes.push({ tag: "figure", children: [{ tag: "img", attrs: { src: coverUrl } }] });

  const blocks = article?.content?.blocks;
  if (Array.isArray(blocks) && blocks.length > 0) {
    for (const block of blocks) {
      const text = String(block?.text || "").trim();
      if (!text) continue;
      if (block.type === "header-one" || block.type === "header-two") nodes.push({ tag: "h3", children: [text] });
      else if (block.type === "header-three") nodes.push({ tag: "h4", children: [text] });
      else if (block.type === "blockquote") nodes.push({ tag: "blockquote", children: [text] });
      else if (block.type === "unordered-list-item" || block.type === "ordered-list-item") nodes.push({ tag: "p", children: [`• ${text}`] });
      else nodes.push({ tag: "p", children: [text] });
    }
  } else {
    const plain = (article?.text || article?.body || article?.preview_text || parentTweet?.text || "").trim();
    if (plain) {
      for (const para of plain.split(/\n{2,}/)) {
        if (para.trim()) nodes.push({ tag: "p", children: [para.trim()] });
      }
    }
  }

  if (urls?.xUrl) {
    nodes.push({ tag: "p", children: [{ tag: "a", attrs: { href: urls.xUrl }, children: ["View original on X"] }] });
  }
  return nodes.length > 0 ? nodes : [{ tag: "p", children: [article?.title || "X Article"] }];
}

function appendTweetNodes(nodes, post, { heading = null } = {}) {
  if (heading) nodes.push({ tag: "h4", children: [heading] });
  const tr = getTranslation(post);
  if (tr) nodes.push({ tag: "p", children: [{ tag: "em", children: [`Translated from ${tr.sourceName}:`] }] });
  const text = displayText(post);
  if (text) {
    for (const para of text.split(/\n{2,}/)) {
      if (para.trim()) nodes.push({ tag: "p", children: [ensureRtlText(para.trim())] });
    }
  }
  for (const m of extractXMediaItems(post)) {
    if (m.type === "photo") nodes.push({ tag: "figure", children: [{ tag: "img", attrs: { src: m.url } }] });
    else nodes.push({ tag: "figure", children: [{ tag: "video", attrs: { src: m.linkUrl || m.url } }] });
  }
}

function buildThreadNodes(chains, xUrl) {
  const nodes = [];
  chains.forEach((chain, idx) => {
    if (idx > 0) nodes.push({ tag: "hr" });
    appendTweetNodes(nodes, chain[0]);
    for (const quoted of chain.slice(1, 3).filter(Boolean)) {
      const qAuthor = quoted?.author?.name || quoted?.author?.screen_name || "Unknown";
      const qHandle = quoted?.author?.screen_name ? ` (@${quoted.author.screen_name})` : "";
      const qPosts = quoted._thread?.length > 1 ? quoted._thread : [quoted];
      const qText = qPosts.map((qp) => displayText(qp)).filter(Boolean).join("\n\n");
      nodes.push({ tag: "blockquote", children: [`${qAuthor}${qHandle}: ${qText}`] });
      for (const qp of qPosts) {
        for (const m of extractXMediaItems(qp)) {
          if (m.type === "photo") nodes.push({ tag: "figure", children: [{ tag: "img", attrs: { src: m.url } }] });
          else nodes.push({ tag: "figure", children: [{ tag: "video", attrs: { src: m.linkUrl || m.url } }] });
        }
        for (const nestedQ of (qp._quoteChain?.slice(1, 2) || (qp.quote ? [qp.quote] : [])).filter(Boolean)) {
          const nAuthor = nestedQ?.author?.name || nestedQ?.author?.screen_name || "Unknown";
          const nHandle = nestedQ?.author?.screen_name ? ` (@${nestedQ.author.screen_name})` : "";
          nodes.push({ tag: "blockquote", children: [`${nAuthor}${nHandle}: ${displayText(nestedQ)}`] });
          for (const m of extractXMediaItems(nestedQ)) {
            if (m.type === "photo") nodes.push({ tag: "figure", children: [{ tag: "img", attrs: { src: m.url } }] });
            else nodes.push({ tag: "figure", children: [{ tag: "video", attrs: { src: m.linkUrl || m.url } }] });
          }
        }
      }
    }
  });
  if (xUrl) nodes.push({ tag: "p", children: [{ tag: "a", attrs: { href: xUrl }, children: ["View original thread on X"] }] });
  return nodes.length ? nodes : [{ tag: "p", children: ["X Thread"] }];
}

async function publishTelegraphPage(env, { title, authorName, authorUrl, content, cacheKey }) {
  if (cacheKey && telegraphPageCache.has(cacheKey)) return telegraphPageCache.get(cacheKey);
  const token = await getTelegraphToken(env);
  if (!token) return null;

  try {
    const res = await fetchWithTimeout("https://api.telegra.ph/createPage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        access_token: token,
        title: String(title || "xbot").slice(0, 256),
        ...(authorName ? { author_name: String(authorName).slice(0, 128) } : {}),
        ...(authorUrl ? { author_url: authorUrl } : {}),
        content,
        return_content: false,
      }),
    });
    if (!res.ok) {
      discardBody(res);
      return null;
    }
    const data = await res.json();
    const url = data?.ok ? data.result?.url : null;
    if (url && cacheKey) {
      telegraphPageCache.set(cacheKey, url);
      if (telegraphPageCache.size > TELEGRAPH_CACHE_MAX) telegraphPageCache.delete(telegraphPageCache.keys().next().value);
    }
    return url;
  } catch {
    return null;
  }
}

export function createInstantViewPage(env, article, parentTweet, urls) {
  const authorObj = article?.author || parentTweet?.author || {};
  const authorName = authorObj.name || authorObj.screen_name || "X Author";
  const authorUrl = authorObj.screen_name ? `https://x.com/${authorObj.screen_name}` : undefined;
  const cacheKey = `art:${article?.id || parentTweet?.id || urls?.xUrl || article?.title || ""}`;
  return publishTelegraphPage(env, {
    title: article?.title || "X Article",
    authorName,
    authorUrl,
    content: buildArticleNodes(article, parentTweet, urls),
    cacheKey,
  });
}

export function createThreadTelegraphPage(env, thread, chains, { target = null } = {}) {
  const first = thread?.[0];
  const authorObj = first?.author || {};
  const authorName = authorObj.name || authorObj.screen_name || "X Author";
  const authorUrl = authorObj.screen_name ? `https://x.com/${authorObj.screen_name}` : undefined;
  const xUrl = xUrlOf(first, target);
  const firstLine = displayText(first).split("\n")[0]?.trim() || "";
  const title = firstLine ? `${authorName}: ${firstLine.slice(0, 72)}` : `Thread by ${authorName}`;
  const cacheKey = `trd:${first?.id || xUrl || ""}:${thread.length}`;
  return publishTelegraphPage(env, {
    title,
    authorName,
    authorUrl,
    content: buildThreadNodes(chains, xUrl),
    cacheKey,
  });
}
