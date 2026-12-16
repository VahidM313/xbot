import { AsyncLocalStorage } from "node:async_hooks";
import { MAX_RETRY_AFTER_S, TG_TIMEOUT_MS } from "../../config.js";
import { fetchWithTimeout, sleep } from "../../util.js";

const sentRecorder = new AsyncLocalStorage();

export async function recordSentMessages(chatId, fn) {
  const store = { chatId: String(chatId), ids: [] };
  await sentRecorder.run(store, fn);
  return store.ids;
}

export function noteSentMessages(chatId, result) {
  const store = sentRecorder.getStore();
  if (!store || String(chatId) !== store.chatId) return;
  for (const msg of Array.isArray(result) ? result : [result]) {
    if (msg?.message_id) store.ids.push(msg.message_id);
  }
}

function buildTelegramBody(payload) {
  const hasFile = Object.values(payload).some((v) => v instanceof Blob);
  if (!hasFile) return { body: JSON.stringify(payload), headers: { "Content-Type": "application/json" } };
  const form = new FormData();
  for (const [key, value] of Object.entries(payload)) {
    if (value === undefined || value === null) continue;
    if (value instanceof Blob) form.append(key, value, value.name || key);
    else if (typeof value === "object") form.append(key, JSON.stringify(value));
    else form.append(key, String(value));
  }
  return { body: form, headers: {} };
}

export function withReplyDefaults(payload) {
  if (payload.chat_id && typeof payload.chat_id === "object") {
    const { chat_id: dest, ...rest } = payload;
    payload = {
      ...rest,
      chat_id: dest.chat_id,
      ...(dest.message_thread_id ? { message_thread_id: dest.message_thread_id } : {}),
    };
  }
  const rp = payload.reply_parameters;
  if (!rp?.message_id) return payload;
  return { ...payload, reply_parameters: { ...rp, allow_sending_without_reply: true } };
}

export async function tgCall(botToken, method, payload, { timeoutMs = TG_TIMEOUT_MS } = {}) {
  let current = withReplyDefaults(payload);
  let last = { ok: false, result: null, error: "Telegram request not sent", status: 0 };

  for (let attempt = 0; attempt < 3; attempt++) {
    let res;
    try {
      const { body, headers } = buildTelegramBody(current);
      res = await fetchWithTimeout(
        `https://api.telegram.org/bot${botToken}/${method}`,
        { method: "POST", headers, body },
        timeoutMs
      );
    } catch (err) {
      return { ok: false, result: null, error: err?.message || "Telegram request failed", status: 0 };
    }

    const data = await res.json().catch(() => null);
    if (res.ok && data?.ok) {
      if (/^(?:send|copy|forward)/.test(method)) noteSentMessages(current.chat_id, data.result);
      return { ok: true, result: data.result, error: null, status: res.status };
    }

    const description = data?.description || `Telegram HTTP ${res.status}`;
    last = { ok: false, result: null, error: description, status: res.status };

    const retryAfter = Number(data?.parameters?.retry_after);
    if (res.status === 429 && retryAfter > 0 && retryAfter <= MAX_RETRY_AFTER_S) {
      await sleep(retryAfter * 1000);
      continue;
    }

    const rp = current.reply_parameters;
    if (res.status === 400 && rp?.quote && /quote/i.test(description)) {
      const { quote, quote_parse_mode, quote_entities, quote_position, ...rest } = rp;
      current = { ...current, reply_parameters: rest };
      continue;
    }
    if (res.status === 400 && rp && /replied|reply message/i.test(description)) {
      const { reply_parameters, ...rest } = current;
      current = rest;
      continue;
    }
    break;
  }

  return last;
}

export function buildReplyParameters(messageId, quoteText) {
  if (!messageId) return undefined;
  const trimmed = String(quoteText || "").trim();
  return trimmed ? { message_id: messageId, quote: trimmed.slice(0, 1024) } : { message_id: messageId };
}

export function messageDestination(message) {
  return {
    chat_id: message.chat.id,
    ...(message.is_topic_message && message.message_thread_id ? { message_thread_id: message.message_thread_id } : {}),
  };
}

export function parseTelegramMessageLink(raw) {
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (!/^(?:www\.)?(?:t|telegram)\.me$/i.test(url.hostname)) return null;
  const parts = url.pathname.split("/").filter(Boolean);
  const messageId = parts[parts.length - 1];
  if (!/^\d+$/.test(messageId || "")) return null;
  if (parts[0] === "c" && parts.length >= 3 && /^\d+$/.test(parts[1])) {
    return { chat_id: `-100${parts[1]}`, message_id: Number(messageId) };
  }
  if (parts.length >= 2 && /^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(parts[0])) {
    return { chat_id: `@${parts[0]}`, message_id: Number(messageId) };
  }
  return null;
}
