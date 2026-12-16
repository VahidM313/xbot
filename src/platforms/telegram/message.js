import { config } from "../../config.js";
import { escapeHtml } from "../../util.js";
import { badgeOf } from "../x/target.js";

const BADGE_CHAR = { blue: "🔹", gold: "🔸", grey: "🏛️" };

export function platformIcon(platform) {
  return config.platformIcons?.[platform] || (platform === "x" ? "𝕏" : platform === "instagram" ? "📷" : "🤖");
}

export function badgePrefixHtml(author) {
  const kind = badgeOf(author);
  if (!kind) return "";
  const fallback = BADGE_CHAR[kind];
  const customId = config.xBadgeEmojiIds?.[kind];
  return customId ? `<tg-emoji emoji-id="${escapeHtml(customId)}">${fallback}</tg-emoji> ` : `${fallback} `;
}

export function xNameHtml(author) {
  const badge = badgePrefixHtml(author).trim();
  const rawName = escapeHtml(author?.name || author?.screen_name || "Unknown");
  const name = `<b>${rawName}</b>${badge ? ` ${badge}` : ""}`;
  const sn = String(author?.screen_name || "").replace(/^@/, "");
  if (!sn) return name;
  const handleLink = `<a href="${escapeHtml(`https://x.com/${encodeURIComponent(sn)}`)}">@${escapeHtml(sn)}</a>`;
  return `${name} · ${handleLink}`;
}

export function xHeaderHtml(node, { label = "", quotedBy = null } = {}) {
  const icon = platformIcon("x");
  const main = `${icon} ${label ? `${escapeHtml(label)}: ` : ""}${xNameHtml(node?.author)}`;
  return quotedBy ? `${main} | Quoted by ${icon} ${xNameHtml(quotedBy.author)}` : main;
}

export function makeMessageSpec({ header = null, sections = [], footer = null, options = {} } = {}) {
  return { header, sections: sections.filter(Boolean), footer, options };
}

export function noticeSpec(title, reason, { replyTo = null } = {}) {
  return makeMessageSpec({
    sections: [
      { type: "raw", rich: `<p><b>Could not fetch ${escapeHtml(title)}</b></p>`, classic: `<b>Could not fetch ${escapeHtml(title)}</b>` },
      { type: "raw", rich: `<p><i>${escapeHtml(reason)}</i></p>`, classic: `<i>${escapeHtml(reason)}</i>` },
    ],
    options: replyTo ? { replyTo } : {},
  });
}

export function replyTextSpec(lines, { replyTo = null, quoteText = "" } = {}) {
  return makeMessageSpec({
    sections: lines.map((line) =>
      line === ""
        ? { type: "gap" }
        : { type: "raw", rich: `<p>${line}</p>`, classic: line, tight: true }
    ),
    options: { ...(replyTo ? { replyTo } : {}), ...(quoteText ? { quoteText } : {}) },
  });
}

export function tableSpec({ title = "", headers = [], rows = [], rtl = false, notes = [], replyTo = null } = {}) {
  const sections = [];
  if (title) sections.push({ type: "heading", text: title });
  if (rows.length) sections.push({ type: "table", headers, rows, rtl });
  for (const n of notes.filter(Boolean)) sections.push({ type: "raw", rich: `<p>${n}</p>`, classic: n });
  return makeMessageSpec({ sections, options: replyTo ? { replyTo } : {} });
}
