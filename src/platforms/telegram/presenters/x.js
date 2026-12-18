import {
  RICH_MESSAGE_BLOCK_LIMIT,
  RICH_MESSAGE_CHAR_LIMIT,
  RICH_MESSAGE_MEDIA_LIMIT,
  TELEGRAM_CAPTION_VISIBLE_LIMIT,
} from "../../../config.js";
import { escapeHtml, formatDateTime } from "../../../util.js";
import { extractXMediaItems } from "../../x/media.js";
import { displayText, getTranslation } from "../../x/translate.js";
import { makeMessageSpec, noticeSpec, xHeaderHtml } from "../message.js";
import {
  collectSpecMedia,
  countRichBlocks,
  renderClassic,
  renderRich,
  sendMessageSpec,
  textToRichParagraphs,
  visibleHtmlLength,
} from "../render.js";
import { createInstantViewPage, createThreadTelegraphPage } from "../telegraph.js";

const THREAD_PREVIEW_CHARS = 550;
const THREAD_SHOW_MORE_MIN_CHARS = 650;

function footerOf(channel, node) {
  if (!channel) return null;
  const date = channel.stats ? formatDateTime(node) : "";
  return {
    ...(date ? { date } : {}),
    ...(channel.signature ? { signature: channel.signature } : {}),
    inlineDateWithLinks: true,
  };
}

function mergeInstantViewButton(url, replyMarkup, buttonText) {
  if (!url) return replyMarkup || null;
  const ivRow = [{ text: buttonText, url }];
  const existing = Array.isArray(replyMarkup?.inline_keyboard) ? replyMarkup.inline_keyboard : [];
  return { ...(replyMarkup || {}), inline_keyboard: [ivRow, ...existing] };
}

function quotedThreadLinkHtml(tweetId, { channel = null, botUsername = "" } = {}) {
  const id = String(tweetId || "").trim();
  if (!/^\d+$/.test(id)) return "";
  if (channel && botUsername) {
    const cleanBot = String(botUsername).replace(/^@/, "");
    return `<a href="https://t.me/${escapeHtml(cleanBot)}?start=t_${id}">Send full thread</a>`;
  }
  return `Send full thread: /t_${id}`;
}

function hasQuotedThread(chain) {
  return (chain || []).slice(1).some((n) => n?._thread?.length > 1);
}

function fitsSingleRichMessage(spec) {
  const html = renderRich(spec);
  const mediaCount = collectSpecMedia(spec).length;
  return (
    Boolean(html) &&
    html.length <= RICH_MESSAGE_CHAR_LIMIT &&
    countRichBlocks(html) <= RICH_MESSAGE_BLOCK_LIMIT &&
    mediaCount <= RICH_MESSAGE_MEDIA_LIMIT
  );
}

function appendNodeSections(sections, node, { tight = false } = {}) {
  const tr = getTranslation(node);
  const text = displayText(node);
  if (text || tr) {
    sections.push({ type: "text", text, translation: tr?.sourceName || null, tight });
  }
  const media = extractXMediaItems(node);
  if (media.length > 0) sections.push({ type: "media", items: media });
  if (node?.article) {
    const body = node.article.preview_text || node.article.text || "";
    sections.push({
      type: "details",
      summary: `Article: ${node.article.title || "Article"}`,
      richBody: textToRichParagraphs(body),
      classicBody: escapeHtml(body),
      open: true,
    });
  }
}

function buildQuoteSection(
  nodes,
  depth = 1,
  { label = "", collapsed = null, citeHtml = null, includeQuotedThread = true, channel = null, botUsername = "" } = {}
) {
  const [node, ...rest] = nodes;
  const text = displayText(node);
  const tr = getTranslation(node);
  const media = extractXMediaItems(node);
  const isReply = node._via === "reply";
  const qThread = !isReply && depth < 2 && node?._thread?.length > 1 ? node._thread : null;
  const parentQuoteNodes = isReply && depth < 2 && node?._quoteChain?.length > 1 ? node._quoteChain.slice(1, 2) : [];
  const childNodes = depth < 2 ? (rest.length > 0 ? rest.slice(0, 1) : parentQuoteNodes) : [];

  let sections = null;
  let commandHtml = "";
  let totalThreadChars = text.length;
  if (qThread) {
    if (includeQuotedThread) {
      const qChains = qThread.map((p, idx) => {
        if (idx === 0 && childNodes.length > 0) return [p, childNodes[0]];
        if (p?._quoteChain?.length) return p._quoteChain.slice(0, 2);
        return p?.quote ? [p, p.quote] : [p];
      });
      totalThreadChars = qThread.reduce((sum, p) => sum + displayText(p).length, 0);
      sections = buildUnifiedThreadSections(qChains, {
        useShowMore: true,
        includeQuotedThread: false,
        channel,
        botUsername,
        quoteDepth: depth,
      });
    } else {
      commandHtml = quotedThreadLinkHtml(node.id, { channel, botUsername });
    }
  }

  const hasShowMore = Boolean(sections?.some((s) => s.type === "details" && s.summary === "Show more"));
  const isExp = collapsed ?? (depth >= 2 || (!hasShowMore && totalThreadChars > 420));

  const defaultCite = isReply
    ? "Replying to"
    : qThread
      ? childNodes.length > 0 || depth > 1
        ? `Quoted Thread L${depth}`
        : "Quoted Thread"
      : childNodes.length > 0 || depth > 1
        ? `Quote L${depth}`
        : "Quote";

  return {
    type: "quote",
    headerHtml: xHeaderHtml(node, { label: label || (isReply ? "Replying to" : "") }),
    ...(sections ? { sections } : { text, translation: tr?.sourceName || null, media, article: node.article || null }),
    commandHtml,
    children:
      !sections && childNodes.length > 0
        ? [buildQuoteSection(childNodes, depth + 1, { includeQuotedThread, channel, botUsername })]
        : [],
    collapsed: isExp,
    citeHtml: citeHtml ?? defaultCite,
  };
}

function appendTopReplySections(sections, topReplyChains = [], opts = {}) {
  if (!topReplyChains?.length) return;
  const total = topReplyChains.length;
  topReplyChains.forEach((rc, idx) => {
    const label = `Top Reply [${idx + 1}/${total}]`;
    sections.push(buildQuoteSection(rc, 1, { label, collapsed: true, citeHtml: label, ...opts }));
  });
}

function buildPostSpec(
  chain,
  {
    label = "",
    channel = null,
    replyParams = null,
    replyMarkup = null,
    previewUrl = null,
    parent = null,
    topReplyChains = [],
    includeQuotedThread = true,
    botUsername = "",
  } = {}
) {
  const head = chain[0];
  const quoteNodes = chain.slice(1, 3).filter(Boolean);
  const sections = [];
  appendNodeSections(sections, head);
  if (quoteNodes.length > 0) {
    sections.push(buildQuoteSection(quoteNodes, 1, { includeQuotedThread, channel, botUsername }));
  }
  if (parent) {
    sections.push(buildQuoteSection([{ ...parent, _via: "reply" }], 1, { includeQuotedThread, channel, botUsername }));
  }
  appendTopReplySections(sections, topReplyChains, { includeQuotedThread, channel, botUsername });

  const singleHeadMedia =
    extractXMediaItems(head).length === 1 &&
    quoteNodes.length === 0 &&
    !parent &&
    topReplyChains.length === 0 &&
    !head.article;

  const spec = makeMessageSpec({
    header: { html: xHeaderHtml(head, { label }) },
    sections,
    footer: footerOf(channel, head),
    options: {
      ...(replyParams ? { replyParams } : {}),
      ...(replyMarkup ? { replyMarkup } : {}),
      ...(previewUrl && quoteNodes.length === 0 && !parent && topReplyChains.length === 0 ? { previewUrl } : {}),
    },
  });

  if (singleHeadMedia) {
    if (visibleHtmlLength(renderClassic(spec)) > TELEGRAM_CAPTION_VISIBLE_LIMIT) {
      spec.options.richIfLongCaption = true;
      spec.options.mediaFirst = true;
    } else {
      spec.options.preferClassic = true;
    }
  }

  return spec;
}

function splitFirstParagraph(text, limit) {
  const clean = String(text || "").trim();
  const max = Math.max(180, limit);
  let cut = clean.lastIndexOf(". ", max);
  if (cut < max * 0.5) cut = clean.lastIndexOf(" ", max);
  if (cut < max * 0.5) cut = max;
  else cut += 1;
  return [clean.slice(0, cut).trim(), clean.slice(cut).trim()];
}

function buildUnifiedThreadSections(
  chainsSlice,
  { useShowMore = true, includeQuotedThread = true, channel = null, botUsername = "", quoteDepth = 0 } = {}
) {
  const units = [];
  chainsSlice.forEach((ch, postIndex) => {
    const post = ch[0];
    const tr = getTranslation(post);
    const raw = String(displayText(post) ?? "").replace(/\r\n?/g, "\n").trim();
    if (raw || tr) {
      const paras = raw ? raw.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean) : [];
      if (paras.length > 0) {
        paras.forEach((p, idx) => {
          units.push({
            kind: "text",
            postIndex,
            chars: p.length,
            mediaCount: 0,
            section: { type: "text", text: p, translation: idx === 0 ? tr?.sourceName || null : null },
          });
        });
      } else if (tr) {
        units.push({ kind: "text", postIndex, chars: 0, mediaCount: 0, section: { type: "text", text: "", translation: tr.sourceName } });
      }
    }
    const media = extractXMediaItems(post);
    if (media.length > 0) {
      units.push({ kind: "media", postIndex, chars: 0, mediaCount: media.length, section: { type: "media", items: media } });
    }
    if (post?.article) {
      const body = post.article.preview_text || post.article.text || "";
      units.push({
        kind: "article",
        postIndex,
        chars: body.length,
        mediaCount: 0,
        section: {
          type: "details",
          summary: `Article: ${post.article.title || "Article"}`,
          richBody: textToRichParagraphs(body),
          classicBody: escapeHtml(body),
          open: true,
        },
      });
    }
    const quoteNodes = quoteDepth < 2 ? ch.slice(1, 3 - quoteDepth).filter(Boolean) : [];
    if (quoteNodes.length > 0) {
      const section = buildQuoteSection(quoteNodes, quoteDepth + 1, { includeQuotedThread, channel, botUsername });
      units.push({
        kind: "quote",
        postIndex,
        chars: displayText(quoteNodes[0]).length,
        mediaCount: collectSpecMedia({ sections: [section] }).length,
        section,
      });
    }
  });

  const totalTextChars = units.filter((u) => u.kind === "text").reduce((s, u) => s + u.chars, 0);
  const totalMedia = units.reduce((s, u) => s + (u.mediaCount || 0), 0);
  const shouldFold = useShowMore && (totalTextChars > THREAD_SHOW_MORE_MIN_CHARS || totalMedia > 1);
  if (!shouldFold) return units.map((u) => u.section);

  const orderedUnits = [...units];
  const firstMediaIdx = orderedUnits.findIndex((u) => u.kind === "media" && u.postIndex === 0);
  if (firstMediaIdx > 0) {
    const [leadMedia] = orderedUnits.splice(firstMediaIdx, 1);
    orderedUnits.unshift(leadMedia);
  }

  const visible = [];
  const hidden = [];
  let used = 0;
  let moved = false;
  let hasText = false;
  let hasMedia = false;

  for (const u of orderedUnits) {
    if (moved) {
      hidden.push(u.section);
      continue;
    }
    if (u.kind === "text") {
      if (used + u.chars > THREAD_PREVIEW_CHARS) {
        const remaining = THREAD_PREVIEW_CHARS - used;
        if (!hasText && u.section.text.length > Math.max(180, remaining) + 80) {
          const [headText, tailText] = splitFirstParagraph(u.section.text, remaining);
          visible.push({ ...u.section, text: `${headText}…` });
          hidden.push({ type: "text", text: `…${tailText}` });
          hasText = true;
          moved = true;
          continue;
        }
        if (hasText) {
          moved = true;
          hidden.push(u.section);
          continue;
        }
      }
      visible.push(u.section);
      used += u.chars;
      hasText = true;
      continue;
    }
    if (u.kind === "media") {
      if (hasMedia) {
        moved = true;
        hidden.push(u.section);
        continue;
      }
      visible.push(u.section);
      used += u.chars;
      hasMedia = true;
      continue;
    }
    if ((u.mediaCount > 0 && hasMedia) || (hasText && used + u.chars > THREAD_PREVIEW_CHARS)) {
      moved = true;
      hidden.push(u.section);
      continue;
    }
    visible.push(u.section);
    used += u.chars;
    if (u.mediaCount > 0) hasMedia = true;
  }

  if (hidden.length > 0) {
    const hiddenSpec = makeMessageSpec({ sections: hidden });
    visible.push({
      type: "details",
      summary: "Show more",
      richBody: renderRich(hiddenSpec),
      classicBody: renderClassic(hiddenSpec),
      media: collectSpecMedia(hiddenSpec),
      open: false,
    });
  }
  return visible;
}

function buildThreadSpec(
  chainsSlice,
  {
    label = "Thread",
    channel = null,
    replyParams = null,
    replyMarkup = null,
    topReplyChains = [],
    useShowMore = true,
    includeQuotedThread = true,
    botUsername = "",
  } = {}
) {
  const first = chainsSlice[0][0];
  const sections = buildUnifiedThreadSections(chainsSlice, { useShowMore, includeQuotedThread, channel, botUsername });
  appendTopReplySections(sections, topReplyChains, { includeQuotedThread, channel, botUsername });
  return makeMessageSpec({
    header: { html: xHeaderHtml(first, { label }) },
    sections,
    footer: footerOf(channel, first),
    options: {
      ...(replyParams ? { replyParams } : {}),
      ...(replyMarkup ? { replyMarkup } : {}),
    },
  });
}

async function presentArticle(env, dest, replyParams, resolved, { label = "", channel = null, replyMarkup = null } = {}) {
  const { article, parentTweet, target } = resolved;
  const metaNode = parentTweet || article;
  const xUrl = target?.xUrl || null;
  const telegraphUrl = await createInstantViewPage(env, article, parentTweet, { xUrl });
  const coverUrl = article.cover_media?.media_info?.original_img_url || article.cover?.url || null;
  const blockTexts = (article.content?.blocks || []).map((b) => b?.text).filter(Boolean).join("\n\n");
  const previewBlocks = (article.content?.blocks || []).slice(0, 4).map((b) => b?.text).filter(Boolean).join("\n\n");
  const preview = (previewBlocks || article.preview_text || article.text || "").trim();
  const fullBody = (blockTexts || preview).trim();

  const sections = [{ type: "heading", text: article.title || "Article", tight: true }];
  if (coverUrl) sections.push({ type: "media", items: [{ type: "photo", url: coverUrl }], preferSlideshow: true });
  if (telegraphUrl && preview) {
    sections.push({
      type: "details",
      summary: "Read preview",
      richBody: textToRichParagraphs(preview),
      classicBody: escapeHtml(preview),
      open: false,
    });
  } else if (fullBody) {
    sections.push({ type: "text", text: fullBody });
  }

  const spec = makeMessageSpec({
    header: { html: xHeaderHtml({ author: article.author || parentTweet?.author || {} }, { label: label || "Article" }) },
    sections,
    footer: footerOf(channel, metaNode),
    options: {
      ...(replyParams ? { replyParams } : {}),
      replyMarkup: mergeInstantViewButton(telegraphUrl, replyMarkup, "📖 Read Full Article (Instant View)"),
    },
  });
  return sendMessageSpec(env, dest, spec);
}

async function presentThread(env, dest, replyParams, resolved, { labelPrefix = "", channel = null, replyMarkup = null } = {}) {
  const { thread, chains, target } = resolved;
  const threadLabel = `${labelPrefix ? `${labelPrefix} ` : ""}Thread`;
  const botUsername = env?.BOT_USERNAME || "";
  const opts = {
    label: threadLabel,
    channel,
    replyParams,
    replyMarkup,
    topReplyChains: resolved.topReplyChains || [],
    useShowMore: true,
    botUsername,
  };

  const fullSpec = buildThreadSpec(chains, { ...opts, includeQuotedThread: true });
  if (fitsSingleRichMessage(fullSpec)) {
    return sendMessageSpec(env, dest, fullSpec);
  }

  if (chains.some((ch) => hasQuotedThread(ch))) {
    const compactSpec = buildThreadSpec(chains, { ...opts, includeQuotedThread: false });
    if (fitsSingleRichMessage(compactSpec)) {
      return sendMessageSpec(env, dest, compactSpec);
    }
  }

  const telegraphUrl = await createThreadTelegraphPage(env, thread, chains, { target });
  if (telegraphUrl) {
    const firstLine = displayText(thread[0]).slice(0, 350);
    const spec = makeMessageSpec({
      header: { html: xHeaderHtml(thread[0], { label: threadLabel }) },
      sections: [
        ...(firstLine ? [{ type: "text", text: firstLine }] : []),
        {
          type: "raw",
          rich: `<p><a href="${escapeHtml(telegraphUrl)}">Instant View</a></p>`,
          classic: `<a href="${escapeHtml(telegraphUrl)}">Instant View</a>`,
        },
      ],
      footer: footerOf(channel, thread[0]),
      options: { ...(replyParams ? { replyParams } : {}), ...(replyMarkup ? { replyMarkup } : {}), previewUrl: telegraphUrl, preferClassic: true },
    });
    return sendMessageSpec(env, dest, spec);
  }

  // Fallback chunking if Telegraph failed on an extra-long thread.
  const chunks = [];
  let cur = [];
  for (const chain of chains) {
    const cand = [...cur, chain];
    const testSpec = buildThreadSpec(cand, { useShowMore: false, includeQuotedThread: false, botUsername });
    const testHtml = renderRich(testSpec);
    const candMedia = collectSpecMedia(testSpec).length;
    if (cur.length > 0 && (testHtml.length > RICH_MESSAGE_CHAR_LIMIT - 500 || countRichBlocks(testHtml) > RICH_MESSAGE_BLOCK_LIMIT - 20 || candMedia > RICH_MESSAGE_MEDIA_LIMIT)) {
      chunks.push(cur);
      cur = [chain];
    } else cur = cand;
  }
  if (cur.length) chunks.push(cur);

  let firstId = null;
  for (let i = 0; i < chunks.length; i++) {
    const label = `${threadLabel}${chunks.length > 1 ? ` [${i + 1}/${chunks.length}]` : ""}`;
    const id = await sendMessageSpec(
      env,
      dest,
      buildThreadSpec(chunks[i], {
        label,
        channel: i === chunks.length - 1 ? channel : null,
        replyParams: i === 0 ? replyParams : null,
        replyMarkup: i === chunks.length - 1 ? replyMarkup : null,
        useShowMore: false,
        includeQuotedThread: false,
        botUsername,
      })
    );
    if (!firstId && id) firstId = id;
  }
  return firstId;
}

export async function presentX(env, dest, replyParams, resolved, { label = "", labelPrefix = "", channel = null, userMessageId = null, replyMarkup = null } = {}) {
  if (!resolved) {
    if (userMessageId) await sendMessageSpec(env, dest, noticeSpec("X", "nothing fetched from FixupX for this link.", { replyTo: userMessageId }));
    return null;
  }
  if (resolved.kind === "article") {
    const id = await presentArticle(env, dest, replyParams, resolved, { label, channel, replyMarkup });
    if (!id && userMessageId) await sendMessageSpec(env, dest, noticeSpec("X Article", "nothing fetched from FixupX for this link.", { replyTo: userMessageId }));
    return id;
  }
  if (resolved.kind === "thread") {
    return presentThread(env, dest, replyParams, resolved, { labelPrefix, channel, replyMarkup });
  }

  const chain = [...(resolved.chain || [resolved.post])];
  const postLabel = label || (resolved.isReply ? `${labelPrefix ? `${labelPrefix} ` : ""}Reply` : labelPrefix ? `${labelPrefix} Account` : "");
  const botUsername = env?.BOT_USERNAME || "";
  const postOpts = {
    label: postLabel,
    channel,
    replyParams,
    replyMarkup,
    previewUrl: resolved.externalLink || null,
    parent: resolved.parent || null,
    topReplyChains: resolved.topReplyChains || [],
    botUsername,
  };

  let spec = buildPostSpec(chain, { ...postOpts, includeQuotedThread: true });
  if ((hasQuotedThread(chain) || resolved.topReplyChains?.some(hasQuotedThread)) && !fitsSingleRichMessage(spec)) {
    spec = buildPostSpec(chain, { ...postOpts, includeQuotedThread: false });
  }

  const sentId = await sendMessageSpec(env, dest, spec);
  if (!sentId && userMessageId) {
    await sendMessageSpec(env, dest, noticeSpec("X", "the post was fetched but Telegram rejected every way of sending it.", { replyTo: userMessageId }));
    return null;
  }
  if (resolved.topRepliesProblem && userMessageId) {
    await sendMessageSpec(env, dest, noticeSpec("X replies", resolved.topRepliesProblem, { replyTo: userMessageId }));
  }
  return sentId;
}
