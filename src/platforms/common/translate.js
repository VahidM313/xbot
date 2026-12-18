import { config } from "../../config.js";
import { discardBody, fetchWithTimeout, logError } from "../../util.js";

export const NON_LANGUAGE_CODES = new Set(["und", "zxx", "qme", "qht", "qam", "qct", "qst", "art"]);
const GOOGLE_TRANSLATE_TIMEOUT_MS = 6000;
const GEMINI_TRANSLATE_TIMEOUT_MS = 10000;
let cachedLangNames = null;

export function primaryLang(code) {
  return String(code || "").toLowerCase().split(/[-_]/)[0];
}

export function languageName(code) {
  try {
    if (!cachedLangNames) cachedLangNames = new Intl.DisplayNames(["en"], { type: "language" });
    return cachedLangNames.of(code) || code;
  } catch {
    return code;
  }
}

export function isTranslatedLang(lang) {
  const l = primaryLang(lang);
  if (!config.translateTo || !l || NON_LANGUAGE_CODES.has(l)) return false;
  return !config.translateSkip.has(l) && l !== primaryLang(config.translateTo);
}

export async function googleTranslateWithLang(text, target, { timeoutMs = GOOGLE_TRANSLATE_TIMEOUT_MS } = {}) {
  const clean = String(text || "").replace(/\r\n?/g, "\n").trim();
  if (!clean || !/\p{L}/u.test(clean) || !target) return null;
  try {
    const res = await fetchWithTimeout(
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(target)}&dt=t`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
        body: new URLSearchParams({ q: clean.slice(0, 5000) }).toString(),
      },
      timeoutMs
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
    const sourceLang = typeof data?.[2] === "string" ? primaryLang(data[2]) : "";
    if (!out || out === clean) return sourceLang ? { text: null, sourceLang } : null;
    return { text: out, sourceLang };
  } catch (err) {
    logError("google translate failed", err);
    return null;
  }
}

export async function googleTranslate(text, target, opts = {}) {
  const res = await googleTranslateWithLang(text, target, opts);
  return res?.text || null;
}

export async function geminiTranslate(
  text,
  target,
  { apiKey = config.geminiApiKey, model = config.geminiModel, timeoutMs = GEMINI_TRANSLATE_TIMEOUT_MS } = {}
) {
  const clean = String(text || "").replace(/\r\n?/g, "\n").trim();
  if (!apiKey || !clean || !/\p{L}/u.test(clean) || !target) return null;
  const targetName = languageName(primaryLang(target));
  try {
    const res = await fetchWithTimeout(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          system_instruction: {
            parts: [
              {
                text: `You are a concise, natural translator. Translate the user's social media post into natural ${targetName}. Keep @mentions, hashtags, URLs, product/model names, numbers, and line breaks intact. Output ONLY the translation without quotes, notes, or explanations.`,
              },
            ],
          },
          contents: [{ parts: [{ text: clean.slice(0, 5000) }] }],
          generationConfig: { temperature: 0.2 },
        }),
      },
      timeoutMs
    );
    if (!res.ok) {
      discardBody(res);
      throw new Error(`HTTP ${res.status}`);
    }
    const data = await res.json();
    const out = (data?.candidates?.[0]?.content?.parts || [])
      .map((p) => (typeof p?.text === "string" ? p.text : ""))
      .join("")
      .trim();
    if (!out || out === clean) return null;
    return out;
  } catch (err) {
    logError("gemini translate failed", err);
    return null;
  }
}
