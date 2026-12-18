import { MAX_TARGETS_PER_MESSAGE } from "../config.js";
import { channelSignature, favOf, modeFor, postKinds, typesMatch } from "../data/follow-service.js";
import { chatRepo, isOwner, trackRepo } from "../data/repos.js";
import { stateDelete, stateGetJson, statePutJson, claimStateKey } from "../data/store.js";
import { offload, offloadAvailable, renderCardBytes } from "../slave/client.js";
import { buildReplyParameters, recordSentMessages, tgCall } from "../platforms/telegram/client.js";
import { sendImages } from "../platforms/telegram/media-send.js";
import { presentX } from "../platforms/telegram/presenters/x.js";
import { compareIds, exportUserIds, fetchOwnPosts, isReplyToOther, seedUserIds, snowflakeIdAt, snowflakeTimeS } from "../platforms/x/feed.js";
import { fetchThread, repliedToId } from "../platforms/x/fetch.js";
import { seedSilentChecks } from "../platforms/x/media.js";
import { resolveX, resolveXCards } from "../platforms/x/service.js";
import { normalizeXHandle, parseXTarget } from "../platforms/x/target.js";
import { escapeHtml, logError } from "../util.js";

const FEED_CONCURRENCY = 4;
const TRACK_MAX_POST_AGE_S = 24 * 3600;
const TRACK_SETTLE_S = 120;
const TIER_KEY = "#tier";
const UIDS_STATE_KEY = "track:uids";
const REVIEW_TOKEN_PREFIX = "rev:";
const REVIEW_TOKEN_TTL_S = 7 * 86400;
const TG_CALLBACK_DATA_MAX_BYTES = 64;
const chatUsernameCache = new Map();
const textEncoder = new TextEncoder();

export async function buildApproveCallbackData(env, { listName, handle, postId, dest }) {
  const direct = `tr:ok:${listName}:${handle}:${postId}:${dest}`;
  if (textEncoder.encode(direct).byteLength <= TG_CALLBACK_DATA_MAX_BYTES) return direct;
  const token = `${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 6)}`;
  await statePutJson(env, `${REVIEW_TOKEN_PREFIX}${token}`, { listName, handle, postId, dest }, { ttl: REVIEW_TOKEN_TTL_S }).catch(() => {});
  return `tr:t:${token}`;
}

export function createDeliveryCache() {
  return { cards: new Map(), images: new Map(), resolved: new Map() };
}

export async function resolveChannelSignature(env, list, dest = null) {
  const direct = channelSignature(list, dest);
  if (direct || list?.signature === "off" || list?.signature === false) return direct;
  const ref = String(dest || (list?.channels || [])[0] || "");
  if (!/^-100\d{5,}$/.test(ref) || !env?.BOT_TOKEN) return "";
  if (chatUsernameCache.has(ref)) return chatUsernameCache.get(ref);
  const res = await tgCall(env.BOT_TOKEN, "getChat", { chat_id: ref }).catch(() => null);
  const username = res?.ok && res.result?.username ? `@${res.result.username}` : "";
  chatUsernameCache.set(ref, username);
  if (chatUsernameCache.size > 200) chatUsernameCache.delete(chatUsernameCache.keys().next().value);
  return username;
}

export function activityTier(lastPostAtS, nowS = Math.floor(Date.now() / 1000)) {
  if (!lastPostAtS) return 10;
  const age = nowS - Number(lastPostAtS);
  if (age < 6 * 3600) return 5;
  if (age < 48 * 3600) return 10;
  if (age < 7 * 86400) return 20;
  return 30;
}

export async function deliverTrackedPost(env, dest, { postId, handle, channel = null, mode = "msg", theme = "dark", labelPrefix = "", replyParams = null, replyMarkup = null, allowReply = true, cache = null, onSkip = null, translateFa = null } = {}) {
  const target = parseXTarget(`https://x.com/${handle || "i"}/status/${postId}`);
  const destChatId = typeof dest === "object" && dest ? dest.chat_id : dest;
  const enFa = typeof translateFa === "boolean" ? translateFa : await chatRepo.getTranslateFa(env, destChatId).catch(() => false);
  const trKey = enFa ? "fa" : "raw";
  if (mode === "img") {
    const cardKey = `${postId}:${theme}:${trKey}`;
    let resolvedCards = cache?.cards.get(cardKey);
    if (!resolvedCards) {
      resolvedCards = await resolveXCards(target, { theme, up: true, top: 0, translateToFa: enFa });
      if (cache && resolvedCards) cache.cards.set(cardKey, resolvedCards);
    }
    if (!allowReply && resolvedCards?.isReply) {
      onSkip?.("reply");
      return null;
    }
    let images = cache?.images.get(cardKey);
    if (!images) {
      images = [];
      for (const card of resolvedCards?.cards || []) {
        const rendered = await renderCardBytes({ card }, { renderUrl: env?.RENDER_URL, renderSecret: env?.RENDER_SECRET });
        if (rendered.bytes) images.push({ bytes: rendered.bytes, type: rendered.type });
      }
      if (cache && images.length > 0) cache.images.set(cardKey, images);
    }
    if (images.length > 0) {
      const sig = channel?.signature && /^@[A-Za-z][A-Za-z0-9_]{3,31}$/.test(channel.signature)
        ? `<a href="https://t.me/${channel.signature.slice(1)}">${escapeHtml(channel.signature)}</a>`
        : channel?.signature
          ? escapeHtml(channel.signature)
          : "";
      const cap = [
        handle ? `<a href="${escapeHtml(`https://x.com/${handle}/status/${postId}`)}">@${escapeHtml(handle)}</a>` : "",
        sig,
      ]
        .filter(Boolean)
        .join("\n");
      const id = await sendImages(env, dest, replyParams, images, cap);
      if (id) return id;
    }
  }

  const resolvedKey = `${postId}:${trKey}`;
  let resolved = cache?.resolved.get(resolvedKey);
  if (!resolved) {
    resolved = await resolveX(target, { up: true, translateToFa: enFa });
    if (cache && resolved) cache.resolved.set(resolvedKey, resolved);
  }
  if (!resolved) return null;
  if (!allowReply && resolved.kind === "post" && resolved.isReply) {
    onSkip?.("reply");
    return null;
  }
  return presentX(env, dest, replyParams, resolved, { labelPrefix, channel, replyMarkup });
}

function likesOf(post) {
  return Number(post?.likes || post?.favorite_count || 0) || 0;
}

function postTimeS(post) {
  if (typeof post?.created_timestamp === "number") return post.created_timestamp;
  const t = post?.created_at ? Date.parse(post.created_at) : NaN;
  if (Number.isFinite(t)) return Math.floor(t / 1000);
  return snowflakeTimeS(post?.id);
}

export async function seedFollowTracking(env, keyPrefix, handles, nowMs = Date.now()) {
  return seedFollowTrackingBatch(env, [keyPrefix], handles, nowMs);
}

export async function seedFollowTrackingBatch(env, keyPrefixes, handles, nowMs = Date.now()) {
  const prefixes = [...new Set((keyPrefixes || []).filter(Boolean))];
  const list = [...new Set((handles || []).map(normalizeXHandle).filter(Boolean))];
  if (!prefixes.length || !list.length) return;
  const seen = await trackRepo.loadTrackSeen(env);
  const floorId = snowflakeIdAt(nowMs);
  for (const prefix of prefixes) {
    for (const h of list) {
      const key = `${prefix}:${h}`;
      seen[key] = floorId;
      seen[`${key}#since`] = floorId;
    }
  }
  await trackRepo.saveTrackSeen(env, seen);
}

export function postMatchesEntity(entity, handle, post, isThread = false) {
  const followed = entity?.users?.[handle];
  if (!followed?.length) return false;
  const kinds = postKinds(post, isThread);
  if (!typesMatch(followed, kinds)) return false;
  return { matched: true, kinds, threshold: favOf(entity, handle).threshold(kinds) };
}

const OFFLOAD_FEED_CHUNK = 50;

async function fetchFeedsBatch(handleSpecs, seenByHandle = {}) {
  const results = new Map();
  if (handleSpecs.length === 0) return results;

  let remaining = handleSpecs;
  if (offloadAvailable("feeds")) {
    const missing = [];
    for (let start = 0; start < handleSpecs.length; start += OFFLOAD_FEED_CHUNK) {
      const chunk = handleSpecs.slice(start, start + OFFLOAD_FEED_CHUNK);
      const req = chunk.map(({ handle, withReplies }) => ({
        handle,
        withReplies: Boolean(withReplies),
        since: seenByHandle[handle] || "0",
      }));
      const out = await offload("feeds", { feeds: req, maxAgeS: TRACK_MAX_POST_AGE_S }, 25_000);
      if (out.ok && Array.isArray(out.result?.feeds)) {
        if (out.result.silent) seedSilentChecks(out.result.silent);
        chunk.forEach((spec, i) => {
          const entry = out.result.feeds[i];
          if (entry?.posts) results.set(spec.handle, entry.posts);
          else missing.push(spec);
        });
      } else {
        missing.push(...chunk);
        if (!offloadAvailable("feeds")) {
          missing.push(...handleSpecs.slice(start + OFFLOAD_FEED_CHUNK));
          break;
        }
      }
    }
    if (missing.length === 0) return results;
    remaining = missing;
  }

  for (let i = 0; i < remaining.length; i += FEED_CONCURRENCY) {
    const slice = remaining.slice(i, i + FEED_CONCURRENCY);
    const settled = await Promise.all(
      slice.map(async ({ handle, withReplies }) => {
        try {
          const feed = await fetchOwnPosts(handle, Boolean(withReplies));
          return [handle, feed?.posts || feed || []];
        } catch (err) {
          logError(`tracking feed failed for @${handle}`, err?.message || err);
          return [handle, null];
        }
      })
    );
    for (const [h, posts] of settled) results.set(h, posts);
  }
  return results;
}

export async function runTrackingCycle(env, { listNames = null, chatIds = null, onlyHandles = null, force = false, nowMs = Date.now() } = {}) {
  const nowS = Math.floor(nowMs / 1000);
  const minute = Math.floor(nowMs / 60_000);
  const floorId = snowflakeIdAt(nowMs);
  const [track, seen] = await Promise.all([
    trackRepo.loadTrackConfig(env),
    trackRepo.loadTrackSeen(env),
  ]);

  const targets = [];
  for (const [name, list] of Object.entries(track.lists || {})) {
    if (listNames && !listNames.includes(name)) continue;
    for (const dest of list.channels || []) {
      targets.push({
        key: `list:${name}:${dest}`,
        listName: name,
        dest,
        entity: list,
        reviewChat: list.prev && track.review?.chat_id ? track.review : null,
        channel: { stats: list.stats, signature: "" },
      });
    }
  }
  for (const [cid, chat] of Object.entries(track.chats || {})) {
    if (chatIds && !chatIds.includes(cid)) continue;
    const dest = chat.thread ? { chat_id: cid, message_thread_id: chat.thread } : cid;
    targets.push({ key: `chat:${cid}`, listName: null, dest, entity: chat, reviewChat: null, channel: null });
  }

  if (targets.length === 0) return { targets: 0, sent: 0, updated: 0 };

  const tiers = (seen[TIER_KEY] && typeof seen[TIER_KEY] === "object" ? seen[TIER_KEY] : {});
  const handleReplyMap = new Map();
  for (const t of targets) {
    for (const [rawHandle, kinds] of Object.entries(t.entity.users || {})) {
      const h = normalizeXHandle(rawHandle);
      if (!h) continue;
      if (onlyHandles && !onlyHandles.includes(h)) continue;
      const tier = Number(tiers[h]) || 15;
      if (!force && !listNames && minute % tier !== 0) continue;
      const prev = handleReplyMap.get(h) || false;
      handleReplyMap.set(h, prev || (Array.isArray(kinds) && kinds.includes("rep")));
    }
  }

  if (handleReplyMap.size === 0) return { targets: targets.length, sent: 0, updated: 0 };

  // Only load liked map, missing persisted user IDs, and resolve channel signatures when at least one handle is due.
  const currentUids = exportUserIds();
  const needUidSeed = [...handleReplyMap.keys()].some((h) => !currentUids[h]);
  const [liked, storedUids] = await Promise.all([
    trackRepo.loadTrackLiked(env),
    needUidSeed ? stateGetJson(env, UIDS_STATE_KEY).catch(() => null) : Promise.resolve(null),
  ]);
  if (storedUids && typeof storedUids === "object") seedUserIds(storedUids);
  const uidCountBefore = Object.keys(exportUserIds()).length;
  const sigCache = new Map();
  const signatureFor = async (t) => {
    if (!t.listName) return "";
    const k = `${t.listName}:${t.dest}`;
    if (!sigCache.has(k)) sigCache.set(k, await resolveChannelSignature(env, t.entity, t.dest));
    return sigCache.get(k);
  };

  const handleSpecs = [...handleReplyMap.entries()].map(([handle, withReplies]) => ({ handle, withReplies }));
  const newestSeenByHandle = {};
  for (const { handle } of handleSpecs) {
    let minId = "";
    for (const t of targets) {
      const k = `${t.key}:${handle}`;
      if (seen[k] && (!minId || compareIds(seen[k], minId) < 0)) minId = seen[k];
    }
    if (minId) newestSeenByHandle[handle] = minId;
  }

  const feeds = await fetchFeedsBatch(handleSpecs, newestSeenByHandle);
  let sent = 0;
  let seenChanged = false;
  let likedChanged = false;

  for (const { handle } of handleSpecs) {
    const f = feeds.get(handle);
    if (f?.length) {
      const latestAt = Math.max(...f.map(postTimeS));
      const newTier = activityTier(latestAt, nowS);
      if (tiers[handle] !== newTier) {
        tiers[handle] = newTier;
        seenChanged = true;
      }
    }
  }

  const sortedFeedCache = new Map();
  const threadFlagCache = new Map();
  const deliveryCache = createDeliveryCache();
  const sortedFeedFor = (handle, feed) => {
    if (!sortedFeedCache.has(handle)) {
      sortedFeedCache.set(handle, [...feed].sort((a, b) => compareIds(a.id, b.id)));
    }
    return sortedFeedCache.get(handle);
  };

  for (const t of targets) {
    for (const rawHandle of Object.keys(t.entity.users || {})) {
      const handle = normalizeXHandle(rawHandle);
      if (onlyHandles && !onlyHandles.includes(handle)) continue;
      const feed = feeds.get(handle);
      const seenKey = `${t.key}:${handle}`;
      const lastSeen = seen[seenKey] || "";

      if (!lastSeen) {
        const newestInFeed = feed?.length ? sortedFeedFor(handle, feed).at(-1).id : "0";
        seen[seenKey] = compareIds(newestInFeed, floorId) > 0 ? newestInFeed : floorId;
        seen[`${seenKey}#since`] = seen[seenKey];
        seenChanged = true;
        continue;
      }

      if (!feed || feed.length === 0) continue;

      const sorted = sortedFeedFor(handle, feed);
      const sinceFloor = seen[`${seenKey}#since`] || "";
      const recentWindow = sorted.filter((p) => {
        const ts = postTimeS(p);
        if (ts && nowS - ts > TRACK_MAX_POST_AGE_S) return false;
        if (ts && nowS - ts < TRACK_SETTLE_S && !force && !listNames) return false;
        if (sinceFloor && compareIds(p.id, sinceFloor) <= 0) return false;
        return compareIds(p.id, lastSeen) > 0 || (favOf(t.entity, handle).minFav > 0 && !liked[`${seenKey}:${p.id}`]);
      });

      const candidates = recentWindow.slice(-MAX_TARGETS_PER_MESSAGE);
      if (candidates.length === 0) continue;

      for (const post of candidates) {
        if (repliedToId(post) && !isReplyToOther(post)) {
          if (compareIds(post.id, seen[seenKey] || "") > 0) {
            seen[seenKey] = post.id;
            seenChanged = true;
          }
          continue;
        }
        const likedKey = `${seenKey}:${post.id}`;
        if (liked[likedKey]) continue;

        const isThreadFollow = (t.entity.users[handle] || []).includes("trd");
        let isThread = false;
        if (isThreadFollow && !repliedToId(post)) {
          const favRule = favOf(t.entity, handle);
          const likes = likesOf(post);
          const nonThreadMatch = postMatchesEntity(t.entity, handle, post, false);
          const belowThreadThreshold = likes < favRule.threshold(["trd"]);
          const belowNonThreadThreshold = !nonThreadMatch || likes < nonThreadMatch.threshold;
          if (belowThreadThreshold && belowNonThreadThreshold) {
            // Defer without hitting fetchThread until likes can satisfy at least one matching rule
            continue;
          }
          if (!threadFlagCache.has(post.id)) {
            const th = await fetchThread(post.id).catch(() => []);
            threadFlagCache.set(post.id, th.length > 1);
          }
          isThread = threadFlagCache.get(post.id);
        }
        const match = postMatchesEntity(t.entity, handle, post, isThread);
        if (!match) {
          if (compareIds(post.id, seen[seenKey] || "") > 0) {
            seen[seenKey] = post.id;
            seenChanged = true;
          }
          continue;
        }

        if (match.threshold > 0 && likesOf(post) < match.threshold) {
          // Defer: do not mark liked or advance past this post until threshold met or 24h expires
          continue;
        }

        const { mode, theme } = modeFor(t.entity, handle, match.kinds);
        const dest = t.reviewChat ? t.reviewChat : t.dest;
        const replyMarkup = t.reviewChat
          ? {
              inline_keyboard: [[
                { text: "Approve", callback_data: await buildApproveCallbackData(env, { listName: t.listName, handle, postId: post.id, dest: t.dest }) },
                { text: "Skip", callback_data: `tr:no:${post.id}` },
              ]],
            }
          : null;

        const channelInfo = t.channel ? { stats: t.channel.stats, signature: await signatureFor(t) } : null;
        const destChatId = typeof dest === "object" ? dest.chat_id : dest;
        const targetChatId = typeof t.dest === "object" && t.dest ? t.dest.chat_id : t.dest;
        const translateFa = await chatRepo.getTranslateFa(env, targetChatId).catch(() => false);
        let id = null;
        let skipped = false;
        const sentIds = await recordSentMessages(destChatId, async () => {
          id = await deliverTrackedPost(env, dest, {
            postId: post.id,
            handle,
            channel: channelInfo,
            mode,
            theme,
            replyMarkup,
            allowReply: (t.entity.users[handle] || []).includes("rep"),
            cache: deliveryCache,
            onSkip: () => { skipped = true; },
            translateFa,
          });
        });
        if (!t.listName && sentIds.length) {
          await chatRepo.rememberRmIds(env, destChatId, sentIds).catch(() => {});
        }

        if (id) {
          sent++;
          liked[likedKey] = nowS;
          likedChanged = true;
        }
        if ((id || skipped) && compareIds(post.id, seen[seenKey] || "") > 0) {
          seen[seenKey] = post.id;
          seenChanged = true;
        }
      }
    }
  }

  seen[TIER_KEY] = tiers;
  let seenWrites = 0;
  let likedWrites = 0;
  if (seenChanged) seenWrites = (await trackRepo.saveTrackSeen(env, seen)) || 0;
  if (likedChanged) {
    // Prune liked entries older than 48h
    for (const [k, ts] of Object.entries(liked)) {
      if (typeof ts === "number" && nowS - ts > 2 * 86400) delete liked[k];
    }
    likedWrites = (await trackRepo.saveTrackLiked(env, liked)) || 0;
  }
  const nextUids = exportUserIds();
  if (Object.keys(nextUids).length > uidCountBefore) {
    await statePutJson(env, UIDS_STATE_KEY, nextUids).catch(() => {});
  }
  return { targets: targets.length, sent, updated: seenChanged ? 1 : 0, dueHandles: handleSpecs.length, seenWrites, likedWrites };
}

export async function handleTrackCallback(env, cq) {
  const data = String(cq?.data || "");
  if (!data.startsWith("tr:")) return false;
  if (!isOwner(env, cq?.from?.id)) {
    await tgCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: cq.id, text: "Owner only." });
    return true;
  }

  const parts = data.split(":");
  const action = parts[1];
  if (action === "no") {
    await tgCall(env.BOT_TOKEN, "deleteMessage", { chat_id: cq.message.chat.id, message_id: cq.message.message_id }).catch(() => {});
    await tgCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: cq.id, text: "Skipped" });
    return true;
  }

  let approval = null;
  if (action === "t" && parts[2]) {
    approval = await stateGetJson(env, `${REVIEW_TOKEN_PREFIX}${parts[2]}`).catch(() => null);
    if (!approval?.postId || !approval?.dest) {
      await tgCall(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: cq.id, text: "Approval expired." });
      return true;
    }
  } else if (action === "ok" && parts.length >= 6) {
    const [, , listName, handle, postId, ...destParts] = parts;
    approval = { listName, handle, postId, dest: destParts.join(":") };
  }

  if (approval) {
    const { listName, handle, postId, dest: chDest } = approval;
    const lockKey = `rev:lock:${postId}:${chDest}`;
    const claimed = await claimStateKey(env, lockKey, { ttl: REVIEW_TOKEN_TTL_S }).catch(() => true);
    if (!claimed) {
      await tgCall(env.BOT_TOKEN, "answerCallbackQuery", {
        callback_query_id: cq.id,
        text: "Already approved or posting.",
      });
      return true;
    }

    const track = await trackRepo.loadTrackConfig(env);
    const list = track.lists?.[listName];
    const normHandle = normalizeXHandle(handle) || handle;
    const allowReply = list ? (list.users?.[normHandle] || []).includes("rep") : true;
    const signature = list ? await resolveChannelSignature(env, list, chDest) : "";

    const cache = createDeliveryCache();
    const translateFa = await chatRepo.getTranslateFa(env, chDest).catch(() => false);
    const trKey = translateFa ? "fa" : "raw";
    let mode = "msg";
    let theme = "dark";
    if (list) {
      const target = parseXTarget(`https://x.com/${normHandle || "i"}/status/${postId}`);
      const resolved = await resolveX(target, { up: true, translateToFa: translateFa }).catch(() => null);
      if (resolved) {
        cache.resolved.set(`${postId}:${trKey}`, resolved);
        const kinds =
          resolved.kind === "thread"
            ? ["trd"]
            : resolved.kind === "article"
              ? ["art"]
              : postKinds(resolved.post, false);
        ({ mode, theme } = modeFor(list, normHandle, kinds));
      } else {
        ({ mode, theme } = modeFor(list, normHandle, []));
      }
    }

    const id = await deliverTrackedPost(env, chDest, {
      postId,
      handle: normHandle,
      channel: list ? { stats: list.stats, signature } : { stats: true },
      mode,
      theme,
      allowReply,
      cache,
      translateFa,
    });
    if (!id) {
      await stateDelete(env, lockKey).catch(() => {});
      await tgCall(env.BOT_TOKEN, "answerCallbackQuery", {
        callback_query_id: cq.id,
        text: "Failed to post",
      });
      return true;
    }
    await tgCall(env.BOT_TOKEN, "editMessageReplyMarkup", {
      chat_id: cq.message.chat.id,
      message_id: cq.message.message_id,
      reply_markup: { inline_keyboard: [] },
    }).catch(() => {});
    await tgCall(env.BOT_TOKEN, "answerCallbackQuery", {
      callback_query_id: cq.id,
      text: "Posted to channel",
    });
    return true;
  }
  return false;
}

export async function fetchLatestCandidates(env, name, { count = 1 } = {}) {
  const track = await trackRepo.loadTrackConfig(env);
  const list = track.lists?.[name];
  const handles = Object.keys(list?.users || {});
  if (handles.length === 0) return { list: null, count: 0, slice: [] };

  const handleSpecs = handles.map((h) => ({ handle: h, withReplies: (list.users[h] || []).includes("rep") }));
  const feeds = await fetchFeedsBatch(handleSpecs);
  const candidates = [];
  for (const h of handles) {
    for (const post of feeds.get(h) || []) {
      if (repliedToId(post) && !isReplyToOther(post)) continue;
      const match = postMatchesEntity(list, h, post, false);
      if (match) candidates.push({ handle: h, kinds: match.kinds, post });
    }
  }
  candidates.sort((a, b) => compareIds(b.post.id, a.post.id));
  return { list, count: candidates.length, slice: candidates.slice(0, Math.max(1, Math.min(count, 5))) };
}

export async function runLatestFromChannelList(env, name, dest, { count = 1, replyTo = null, preloaded = null } = {}) {
  const { list, count: total, slice } = preloaded || (await fetchLatestCandidates(env, name, { count }));
  if (!list || slice.length === 0) return { count: total, sent: 0 };
  let sent = 0;

  const signature = await resolveChannelSignature(env, list, dest);
  for (const item of slice) {
    const { mode, theme } = modeFor(list, item.handle, item.kinds);
    const id = await deliverTrackedPost(env, dest, {
      postId: item.post.id,
      handle: item.handle,
      channel: { stats: list.stats, signature },
      mode,
      theme,
      replyParams: replyTo ? buildReplyParameters(replyTo) : null,
      allowReply: (list.users[item.handle] || []).includes("rep"),
    });
    if (id) sent++;
  }
  return { count: total, sent };
}
