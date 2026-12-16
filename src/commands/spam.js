import { kvGet, kvPut } from "../data/store.js";
import { isOwner } from "../data/repos.js";
import { messageDestination } from "../platforms/telegram/client.js";
import { replyTextSpec } from "../platforms/telegram/message.js";
import { sendMessageSpec } from "../platforms/telegram/render.js";
import { envPositiveInt, escapeHtml, logError } from "../util.js";

const COMMAND_BLOCK_PREFIX = "block:";

const commandHitsBySender = new Map();

const commandHitsByChat = new Map();

const commandBlockedUntil = new Map();

function commandLimits(env) {
  return {
    perSender: envPositiveInt(env?.COMMAND_LIMIT, 5),
    perChat: envPositiveInt(env?.COMMAND_CHAT_LIMIT, 10),
    windowMs: envPositiveInt(env?.COMMAND_WINDOW_S, 60) * 1000,
    blockMs: envPositiveInt(env?.COMMAND_BLOCK_MINUTES, 60) * 60 * 1000,
  };
}

// Records one hit for key and returns how many fall inside the window.
function countRecentHit(map, key, now, windowMs) {
  const recent = (map.get(key) || []).filter((t) => now - t < windowMs);
  recent.push(now);
  map.set(key, recent);
  if (map.size > 2000) {
    for (const [k, times] of map) {
      if (!times.some((t) => now - t < windowMs)) map.delete(k);
    }
  }
  return recent.length;
}

async function isCommandSenderBlocked(env, senderKey, now) {
  const until = commandBlockedUntil.get(senderKey);
  if (until && until > now) return true;
  if (until) commandBlockedUntil.delete(senderKey);
  if (!env?.GROUP_SETTINGS) return false;
  try {
    const stored = Number(await kvGet(env, `${COMMAND_BLOCK_PREFIX}${senderKey}`, { cache: false }));
    if (stored > now) {
      commandBlockedUntil.set(senderKey, stored);
      return true;
    }
  } catch {
    // KV unavailable: the in-memory block still applies in this isolate.
  }
  return false;
}

async function blockCommandSender(env, senderKey, until) {
  commandBlockedUntil.set(senderKey, until);
  commandHitsBySender.delete(senderKey);
  if (!env?.GROUP_SETTINGS) return;
  const ttlS = Math.max(60, Math.ceil((until - Date.now()) / 1000));
  await kvPut(env, `${COMMAND_BLOCK_PREFIX}${senderKey}`, String(until), { ttl: ttlS, cache: false }).catch(() => {});
}

// Returns true when the command may be handled. Anonymous admins and channels posting in a
// group count as their sender_chat.
export async function allowCommand(env, message) {
  const userId = message.from?.id;
  if (userId && isOwner(env, userId) && !message.sender_chat) return true;

  const senderKey = String(message.sender_chat?.id ?? userId ?? message.chat?.id);
  const chatKey = String(message.chat?.id);
  const now = Date.now();
  const limits = commandLimits(env);

  if (await isCommandSenderBlocked(env, senderKey, now)) return false;

  if (countRecentHit(commandHitsBySender, senderKey, now, limits.windowMs) > limits.perSender) {
    await blockCommandSender(env, senderKey, now + limits.blockMs);
    await sendCommandBlockNotice(env, message, limits.blockMs);
    return false;
  }

  return countRecentHit(commandHitsByChat, chatKey, now, limits.windowMs) <= limits.perChat;
}

function describeDuration(ms) {
  const minutes = Math.round(ms / 60000);
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return hours === 1 ? "1 hour" : `${hours} hours`;
  }
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

async function sendCommandBlockNotice(env, message, blockMs) {
  const who = message.sender_chat?.title || message.from?.first_name || "You";
  const text = `${who}, you sent too many commands. The bot will ignore your commands for ${describeDuration(blockMs)}.`;
  const dest = messageDestination(message);
  await sendMessageSpec(env, dest, replyTextSpec([escapeHtml(text)], { replyTo: message.message_id || null })).catch((err) =>
    logError("block notice failed", err)
  );
}
