import {
  MAX_BINARY_UPLOAD_BYTES,
  MAX_IG_CAROUSEL,
  MAX_PLAIN_TEXT_CHUNKS,
  RICH_MESSAGE_BLOCK_LIMIT,
  RICH_MESSAGE_CHAR_LIMIT,
  RICH_MESSAGE_MEDIA_LIMIT,
  TELEGRAM_CAPTION_VISIBLE_LIMIT,
  TELEGRAM_MESSAGE_MAX,
  TELEGRAM_TEXT_LIMIT,
  TG_UPLOAD_TIMEOUT_MS,
} from "../../config.js";
import { offload, offloadAvailable } from "../../slave/client.js";
import { decodeHtmlEntities, discardBody, escapeHtml, logError } from "../../util.js";
import { buildReplyParameters, noteSentMessages, tgCall, withReplyDefaults } from "./client.js";

const RICH_BLOCK_TAG_RE =
  /<(?:p|li|details|hr|img|video|audio|footer|h[1-6]|blockquote|pre|ul|ol|figure|table|tr|tg-collage|tg-slideshow)[\s>/]/gi;
const RICH_GAP = "<p> </p>";
const RICH_ANIMATION_REF_RE = /tg:\/\/video\?id=(anim_[0-9a-z]+)/g;
const richAnimationRegistry = new Map();
let richMessagesUnsupported = false;

export function resetRichSupport() {
  richMessagesUnsupported = false;
}

export function countRichBlocks(html) {
  return (String(html).match(RICH_BLOCK_TAG_RE) || []).length;
}

function richAnimationId(url) {
  let h = 0x811c9dc5;
  for (let i = 0; i < url.length; i++) {
    h ^= url.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  const id = `anim_${h.toString(36)}`;
  richAnimationRegistry.set(id, url);
  if (richAnimationRegistry.size > 500) richAnimationRegistry.delete(richAnimationRegistry.keys().next().value);
  return id;
}

function collectRichAnimationMedia(html) {
  const media = [];
  const seen = new Set();
  for (const [, id] of String(html).matchAll(RICH_ANIMATION_REF_RE)) {
    const url = richAnimationRegistry.get(id);
    if (!url || seen.has(id)) continue;
    seen.add(id);
    media.push({ id, media: { type: "animation", media: url } });
  }
  return media;
}

export function renderRichMediaHtml(mediaItems, { preferSlideshow = false, captionHtml = "" } = {}) {
  if (!Array.isArray(mediaItems) || mediaItems.length === 0) return "";
  const capped = mediaItems.slice(0, RICH_MESSAGE_MEDIA_LIMIT);
  const renderOne = (item) => {
    if (!item?.url) return "";
    if (item.type === "video") return `<video src="${escapeHtml(item.linkUrl || item.url)}"></video>`;
    if (item.type === "animation") return `<video src="tg://video?id=${richAnimationId(item.linkUrl || item.url)}"></video>`;
    return `<img src="${escapeHtml(item.url)}"/>`;
  };
  if (capped.length === 1) {
    const one = renderOne(capped[0]);
    return one ? `<tg-slideshow>${one}</tg-slideshow>` : "";
  }

  const tag = preferSlideshow || capped.length > 4 ? "tg-slideshow" : "tg-collage";
  const blocks = [];
  for (let i = 0; i < capped.length; i += 10) {
    const inner = capped.slice(i, i + 10).map(renderOne).filter(Boolean).join("");
    if (!inner) continue;
    const cap = i === 0 && captionHtml ? `<figcaption>${captionHtml}</figcaption>` : "";
    blocks.push(`<${tag}>${inner}${cap}</${tag}>`);
  }
  return blocks.join("\n");
}

export function textToRichParagraphs(text, firstLinePrefix = "") {
  const raw = ensureRtlText(String(text ?? "").replace(/\r\n?/g, "\n").trim());
  const out = [];
  let pendingGap = false;
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (!t) {
      pendingGap = out.length > 0;
      continue;
    }
    if (pendingGap) {
      out.push(RICH_GAP);
      pendingGap = false;
    }
    const prefix = out.length === 0 && firstLinePrefix ? `${firstLinePrefix} ` : "";
    out.push(`<p>${prefix}${escapeHtml(t)}</p>`);
  }
  if (out.length === 0 && firstLinePrefix) out.push(`<p>${firstLinePrefix}</p>`);
  return out.join("\n");
}

const RTL_CHAR_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const STRONG_LETTER_RE = /\p{L}/u;

export function ensureRtlText(text) {
  const raw = String(text ?? "").replace(/\r\n?/g, "\n");
  if (!RTL_CHAR_RE.test(raw)) return raw;
  return raw
    .split("\n")
    .map((line) => {
      const leading = line.match(/^\s*/)[0];
      const body = line.slice(leading.length);
      if (!body || body.startsWith("\u200F") || !RTL_CHAR_RE.test(body)) return line;
      const firstLetter = body.match(STRONG_LETTER_RE)?.[0];
      if (!firstLetter || RTL_CHAR_RE.test(firstLetter)) return line;
      return `${leading}\u200F${body}`;
    })
    .join("\n");
}

function cellMeta(cell, rtl) {
  const str = String(cell ?? "");
  if (!rtl || !str || str === "-") return { text: str, dir: "" };
  const plain = str.replace(/<[^>]+>/g, "").trim();
  if (!plain || plain === "-") return { text: str, dir: "rtl" };
  if (RTL_CHAR_RE.test(plain)) return { text: `\u200F${str}`, dir: "rtl" };
  return { text: `\u200E${str}\u200E`, dir: "ltr" };
}

function renderRichTable(headers, rows, rtl = false) {
  const flip = (cells) => (rtl ? [...cells].reverse() : cells);
  const tr = (tag, cells) =>
    `<tr>${flip(cells).map((c) => {
      const { text, dir } = cellMeta(c, rtl);
      return `<${tag}${dir ? ` dir="${dir}"` : ""}>${text}</${tag}>`;
    }).join("")}</tr>`;
  const headRow = headers?.length ? tr("th", headers) : "";
  return `<table bordered striped compact${rtl ? ' dir="rtl"' : ""}>${headRow}${rows.map((r) => tr("td", r)).join("")}</table>`;
}

function renderClassicTable(headers, rows) {
  const out = [];
  if (headers?.[0]) out.push(headers[0]);
  for (const [name, ...rest] of rows) {
    const parts = rest.map((c, i) => (c ? (headers?.[i + 1] ? `${headers[i + 1]}: ${c}` : c) : "")).filter(Boolean);
    out.push(parts.length ? `${name}: ${parts.join(" · ")}` : name);
  }
  return out.join("\n");
}

function renderQuoteRich(s) {
  const isExp = Boolean(s.collapsed || s.expandable || (!s.sections?.length && String(s.text || "").length > 420));
  const contentParts = [];
  if (s.sections?.length) {
    const bodyHtml = renderRich({ sections: s.sections });
    if (bodyHtml) contentParts.push(bodyHtml);
  } else {
    if (s.translation) contentParts.push(`<p><i>Translated from ${escapeHtml(s.translation)}:</i></p>`);
    const body = textToRichParagraphs(s.text);
    if (body) contentParts.push(body);
    if (s.media?.length) {
      const mediaHtml = renderRichMediaHtml(s.media);
      if (mediaHtml) contentParts.push(mediaHtml);
    }
    if (s.article) {
      const artBody = textToRichParagraphs(s.article.preview_text || s.article.text || "");
      contentParts.push(`<details open><summary>Article: ${escapeHtml(s.article.title || "Article")}</summary>\n${artBody}\n</details>`);
    }
    if (s.details?.richBody) {
      contentParts.push(`<details${s.details.open ? " open" : ""}><summary>${escapeHtml(s.details.summary || "Show more")}</summary>\n${s.details.richBody}\n</details>`);
    }
  }
  for (const child of s.children || []) {
    if (child) contentParts.push(renderQuoteRich(child));
  }
  if (s.commandHtml) contentParts.push(`<p>${s.commandHtml}</p>`);

  const parts = [];
  if (s.headerHtml) {
    parts.push(`<p>${s.headerHtml}</p>`);
    if (contentParts.length > 0) parts.push(RICH_GAP);
  }
  parts.push(...contentParts);
  if (s.citeHtml) parts.push(`<cite>${s.citeHtml}</cite>`);
  return `<blockquote${isExp ? " expandable" : ""}>\n${parts.join("\n")}\n</blockquote>`;
}

function flattenQuoteClassic(s, depth = 0) {
  const head = s.headerHtml ? `${depth > 0 ? "── " : ""}${s.headerHtml}` : "";
  const cmd = s.commandHtml ? s.commandHtml : "";
  let bodyPart = "";
  if (s.sections?.length) {
    bodyPart = renderClassic({ sections: s.sections });
  } else {
    const tr = s.translation ? `<i>Translated from ${escapeHtml(s.translation)}:</i>` : "";
    const body = escapeHtml(ensureRtlText(String(s.text || "").trim()));
    bodyPart = [[tr, body].filter(Boolean).join("\n"), s.details?.classicBody || ""].filter(Boolean).join("\n\n");
  }
  const own = [head, bodyPart, cmd].filter(Boolean).join("\n\n");
  const kids = (s.children || []).filter(Boolean).map((c) => flattenQuoteClassic(c, depth + 1));
  return [own, ...kids].filter(Boolean).join("\n\n");
}

function collectQuoteMedia(s) {
  if (!s) return [];
  return [
    ...(s.media || []),
    ...(s.details?.media || []),
    ...(s.sections?.length ? collectSpecMedia({ sections: s.sections }) : []),
    ...(s.children || []).flatMap(collectQuoteMedia),
  ];
}

function quoteHasRichContent(s) {
  if (!s) return false;
  return Boolean(s.collapsed || s.media?.length || s.article || s.details || s.sections?.length || s.commandHtml || s.children?.length || s.citeHtml);
}

function renderHeaderHtml(header) {
  if (!header) return "";
  if (header.html) return header.html;
  const parts = [];
  if (header.icon) parts.push(header.icon);
  if (header.label) parts.push(`${escapeHtml(header.label)}:`);
  if (header.titleHtml) parts.push(header.titleHtml);
  else if (header.title) parts.push(`<b>${escapeHtml(header.title)}</b>`);
  return parts.join(" ").trim();
}

function renderFooterRich(footer) {
  if (!footer) return "";
  const lines = [];
  const meta = [footer.date ? escapeHtml(footer.date) : "", footer.stats ? escapeHtml(footer.stats) : ""].filter(Boolean).join(" · ");
  const linkTags = (footer.links || []).map((l) => `<a href="${escapeHtml(l.url)}">${escapeHtml(l.label)}</a>`).join(" · ");
  if (footer.inlineDateWithLinks) {
    const combined = [meta ? `<i>${meta}</i>` : "", linkTags].filter(Boolean).join(" · ");
    if (combined) lines.push(`<p>${combined}</p>`);
  } else {
    if (meta) lines.push(`<p><i>${meta}</i></p>`);
    if (linkTags) lines.push(`<footer>${linkTags}</footer>`);
  }
  if (footer.signature) {
    const ch = String(footer.signature).trim();
    if (/^@[A-Za-z][A-Za-z0-9_]{3,31}$/.test(ch)) {
      lines.push(`<p><a href="https://t.me/${ch.slice(1)}">${ch}</a></p>`);
    } else if (ch && ch.toLowerCase() !== "off") {
      lines.push(`<p>${escapeHtml(ch)}</p>`);
    }
  }
  return lines.join("\n");
}

function renderFooterClassic(footer) {
  if (!footer) return "";
  const lines = [];
  const meta = [footer.date ? escapeHtml(footer.date) : "", footer.stats ? escapeHtml(footer.stats) : ""].filter(Boolean).join(" · ");
  const linkTags = (footer.links || []).map((l) => `<a href="${escapeHtml(l.url)}">${escapeHtml(l.label)}</a>`).join(" · ");
  if (footer.inlineDateWithLinks) {
    const combined = [meta ? `<i>${meta}</i>` : "", linkTags].filter(Boolean).join(" · ");
    if (combined) lines.push(combined);
  } else {
    if (meta) lines.push(`<i>${meta}</i>`);
    if (linkTags) lines.push(linkTags);
  }
  if (footer.signature) {
    const ch = String(footer.signature).trim();
    if (/^@[A-Za-z][A-Za-z0-9_]{3,31}$/.test(ch)) {
      lines.push(`<a href="https://t.me/${ch.slice(1)}">${ch}</a>`);
    } else if (ch && ch.toLowerCase() !== "off") {
      lines.push(escapeHtml(ch));
    }
  }
  return lines.join("\n");
}

export function renderRich(spec) {
  const tokens = [];
  const sections = spec?.sections || [];
  const mediaFirstIdx = spec?.options?.mediaFirst ? sections.findIndex((s) => s.type === "media" && s.items?.length) : -1;
  if (mediaFirstIdx !== -1) {
    const topMediaHtml = renderRichMediaHtml(sections[mediaFirstIdx].items, {
      preferSlideshow: sections[mediaFirstIdx].preferSlideshow,
    });
    if (topMediaHtml) tokens.push({ html: topMediaHtml, mode: "normal" });
  }

  const headerHtml = renderHeaderHtml(spec?.header);
  if (headerHtml) tokens.push({ html: `<p>${headerHtml}</p>`, mode: mediaFirstIdx !== -1 ? "tight" : "normal" });

  for (let idx = 0; idx < sections.length; idx++) {
    if (idx === mediaFirstIdx) continue;
    const s = sections[idx];
    if (s.type === "threadBreak") {
      tokens.push({ html: "", mode: "tightNext" });
      continue;
    }
    if (s.type === "divider") {
      tokens.push({ html: "<hr/>", mode: "divider" });
      continue;
    }
    if (s.type === "gap") {
      tokens.push({ html: RICH_GAP, mode: "gap" });
      continue;
    }
    if (s.type === "heading") {
      tokens.push({ html: `<h3>${escapeHtml(s.text)}</h3>`, mode: s.tight ? "tight" : "normal" });
    } else if (s.type === "text") {
      const tr = s.translation ? `<p><i>Translated from ${escapeHtml(s.translation)}:</i></p>` : "";
      const body = textToRichParagraphs(s.text, s.prefixHtml || "");
      const html = [tr, body].filter(Boolean).join("\n");
      if (html) tokens.push({ html, mode: s.tight ? "tight" : "normal" });
    } else if (s.type === "media") {
      const html = renderRichMediaHtml(s.items, { preferSlideshow: s.preferSlideshow });
      if (html) tokens.push({ html, mode: "normal" });
    } else if (s.type === "quote") {
      tokens.push({ html: renderQuoteRich(s), mode: "normal" });
    } else if (s.type === "table") {
      tokens.push({ html: renderRichTable(s.headers, s.rows, Boolean(s.rtl)), mode: "normal" });
    } else if (s.type === "list") {
      const items = (s.items || []).map((it) => `<li><b>${escapeHtml(it.label)}:</b> ${it.valueHtml ?? escapeHtml(it.value)}</li>`).join("\n");
      tokens.push({ html: `<ul>\n${items}\n</ul>`, mode: "normal" });
    } else if (s.type === "details") {
      tokens.push({ html: `<details${s.open ? " open" : ""}><summary>${escapeHtml(s.summary)}</summary>\n${s.richBody}\n</details>`, mode: "tight" });
    } else if (s.type === "raw" && s.rich) {
      tokens.push({ html: s.rich, mode: s.tight ? "tight" : "normal" });
    }
  }

  const footer = renderFooterRich(spec?.footer);
  if (footer) tokens.push({ html: footer, mode: "normal" });

  let out = "";
  let prev = null;
  let forceTightNext = false;
  for (const tok of tokens) {
    if (tok.mode === "tightNext") {
      forceTightNext = true;
      continue;
    }
    if (!tok.html) continue;
    if (!prev) {
      out = tok.html;
    } else {
      const noGap =
        forceTightNext ||
        tok.mode === "divider" ||
        tok.mode === "gap" ||
        tok.mode === "tight" ||
        prev.mode === "divider" ||
        prev.mode === "gap" ||
        /^<(?:details|hr)[\s>/]/i.test(tok.html);
      out += `${noGap ? "\n" : `\n${RICH_GAP}\n`}${tok.html}`;
    }
    forceTightNext = false;
    prev = tok;
  }
  return out;
}

export function renderClassic(spec) {
  const blocks = [];
  const headerHtml = renderHeaderHtml(spec?.header);
  if (headerHtml) blocks.push(headerHtml);

  for (const s of spec?.sections || []) {
    if (s.type === "threadBreak" || s.type === "gap") continue;
    if (s.type === "divider") {
      blocks.push("────────");
    } else if (s.type === "heading") {
      blocks.push(`<b>${escapeHtml(s.text)}</b>`);
    } else if (s.type === "text") {
      const tr = s.translation ? `<i>Translated from ${escapeHtml(s.translation)}:</i>` : "";
      const body = [s.prefixHtml || "", escapeHtml(ensureRtlText(String(s.text || "").trim()))].filter(Boolean).join(" ");
      const txt = [tr, body].filter(Boolean).join("\n");
      if (txt) blocks.push(txt);
    } else if (s.type === "quote") {
      const isExp = Boolean(s.collapsed || s.expandable || String(s.text || "").length > 420);
      blocks.push(`<blockquote${isExp ? " expandable" : ""}>${flattenQuoteClassic(s)}</blockquote>`);
    } else if (s.type === "table") {
      blocks.push(renderClassicTable(s.headers, s.rows));
    } else if (s.type === "list") {
      blocks.push((s.items || []).map((it) => `• <b>${escapeHtml(it.label)}:</b> ${it.valueHtml ?? escapeHtml(it.value)}`).join("\n"));
    } else if (s.type === "details") {
      blocks.push(`<b>${escapeHtml(s.summary)}</b>\n${s.classicBody || ""}`);
    } else if (s.type === "raw" && (s.classic ?? s.rich)) {
      blocks.push(s.classic ?? htmlToPlainText(s.rich));
    }
  }

  const footer = renderFooterClassic(spec?.footer);
  if (footer) blocks.push(footer);
  return blocks.filter(Boolean).join("\n\n");
}

export function collectSpecMedia(spec) {
  return (spec?.sections || []).flatMap((s) =>
    s.type === "media" ? s.items || [] : s.type === "details" ? s.media || [] : s.type === "quote" ? collectQuoteMedia(s) : []
  );
}

export function mustUseClassic(spec) {
  const opts = spec?.options || {};
  if (opts.preferClassic || opts.disableRich || opts.previewUrl) return true;
  const sections = spec?.sections || [];
  const hasRichOnly = sections.some(
    (s) => s.type === "threadBreak" || s.type === "table" || s.type === "details" || s.type === "divider" || (s.type === "quote" && quoteHasRichContent(s))
  );
  if (hasRichOnly) return false;
  const media = collectSpecMedia(spec);
  if (media.length === 1) {
    if (opts.richIfLongCaption && visibleHtmlLength(renderClassic(spec)) > TELEGRAM_CAPTION_VISIBLE_LIMIT) {
      return false;
    }
    return true;
  }
  return false;
}

export function htmlToPlainText(html) {
  const withLinks = String(html ?? "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<a\s+href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, label) =>
      /^@\w+$/.test(label) ? label : `${label} (${href})`
    )
    .replace(/<\/(?:p|blockquote|h\d|li|footer|details|summary)>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return decodeHtmlEntities(withLinks)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function splitPlainText(text, limit = TELEGRAM_TEXT_LIMIT) {
  const chunks = [];
  let rest = String(text ?? "");
  while (rest.length > limit) {
    let cut = rest.lastIndexOf("\n", limit);
    if (cut < limit * 0.5) cut = rest.lastIndexOf(" ", limit);
    if (cut < limit * 0.5) cut = limit;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks.filter(Boolean);
}

async function sendPlainTextChunks(botToken, chatId, replyParams, html) {
  const plain = htmlToPlainText(html);
  if (!plain) return null;
  const chunks = splitPlainText(plain);
  const capped = chunks.slice(0, MAX_PLAIN_TEXT_CHUNKS);
  if (chunks.length > capped.length) capped[capped.length - 1] += "\n\n[truncated]";
  let lastId = null;
  let rp = replyParams;
  for (const chunk of capped) {
    const res = await tgCall(botToken, "sendMessage", {
      chat_id: chatId,
      text: chunk,
      link_preview_options: { is_disabled: true },
      ...(rp ? { reply_parameters: rp } : {}),
    });
    if (!res.ok) break;
    lastId = res.result?.message_id ?? lastId;
    if (lastId) rp = null;
  }
  return lastId;
}

export async function sendTextReply(botToken, chatId, replyParams, html, previewUrl = null, replyMarkup = null) {
  if (!html) return null;
  const linkPreviewOptions = previewUrl
    ? { is_disabled: false, url: previewUrl, prefer_large_media: true, show_above_text: false }
    : { is_disabled: true };

  if (html.length <= TELEGRAM_MESSAGE_MAX) {
    const res = await tgCall(botToken, "sendMessage", {
      chat_id: chatId,
      text: html,
      parse_mode: "HTML",
      link_preview_options: linkPreviewOptions,
      ...(replyParams ? { reply_parameters: replyParams } : {}),
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
    if (res.ok) return res.result?.message_id ?? null;
    if (res.status !== 400) return null;
  }
  return sendPlainTextChunks(botToken, chatId, replyParams, html);
}

export async function sendAudioReply(botToken, chatId, replyParams, audioUrl, captionHtml = "") {
  if (!audioUrl) return null;
  const res = await tgCall(botToken, "sendAudio", {
    chat_id: chatId,
    audio: audioUrl,
    ...(captionHtml ? { caption: captionHtml, parse_mode: "HTML" } : {}),
    ...(replyParams ? { reply_parameters: replyParams } : {}),
  });
  return res.ok ? res.result?.message_id ?? null : null;
}

export function visibleHtmlLength(html) {
  return String(html ?? "")
    .replace(/<[^>]+>/g, "")
    .replace(/&(?:#\d+|#x[0-9a-f]+|[a-z]+);/gi, "x").length;
}

export function splitHtmlCaption(html, limit = TELEGRAM_CAPTION_VISIBLE_LIMIT) {
  html = String(html ?? "");
  if (visibleHtmlLength(html) <= limit) return [html, ""];
  const stack = [];
  let visible = 0;
  let lastLine = null;
  let lastSpace = null;
  let lastAny = null;
  const mark = (at) => ({ at, stack: stack.slice() });

  for (const m of html.matchAll(/<[^>]+>|&(?:#\d+|#x[0-9a-f]+|[a-z]+);|[\s\S]/gi)) {
    const token = m[0];
    if (token.startsWith("<") && token.length > 1) {
      const close = token.match(/^<\/([a-z0-9-]+)/i);
      if (close) {
        const i = stack.map((t) => t.name).lastIndexOf(close[1].toLowerCase());
        if (i !== -1) stack.splice(i);
      } else if (!/\/>$/.test(token) && !/^<br\b/i.test(token)) {
        stack.push({ name: token.match(/^<([a-z0-9-]+)/i)[1].toLowerCase(), open: token });
      }
      continue;
    }
    if (visible + 1 > limit) break;
    if (token === "\n") lastLine = mark(m.index);
    else if (/\s/.test(token)) lastSpace = mark(m.index);
    visible += 1;
    lastAny = mark(m.index + token.length);
  }

  const lineFarEnough = lastLine && visibleHtmlLength(html.slice(0, lastLine.at)) >= limit / 2;
  const spaceFarEnough = lastSpace && visibleHtmlLength(html.slice(0, lastSpace.at)) >= limit / 2;
  const cut = (lineFarEnough ? lastLine : null) || (spaceFarEnough ? lastSpace : null) || lastAny;
  const closing = cut.stack.slice().reverse().map((t) => `</${t.name}>`).join("");
  const reopening = cut.stack.map((t) => t.open).join("");
  return [html.slice(0, cut.at).replace(/\s+$/, "") + closing, reopening + html.slice(cut.at).replace(/^\s+/, "")];
}

function mediaMethodFor(item) {
  if (item.type === "video") return { endpoint: "sendVideo", field: "video" };
  if (item.type === "animation") return { endpoint: "sendAnimation", field: "animation" };
  return { endpoint: "sendPhoto", field: "photo" };
}

export function mediaFileName(item, contentType) {
  const ct = String(contentType || "").toLowerCase();
  let ext = "jpg";
  if (item.type === "video") ext = "mp4";
  else if (item.type === "animation") ext = ct.includes("mp4") ? "mp4" : "gif";
  else if (ct.includes("png")) ext = "png";
  else if (ct.includes("webp")) ext = "webp";
  return `media.${ext}`;
}

function uploadFields(chatId, replyParams, item, captionHtml) {
  return withReplyDefaults({
    chat_id: chatId,
    ...(captionHtml ? { caption: captionHtml, parse_mode: "HTML" } : {}),
    ...(item.type === "video" ? { supports_streaming: true } : {}),
    ...(item.spoiler ? { has_spoiler: true } : {}),
    ...(replyParams ? { reply_parameters: replyParams } : {}),
  });
}

export function buildStreamingMultipart(fields, fileField, fileName, fileType, mediaBody, maxBytes) {
  const boundary = `----xbot${crypto.randomUUID().replace(/-/g, "")}`;
  const enc = new TextEncoder();
  let head = "";
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue;
    const text = typeof value === "object" ? JSON.stringify(value) : String(value);
    head += `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${text}\r\n`;
  }
  head += `--${boundary}\r\nContent-Disposition: form-data; name="${fileField}"; filename="${fileName}"\r\nContent-Type: ${fileType}\r\n\r\n`;
  const headBytes = enc.encode(head);
  const tailBytes = enc.encode(`\r\n--${boundary}--\r\n`);
  const reader = mediaBody.getReader();
  let sent = 0;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(headBytes);
    },
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        if (sent === 0) controller.error(new Error("Empty media file"));
        else {
          controller.enqueue(tailBytes);
          controller.close();
        }
        return;
      }
      sent += value.byteLength;
      if (sent > maxBytes) {
        reader.cancel().catch(() => {});
        controller.error(new Error(`File exceeds ${Math.round(maxBytes / 1048576)} MB upload limit`));
        return;
      }
      controller.enqueue(value);
    },
    cancel(reason) {
      reader.cancel(reason).catch(() => {});
    },
  });
  return { stream, contentType: `multipart/form-data; boundary=${boundary}`, overhead: headBytes.byteLength + tailBytes.byteLength };
}

async function uploadSingleMediaBytes(botToken, chatId, replyParams, item, captionHtml) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TG_UPLOAD_TIMEOUT_MS);
  const limitLabel = `${Math.round(MAX_BINARY_UPLOAD_BYTES / 1048576)} MB`;
  try {
    const mediaRes = await fetch(item.url, { headers: { "User-Agent": "TelegramBot (like TwitterBot)" }, redirect: "follow", signal: controller.signal });
    if (!mediaRes.ok) {
      discardBody(mediaRes);
      return { messageId: null, error: `HTTP ${mediaRes.status}` };
    }
    const lenHeader = mediaRes.headers.get("content-length");
    const knownLength = lenHeader ? Number(lenHeader) : null;
    if (knownLength !== null && knownLength > MAX_BINARY_UPLOAD_BYTES) {
      discardBody(mediaRes);
      return { messageId: null, error: `File exceeds ${limitLabel} upload limit` };
    }
    const ct = (mediaRes.headers.get("content-type") || "").toLowerCase();
    if (ct.startsWith("text/html") || !mediaRes.body) {
      discardBody(mediaRes);
      return { messageId: null, error: "Proxy returned HTML instead of media" };
    }
    const { endpoint, field } = mediaMethodFor(item);
    const fields = uploadFields(chatId, replyParams, item, captionHtml);
    const multipart = buildStreamingMultipart(fields, field, mediaFileName(item, ct), ct || "application/octet-stream", mediaRes.body, MAX_BINARY_UPLOAD_BYTES);
    let body = multipart.stream;
    if (knownLength !== null && typeof FixedLengthStream !== "undefined") {
      const fixed = new FixedLengthStream(knownLength + multipart.overhead);
      multipart.stream.pipeTo(fixed.writable).catch(() => {});
      body = fixed.readable;
    }
    const res = await fetch(`https://api.telegram.org/bot${botToken}/${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": multipart.contentType },
      body,
      duplex: "half",
      signal: controller.signal,
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data?.ok && data.result?.message_id) {
      noteSentMessages(fields.chat_id, data.result);
      return { messageId: data.result.message_id, error: null };
    }
    return { messageId: null, error: data?.description || `Telegram HTTP ${res.status}` };
  } catch (err) {
    return { messageId: null, error: err?.message || "Upload failed" };
  } finally {
    clearTimeout(timer);
  }
}

async function uploadMedia(botToken, chatId, replyParams, item, captionHtml) {
  if (offloadAvailable("upload")) {
    const { endpoint, field } = mediaMethodFor(item);
    const fields = uploadFields(chatId, replyParams, item, captionHtml);
    const out = await offload("upload", { botToken, endpoint, field, fields, item: { url: item.url, type: item.type }, maxBytes: MAX_BINARY_UPLOAD_BYTES }, 58000);
    if (out.ok && out.result) {
      const r = out.result;
      if (r.messageId) {
        if (r.message) noteSentMessages(fields.chat_id, r.message);
        return { messageId: r.messageId, error: null };
      }
      if (r.stage !== "source") return { messageId: null, error: r.error || "Upload failed" };
    } else if (out.maybeRan) {
      return { messageId: null, error: "Upload took too long", final: true };
    }
  }
  return uploadSingleMediaBytes(botToken, chatId, replyParams, item, captionHtml);
}

async function sendSingleMedia(botToken, chatId, replyParams, item, captionHtml) {
  const { endpoint, field } = mediaMethodFor(item);
  const byLink = (url) =>
    tgCall(botToken, endpoint, {
      chat_id: chatId,
      [field]: url,
      ...(captionHtml ? { caption: captionHtml, parse_mode: "HTML" } : {}),
      ...(item.type === "video" ? { supports_streaming: true } : {}),
      ...(item.spoiler ? { has_spoiler: true } : {}),
      ...(replyParams ? { reply_parameters: replyParams } : {}),
    });

  const res = await byLink(item.url);
  if (res.ok && res.result?.message_id) return { messageId: res.result.message_id, error: null };
  if (res.status !== 400) return { messageId: null, error: res.error };

  const uploaded = await uploadMedia(botToken, chatId, replyParams, item, captionHtml);
  if (uploaded.messageId || uploaded.final) return uploaded;
  if (item.linkUrl) {
    const smaller = await byLink(item.linkUrl);
    if (smaller.ok && smaller.result?.message_id) return { messageId: smaller.result.message_id, error: null };
  }
  return { messageId: null, error: uploaded.error || res.error };
}

export async function sendMediaReply(botToken, chatId, replyParams, mediaItems, captionHtml) {
  if (!mediaItems?.length) return { messageId: null, error: "No media items" };
  const cappedItems = mediaItems.slice(0, MAX_IG_CAROUSEL);
  const [inlineCaption, captionRest] = splitHtmlCaption(captionHtml || "");

  const albumItems = cappedItems.filter((i) => i.type !== "animation");
  const gifItems = cappedItems.filter((i) => i.type === "animation");
  const units = gifItems.map((gif) => [gif]);
  for (let offset = 0; offset < albumItems.length; offset += 10) units.push(albumItems.slice(offset, offset + 10));

  let firstMsgId = null;
  let lastError = null;
  for (let u = 0; u < units.length; u++) {
    const unitReplyParams = firstMsgId ? { message_id: firstMsgId } : replyParams;
    const cap = u === 0 ? inlineCaption : "";
    let sent;
    if (units[u].length === 1) {
      sent = await sendSingleMedia(botToken, chatId, unitReplyParams, units[u][0], cap);
    } else {
      const mediaPayload = units[u].map((item, idx) => ({
        type: item.type === "animation" ? "video" : item.type,
        media: item.url,
        ...(item.type !== "photo" ? { supports_streaming: true } : {}),
        ...(item.spoiler ? { has_spoiler: true } : {}),
        ...(idx === 0 && cap ? { caption: cap, parse_mode: "HTML" } : {}),
      }));
      const res = await tgCall(botToken, "sendMediaGroup", { chat_id: chatId, media: mediaPayload, ...(unitReplyParams ? { reply_parameters: unitReplyParams } : {}) });
      if (res.ok && res.result?.[0]?.message_id) {
        sent = { messageId: res.result[0].message_id, error: null };
      } else {
        let fId = null;
        let fErr = res.error;
        for (let i = 0; i < units[u].length; i++) {
          const single = await sendSingleMedia(botToken, chatId, fId ? null : unitReplyParams, units[u][i], i === 0 ? cap : "");
          if (single.messageId && !fId) fId = single.messageId;
          else if (!single.messageId && single.error) fErr = single.error;
        }
        sent = { messageId: fId, error: fId ? null : fErr };
      }
    }
    if (sent.messageId && !firstMsgId) firstMsgId = sent.messageId;
    else if (!sent.messageId && sent.error) lastError = sent.error;
  }

  if (firstMsgId && captionRest) await sendTextReply(botToken, chatId, { message_id: firstMsgId }, captionRest, null);
  return { messageId: firstMsgId, error: firstMsgId ? null : lastError };
}

export async function sendRichReply(botToken, chatId, replyParams, html, replyMarkup = null) {
  if (!botToken || !chatId || !html) return { messageId: null, error: "Missing required sendRichMessage parameters" };
  if (richMessagesUnsupported) return { messageId: null, error: "sendRichMessage is not supported by this Bot API server" };
  if (countRichBlocks(html) > RICH_MESSAGE_BLOCK_LIMIT) return { messageId: null, error: "Rich message has too many blocks" };

  const media = collectRichAnimationMedia(html);
  const res = await tgCall(botToken, "sendRichMessage", {
    chat_id: chatId,
    rich_message: { html, ...(media.length > 0 ? { media } : {}) },
    ...(replyParams ? { reply_parameters: replyParams } : {}),
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
  if (res.ok && res.result?.message_id) return { messageId: res.result.message_id, error: null };
  if (res.status === 404) richMessagesUnsupported = true;
  return { messageId: null, error: res.error };
}

export async function sendMessageSpec(env, dest, spec, { classicFallback = null } = {}) {
  const opts = spec?.options || {};
  const replyParams = opts.replyParams || buildReplyParameters(opts.replyTo, opts.quoteText);
  const useClassic = mustUseClassic(spec);

  if (!useClassic && !richMessagesUnsupported) {
    const richHtml = renderRich(spec);
    if (richHtml && richHtml.length <= RICH_MESSAGE_CHAR_LIMIT) {
      const rich = await sendRichReply(env.BOT_TOKEN, dest, replyParams, richHtml, opts.replyMarkup || null);
      if (rich.messageId) return rich.messageId;
      logError("rich message refused, sending classic format", rich.error);
    }
  }

  if (classicFallback) return classicFallback(replyParams);

  const media = collectSpecMedia(spec);
  const classicHtml = renderClassic(spec);
  if (media.length > 0) {
    const sent = await sendMediaReply(env.BOT_TOKEN, dest, replyParams, media, classicHtml);
    if (sent.messageId) return sent.messageId;
  }
  return sendTextReply(env.BOT_TOKEN, dest, replyParams, classicHtml, opts.previewUrl || null, opts.replyMarkup || null);
}
