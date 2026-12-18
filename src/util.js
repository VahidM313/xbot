import { GENERIC_USER_AGENT, PROXY_TIMEOUT_MS, config } from "./config.js";

export function normalizeDigits(str) {
  return String(str ?? "")
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

export function envFlag(value, defaultValue) {
  if (value === undefined || value === null || value === "") return defaultValue;
  return !["0", "false", "off", "no"].includes(String(value).trim().toLowerCase());
}

export function truncateText(text, maxChars) {
  const str = String(text ?? "");
  return str.length > maxChars ? `${str.slice(0, maxChars).trim()}...` : str;
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function decodeHtmlEntities(str) {
  return String(str ?? "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&#x0*27;/gi, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
}

export function formatCount(n) {
  if (typeof n !== "number" || Number.isNaN(n)) return null;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(n);
}

function nodeDate(node) {
  if (!node) return null;
  const rawTs = node.created_timestamp ?? node.created_utc;
  let date = null;
  if (typeof rawTs === "number" && !Number.isNaN(rawTs)) {
    date = new Date(rawTs > 1e12 ? rawTs : rawTs * 1000);
  } else if (node.created_at) {
    date = new Date(node.created_at);
  }
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

// Persian posts get the Jalali calendar, everything else Gregorian.
function calendarFor(node) {
  return String(node?.lang || "").toLowerCase().split(/[-_]/)[0] === "fa" ? "persian" : "gregory";
}

const dateFormatterCache = new Map();
const numericDayFormatterCache = new Map();

function getDateFormatter(calendar, timeZone) {
  const key = `${calendar}:${timeZone}`;
  let fmt = dateFormatterCache.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(`en-US-u-ca-${calendar}`, {
      timeZone,
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    if (dateFormatterCache.size > 32) dateFormatterCache.delete(dateFormatterCache.keys().next().value);
    dateFormatterCache.set(key, fmt);
  }
  return fmt;
}

function getNumericDayFormatter(calendar, timeZone) {
  const key = `${calendar}:${timeZone}`;
  let fmt = numericDayFormatterCache.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(`en-US-u-ca-${calendar}`, {
      timeZone,
      month: "2-digit",
      day: "2-digit",
    });
    if (numericDayFormatterCache.size > 32) numericDayFormatterCache.delete(numericDayFormatterCache.keys().next().value);
    numericDayFormatterCache.set(key, fmt);
  }
  return fmt;
}

function dateParts(date, calendar) {
  const parts = getDateFormatter(calendar, config.timezone).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value || "";
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour") === "24" ? "00" : get("hour"),
    minute: get("minute"),
  };
}

// Full date with the year and time, e.g. "5 Dec, 2026 · 13:57" or "14 Azar, 1405 · 09:10".
// Times are always in config.timezone (Tehran by default).
// numeric: true gives the compact numeric form ("2026/12/05 13:57") for logs.
export function formatDateTime(node, { calendar = calendarFor(node), numeric = false } = {}) {
  const date = nodeDate(node);
  if (!date) return "";

  try {
    const p = dateParts(date, calendar);
    if (numeric) {
      const digits = getNumericDayFormatter(calendar, config.timezone).formatToParts(date);
      const get = (type) => digits.find((x) => x.type === type)?.value || "";
      return `${p.year}/${get("month")}/${get("day")} ${p.hour}:${p.minute}`;
    }
    return `${p.day} ${p.month}, ${p.year} · ${p.hour}:${p.minute}`;
  } catch {
    return date.toISOString().replace("T", " ").slice(0, 16) + " UTC";
  }
}

// options.signal, if given, also cancels the request (and reading its body) when aborted.
export async function fetchWithTimeout(url, options = {}, timeoutMs = PROXY_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const outer = options.signal;
  let onOuterAbort = null;
  if (outer) {
    if (outer.aborted) controller.abort();
    else {
      onOuterAbort = () => controller.abort();
      outer.addEventListener("abort", onOuterAbort, { once: true });
    }
  }
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    if (outer && onOuterAbort) outer.removeEventListener("abort", onOuterAbort);
  }
}

// Closes a response whose body will not be read. A Worker may hold only 6 connections open
// at once, and an unread body keeps its connection open, so later requests would wait.
export function discardBody(res) {
  try {
    res?.body?.cancel().catch(() => {});
  } catch {
    // already read or locked
  }
}

export async function fetchJson(url, headers = {}, timeoutMs = PROXY_TIMEOUT_MS) {
  try {
    const res = await fetchWithTimeout(
      url,
      {
        headers: {
          "User-Agent": GENERIC_USER_AGENT,
          "Accept": "application/json",
          ...headers,
        },
      },
      timeoutMs
    );
    if (!res.ok) {
      discardBody(res);
      return null;
    }
    return await res.json();
  } catch {
    return null;
  }
}


const textEncoder = new TextEncoder();

export function timingSafeEqualString(a, b) {
  const x = textEncoder.encode(String(a));
  const y = textEncoder.encode(String(b));
  let diff = x.length ^ y.length;
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i++) {
    diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  }
  return diff === 0;
}

export function deepEqualJson(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqualJson(a[i], b[i])) return false;
    }
    return true;
  }
  const ka = Object.keys(a).filter((k) => a[k] !== undefined);
  const kb = Object.keys(b).filter((k) => b[k] !== undefined);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k) || !deepEqualJson(a[k], b[k])) return false;
  }
  return true;
}


export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function logError(context, err) {
  console.error(`[xbot] ${context}:`, err?.stack || err?.message || err);
}

export function envPositiveInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}
