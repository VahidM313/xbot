import {
  RICH_MESSAGE_BLOCK_LIMIT,
  RICH_MESSAGE_CHAR_LIMIT,
  RICH_MESSAGE_MEDIA_LIMIT,
  TELEGRAM_CAPTION_VISIBLE_LIMIT,
} from "../../../config.js";
import { escapeHtml, formatDateTime } from "../../../util.js";
import { extractXMediaItems } from "../../x/media.js";
import { xUrlOf } from "../../x/target.js";
import { displayText, getTranslation } from "../../x/translate.js";
import { makeMessageSpec, noticeSpec, xHeaderHtml } from "../message.js";
import { countRichBlocks, renderClassic, renderRich, sendMessageSpec, visibleHtmlLength } from "../render.js";
import { createInstantViewPage, createThreadTelegraphPage } from "../telegraph.js";

const LONG_THREAD_CHARS = 1200;
const LONG_THREAD_MEDIA = 4;
const LONG_THREAD_LINES = 25;

function hasMediaOrArticle(node) {
  return Boolean(node) && (Boolean(node.article) || extractXMediaItems(node).length > 0);
}

function footerOf(channel, node, target) {
  if (!channel) return null;
  const date = channel.stats ? formatDateTime(node) : "";
  const url = channel.stats ? xUrlOf(node, target) : null;
  return {
    ...(date ? { date } : {}),
    ...(url ? { links: [{ label: "Original", url }] } : {}),
    ...(channel.signature ? { signature: channel.signature } : {}),
    inlineDateWithLinks: true,
  };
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
    sections.push({
      type: "details",
      summary: `Article: ${node.article.title || "Article"}`,
      richBody: `<p>${escapeHtml(node.article.preview_text || node.article.text || "")}</p>`,
      classicBody: escapeHtml(node.article.preview_text || node.article.text || ""),
      open: true,
    });
  }
}

function quoteCountOf(chain) {
  return chain.filter((n, i) => i > 0 && n && n._via !== "reply").length;
}

function appendTopReplySections(sections, topReplyChains = []) {
  if (!topReplyChains?.length) return;
  const total = topReplyChains.length;
  topReplyChains.forEach((rc, idx) => {
    const reply = rc[0];
    const tr = getTranslation(reply);
    const qTexts = rc.slice(1).filter(Boolean).map((q) => `— ${displayText(q)}`).join("\n");
    const text = [displayText(reply), qTexts].filter(Boolean).join("\n\n");
    sections.push({
      type: "quote",
      headerHtml: xHeaderHtml(reply, { label: `Top Reply [${idx + 1}/${total}]` }),
      text,
      translation: tr?.sourceName || null,
      collapsed: true,
    });
  });
}

function appendQuotedItems(sections, items, quoteCount, { tight = false, endDivider = false } = {}) {
  let qSeen = 0;
  items.forEach(({ node, quotedBy }, i) => {
    const isQuote = node._via !== "reply";
    const label = isQuote && quoteCount > 1 ? `Quote [${++qSeen}/${quoteCount}]` : "";
    if (hasMediaOrArticle(node)) {
      sections.push({ type: "divider" });
      sections.push({
        type: "raw",
        rich: `<p>${xHeaderHtml(node, { label, quotedBy })}</p>`,
        classic: xHeaderHtml(node, { label, quotedBy }),
        ...(tight ? { tight: true } : {}),
      });
      appendNodeSections(sections, node, { tight });
      if (endDivider && i === items.length - 1) sections.push({ type: "divider" });
    } else {
      const tr = getTranslation(node);
      sections.push({
        type: "quote",
        headerHtml: xHeaderHtml(node, { label, quotedBy: quoteCount > 1 ? quotedBy : null }),
        text: displayText(node),
        translation: tr?.sourceName || null,
      });
    }
  });
}

function buildPostSpec(chain, { label = "", channel = null, target = null, replyParams = null, replyMarkup = null, previewUrl = null, topReplyChains = [] } = {}) {
  const head = chain[0];
  const items = chain.slice(1).filter(Boolean).map((node, i) => ({
    node,
    quotedBy: node._via === "reply" ? null : chain[i],
  }));
  const quoteCount = quoteCountOf(chain);
  const sections = [];
  appendNodeSections(sections, head);
  appendQuotedItems(sections, items, quoteCount);

  appendTopReplySections(sections, topReplyChains);

  const singleHeadMedia =
    extractXMediaItems(head).length === 1 &&
    items.every((it) => !hasMediaOrArticle(it.node)) &&
    topReplyChains.length === 0 &&
    !head.article;

  const spec = makeMessageSpec({
    header: { html: xHeaderHtml(head, { label }) },
    sections,
    footer: footerOf(channel, head, target),
    options: {
      ...(replyParams ? { replyParams } : {}),
      ...(replyMarkup ? { replyMarkup } : {}),
      ...(previewUrl && items.every((it) => !hasMediaOrArticle(it.node)) && topReplyChains.length === 0 ? { previewUrl } : {}),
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

function buildThreadSpec(chainsSlice, { label = "Thread", channel = null, target = null, replyParams = null, replyMarkup = null, topReplyChains = [] } = {}) {
  const first = chainsSlice[0][0];
  const sections = [];
  chainsSlice.forEach((chain, idx) => {
    if (idx > 0 && sections[sections.length - 1]?.type !== "divider") {
      sections.push({ type: "gap" });
    }
    appendNodeSections(sections, chain[0], { tight: true });
    const items = chain.slice(1).filter(Boolean).map((node, i) => ({
      node,
      quotedBy: chain[i],
    }));
    appendQuotedItems(sections, items, quoteCountOf(chain), {
      tight: true,
      endDivider: idx < chainsSlice.length - 1,
    });
  });
  appendTopReplySections(sections, topReplyChains);
  return makeMessageSpec({
    header: { html: xHeaderHtml(first, { label }) },
    sections,
    footer: footerOf(channel, first, target),
    options: {
      ...(replyParams ? { replyParams } : {}),
      ...(replyMarkup ? { replyMarkup } : {}),
    },
  });
}

async function presentArticle(env, dest, replyParams, resolved, { label = "", channel = null, replyMarkup = null } = {}) {
  const { article, parentTweet, target } = resolved;
  const metaNode = parentTweet || article;
  const xUrl = xUrlOf(metaNode, target);
  const telegraphUrl = await createInstantViewPage(env, article, parentTweet, { xUrl });

  if (telegraphUrl) {
    const preview = String(article.preview_text || "").trim();
    const spec = makeMessageSpec({
      header: { html: xHeaderHtml({ author: article.author || parentTweet?.author || {} }, { label }) },
      sections: [
        { type: "heading", text: article.title || "Article" },
        ...(preview ? [{ type: "text", text: preview.slice(0, 400) }] : []),
        {
          type: "raw",
          rich: `<p><a href="${escapeHtml(telegraphUrl)}">Instant View</a></p>`,
          classic: `<a href="${escapeHtml(telegraphUrl)}">Instant View</a>`,
        },
      ],
      footer: footerOf(channel, metaNode, target),
      options: { ...(replyParams ? { replyParams } : {}), ...(replyMarkup ? { replyMarkup } : {}), previewUrl: telegraphUrl, preferClassic: true },
    });
    return sendMessageSpec(env, dest, spec);
  }

  const blockTexts = (article.content?.blocks || []).map((b) => b?.text).filter(Boolean).join("\n\n");
  const coverUrl = article.cover_media?.media_info?.original_img_url || article.cover?.url || null;
  const fallbackSpec = makeMessageSpec({
    header: { html: xHeaderHtml({ author: article.author || parentTweet?.author || {} }, { label }) },
    sections: [
      { type: "heading", text: article.title || "Article" },
      ...(coverUrl ? [{ type: "media", items: [{ type: "photo", url: coverUrl }] }] : []),
      { type: "text", text: blockTexts || article.preview_text || article.text || "" },
    ],
    footer: footerOf(channel, metaNode, target),
    options: { ...(replyParams ? { replyParams } : {}), ...(replyMarkup ? { replyMarkup } : {}) },
  });
  return sendMessageSpec(env, dest, fallbackSpec);
}

async function presentThread(env, dest, replyParams, resolved, { labelPrefix = "", channel = null, replyMarkup = null } = {}) {
  const { thread, chains, target } = resolved;
  const allNodes = chains.flat().filter(Boolean);
  const totalChars = allNodes.reduce((n, p) => n + displayText(p).length, 0);
  const mediaCount = allNodes.reduce((n, p) => n + extractXMediaItems(p).length, 0);
  const lineCount = allNodes.reduce(
    (n, p) => n + displayText(p).split(/\n+/).filter((l) => l.trim()).length,
    0
  );
  const isLong = totalChars > LONG_THREAD_CHARS || mediaCount > LONG_THREAD_MEDIA || lineCount > LONG_THREAD_LINES;

  if (isLong) {
    const telegraphUrl = await createThreadTelegraphPage(env, thread, chains, { target });
    if (telegraphUrl) {
      const label = `${labelPrefix ? `${labelPrefix} ` : ""}Thread (${thread.length} posts)`;
      const firstLine = displayText(thread[0]).slice(0, 350);
      const spec = makeMessageSpec({
        header: { html: xHeaderHtml(thread[0], { label }) },
        sections: [
          ...(firstLine ? [{ type: "text", text: firstLine }] : []),
          {
            type: "raw",
            rich: `<p><a href="${escapeHtml(telegraphUrl)}">Read full thread on Instant View</a></p>`,
            classic: `<a href="${escapeHtml(telegraphUrl)}">Read full thread on Instant View</a>`,
          },
        ],
        footer: footerOf(channel, thread[0], target),
        options: { ...(replyParams ? { replyParams } : {}), ...(replyMarkup ? { replyMarkup } : {}), previewUrl: telegraphUrl, preferClassic: true },
      });
      return sendMessageSpec(env, dest, spec);
    }
  }

  const fullSpec = buildThreadSpec(chains, {
    label: `${labelPrefix ? `${labelPrefix} ` : ""}Thread`,
    channel,
    target,
    replyParams,
    replyMarkup,
    topReplyChains: resolved.topReplyChains || [],
  });
  const html = renderRich(fullSpec);
  if (html.length <= RICH_MESSAGE_CHAR_LIMIT && countRichBlocks(html) <= RICH_MESSAGE_BLOCK_LIMIT && mediaCount <= RICH_MESSAGE_MEDIA_LIMIT) {
    return sendMessageSpec(env, dest, fullSpec);
  }

  // Fallback chunking if Telegraph failed on an extra-long thread.
  const chunks = [];
  let cur = [];
  for (const chain of chains) {
    const cand = [...cur, chain];
    const testHtml = renderRich(buildThreadSpec(cand));
    const candMedia = cand.flat().reduce((n, p) => n + extractXMediaItems(p).length, 0);
    if (cur.length > 0 && (testHtml.length > RICH_MESSAGE_CHAR_LIMIT - 500 || countRichBlocks(testHtml) > RICH_MESSAGE_BLOCK_LIMIT - 20 || candMedia > RICH_MESSAGE_MEDIA_LIMIT)) {
      chunks.push(cur);
      cur = [chain];
    } else cur = cand;
  }
  if (cur.length) chunks.push(cur);

  let firstId = null;
  for (let i = 0; i < chunks.length; i++) {
    const label = `${labelPrefix ? `${labelPrefix} ` : ""}Thread${chunks.length > 1 ? ` [${i + 1}/${chunks.length}]` : ""}`;
    const id = await sendMessageSpec(
      env,
      dest,
      buildThreadSpec(chunks[i], {
        label,
        channel: i === chunks.length - 1 ? channel : null,
        target,
        replyParams: i === 0 ? replyParams : null,
        replyMarkup: i === chunks.length - 1 ? replyMarkup : null,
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
  if (resolved.parent) chain.push({ ...resolved.parent, _via: "reply" });

  const postLabel = label || (resolved.isReply ? `${labelPrefix ? `${labelPrefix} ` : ""}Reply` : labelPrefix ? `${labelPrefix} Account` : "");
  const spec = buildPostSpec(chain, {
    label: postLabel,
    channel,
    target: resolved.target,
    replyParams,
    replyMarkup,
    previewUrl: resolved.externalLink || null,
    topReplyChains: resolved.topReplyChains || [],
  });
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
