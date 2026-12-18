import { escapeHtml, formatDateTime } from "../../../util.js";
import { splitTrailingHashtags } from "../../instagram/fetch.js";
import { makeMessageSpec, noticeSpec, platformIcon } from "../message.js";
import { sendAudioReply, sendMessageSpec } from "../render.js";

const IG_TOKEN_RE = /(^|[^\w.@/])@([A-Za-z0-9._]{1,30})|(^|[^\p{L}\p{N}_&])#([\p{L}\p{N}_]+)/gu;
const PERSIAN_SCRIPT_RE = /[\u0600-\u06FF]/;

export function linkifyInstagramText(text) {
  const str = String(text || "");
  let out = "";
  let last = 0;
  for (const m of str.matchAll(IG_TOKEN_RE)) {
    out += escapeHtml(str.slice(last, m.index));
    if (m[2]) {
      const prefix = escapeHtml(m[1]);
      const handle = m[2].replace(/\.+$/, "");
      const trailingDots = m[2].slice(handle.length);
      if (handle) {
        out += `${prefix}<a href="https://www.instagram.com/${encodeURIComponent(handle)}/">@${escapeHtml(handle)}</a>${escapeHtml(trailingDots)}`;
      } else {
        out += escapeHtml(m[0]);
      }
    } else if (m[4]) {
      const prefix = escapeHtml(m[3]);
      const tag = m[4];
      out += `${prefix}<a href="https://www.instagram.com/explore/tags/${encodeURIComponent(tag)}/">#${escapeHtml(tag)}</a>`;
    }
    last = m.index + m[0].length;
  }
  out += escapeHtml(str.slice(last));
  return out;
}

function linkifiedRichParagraphs(text) {
  const raw = String(text || "").replace(/\r\n?/g, "\n").trim();
  const out = [];
  let pendingGap = false;
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (!t) {
      pendingGap = out.length > 0;
      continue;
    }
    if (pendingGap) {
      out.push("<p>\u00A0</p>");
      pendingGap = false;
    }
    out.push(`<p>${linkifyInstagramText(t)}</p>`);
  }
  return out.join("\n");
}

function igHeaderHtml(best) {
  const icon = platformIcon("instagram");
  const author = String(best.author || "").trim();
  const handle = String(best.authorHandle || "").trim().replace(/^@+/, "");
  if (author && handle) {
    return `${icon} <b>${escapeHtml(author)}</b> · <a href="https://www.instagram.com/${encodeURIComponent(handle)}/">@${escapeHtml(handle)}</a>`;
  }
  if (author) return `${icon} <b>${escapeHtml(author)}</b>`;
  if (handle) return `${icon} <a href="https://www.instagram.com/${encodeURIComponent(handle)}/"><b>@${escapeHtml(handle)}</b></a>`;
  return `${icon} <b>Instagram</b>`;
}

function igDateText(best) {
  if (!best?.created_at && !best?.created_timestamp) return "";
  const lang =
    best.translation?.sourceLang ||
    (PERSIAN_SCRIPT_RE.test(String(best.caption || "")) ? "fa" : "en");
  return formatDateTime({ ...best, lang });
}

function igStatsText(best) {
  const parts = [];
  if (best.stats) parts.push(best.stats);
  if (best.imgIndex) {
    const total = best.media?.length || 0;
    parts.push(total > 1 ? `Slide ${best.imgIndex}/${total}` : `Slide ${best.imgIndex}`);
  }
  return parts.join(" · ");
}

export function buildInstagramSpec(best, { replyParams = null, noblur = false } = {}) {
  const sections = [];
  const { main, hashtags } = splitTrailingHashtags(best.caption || "");
  const displayCaption = best.translation?.text ? best.translation.text : main;

  if (best.translation?.text && best.translation?.sourceName) {
    const label = `Translated from ${best.translation.sourceName}:`;
    sections.push({
      type: "raw",
      rich: `<p><i>${escapeHtml(label)}</i></p>`,
      classic: `<i>${escapeHtml(label)}</i>`,
      tight: true,
    });
  }

  if (displayCaption) {
    sections.push({
      type: "raw",
      rich: linkifiedRichParagraphs(displayCaption),
      classic: linkifyInstagramText(displayCaption),
    });
  }

  if (hashtags) {
    const richTags = linkifiedRichParagraphs(hashtags);
    const classicTags = linkifyInstagramText(hashtags);
    sections.push({
      type: "raw",
      rich: `<blockquote expandable>\n${richTags}\n</blockquote>`,
      classic: `<blockquote expandable>${classicTags}</blockquote>`,
    });
  }

  if (best.media?.length) {
    const applySpoiler = Boolean(best.sensitive && !noblur);
    const items = applySpoiler ? best.media.map((m) => ({ ...m, spoiler: true })) : best.media;
    sections.push({ type: "media", items, preferSlideshow: items.length > 1 });
  }

  const date = igDateText(best);
  const stats = igStatsText(best);

  return makeMessageSpec({
    header: { html: igHeaderHtml(best) },
    sections,
    footer: {
      ...(date ? { date } : {}),
      ...(stats ? { stats } : {}),
      links: [
        { label: "Original", url: best.originalUrl },
        { label: best.proxyHost, url: best.proxyUrl },
      ],
    },
    options: {
      ...(replyParams ? { replyParams } : {}),
      ...(best.media?.length === 1 ? { preferClassic: true } : {}),
    },
  });
}

export async function presentInstagram(env, dest, replyParams, best, { userMessageId = null, noblur = false } = {}) {
  if (!best || !best.media?.length) {
    if (userMessageId) {
      await sendMessageSpec(env, dest, noticeSpec("Instagram", "nothing fetched from proxies for this link.", { replyTo: userMessageId }));
    }
    return null;
  }
  const sentId = await sendMessageSpec(env, dest, buildInstagramSpec(best, { replyParams, noblur }));
  if (!sentId) {
    if (userMessageId) {
      await sendMessageSpec(env, dest, noticeSpec("Instagram", "media could not be sent.", { replyTo: userMessageId }));
    }
    return null;
  }
  if (best.audioUrl && best.media.every((m) => m.type === "photo")) {
    await sendAudioReply(env.BOT_TOKEN, dest, { message_id: sentId }, best.audioUrl);
  }
  return sentId;
}
