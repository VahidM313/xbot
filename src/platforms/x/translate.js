import { config } from "../../config.js";
import { fetchJson } from "../../util.js";
import { NON_LANGUAGE_CODES, geminiTranslate, googleTranslate, isTranslatedLang, languageName, primaryLang } from "../common/translate.js";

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
  const groups = new Map();
  for (const node of nodes) {
    if (!needsTranslation(node, { translateToFa })) continue;
    const isToFa = translateToFa && isTranslatableToFa(node.lang);
    const to = isToFa ? "fa" : config.translateTo;
    if (!to) continue;
    const key = `${node.id}:${to}`;
    if (!groups.has(key)) {
      if (groups.size >= MAX_TRANSLATIONS_PER_POST) continue;
      groups.set(key, { id: node.id, to, isToFa, nodes: [] });
    }
    const group = groups.get(key);
    if (!group.nodes.includes(node)) group.nodes.push(node);
  }

  await Promise.all(
    [...groups.values()].map(async ({ id, to, isToFa, nodes: groupNodes }) => {
      const sample = groupNodes[0];
      const data = await fetchJson(
        `https://api.fxtwitter.com/2/status/${encodeURIComponent(id)}?lang=${encodeURIComponent(to)}`
      );
      const tr = (data?.status || data?.tweet)?.translation;
      if (tr?.text) {
        let finalTr = tr;
        if (isToFa) {
          if (!tr.provider || String(tr.provider).toLowerCase() !== "google") {
            finalTr = { ...tr, toFa: true };
            for (const node of groupNodes) node.translation = finalTr;
            return;
          }
        } else {
          for (const node of groupNodes) node.translation = finalTr;
          return;
        }
      }
      if (!fallback) return;
      if (isToFa) {
        if (!config.geminiApiKey) return;
        const text = await geminiTranslate(ownText(sample), "fa");
        if (text) {
          const finalTr = { text, source_lang: primaryLang(sample.lang), target_lang: "fa", provider: "gemini", fallback: true, toFa: true };
          for (const node of groupNodes) node.translation = finalTr;
        }
        return;
      }
      const text = await googleTranslate(ownText(sample), to);
      if (text) {
        const finalTr = { text, source_lang: primaryLang(sample.lang), target_lang: to, provider: "google", fallback: true };
        for (const node of groupNodes) node.translation = finalTr;
      }
    })
  );
}

export function getTranslation(node, { xOnly = false } = {}) {
  const tr = node?.translation;
  if (!tr?.text?.trim() || (xOnly && tr.fallback && tr.provider !== "gemini")) return null;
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
