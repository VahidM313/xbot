import { replyTextSpec } from "../platforms/telegram/message.js";
import { sendMessageSpec } from "../platforms/telegram/render.js";
import { envFlag, escapeHtml, formatDateTime } from "../util.js";

export async function notifyOwner(env, title, details = "") {
  const ownerId = env?.OWNER_CHAT_ID;
  if (!ownerId || !env?.BOT_TOKEN) return null;
  const lines = [`<b>[xbot] ${escapeHtml(title)}</b>`];
  if (details) lines.push(`<code>${escapeHtml(String(details).slice(0, 1500))}</code>`);
  return sendMessageSpec(env, String(ownerId), replyTextSpec(lines));
}

export async function handleMyChatMember(env, update) {
  if (!env?.OWNER_CHAT_ID || !env?.BOT_TOKEN) return null;
  const chat = update?.chat;
  if (!chat || !["group", "supergroup", "channel"].includes(chat.type)) return null;

  const oldStatus = update.old_chat_member?.status || "unknown";
  const newStatus = update.new_chat_member?.status || "unknown";
  if (oldStatus === newStatus) return null;

  const wasOut = oldStatus === "left" || oldStatus === "kicked";
  const isNowIn = newStatus === "member" || newStatus === "administrator";
  const isNowOut = newStatus === "left" || newStatus === "kicked";

  let title = "Bot Status Changed";
  if (wasOut && isNowIn) title = "Bot Added to Chat";
  else if (isNowOut) title = "Bot Removed from Chat";
  else if (newStatus === "administrator") title = "Bot Promoted to Admin";

  const actor = update.from;
  const actorName = [actor?.first_name, actor?.last_name].filter(Boolean).join(" ").trim() || "Unknown";

  const lines = [
    `<b>${title}</b>`,
    `• <b>Chat:</b> ${escapeHtml(chat.title || "Untitled")} (<code>${chat.id}</code>)`,
    `• <b>Type:</b> <code>${escapeHtml(chat.type)}</code>`,
    `• <b>Status:</b> <code>${escapeHtml(oldStatus)} → ${escapeHtml(newStatus)}</code>`,
    `• <b>By:</b> ${escapeHtml(actorName)} (${actor?.username ? `@${escapeHtml(actor.username)}` : `<code>${actor?.id || "?"}</code>`})`,
  ];

  return sendMessageSpec(env, String(env.OWNER_CHAT_ID), replyTextSpec(lines));
}

export async function notifyOwnerOfTrigger(env, message, targets = []) {
  if (!env?.OWNER_CHAT_ID || !targets.length || !env?.BOT_TOKEN) return null;
  if (!envFlag(env?.NOTIFY_TRIGGERS, true)) return null;

  const sender = message?.from;
  const chat = message?.chat;
  const senderName = [sender?.first_name, sender?.last_name].filter(Boolean).join(" ").trim() || "Unknown";
  const who = sender?.username ? `@${escapeHtml(sender.username)}` : `<code>${sender?.id || "?"}</code>`;
  const chatTitle = chat?.type === "private" ? "PV" : chat?.title || "Group";
  const timeStr = formatDateTime(
    { created_timestamp: message?.date || Math.floor(Date.now() / 1000) },
    { calendar: "persian", numeric: true }
  );
  const links = targets.map((t) => escapeHtml(t.xUrl || t.originalUrl || t.rawCandidate)).join(" · ");

  const lines = [
    `<b>${escapeHtml(senderName)}</b> (${who}) · <b>${escapeHtml(chatTitle)}</b> (<code>${chat?.id || "?"}</code>) · <i>${escapeHtml(timeStr)}</i>`,
    links,
  ];
  return sendMessageSpec(env, String(env.OWNER_CHAT_ID), replyTextSpec(lines));
}
