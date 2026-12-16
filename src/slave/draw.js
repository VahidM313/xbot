// Draws a post card (or a thread) as a picture, with no browser: @napi-rs/canvas (Skia) lays
// out and paints everything here. The bot sends the card already prepared (src/x/card.js):
//   { theme: "dark"|"dim"|"light", above: [post], posts: [post], replies: [post] }
//   (above: the post a reply answers, /img up; replies: its top replies, /img topc; either may
//   be missing, and a long card's later pictures may have only replies)
//   post: { name, handle, avatar, badge: "blue"|"gold"|"grey"|null, date, replyingTo,
//           text: [{ t, link }], media: [{ type: "photo"|"video"|"gif", src, width, height,
//           duration }], article: { title, preview, cover } | null, poll: { choices:
//           [{ label, pct, lead }], footer } | null, quote: post | null,
//           translatedFrom: "Japanese" | null (text is then the translation; drawn under
//           "Translated from Japanese" with the Grok logo) }
//   card.lang: the post's language, for the order of the Chinese/Japanese/Korean fonts.
// No counts (likes, views...): the card shows the post, not its stats.
// One post gets the large layout (opened on its own); several, the thread layout. Posts above
// it are joined to it by a line; replies come under it, a line across the card between each.
// Sizes below are in points; the picture is drawn at twice that (1200 px wide).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GlobalFonts, Path2D, createCanvas, loadImage } from "@napi-rs/canvas";

const WIDTH = 600;
const SCALE = 2;
const PAD = 16;
const ACCENT = "#1d9bf0";
const THEMES = {
  dark: { bg: "#000000", text: "#e7e9ea", muted: "#71767b", border: "#2f3336", tile: "#16181c" },
  dim: { bg: "#15202b", text: "#f7f9f9", muted: "#8b98a5", border: "#38444d", tile: "#1e2732" },
  light: { bg: "#ffffff", text: "#0f1419", muted: "#536471", border: "#eff3f4", tile: "#f7f9f9" },
};
const BADGE_COLORS = { blue: ACCENT, gold: "#e2b719", grey: "#829aab" };

/* ---------- Fonts ---------- */

// Each file gets a name of its own, so fonts installed on the machine can't stand in for them.
// A character is drawn with the first font in this order that has it: Inter for Latin,
// Vazirmatn for Persian and Arabic, Noto Sans for the rest of Latin, Cyrillic, Greek and
// Vietnamese, then Noto fonts for other scripts, Chinese/Japanese/Korean (in the post's
// language's order: their shared characters are drawn differently), emoji, symbols.
// [file name before -Regular/-Bold, extension, has a bold file]
const FONT_DIR = fileURLToPath(new URL("../../assets/fonts/", import.meta.url));
const TEXT_FONTS = [
  ["Inter", "ttf", true],
  ["Vazirmatn", "ttf", true],
  ...[
    "NotoSans", "NotoSansHebrew", "NotoSansDevanagari", "NotoSansBengali", "NotoSansTamil", "NotoSansTelugu",
    "NotoSansGujarati", "NotoSansGurmukhi", "NotoSansKannada", "NotoSansMalayalam", "NotoSansSinhala", "NotoSansThai",
    "NotoSansLao", "NotoSansKhmer", "NotoSansMyanmar", "NotoSansGeorgian", "NotoSansArmenian", "NotoSansEthiopic",
  ].map((f) => [f, "ttf", true]),
];
const CJK_FONTS = { ja: "NotoSansJP", ko: "NotoSansKR", sc: "NotoSansSC", tc: "NotoSansTC" };
const LAST_FONTS = [
  ["NotoColorEmoji", "ttf", false],
  ["NotoSansSymbols2", "ttf", false],
  ["NotoSansMath", "ttf", false],
];
let registered = null;

const alias = (name, bold) => `XBot${name}${bold ? "Bold" : ""}`;

function registerFonts() {
  if (registered) return;
  registered = new Set();
  const all = [...TEXT_FONTS, ...Object.values(CJK_FONTS).map((f) => [f, "otf", true]), ...LAST_FONTS];
  for (const [name, ext, hasBold] of all) {
    for (const bold of hasBold ? [false, true] : [false]) {
      const file = name === "NotoColorEmoji" ? "NotoColorEmoji.ttf" : `${name}-${bold ? "Bold" : "Regular"}.${ext}`;
      if (GlobalFonts.registerFromPath(path.join(FONT_DIR, file), alias(name, bold))) registered.add(alias(name, bold));
    }
  }
  if (!registered.has(alias("Inter", false))) throw new Error("the fonts didn't load");
}

// The order of the Chinese/Japanese/Korean fonts for the card's language.
let cjkOrder = ["ja", "sc", "tc", "ko"];

function setCjkOrder(lang) {
  const l = String(lang || "").toLowerCase();
  const first = l.startsWith("ko") ? "ko" : /^zh-(tw|hk|hant|mo)/.test(l) ? "tc" : l.startsWith("zh") ? "sc" : "ja";
  cjkOrder = [first, ...["ja", "sc", "tc", "ko"].filter((k) => k !== first)];
}

// The font list for ctx.font: bold files where there are some, else the regular ones.
function font(size, bold = false) {
  const names = [...TEXT_FONTS.map(([n]) => n), ...cjkOrder.map((k) => CJK_FONTS[k]), ...LAST_FONTS.map(([n]) => n)];
  const families = names
    .map((n) => (bold && registered.has(alias(n, true)) ? alias(n, true) : alias(n, false)))
    .filter((a) => registered.has(a));
  return `${size}px ${families.join(", ")}`;
}

/* ---------- Direction ---------- */

const RTL_CHAR = /[֐-ࣿיִ-﷿ﹰ-﻿]/;

// "rtl" or "ltr" from the first letter (digits count as "ltr", as they are written), else null.
function strongDir(text) {
  let digits = false;
  for (const ch of text) {
    if (RTL_CHAR.test(ch)) return "rtl";
    if (/\p{L}/u.test(ch)) return "ltr";
    if (/\p{N}/u.test(ch)) digits = true;
  }
  return digits ? "ltr" : null;
}

/* ---------- Text layout ---------- */

// Words of a text (segments [{ t, link }]) by paragraph; a word keeps its coloured parts.
function paragraphsOf(segments) {
  const paragraphs = [[]];
  let word = null;
  const end = () => {
    if (word) paragraphs[paragraphs.length - 1].push(word);
    word = null;
  };
  for (const seg of segments || []) {
    for (const piece of String(seg?.t ?? "").replace(/\r\n?/g, "\n").split(/(\n|[ \t]+)/)) {
      if (piece === "\n") {
        end();
        paragraphs.push([]);
      } else if (/^[ \t]+$/.test(piece)) {
        end();
      } else if (piece) {
        word ??= { parts: [] };
        word.parts.push({ t: piece, link: Boolean(seg.link) });
      }
    }
  }
  end();
  return paragraphs;
}

const wordText = (w) => w.parts.map((p) => p.t).join("");

// A word wider than the line (a long link) is cut into pieces that fit.
function splitLongWord(m, word, width) {
  const out = [];
  let current = { parts: [] };
  let currentW = 0;
  for (const part of word.parts) {
    let buf = "";
    for (const ch of Array.from(part.t)) {
      const w = m.measureText(buf + ch).width;
      if (currentW + w > width && (buf || current.parts.length)) {
        if (buf) current.parts.push({ t: buf, link: part.link });
        out.push(current);
        current = { parts: [] };
        currentW = 0;
        buf = ch;
      } else {
        buf += ch;
      }
    }
    if (buf) {
      current.parts.push({ t: buf, link: part.link });
      currentW += m.measureText(buf).width;
    }
  }
  if (current.parts.length) out.push(current);
  return out;
}

// Lines of a text within width: { lines: [{ words, dir }], height }. maxLines cuts the text
// with "…".
function layoutText(m, segments, { size, bold = false, lineHeight, width, maxLines = Infinity }) {
  m.font = font(size, bold);
  const space = m.measureText(" ").width;
  const lines = [];
  for (const words of paragraphsOf(segments)) {
    const dir = strongDir(words.map(wordText).join(" ")) || "ltr";
    let line = [];
    let lineW = 0;
    const measured = [];
    for (const word of words) {
      const w = word.parts.reduce((n, p) => n + m.measureText(p.t).width, 0);
      if (w > width) measured.push(...splitLongWord(m, word, width).map((x) => ({ ...x, w: m.measureText(wordText(x)).width })));
      else measured.push({ ...word, w });
    }
    for (const word of measured) {
      const add = (line.length ? space : 0) + word.w;
      if (line.length && lineW + add > width) {
        lines.push({ words: line, dir });
        line = [];
        lineW = 0;
      }
      lineW += (line.length ? space : 0) + word.w;
      line.push(word);
    }
    lines.push({ words: line, dir });
  }
  // No blank lines at the start or the end.
  while (lines.length && lines[0].words.length === 0) lines.shift();
  while (lines.length && lines[lines.length - 1].words.length === 0) lines.pop();
  if (lines.length > maxLines) {
    lines.length = maxLines;
    const last = lines[maxLines - 1];
    last.words = fitWords(m, [...last.words, { parts: [{ t: "…", link: false }] }], width, space);
  }
  return { lines, height: lines.length * lineHeight, size, bold, lineHeight, width, space };
}

// Drops words before the final "…" until the line fits.
function fitWords(m, words, width, space) {
  const total = (ws) => ws.reduce((n, w, i) => n + (i ? space : 0) + m.measureText(wordText(w)).width, 0);
  while (words.length > 1 && total(words) > width) words.splice(words.length - 2, 1);
  return words;
}

function drawText(ctx, layout, x, y, colors) {
  ctx.font = font(layout.size, layout.bold);
  ctx.textBaseline = "middle";
  layout.lines.forEach((line, i) => drawLine(ctx, line, x, y + i * layout.lineHeight + layout.lineHeight / 2, layout, colors));
}

// A line in one colour is drawn in one go (Skia orders mixed Persian and English itself); a
// line with links is placed word by word: runs of the same direction, in the paragraph's order.
function drawLine(ctx, line, x, mid, layout, { text, link }) {
  if (line.words.length === 0) return;
  const plain = line.words.every((w) => w.parts.every((p) => !p.link));
  if (plain) {
    ctx.direction = line.dir;
    ctx.textAlign = line.dir === "rtl" ? "right" : "left";
    ctx.fillStyle = text;
    ctx.fillText(line.words.map(wordText).join(" "), line.dir === "rtl" ? x + layout.width : x, mid);
    return;
  }
  const words = line.words.map((w) => ({ ...w, dir: strongDir(wordText(w)), w: ctx.measureText(wordText(w)).width }));
  words.forEach((w, i) => {
    if (w.dir) return;
    const prev = words.slice(0, i).reverse().find((o) => o.dir)?.dir;
    const next = words.slice(i + 1).find((o) => o.dir)?.dir;
    w.dir = prev && prev === next ? prev : line.dir;
  });
  const runs = [];
  for (const w of words) {
    if (runs.length && runs[runs.length - 1].dir === w.dir) runs[runs.length - 1].words.push(w);
    else runs.push({ dir: w.dir, words: [w] });
  }
  const space = layout.space;
  let cursor = line.dir === "rtl" ? x + layout.width : x;
  for (const run of runs) {
    const runW = run.words.reduce((n, w, i) => n + (i ? space : 0) + w.w, 0);
    const left = line.dir === "rtl" ? cursor - runW : cursor;
    let at = run.dir === "rtl" ? left + runW : left;
    for (const w of run.words) {
      const wordLeft = run.dir === "rtl" ? at - w.w : at;
      drawWord(ctx, w, wordLeft, mid, { text, link });
      at = run.dir === "rtl" ? at - w.w - space : at + w.w + space;
    }
    cursor = line.dir === "rtl" ? left - space : left + runW + space;
  }
}

function drawWord(ctx, word, left, mid, { text, link }) {
  ctx.direction = word.dir;
  ctx.textAlign = "left";
  const parts = word.dir === "rtl" ? [...word.parts].reverse() : word.parts;
  let at = left;
  for (const part of parts) {
    ctx.fillStyle = part.link ? link : text;
    ctx.fillText(part.t, at, mid);
    at += ctx.measureText(part.t).width;
  }
}

// One line of text cut with "…" to maxWidth; returns its width.
function drawSingle(ctx, s, x, mid, maxWidth, color) {
  const text = fitSingle(ctx, s, maxWidth);
  ctx.direction = strongDir(text) || "ltr";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = color;
  ctx.fillText(text, x, mid);
  return ctx.measureText(text).width;
}

function fitSingle(ctx, s, maxWidth) {
  if (ctx.measureText(s).width <= maxWidth) return s;
  const chars = Array.from(s);
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(`${chars.slice(0, mid).join("").trimEnd()}…`).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return `${chars.slice(0, lo).join("").trimEnd()}…`;
}

/* ---------- Shapes ---------- */

const TICK = new Path2D("m7.5 12.3 3 3 6-6.3");
const PLAY = new Path2D("M8 5.5v13l11-6.5z");

// Logos (24-point boxes): X (Simple Icons, CC0) and Grok (LobeHub icons, MIT).
const X_LOGO = new Path2D(
  "M14.234 10.162 22.977 0h-2.072l-7.591 8.824L7.251 0H.258l9.168 13.343L.258 24H2.33l8.016-9.318L16.749 24h6.993zm-2.837 3.299-.929-1.329L3.076 1.56h3.182l5.965 8.532.929 1.329 7.754 11.09h-3.182z"
);
const GROK_LOGO = new Path2D(
  "M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815"
);

function drawLogo(ctx, logo, x, y, size, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 24, size / 24);
  ctx.fillStyle = color;
  ctx.fill(logo, "evenodd");
  ctx.restore();
}

// The X logo in the card's top right corner, centred on the first avatar and as big as the
// square inside its circle: a solid X as tall as the round picture (40 points) looks far bigger.
const X_LOGO_SIZE = 28;
// The room names leave for it.
const X_LOGO_ROOM = X_LOGO_SIZE + 8;
function drawXLogo(ctx, env, top) {
  drawLogo(ctx, X_LOGO, WIDTH - PAD - X_LOGO_SIZE, top, X_LOGO_SIZE, env.t.text);
}

// A round badge with a tick, 18 points wide.
function drawBadge(ctx, kind, x, mid) {
  ctx.save();
  ctx.translate(x, mid - 9);
  ctx.scale(18 / 24, 18 / 24);
  ctx.fillStyle = BADGE_COLORS[kind] || ACCENT;
  ctx.beginPath();
  ctx.arc(12, 12, 10, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 2.4;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke(TICK);
  ctx.restore();
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

// The picture covering the box (cut to fit, as CSS object-fit: cover).
function drawCover(ctx, img, x, y, w, h, fallback) {
  ctx.fillStyle = fallback;
  ctx.fillRect(x, y, w, h);
  if (!img?.width || !img?.height) return;
  const r = Math.max(w / img.width, h / img.height);
  const sw = w / r;
  const sh = h / r;
  ctx.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, x, y, w, h);
}

function drawAvatar(ctx, img, x, y, size, t) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
  ctx.clip();
  drawCover(ctx, img, x, y, size, size, t.border);
  ctx.restore();
}

/* ---------- Blocks: each { h, draw(ctx, x, y) } for a given width ---------- */

function stack(items) {
  // items: [{ block, gap }] (gap: space above the block)
  const present = items.filter((i) => i.block && i.block.h > 0);
  const h = present.reduce((n, i) => n + i.gap + i.block.h, 0);
  return {
    h,
    draw(ctx, x, y) {
      let at = y;
      for (const i of present) {
        at += i.gap;
        i.block.draw(ctx, x, at);
        at += i.block.h;
      }
    },
  };
}

function textBlock(m, segments, width, opts, colorsOf) {
  if (!segments?.some((s) => String(s.t || "").trim())) return null;
  const layout = layoutText(m, segments, { ...opts, width });
  if (layout.lines.length === 0) return null;
  return { h: layout.height, draw: (ctx, x, y) => drawText(ctx, layout, x, y, colorsOf()) };
}

const tagBox = (ctx, label, x, bottom) => {
  ctx.font = font(13, true);
  const w = ctx.measureText(label).width + 10;
  ctx.fillStyle = "rgba(0,0,0,0.77)";
  roundRect(ctx, x, bottom - 20, w, 20, 4);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "left";
  ctx.direction = "ltr";
  ctx.textBaseline = "middle";
  ctx.fillText(label, x + 5, bottom - 10);
};

function durationLabel(seconds) {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// One picture at its own shape (within limits); 2-4 in grids; past 4, "+N" on the fourth.
function mediaBlock(media, width, env) {
  if (!media?.length) return null;
  const shown = media.slice(0, 4);
  const more = media.length - shown.length;
  let h;
  if (shown.length === 1) {
    const { width: w, height: hh } = shown[0];
    const ratio = w && hh ? Math.min(Math.max(w / hh, 0.8), 2.4) : 16 / 9;
    h = width / ratio;
  } else {
    h = (width * 9) / 16;
  }
  return {
    h,
    draw(ctx, x, y) {
      const { t, images } = env;
      const g = 2;
      const half = (width - g) / 2;
      const halfH = (h - g) / 2;
      const boxes =
        shown.length === 1
          ? [[x, y, width, h]]
          : shown.length === 2
            ? [[x, y, half, h], [x + half + g, y, half, h]]
            : shown.length === 3
              ? [[x, y, half, h], [x + half + g, y, half, halfH], [x + half + g, y + halfH + g, half, halfH]]
              : [[x, y, half, halfH], [x + half + g, y, half, halfH], [x, y + halfH + g, half, halfH], [x + half + g, y + halfH + g, half, halfH]];
      ctx.save();
      roundRect(ctx, x, y, width, h, 16);
      ctx.clip();
      ctx.fillStyle = t.border;
      ctx.fillRect(x, y, width, h);
      shown.forEach((item, i) => {
        const [bx, by, bw, bh] = boxes[i];
        drawCover(ctx, images.get(item.src), bx, by, bw, bh, t.tile);
        if (item.type === "video") {
          const cx = bx + bw / 2;
          const cy = by + bh / 2;
          ctx.fillStyle = ACCENT;
          ctx.beginPath();
          ctx.arc(cx, cy, 28, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 3;
          ctx.stroke();
          ctx.save();
          ctx.translate(cx - 12, cy - 14);
          ctx.scale(28 / 24, 28 / 24);
          ctx.fillStyle = "#ffffff";
          ctx.fill(PLAY);
          ctx.restore();
          if (item.duration) tagBox(ctx, durationLabel(item.duration), bx + 10, by + bh - 10);
        } else if (item.type === "gif") {
          tagBox(ctx, "GIF", bx + 10, by + bh - 10);
        }
        if (i === 3 && more > 0) {
          ctx.fillStyle = "rgba(0,0,0,0.45)";
          ctx.fillRect(bx, by, bw, bh);
          ctx.fillStyle = "#ffffff";
          ctx.font = font(28, true);
          ctx.textAlign = "center";
          ctx.direction = "ltr";
          ctx.textBaseline = "middle";
          ctx.fillText(`+${more}`, bx + bw / 2, by + bh / 2);
        }
      });
      ctx.restore();
      ctx.strokeStyle = t.border;
      ctx.lineWidth = 1;
      roundRect(ctx, x + 0.5, y + 0.5, width - 1, h - 1, 16);
      ctx.stroke();
    },
  };
}

function articleBlock(m, article, width, env) {
  if (!article) return null;
  const coverH = article.cover ? (width * 2) / 5 : 0;
  const inner = width - 24;
  const title = textBlock(m, [{ t: article.title || "Article" }], inner, { size: 17, bold: true, lineHeight: 22, maxLines: 2 }, () => ({
    text: env.t.text,
    link: ACCENT,
  }));
  const preview = textBlock(m, [{ t: article.preview || "" }], inner, { size: 15, lineHeight: 20, maxLines: 3 }, () => ({
    text: env.t.muted,
    link: ACCENT,
  }));
  const body = stack([
    { block: title, gap: 0 },
    { block: preview, gap: 4 },
  ]);
  const h = coverH + 24 + body.h;
  return {
    h,
    draw(ctx, x, y) {
      const { t, images } = env;
      ctx.save();
      roundRect(ctx, x, y, width, h, 16);
      ctx.clip();
      if (coverH) drawCover(ctx, images.get(article.cover), x, y, width, coverH, t.tile);
      ctx.restore();
      body.draw(ctx, x + 12, y + coverH + 12);
      ctx.strokeStyle = t.border;
      ctx.lineWidth = 1;
      roundRect(ctx, x + 0.5, y + 0.5, width - 1, h - 1, 16);
      ctx.stroke();
    },
  };
}

function pollBlock(m, poll, width, env) {
  if (!poll?.choices?.length) return null;
  const rowH = 32;
  const h = poll.choices.length * (rowH + 6) + 16;
  return {
    h,
    draw(ctx, x, y) {
      const { t } = env;
      poll.choices.forEach((c, i) => {
        const top = y + i * (rowH + 6);
        const pct = Math.max(0, Math.min(100, Number(c.pct) || 0));
        ctx.fillStyle = c.lead ? "rgba(29,155,240,0.35)" : t.border;
        if (pct > 0) {
          roundRect(ctx, x, top, Math.max(8, (width * pct) / 100), rowH, 6);
          ctx.fill();
        }
        ctx.font = font(15, Boolean(c.lead));
        const pctLabel = `${pct}%`;
        const pctW = ctx.measureText(pctLabel).width;
        drawSingle(ctx, c.label || "", x + 10, top + rowH / 2, width - pctW - 30, t.text);
        ctx.font = font(15, true);
        drawSingle(ctx, pctLabel, x + width - 10 - pctW, top + rowH / 2, pctW + 1, t.text);
      });
      ctx.font = font(13);
      drawSingle(ctx, poll.footer || "", x, y + poll.choices.length * (rowH + 6) + 8, width, t.muted);
    },
  };
}

// "Name ✓ @handle · date" on one line; the name gives way first when it's long.
function nameLine(m, post, width, env, { size = 15, avatar = 0 } = {}) {
  return {
    h: 20,
    draw(ctx, x, y) {
      const { t, images } = env;
      const mid = y + 10;
      let at = x;
      if (avatar) {
        drawAvatar(ctx, images.get(post.avatar), at, mid - avatar / 2, avatar, t);
        at += avatar + 6;
      }
      const meta = [post.handle ? `@${post.handle}` : "", post.date || ""].filter(Boolean).join(" · ");
      ctx.font = font(size);
      const metaW = meta ? ctx.measureText(meta).width : 0;
      const badgeW = post.badge ? 20 : 0;
      const room = x + width - at;
      ctx.font = font(size, true);
      const nameW = Math.min(ctx.measureText(post.name || "").width, Math.max(room * 0.55, room - badgeW - metaW - 6));
      at += drawSingle(ctx, post.name || "", at, mid, nameW, t.text);
      if (post.badge) {
        drawBadge(ctx, post.badge, at + 2, mid);
        at += badgeW;
      }
      if (meta) {
        ctx.font = font(size);
        drawSingle(ctx, meta, at + 4, mid, x + width - at - 4, t.muted);
      }
    },
  };
}

function quoteBlock(m, quote, width, env) {
  if (!quote) return null;
  const inner = width - 24;
  const content = stack([
    { block: nameLine(m, quote, inner, env, { avatar: 20 }), gap: 0 },
    { block: translatedLine(quote, inner, env), gap: 4 },
    { block: textBlock(m, quote.text, inner, { size: 15, lineHeight: 20 }, () => ({ text: env.t.text, link: ACCENT })), gap: 4 },
    { block: mediaBlock(quote.media, inner, env), gap: 10 },
    { block: articleBlock(m, quote.article, inner, env), gap: 10 },
    { block: pollBlock(m, quote.poll, inner, env), gap: 10 },
  ]);
  const h = content.h + 24;
  return {
    h,
    draw(ctx, x, y) {
      content.draw(ctx, x + 12, y + 12);
      ctx.strokeStyle = env.t.border;
      ctx.lineWidth = 1;
      roundRect(ctx, x + 0.5, y + 0.5, width - 1, h - 1, 16);
      ctx.stroke();
    },
  };
}

// The post's text, pictures, article, poll and quote.
// "Translated from Japanese" above a translated text, after the Grok logo, as X shows it.
function translatedLine(post, width, env) {
  if (!post.translatedFrom) return null;
  const ICON = 15;
  return {
    h: 18,
    draw(ctx, x, y) {
      drawLogo(ctx, GROK_LOGO, x, y + (18 - ICON) / 2, ICON, env.t.muted);
      ctx.font = font(13);
      drawSingle(ctx, `Translated from ${post.translatedFrom}`, x + ICON + 5, y + 9, width - ICON - 5, env.t.muted);
    },
  };
}

function bodyBlocks(m, post, width, env, textOpts) {
  const translated = translatedLine(post, width, env);
  return [
    { block: translated, gap: textOpts.gap },
    {
      block: textBlock(m, post.text, width, textOpts, () => ({ text: env.t.text, link: ACCENT })),
      gap: translated ? 4 : textOpts.gap,
    },
    { block: mediaBlock(post.media, width, env), gap: 12 },
    { block: articleBlock(m, post.article, width, env), gap: 12 },
    { block: pollBlock(m, post.poll, width, env), gap: 12 },
    { block: quoteBlock(m, post.quote, width, env), gap: 12 },
  ];
}

const AVATAR = 40;
// Space between the posts of a thread, and above and below the lines between replies.
const ROW_GAP = 16;
const REPLY_PAD = 12;

// One post opened on its own (no padding around it): the avatar, name and handle on top, the
// text large, the full date under it. logoRoom: the name leaves room for the X logo.
function largeBlock(m, post, env) {
  const width = WIDTH - PAD * 2;
  const header = {
    h: AVATAR,
    draw(ctx, x, y) {
      const { t, images } = env;
      drawAvatar(ctx, images.get(post.avatar), x, y, AVATAR, t);
      ctx.font = font(15, true);
      const nameW = drawSingle(ctx, post.name || "", x + 48, y + 10, width - 48 - X_LOGO_ROOM - (post.badge ? 20 : 0), t.text);
      if (post.badge) drawBadge(ctx, post.badge, x + 48 + nameW + 2, y + 10);
      ctx.font = font(15);
      drawSingle(ctx, post.handle ? `@${post.handle}` : "", x + 48, y + 30, width - 48, t.muted);
    },
  };
  const replying = post.replyingTo
    ? textBlock(m, [{ t: "Replying to " }, { t: `@${post.replyingTo}`, link: true }], width, { size: 15, lineHeight: 20 }, () => ({
        text: env.t.muted,
        link: ACCENT,
      }))
    : null;
  const dateLine = post.date
    ? {
        h: 20,
        draw(ctx, x, y) {
          ctx.font = font(15);
          drawSingle(ctx, post.date, x, y + 10, width, env.t.muted);
        },
      }
    : null;
  const all = stack([
    { block: header, gap: 0 },
    { block: replying, gap: 10 },
    ...bodyBlocks(m, post, width, env, { size: 17, lineHeight: 24, gap: 12 }),
    { block: dateLine, gap: 14 },
  ]);
  // The avatar sits at the block's top.
  return { h: all.h, avatarAt: 0, draw: (ctx, y) => all.draw(ctx, PAD, y) };
}

// A post as a row: the avatar on the left, the name line and the post beside it (a thread's
// posts, the post a reply answers, the replies under a post).
function rowBlock(m, post, env, { logoRoom = false } = {}) {
  const contentX = PAD + AVATAR + 10;
  const width = WIDTH - contentX - PAD;
  const content = stack([
    { block: nameLine(m, post, logoRoom ? width - X_LOGO_ROOM : width, env), gap: 0 },
    ...bodyBlocks(m, post, width, env, { size: 15, lineHeight: 20, gap: 2 }),
  ]);
  return {
    // The avatar reaches 2 points above the name line, and may be taller than a short post.
    h: Math.max(content.h, AVATAR - 2),
    avatarAt: -2,
    draw(ctx, y) {
      drawAvatar(ctx, env.images.get(post.avatar), PAD, y - 2, AVATAR, env.t);
      content.draw(ctx, contentX, y);
    },
  };
}

// The line joining one avatar to the next one down (a thread, a reply's post above it).
function joinAvatars(ctx, env, fromAvatarTop, toAvatarTop) {
  const start = fromAvatarTop + AVATAR + 4;
  const end = toAvatarTop - 4;
  if (end <= start) return;
  ctx.fillStyle = env.t.border;
  ctx.fillRect(PAD + AVATAR / 2 - 1, start, 2, end - start);
}

// A line across the whole card, between a post and its replies, and between the replies.
function rule(ctx, env, y) {
  ctx.fillStyle = env.t.border;
  ctx.fillRect(0, y, WIDTH, 1);
}

// The card's parts, top to bottom, as X shows an opened post: the posts above it (up: the post
// it replies to) joined to it by a line; the post (one: the large layout; several, a thread:
// rows joined by a line); then, under a line, its replies (topc), a line between each.
// Returns { h, logoTop, draw(ctx) }; logoTop: where the X logo goes, level with the first avatar.
function cardLayout(m, card, env) {
  const above = card.above || [];
  const posts = card.posts || [];
  const replies = card.replies || [];
  const joined = [...above.map((p) => ({ post: p, row: true })), ...posts.map((p) => ({ post: p, row: posts.length > 1 }))];
  const items = [];
  let y = 12;
  joined.forEach(({ post, row }, i) => {
    const block = row ? rowBlock(m, post, env, { logoRoom: i === 0 }) : largeBlock(m, post, env);
    if (i > 0) y += ROW_GAP;
    items.push({ block, y, joined: true });
    y += block.h;
  });
  if (joined.length > 0 && !joined[joined.length - 1].row) y += 2;
  replies.forEach((post, i) => {
    if (items.length > 0) {
      items.push({ rule: true, y: y + REPLY_PAD });
      y += REPLY_PAD * 2 + 1;
    }
    const block = rowBlock(m, post, env, { logoRoom: items.length === 0 });
    items.push({ block, y });
    y += block.h;
  });
  const first = items.find((i) => i.block);
  return {
    h: y + 12,
    logoTop: first ? first.y + first.block.avatarAt + (AVATAR - X_LOGO_SIZE) / 2 : 12,
    draw(ctx) {
      const chain = items.filter((i) => i.joined);
      chain.forEach((item, i) => {
        const next = chain[i + 1];
        if (next) joinAvatars(ctx, env, item.y + item.block.avatarAt, next.y + next.block.avatarAt);
      });
      for (const item of items) {
        if (item.rule) rule(ctx, env, item.y);
        else item.block.draw(ctx, item.y);
      }
    },
  };
}


/* ---------- Pictures from the web ---------- */

function urlsOf(post, out = new Set()) {
  if (!post) return out;
  if (post.avatar) out.add(post.avatar);
  for (const item of post.media || []) if (item?.src) out.add(item.src);
  if (post.article?.cover) out.add(post.article.cover);
  urlsOf(post.quote, out);
  return out;
}

async function loadImages(urls) {
  const images = new Map();
  await Promise.all(
    [...urls].map(async (url) => {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
        if (!res.ok) return;
        images.set(url, await loadImage(Buffer.from(await res.arrayBuffer())));
      } catch {
        // drawn as an empty tile
      }
    })
  );
  return images;
}

/* ---------- The picture ---------- */

export async function drawCard(card) {
  registerFonts();
  setCjkOrder(card?.lang);
  const clean = (list) => (Array.isArray(list) ? list.filter(Boolean) : []);
  const parts = { above: clean(card?.above), posts: clean(card?.posts), replies: clean(card?.replies) };
  const posts = [...parts.above, ...parts.posts, ...parts.replies];
  if (posts.length === 0) throw new Error("no posts");
  const t = THEMES[card.theme] || THEMES.dark;
  const urls = new Set();
  posts.forEach((p) => urlsOf(p, urls));
  const env = { t, images: await loadImages(urls) };
  const m = createCanvas(10, 10).getContext("2d");
  const layout = cardLayout(m, parts, env);
  const height = Math.ceil(layout.h);
  const canvas = createCanvas(WIDTH * SCALE, height * SCALE);
  const ctx = canvas.getContext("2d");
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = t.bg;
  ctx.fillRect(0, 0, WIDTH, height);
  layout.draw(ctx, 0, 0);
  drawXLogo(ctx, env, layout.logoTop);
  return canvas;
}

export async function drawPriceDashboard(dashboard) {
  registerFonts();
  const t = THEMES[dashboard?.theme] || THEMES.dark;
  const rtl = dashboard?.lang === "fa";
  const sections = Array.isArray(dashboard?.sections) ? dashboard.sections : [];
  const W = 820;
  const P = 24;
  const GAP = 12;
  const COLS = 2;
  const CARD_W = (W - P * 2 - GAP) / COLS;
  const CARD_H = 108;
  const HEADER_H = 68;
  const SEC_HEAD_H = 34;

  let totalH = P + HEADER_H;
  for (const sec of sections) {
    const rows = Math.ceil((sec.items?.length || 0) / COLS);
    if (rows === 0) continue;
    totalH += SEC_HEAD_H + rows * CARD_H + Math.max(0, rows - 1) * GAP + 18;
  }
  totalH += 26;

  const canvas = createCanvas(W * SCALE, totalH * SCALE);
  const ctx = canvas.getContext("2d");
  ctx.scale(SCALE, SCALE);

  ctx.fillStyle = t.bg;
  ctx.fillRect(0, 0, W, totalH);

  const bar = ctx.createLinearGradient(0, 0, W, 0);
  bar.addColorStop(0, "#1d9bf0");
  bar.addColorStop(0.5, "#10b981");
  bar.addColorStop(1, "#f59e0b");
  ctx.fillStyle = bar;
  ctx.fillRect(0, 0, W, 4);

  ctx.fillStyle = t.text;
  ctx.font = font(22, true);
  ctx.textBaseline = "top";
  ctx.textAlign = rtl ? "right" : "left";
  ctx.fillText(String(dashboard?.title || "Market Dashboard"), rtl ? W - P : P, P + 4, W - P * 2);

  ctx.fillStyle = t.muted;
  ctx.font = font(13, false);
  ctx.fillText(String(dashboard?.subtitle || ""), rtl ? W - P : P, P + 34, W - P * 2);

  const drawRoundedRect = (x, y, w, h, r) => {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  };

  const fmtPct = (v) => (typeof v === "number" && Number.isFinite(v) ? `${v >= 0 ? "+" : ""}${v.toFixed(1)}%` : "-");

  let y = P + HEADER_H;
  for (const sec of sections) {
    const items = sec.items || [];
    if (items.length === 0) continue;

    ctx.textAlign = rtl ? "right" : "left";
    ctx.fillStyle = t.muted;
    ctx.font = font(13, true);
    ctx.fillText(String(sec.title || "").toUpperCase(), rtl ? W - P : P, y + 6, W - P * 2);
    y += SEC_HEAD_H;

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const col = i % COLS;
      const row = Math.floor(i / COLS);
      const cx = P + col * (CARD_W + GAP);
      const cy = y + row * (CARD_H + GAP);

      drawRoundedRect(cx, cy, CARD_W, CARD_H, 12);
      ctx.fillStyle = t.tile;
      ctx.fill();
      ctx.strokeStyle = t.border;
      ctx.lineWidth = 1;
      ctx.stroke();

      const src = String(item.source || "");
      ctx.font = font(11, false);
      const sw = src ? ctx.measureText(src).width + 12 : 0;
      if (src) {
        const sx = rtl ? cx + 12 : cx + CARD_W - sw - 12;
        drawRoundedRect(sx, cy + 11, sw, 19, 6);
        ctx.fillStyle = t.border;
        ctx.fill();
        ctx.textAlign = "left";
        ctx.fillStyle = t.muted;
        ctx.fillText(src, sx + 6, cy + 13);
      }

      ctx.textAlign = rtl ? "right" : "left";
      ctx.fillStyle = t.text;
      ctx.font = font(14, true);
      const maxTitleW = CARD_W - sw - 36;
      ctx.fillText(String(item.name || item.short || ""), rtl ? cx + CARD_W - 14 : cx + 14, cy + 12, maxTitleW);

      const d24 = item.d24h;
      const has24 = typeof d24 === "number" && Number.isFinite(d24);
      const badgeColor = !has24 ? t.muted : d24 > 0 ? "#10b981" : d24 < 0 ? "#ef4444" : t.muted;
      const badgeText = item.delta24Text && item.delta24Text !== "-" ? item.delta24Text : has24 ? fmtPct(d24) : "—";
      ctx.font = font(11, true);
      const bw = Math.min(130, Math.max(54, ctx.measureText(badgeText).width + 14));
      const bx = rtl ? cx + 12 : cx + CARD_W - bw - 12;
      drawRoundedRect(bx, cy + 40, bw, 22, 6);
      ctx.fillStyle = !has24 ? t.border : d24 > 0 ? "rgba(16,185,129,0.16)" : d24 < 0 ? "rgba(239,68,68,0.16)" : t.border;
      ctx.fill();
      ctx.textAlign = "center";
      ctx.fillStyle = badgeColor;
      ctx.fillText(badgeText, bx + bw / 2, cy + 45, bw - 8);

      ctx.textAlign = rtl ? "right" : "left";
      ctx.fillStyle = t.text;
      ctx.font = font(20, true);
      ctx.fillText(String(item.price || item.exactPrice || "-"), rtl ? cx + CARD_W - 14 : cx + 14, cy + 39, CARD_W - bw - 36);

      ctx.textAlign = rtl ? "right" : "left";
      ctx.font = font(11, false);
      ctx.fillStyle = t.muted;
      const sub = `1h ${fmtPct(item.d1h)} · 7d ${fmtPct(item.d7d)} · 1M ${fmtPct(item.d1m)} · 1Y ${fmtPct(item.d1y)}`;
      ctx.fillText(sub, rtl ? cx + CARD_W - 14 : cx + 14, cy + 78, CARD_W - 28);
    }

    const rows = Math.ceil(items.length / COLS);
    y += rows * CARD_H + Math.max(0, rows - 1) * GAP + 18;
  }

  ctx.textAlign = "left";
  ctx.fillStyle = t.muted;
  ctx.font = font(11, false);
  ctx.fillText("XBot Market Dashboard · tgju · isig · alch · yh", P, totalH - 20);

  return canvas;
}

// PNG; JPEG (at falling quality) only when the PNG is over maxBytes (Vercel answers at most
// 4.5 MB).
export async function encodeCard(canvas, maxBytes = 4_300_000) {
  const png = await canvas.encode("png");
  if (png.length <= maxBytes) return { bytes: png, type: "image/png" };
  for (const quality of [92, 82, 70]) {
    const jpeg = await canvas.encode("jpeg", quality);
    if (jpeg.length <= maxBytes || quality === 70) return { bytes: jpeg, type: "image/jpeg" };
  }
  return null;
}
