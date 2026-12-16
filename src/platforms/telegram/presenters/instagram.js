import { escapeHtml } from "../../../util.js";
import { makeMessageSpec, noticeSpec, platformIcon } from "../message.js";
import { sendAudioReply, sendMessageSpec } from "../render.js";

export function buildInstagramSpec(best, { replyParams = null } = {}) {
  const icon = platformIcon("instagram");
  const sections = [];
  if (best.caption) sections.push({ type: "text", text: best.caption });
  if (best.media?.length) sections.push({ type: "media", items: best.media, preferSlideshow: best.media.length > 1 });

  return makeMessageSpec({
    header: { html: `${icon} <b>${best.author ? escapeHtml(best.author) : "Instagram"}</b>` },
    sections,
    footer: {
      ...(best.stats ? { stats: best.stats } : {}),
      links: [
        { label: "Original", url: best.originalUrl },
        { label: best.proxyHost, url: best.proxyUrl },
      ],
    },
    options: {
      ...(replyParams ? { replyParams } : {}),
      ...(best.media?.length === 1 ? { preferClassic: true } : {}),
    },
  });
}

export async function presentInstagram(env, dest, replyParams, best, { userMessageId = null } = {}) {
  if (!best || !best.media?.length) {
    if (userMessageId) {
      await sendMessageSpec(env, dest, noticeSpec("Instagram", "nothing fetched from proxies for this link.", { replyTo: userMessageId }));
    }
    return null;
  }
  const sentId = await sendMessageSpec(env, dest, buildInstagramSpec(best, { replyParams }));
  if (!sentId) {
    if (userMessageId) {
      await sendMessageSpec(env, dest, noticeSpec("Instagram", "media could not be sent.", { replyTo: userMessageId }));
    }
    return null;
  }
  if (best.audioUrl && best.media.every((m) => m.type === "photo")) {
    await sendAudioReply(env.BOT_TOKEN, dest, { message_id: sentId }, best.audioUrl);
  }
  return sentId;
}
