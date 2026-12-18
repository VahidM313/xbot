import { config } from "../../config.js";
import { offload, offloadAvailable } from "../../slave/client.js";
import { buildCard, cardParts } from "./card.js";
import { fetchFullArticle, fetchReplies, fetchStatus, fetchThread, repliedToId, resolveQuoteChain } from "./fetch.js";
import { extractXMediaItems, markSilentVideos } from "./media.js";
import { attachTranslations } from "./translate.js";

const X_OWN_LINK_HOST_RE =
  /^(?:www\.|mobile\.)?(?:x|twitter|fxtwitter|fixupx|vxtwitter|fixvx)\.com$|^t\.co$|^pic\.(?:x|twitter)\.com$/i;

export function externalLinkOf(node) {
  const candidates = (node?.raw_text?.facets || []).filter((f) => f?.type === "url" && f.replacement).map((f) => f.replacement);
  if (candidates.length === 0) candidates.push(...(String(node?.text || "").match(/https?:\/\/[^\s<>"]+/g) || []));
  for (const candidate of candidates) {
    try {
      const u = new URL(candidate);
      if (/^https?:$/.test(u.protocol) && !X_OWN_LINK_HOST_RE.test(u.hostname)) return u.toString();
    } catch {
      // ignore non-URL
    }
  }
  return null;
}

async function withQuote(post) {
  const q = post?.quote;
  if (!q?.id || q.text || q.media || q.article) return post;
  const full = await fetchStatus(q.id).catch(() => null);
  return full ? { ...post, quote: full } : post;
}

function expandChainNodes(chains) {
  return chains
    .flat()
    .flatMap((n) => {
      if (!(n?._thread?.length > 1)) return [n];
      return [n, ...n._thread.flatMap((p) => (p?._quoteChain?.length ? p._quoteChain : p?.quote ? [p, p.quote] : [p]))];
    })
    .filter(Boolean);
}

export async function resolveXLocal(target, { withParent = false, topReplies = 0, translateToFa = false } = {}) {
  if (target.kind === "article") {
    const stub = { id: target.id, author: { screen_name: target.username } };
    const article = await fetchFullArticle(stub, null, target);
    if (!article?.title && !article?.text && !article?.preview_text && !article?.content?.blocks?.length) return null;
    return { platform: "x", kind: "article", article, parentTweet: null, target };
  }

  const rawThread = await fetchThread(target.id);
  if (rawThread.length === 0) return null;

  if (rawThread.length > 1) {
    const [thread, chains, repliesInfo] = await Promise.all([
      Promise.all(rawThread.map(async (p) => (p?.article ? { ...p, article: await fetchFullArticle(p.article, p, null) } : p))),
      Promise.all(rawThread.map((p) => (p?.quote ? resolveQuoteChain(p).catch(() => [p]) : [p]))),
      topReplies > 0 ? fetchReplies(rawThread[0].id, { want: topReplies, author: rawThread[0]?.author?.screen_name }) : null,
      attachTranslations(rawThread, { translateToFa }),
      ...rawThread.map((n) => markSilentVideos(n)),
    ]);
    const replyList = Array.isArray(repliesInfo)
      ? repliesInfo.sort((a, b) => (Number(b.likes) || 0) - (Number(a.likes) || 0)).slice(0, topReplies)
      : [];
    const replyChains = await Promise.all(
      replyList.map((r) => (r?.quote ? resolveQuoteChain(r, { resolveQuotedThreads: false, maxDepth: 2 }).catch(() => [r]) : [r]))
    );
    const fullReplyChains = replyChains.map((c, i) => [replyList[i], ...c.slice(1, 2)]);

    const fullChains = chains.map((c, i) => [thread[i], ...c.slice(1)]);
    const seenInitial = new Set(rawThread);
    const allTrans = [...expandChainNodes(fullChains), ...expandChainNodes(fullReplyChains)].filter((n) => !seenInitial.has(n));
    const silentTargets = [...fullChains.flat(), ...fullReplyChains.flat()].filter((n) => n && !seenInitial.has(n));
    if (allTrans.length || silentTargets.length) {
      await Promise.all([
        allTrans.length ? attachTranslations(allTrans, { translateToFa }) : null,
        ...silentTargets.map((n) => markSilentVideos(n)),
      ]);
    }
    return { platform: "x", kind: "thread", thread, chains: fullChains, topReplyChains: fullReplyChains, target };
  }

  const post = rawThread[0];
  if (post.article) {
    const article = await fetchFullArticle(post.article, post, target);
    return { platform: "x", kind: "article", article, parentTweet: post, target };
  }

  const parentId = repliedToId(post);
  const [chain, rawParent, repliesInfo] = await Promise.all([
    resolveQuoteChain(post).catch(() => [post]),
    withParent && parentId ? fetchStatus(parentId).catch(() => null) : null,
    topReplies > 0 ? fetchReplies(post.id, { want: topReplies, author: post?.author?.screen_name }) : null,
    attachTranslations([post], { translateToFa }),
    markSilentVideos(post),
  ]);

  const parentChain = rawParent?.quote
    ? await resolveQuoteChain(rawParent, { resolveQuotedThreads: false, maxDepth: 2 }).catch(() => [rawParent])
    : rawParent
      ? [rawParent]
      : null;
  const parent = parentChain ? { ...parentChain[0], ...(parentChain.length > 1 ? { _quoteChain: parentChain } : {}) } : null;

  const replyList = Array.isArray(repliesInfo)
    ? repliesInfo.sort((a, b) => (Number(b.likes) || 0) - (Number(a.likes) || 0)).slice(0, topReplies)
    : [];
  const replyChains = await Promise.all(
    replyList.map((r) => (r?.quote ? resolveQuoteChain(r, { resolveQuotedThreads: false, maxDepth: 2 }).catch(() => [r]) : [r]))
  );
  const fullReplyChains = replyChains.map((c, i) => [replyList[i], ...c.slice(1, 2)]);

  const parentNodes = parent ? [parent, ...parentChain] : [];
  const allTrans = [...expandChainNodes([chain]), ...parentNodes, ...expandChainNodes(fullReplyChains)].filter((n) => n !== post);
  const silentTargets = [...chain, ...parentNodes, ...fullReplyChains.flat()].filter((n) => n && n !== post);
  if (allTrans.length || silentTargets.length) {
    await Promise.all([
      allTrans.length ? attachTranslations(allTrans, { translateToFa }) : null,
      ...silentTargets.map((n) => markSilentVideos(n)),
    ]);
  }

  return {
    platform: "x",
    kind: "post",
    post,
    isReply: Boolean(parentId),
    chain,
    parent,
    externalLink: extractXMediaItems(post).length === 0 ? externalLinkOf(post) : null,
    topReplies: replyList,
    topReplyChains: fullReplyChains,
    topRepliesProblem:
      topReplies > 0
        ? repliesInfo === null
          ? "FixupX didn't answer for the replies; try again."
          : replyList.length === 0
            ? "this post has no replies by others."
            : null
        : null,
    target,
  };
}

export async function resolveX(target, opts = {}) {
  if (!target) return null;
  const topN = typeof opts.top === "number" ? opts.top : opts.top ? 5 : 0;
  const topReplies = Math.min(10, Math.max(0, Number(opts.topReplies || topN) || 0));
  if (opts.preferSlave && !opts.skipOffload && offloadAvailable("xResolve")) {
    const cleanOpts = {
      withParent: Boolean(opts.withParent || opts.up),
      topReplies,
      translateToFa: Boolean(opts.translateToFa),
      cfg: {
        DISPLAY_TIMEZONE: config.timezone,
        TRANSLATE_TO: config.translateTo || "off",
        TRANSLATE_SKIP_LANGS: [...config.translateSkip].join(","),
      },
    };
    const out = await offload("xResolve", { target, opts: cleanOpts }, 15000);
    if (out.ok && out.result) return out.result;
  }
  return resolveXLocal(target, {
    withParent: Boolean(opts.withParent || opts.up),
    topReplies,
    translateToFa: Boolean(opts.translateToFa),
  });
}

export async function resolveXCardsLocal(target, { theme = "dark", up = false, top = 0, translateToFa = false } = {}) {
  if (target.kind === "article") return { error: "/img works with links to posts, not to articles." };
  const thread = await fetchThread(target.id);
  if (thread.length === 0) return { error: "nothing fetched from FixupX for this link." };

  const parentId = up && thread.length === 1 ? repliedToId(thread[0]) : null;
  const [above, rawReplies] = await Promise.all([
    parentId ? fetchStatus(parentId).catch(() => null) : null,
    top > 0 ? fetchReplies(thread[0].id, { want: top, author: thread[0]?.author?.screen_name }) : null,
  ]);

  let replies = [];
  let repliesProblem = null;
  if (top > 0) {
    if (rawReplies === null) repliesProblem = "FixupX didn't answer for the replies; try again.";
    else {
      replies = rawReplies.sort((a, b) => (Number(b.likes) || 0) - (Number(a.likes) || 0)).slice(0, top);
      if (replies.length === 0) repliesProblem = "this post has no replies by others.";
    }
  }

  const rawParts = cardParts(thread, { above, replies });
  const hydrated = await Promise.all(
    rawParts.map(async (c) => ({
      posts: await Promise.all(c.posts.map(withQuote)),
      above: await Promise.all((c.above || []).map(withQuote)),
      replies: await Promise.all((c.replies || []).map(withQuote)),
    }))
  );
  const all = hydrated.flatMap((c) => [...c.above, ...c.posts, ...c.replies]);
  await attachTranslations(all.flatMap((p) => [p, p.quote]).filter(Boolean), { fallback: false, translateToFa });
  const cards = hydrated.map((c) => buildCard(c.posts, { theme, above: c.above, replies: c.replies }));
  return {
    cards,
    parts: hydrated,
    repliesProblem,
    isReply: thread.length === 1 && Boolean(repliedToId(thread[0])),
  };
}

export async function resolveXCards(target, opts = {}) {
  return resolveXCardsLocal(target, opts);
}
