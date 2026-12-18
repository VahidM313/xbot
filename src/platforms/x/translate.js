import { config } from "../../config.js";
import { fetchJson } from "../../util.js";
import { NON_LANGUAGE_CODES, googleTranslate, isTranslatedLang, languageName, primaryLang } from "../common/translate.js";

const MAX_TRANSLATIONS_PER_POST = 20;
const LEADING_MENTIONS_RE = /^(?:\s*@[A-Za-z0-9_]{1,15}(?![A-Za-z0-9_]))+\s*/;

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

function isTranslatableToFa(lang) {
  const l = primaryLang(lang);
  return Boolean(l) && !NON_LANGUAGE_CODES.has(l) && l !== "fa";
}

function needsTranslation(node, { translateToFa = false } = {}) {
  if (!node?.id || node.translation) return false;
  if (!ownText(node)) return false;
  if (translateToFa) return isTranslatableToFa(node.lang);
  return isTranslatedLang(node.lang);
}

export async function attachTranslations(nodes, { fallback = true, translateToFa = false } = {}) {
  const pending = [...new Set(nodes.filter((n) => needsTranslation(n, { translateToFa })))].slice(0, MAX_TRANSLATIONS_PER_POST);
  await Promise.all(
    pending.map(async (node) => {
      const isToFa = translateToFa && isTranslatableToFa(node.lang);
      const to = isToFa ? "fa" : config.translateTo;
      if (!to) return;
      const data = await fetchJson(
        `https://api.fxtwitter.com/2/status/${encodeURIComponent(node.id)}?lang=${encodeURIComponent(to)}`
      );
      const tr = (data?.status || data?.tweet)?.translation;
      if (tr?.text) {
        if (isToFa) {
          if (tr.provider && String(tr.provider).toLowerCase() === "google") return;
          node.translation = { ...tr, toFa: true };
        } else {
          node.translation = tr;
        }
        return;
      }
      if (!fallback || isToFa) return;
      const text = await googleTranslate(ownText(node), to);
      if (text) {
        node.translation = { text, source_lang: primaryLang(node.lang), target_lang: to, provider: "google", fallback: true };
      }
    })
  );
}

export function getTranslation(node, { xOnly = false } = {}) {
  const tr = node?.translation;
  if (!tr?.text?.trim() || (xOnly && tr.fallback)) return null;
  const source = primaryLang(tr.source_lang || node.lang);
  const isToFa = Boolean(tr.toFa) && source !== "fa" && primaryLang(tr.target_lang) === "fa";
  if (!isToFa) {
    if (!isTranslatedLang(source)) return null;
    if (tr.target_lang && primaryLang(tr.target_lang) !== primaryLang(config.translateTo)) return null;
  }
  const text = hidesMentions(node) ? tr.text.replace(LEADING_MENTIONS_RE, "").trim() : tr.text.trim();
  if (!text || text === ownText(node)) return null;
  return { text, sourceName: languageName(source) };
}

export function displayText(node) {
  const tr = getTranslation(node);
  return tr ? tr.text : ownText(node);
}
