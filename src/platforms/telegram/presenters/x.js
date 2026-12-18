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

function buildQuoteSection(nodes, depth = 1, { label = "", collapsed = null, citeHtml = null } = {}) {
  const [node, ...rest] = nodes;
  const text = displayText(node);
  const tr = getTranslation(node);
  const media = extractXMediaItems(node);
  const isReply = node._via === "reply";
  const isExp = collapsed ?? (depth >= 2 || text.length > 420);
  const cite = citeHtml ?? (isReply ? "Replying to" : rest.length > 0 || depth > 1 ? `Quote L${depth}` : "Quote");
  return {
    type: "quote",
    headerHtml: xHeaderHtml(node, { label: label || (isReply ? "Replying to" : "") }),
    text,
    translation: tr?.sourceName || null,
    media,
    article: node.article || null,
    children: rest.length > 0 ? [buildQuoteSection(rest, depth + 1)] : [],
    collapsed: isExp,
    citeHtml: cite,
  };
}

function appendTopReplySections(sections, topReplyChains = []) {
  if (!topReplyChains?.length) return;
  const total = topReplyChains.length;
  topReplyChains.forEach((rc, idx) => {
    const label = `Top Reply [${idx + 1}/${total}]`;
    sections.push(buildQuoteSection(rc, 1, { label, collapsed: true, citeHtml: label }));
  });
}

function buildPostSpec(
  chain,
  { label = "", channel = null, replyParams = null, replyMarkup = null, previewUrl = null, parent = null, topReplyChains = [] } = {}
) {
  const head = chain[0];
  const quoteNodes = chain.slice(1).filter(Boolean);
  const sections = [];
  appendNodeSections(sections, head);
  if (quoteNodes.length > 0) sections.push(buildQuoteSection(quoteNodes, 1));
  if (parent) sections.push(buildQuoteSection([{ ...parent, _via: "reply" }], 1));
  appendTopReplySections(sections, topReplyChains);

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

function buildUnifiedThreadSections(chainsSlice, { useShowMore = true } = {}) {
  const units = [];
  for (const ch of chainsSlice) {
    const post = ch[0];
    const tr = getTranslation(post);
    const raw = String(displayText(post) ?? "").replace(/\r\n?/g, "\n").trim();
    if (raw || tr) {
      const paras = raw ? raw.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean) : [];
      if (paras.length > 0) {
        paras.forEach((p, idx) => {
          units.push({
            kind: "text",
            chars: p.length,
            section: { type: "text", text: p, translation: idx === 0 ? tr?.sourceName || null : null },
          });
        });
      } else if (tr) {
        units.push({ kind: "text", chars: 0, section: { type: "text", text: "", translation: tr.sourceName } });
      }
    }
    const media = extractXMediaItems(post);
    if (media.length > 0) {
      units.push({ kind: "media", chars: 120, section: { type: "media", items: media } });
    }
    if (post?.article) {
      const body = post.article.preview_text || post.article.text || "";
      units.push({
        kind: "article",
        chars: body.length,
        section: {
          type: "details",
          summary: `Article: ${post.article.title || "Article"}`,
          richBody: textToRichParagraphs(body),
          classicBody: escapeHtml(body),
          open: true,
        },
      });
    }
    const quoteNodes = ch.slice(1).filter(Boolean);
    if (quoteNodes.length > 0) {
      units.push({
        kind: "quote",
        chars: displayText(quoteNodes[0]).length,
        section: buildQuoteSection(quoteNodes, 1),
      });
    }
  }

  const totalTextChars = units.filter((u) => u.kind === "text").reduce((s, u) => s + u.chars, 0);
  const totalMedia = units.filter((u) => u.kind === "media").reduce((s, u) => s + (u.section.items?.length || 0), 0);
  const shouldFold = useShowMore && (totalTextChars > THREAD_SHOW_MORE_MIN_CHARS || totalMedia > 1);
  if (!shouldFold) return units.map((u) => u.section);

  const visible = [];
  const hidden = [];
  let used = 0;
  let moved = false;

  for (const u of units) {
    if (moved) {
      hidden.push(u.section);
      continue;
    }
    if (u.kind === "text" && used + u.chars > THREAD_PREVIEW_CHARS) {
      const remaining = THREAD_PREVIEW_CHARS - used;
      if (visible.length === 0 && u.section.text.length > Math.max(180, remaining) + 80) {
        const [headText, tailText] = splitFirstParagraph(u.section.text, remaining);
        visible.push({ ...u.section, text: `${headText}…` });
        hidden.push({ type: "text", text: `…${tailText}` });
        moved = true;
        continue;
      }
      if (visible.length > 0) {
        moved = true;
        hidden.push(u.section);
        continue;
      }
    }
    if (u.kind === "media" && used >= THREAD_PREVIEW_CHARS * 0.9 && visible.length > 0) {
      if (visible.some((s) => s.type === "media")) {
        moved = true;
        hidden.push(u.section);
        continue;
      }
    }
    visible.push(u.section);
    used += u.chars;
  }

  if (hidden.length > 0) {
    const hiddenSpec = makeMessageSpec({ sections: hidden });
    visible.push({
      type: "details",
      summary: "Show more",
      richBody: renderRich(hiddenSpec),
      classicBody: renderClassic(hiddenSpec),
      open: false,
    });
  }
  return visible;
}

function buildThreadSpec(
  chainsSlice,
  { label = "Thread", channel = null, replyParams = null, replyMarkup = null, topReplyChains = [], useShowMore = true } = {}
) {
  const first = chainsSlice[0][0];
  const sections = buildUnifiedThreadSections(chainsSlice, { useShowMore });
  appendTopReplySections(sections, topReplyChains);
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

  const sections = [{ type: "heading", text: article.title || "Article" }];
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
  const allNodes = chains.flat().filter(Boolean);
  const mediaCount = allNodes.reduce((n, p) => n + extractXMediaItems(p).length, 0);
  const threadLabel = `${labelPrefix ? `${labelPrefix} ` : ""}Thread`;

  const fullSpec = buildThreadSpec(chains, {
    label: threadLabel,
    channel,
    replyParams,
    replyMarkup,
    topReplyChains: resolved.topReplyChains || [],
    useShowMore: true,
  });
  const html = renderRich(fullSpec);
  if (html.length <= RICH_MESSAGE_CHAR_LIMIT && countRichBlocks(html) <= RICH_MESSAGE_BLOCK_LIMIT && mediaCount <= RICH_MESSAGE_MEDIA_LIMIT) {
    return sendMessageSpec(env, dest, fullSpec);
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
    const testHtml = renderRich(buildThreadSpec(cand, { useShowMore: false }));
    const candMedia = cand.flat().reduce((n, p) => n + extractXMediaItems(p).length, 0);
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
  const spec = buildPostSpec(chain, {
    label: postLabel,
    channel,
    replyParams,
    replyMarkup,
    previewUrl: resolved.externalLink || null,
    parent: resolved.parent || null,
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
