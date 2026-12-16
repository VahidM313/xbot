import { isGroupChat, isOwnerMessage } from "../data/repos.js";
import { messageDestination } from "../platforms/telegram/client.js";
import { noticeSpec, replyTextSpec } from "../platforms/telegram/message.js";
import { sendMessageSpec } from "../platforms/telegram/render.js";

export function createCommandContext(env, message, args = [], { nowMs = Date.now() } = {}) {
  const dest = messageDestination(message);
  return {
    env,
    message,
    args,
    nowMs,
    chatId: String(message.chat.id),
    dest,
    replyTo: message.message_id || null,
    isGroup: isGroupChat(message?.chat),
    isOwner: isOwnerMessage(env, message),
    reply(lines, extra = {}) {
      return sendMessageSpec(env, dest, replyTextSpec(Array.isArray(lines) ? lines : [lines], { replyTo: message.message_id, ...extra }));
    },
    notice(title, reason) {
      return sendMessageSpec(env, dest, noticeSpec(title, reason, { replyTo: message.message_id }));
    },
  };
}
