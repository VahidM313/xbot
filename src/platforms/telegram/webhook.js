import { dispatchCommand, parseCommand } from "../../commands/router.js";
import { allowCommand } from "../../commands/spam.js";
import { LINK_HINT_RE } from "../../config.js";
import { chatRepo, forgetChat } from "../../data/repos.js";
import { isDuplicateUpdate } from "../../data/store.js";
import { answerPriceWords } from "../../features/prices/bot.js";
import { matchPriceWords } from "../../features/prices/catalog.js";
import { handleTrackCallback } from "../../features/tracking.js";
import { handleMyChatMember, notifyOwnerOfTrigger } from "../../master/notify.js";
import { logError } from "../../util.js";
import { extractTargets, processTargets } from "../target-router.js";
import { messageDestination, recordSentMessages } from "./client.js";

const LINK_COMMANDS = new Set(["up", "top", "img", "t"]);
const textEncoder = new TextEncoder();

function timingSafeEqualString(a, b) {
  const x = textEncoder.encode(String(a));
  const y = textEncoder.encode(String(b));
  let diff = x.length ^ y.length;
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i++) {
    diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  }
  return diff === 0;
}

export function verifyWebhookSecret(request, env) {
  const expected = env?.WEBHOOK_SECRET;
  if (!expected) return { ok: false, status: 503, message: "Webhook secret not configured" };
  const received = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
  if (!timingSafeEqualString(received, expected)) return { ok: false, status: 401, message: "Unauthorized" };
  return { ok: true, status: 200, message: "OK" };
}

export function isForwardedMessage(message) {
  if (!message || typeof message !== "object") return false;
  return Boolean(
    message.forward_origin ||
    message.forward_date ||
    message.forward_from ||
    message.forward_from_chat ||
    message.forward_sender_name ||
    message.forward_from_message_id ||
    message.is_automatic_forward
  );
}

export async function processTelegramUpdate(env, update, ctx = null) {
  if (update?.my_chat_member) {
    if (await isDuplicateUpdate(env, update.update_id)) return;
    const status = update.my_chat_member.new_chat_member?.status;
    if (status === "left" || status === "kicked") {
      await forgetChat(env, update.my_chat_member.chat?.id).catch((err) => logError("forget chat failed", err));
    }
    await handleMyChatMember(env, update.my_chat_member).catch((err) => logError("my_chat_member notify failed", err));
    return;
  }

  if (update?.callback_query) {
    if (await isDuplicateUpdate(env, update.update_id)) return;
    await handleTrackCallback(env, update.callback_query).catch((err) => logError("callback failed", err));
    return;
  }

  const message = update?.message;
  const chatId = message?.chat?.id;
  if (!chatId) return;
  if (isForwardedMessage(message)) return;

  const cmd = message.text ? parseCommand(message.text, env?.BOT_USERNAME) : null;
  if (cmd && !LINK_COMMANDS.has(cmd.name)) {
    if (await isDuplicateUpdate(env, update.update_id)) return;
    const sentIds = await recordSentMessages(chatId, async () => {
      await dispatchCommand(env, message, { spamCheck: allowCommand });
    });
    if (cmd.name !== "del" && sentIds.length) {
      await chatRepo.rememberRmIds(env, chatId, sentIds).catch(() => {});
    }
    return;
  }

  if (!cmd && message.text) {
    const priceAsk = matchPriceWords(message.text);
    if (priceAsk) {
      if (!(await chatRepo.getWordsEnabled(env, chatId).catch(() => true))) return;
      if (await isDuplicateUpdate(env, update.update_id)) return;
      if (!(await allowCommand(env, message))) return;
      const sentIds = await recordSentMessages(chatId, async () => {
        await answerPriceWords(env, message, priceAsk).catch((err) => logError("price answer failed", err));
      });
      await chatRepo.rememberRmIds(env, chatId, sentIds).catch(() => {});
      return;
    }
  }

  if (cmd && LINK_COMMANDS.has(cmd.name)) {
    if (await isDuplicateUpdate(env, update.update_id)) return;
    if (!(await allowCommand(env, message))) return;
    const sentIds = await recordSentMessages(chatId, async () => {
      await dispatchCommand(env, message);
    });
    await chatRepo.rememberRmIds(env, chatId, sentIds).catch(() => {});
    return;
  }

  const rawText = message.text || message.caption || "";
  const rawEntities = message.entities || message.caption_entities || [];
  const hasCandidateLink = LINK_HINT_RE.test(rawText) || rawEntities.some((e) => e?.url && LINK_HINT_RE.test(e.url));
  if (!hasCandidateLink) return;

  const flags = await chatRepo.getPlatformFlags(env, chatId).catch(() => ({ x: true, ig: true, reddit: true }));
  const targets = extractTargets(rawText, rawEntities, flags);
  if (targets.length === 0) return;

  if (await isDuplicateUpdate(env, update.update_id)) return;

  const ownerNotice = notifyOwnerOfTrigger(env, message, targets).catch((err) =>
    logError("owner notification failed", err)
  );
  ctx?.waitUntil?.(ownerNotice);

  const dest = messageDestination(message);
  const sentIds = await recordSentMessages(chatId, async () => {
    await processTargets(env, dest, targets, { replyTo: message.message_id });
  });
  await chatRepo.rememberRmIds(env, chatId, sentIds).catch(() => {});
  if (!ctx?.waitUntil) await ownerNotice;
}
