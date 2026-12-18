import { config } from "../../config.js";
import { discardBody, fetchJson, fetchWithTimeout, logError } from "../../util.js";

const NON_LANGUAGE_CODES = new Set(["und", "zxx", "qme", "qht", "qam", "qct", "qst", "art"]);
const MAX_TRANSLATIONS_PER_POST = 20;
const LEADING_MENTIONS_RE = /^(?:\s*@[A-Za-z0-9_]{1,15}(?![A-Za-z0-9_]))+\s*/;
const GOOGLE_TRANSLATE_TIMEOUT_MS = 6000;
let cachedLangNames = null;

function primaryLang(code) {
  return String(code || "").toLowerCase().split(/[-_]/)[0];
}

function languageName(code) {
  try {
    if (!cachedLangNames) cachedLangNames = new Intl.DisplayNames(["en"], { type: "language" });
    return cachedLangNames.of(code) || code;
  } catch {
    return code;
  }
}

function isTranslatedLang(lang) {
  const l = primaryLang(lang);
  if (!config.translateTo || !l || NON_LANGUAGE_CODES.has(l)) return false;
  return !config.translateSkip.has(l) && l !== primaryLang(config.translateTo);
}

export function ownText(node) {
  const text = String(node?.text ?? "");
  if (!node?.replying_to && !node?.replying_to_status) return text.trim();
  const raw = node?.raw_text;
  const start = Number(raw?.display_text_range?.[0]);
  if (typeof raw?.text !== "string" || !Number.isInteger(start)) return text.replace(LEADING_MENTIONS_RE, "").trim();
  const hidden = Array.from(raw.text).slice(0, start).join("").trimEnd();
  if (!hidden || hidden.replace(LEADING_MENTIONS_RE, "") !== "" || !text.startsWith(hidden)) return text.trim();
  return text.slice(hidden.length).trim();
}

function hidesMentions(node) {
  return ownText(node) !== String(node?.text ?? "").trim();
}

function needsTranslation(node) {
  if (!node?.id || node.translation) return false;
  if (!ownText(node)) return false;
  return isTranslatedLang(node.lang);
}

export async function attachTranslations(nodes, { fallback = true } = {}) {
  const pending = [...new Set(nodes.filter(needsTranslation))].slice(0, MAX_TRANSLATIONS_PER_POST);
  const to = config.translateTo;
  await Promise.all(
    pending.map(async (node) => {
      const data = await fetchJson(
        `https://api.fxtwitter.com/2/status/${encodeURIComponent(node.id)}?lang=${encodeURIComponent(to)}`
      );
      const tr = (data?.status || data?.tweet)?.translation;
      if (tr?.text) {
        node.translation = tr;
        return;
      }
      if (!fallback) return;
      const text = await googleTranslate(ownText(node), to);
      if (text) {
        node.translation = { text, source_lang: primaryLang(node.lang), target_lang: to, provider: "google", fallback: true };
      }
    })
  );
}

async function googleTranslate(text, target) {
  const clean = String(text || "").replace(/\r\n?/g, "\n").trim();
  if (!clean || !/\p{L}/u.test(clean)) return null;
  try {
    const res = await fetchWithTimeout(
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(target)}&dt=t`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
        body: new URLSearchParams({ q: clean.slice(0, 5000) }).toString(),
      },
      GOOGLE_TRANSLATE_TIMEOUT_MS
    );
    if (!res.ok) {
      discardBody(res);
      throw new Error(`HTTP ${res.status}`);
    }
    const data = await res.json();
    const out = (Array.isArray(data?.[0]) ? data[0] : [])
      .map((seg) => (Array.isArray(seg) && typeof seg[0] === "string" ? seg[0] : ""))
      .join("")
      .trim();
    return out && out !== clean ? out : null;
  } catch (err) {
    logError("google translate failed", err);
    return null;
  }
}

export function getTranslation(node, { xOnly = false } = {}) {
  const tr = node?.translation;
  if (!tr?.text?.trim() || (xOnly && tr.fallback)) return null;
  const source = primaryLang(tr.source_lang || node.lang);
  if (!isTranslatedLang(source)) return null;
  if (tr.target_lang && primaryLang(tr.target_lang) !== primaryLang(config.translateTo)) return null;
  const text = hidesMentions(node) ? tr.text.replace(LEADING_MENTIONS_RE, "").trim() : tr.text.trim();
  if (!text || text === ownText(node)) return null;
  return { text, sourceName: languageName(source) };
}

export function displayText(node) {
  const tr = getTranslation(node);
  return tr ? tr.text : ownText(node);
}
