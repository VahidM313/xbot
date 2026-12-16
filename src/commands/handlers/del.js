import { chatRepo } from "../../data/repos.js";
import { parseTelegramMessageLink, tgCall } from "../../platforms/telegram/client.js";

async function deleteTargets(botToken, items) {
  const byChat = new Map();
  for (const it of items) {
    const cid = String(it.chat_id);
    if (!byChat.has(cid)) byChat.set(cid, []);
    byChat.get(cid).push(it.message_id);
  }
  let count = 0;
  for (const [cid, ids] of byChat) {
    if (ids.length > 1) {
      const batch = await tgCall(botToken, "deleteMessages", { chat_id: cid, message_ids: ids.slice(0, 100) });
      if (batch.ok) {
        count += ids.length;
        continue;
      }
    }
    for (const id of ids) {
      const single = await tgCall(botToken, "deleteMessage", { chat_id: cid, message_id: id });
      if (single.ok) count++;
    }
  }
  return count;
}

function isBotReplyTarget(env, reply) {
  if (!reply || reply.forum_topic_created || reply.forum_topic_edited) return false;
  if (env?.BOT_USERNAME && reply.from?.username) {
    return String(reply.from.username).toLowerCase() === String(env.BOT_USERNAME).toLowerCase();
  }
  return Boolean(reply.from?.is_bot);
}

export async function handleDelCommand(ctx) {
  const { env, message, args, chatId, isOwner } = ctx;
  const targets = [];

  for (const arg of args) {
    const link = parseTelegramMessageLink(arg);
    if (link) {
      if (!isOwner) return ctx.reply("Only the bot owner can delete messages by link.");
      targets.push(link);
    }
  }

  const sub = String(args[0] || "").toLowerCase();
  if (targets.length === 0 && (sub === "last" || args.length === 0)) {
    const reply = message.reply_to_message;
    if (reply?.message_id && sub !== "last") {
      if (!isBotReplyTarget(env, reply)) {
        return ctx.reply("Reply to one of the bot's own messages to delete it.");
      }
      targets.push({ chat_id: chatId, message_id: reply.message_id });
    } else {
      const ids = await chatRepo.getLastRmIds(env, chatId);
      for (const id of ids) targets.push({ chat_id: chatId, message_id: id });
      await chatRepo.clearRmIds(env, chatId);
    }
  }

  if (targets.length === 0) {
    return ctx.reply("Reply to a bot message or use <code>/del last</code>.");
  }

  const removed = await deleteTargets(env.BOT_TOKEN, targets);
  if (removed === 0) return ctx.reply("Could not delete the requested message(s).");
  return null;
}
