import { CANDIDATE_URL_RE, MAX_TARGETS_PER_MESSAGE, TRAILING_PUNCT_RE } from "../config.js";
import { renderCardBytes } from "../slave/client.js";
import { logError } from "../util.js";
import { buildReplyParameters } from "./telegram/client.js";
import { sendImages } from "./telegram/media-send.js";
import { noticeSpec } from "./telegram/message.js";
import { sendMessageSpec } from "./telegram/render.js";
import { presentInstagram } from "./telegram/presenters/instagram.js";
import { presentReddit } from "./telegram/presenters/reddit.js";
import { presentX } from "./telegram/presenters/x.js";
import { parseInstagramTarget } from "./instagram/target.js";
import { resolveInstagram } from "./instagram/service.js";
import { parseRedditTarget } from "./reddit/target.js";
import { resolveReddit } from "./reddit/service.js";
import { parseXTarget } from "./x/target.js";
import { resolveX, resolveXCards } from "./x/service.js";
import { cardTheme } from "./x/card.js";

export function extractTargets(text = "", entities = [], flags = { x: true, ig: true, instagram: true, reddit: true }) {
  const igAllowed = flags.ig !== false && flags.instagram !== false;
  const xAllowed = flags.x !== false;
  const redditAllowed = flags.reddit !== false;
  const candidates = [];
  const raw = String(text || "");
  for (const m of raw.matchAll(CANDIDATE_URL_RE)) {
    const cleaned = m[0].replace(TRAILING_PUNCT_RE, "");
    if (cleaned) candidates.push(cleaned);
  }
  for (const ent of Array.isArray(entities) ? entities : []) {
    if (ent?.url) candidates.push(ent.url);
  }

  const seen = new Set();
  const parsed = [];
  for (const url of candidates) {
    const target =
      (xAllowed && parseXTarget(url)) ||
      (igAllowed && parseInstagramTarget(url)) ||
      (redditAllowed && parseRedditTarget(url)) ||
      null;
    if (!target) continue;
    const dedupeKey = `${target.platform}:${target.key || target.id || target.originalUrl || target.rawCandidate}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    parsed.push(target);
    if (parsed.length >= MAX_TARGETS_PER_MESSAGE) break;
  }
  return parsed;
}

export async function processTargets(env, dest, targets, { replyTo = null, up = false, top = 0, noblur = false } = {}) {
  const replyParams = buildReplyParameters(replyTo);
  const sentIds = [];
  const topFor = targets.find((t) => t.platform === "x");
  const topCount = typeof top === "number" ? top : top ? 5 : 0;

  for (const target of targets) {
    try {
      if (target.platform === "x") {
        const resolved = await resolveX(target, { up, top: target === topFor ? topCount : 0 });
        const id = await presentX(env, dest, replyParams, resolved, { userMessageId: replyTo });
        if (id) sentIds.push(id);
      } else if (target.platform === "instagram") {
        const resolved = await resolveInstagram(env, target);
        const id = await presentInstagram(env, dest, replyParams, resolved, { userMessageId: replyTo, noblur });
        if (id) sentIds.push(id);
      } else if (target.platform === "reddit") {
        const resolved = await resolveReddit(env, target);
        const id = await presentReddit(env, dest, replyParams, resolved, { userMessageId: replyTo, noblur });
        if (id) sentIds.push(id);
      }
    } catch (err) {
      logError(`failed to process ${target.platform} target`, err);
      if (replyTo) {
        await sendMessageSpec(env, dest, noticeSpec(target.platform.toUpperCase(), "an unexpected error occurred.", { replyTo })).catch(() => {});
      }
    }
  }

  return sentIds;
}

export async function processImgTargets(env, dest, targets, args = [], { replyTo = null } = {}) {
  const xTarget = targets.find((t) => t.platform === "x" && t.id);
  if (!xTarget) {
    return sendMessageSpec(env, dest, noticeSpec("X Image", "provide or reply to an X/Twitter post link.", { replyTo }));
  }

  const lowered = args.map((a) => String(a).toLowerCase());
  const theme = cardTheme(args);
  const up = lowered.includes("up");
  const hasTop = lowered.includes("top") || lowered.includes("topc");
  const numArg = lowered.find((a) => /^\d+$/.test(a));
  const top = hasTop ? Math.min(Math.max(numArg ? Number(numArg) : 5, 1), 10) : 0;

  const { cards, error } = await resolveXCards(xTarget, { theme, up, top });
  if (error || !cards?.length) {
    return sendMessageSpec(env, dest, noticeSpec("X Image", error || "nothing fetched from FixupX for this link.", { replyTo }));
  }

  const images = [];
  let renderError = null;
  for (const card of cards) {
    const rendered = await renderCardBytes({ card }, { renderUrl: env?.RENDER_URL, renderSecret: env?.RENDER_SECRET });
    if (rendered.bytes) images.push({ bytes: rendered.bytes, type: rendered.type });
    else renderError = rendered.error;
  }

  if (images.length === 0) {
    return sendMessageSpec(env, dest, noticeSpec("X Image", renderError || "could not render image card.", { replyTo }));
  }

  return sendImages(env, dest, buildReplyParameters(replyTo), images, "");
}
