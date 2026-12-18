import { TRACK_MAX_USERS_PER_CHAT } from "../../data/follow-service.js";
import { trackRepo } from "../../data/repos.js";
import { addFollows, followsView, removeFollows, setFav, setMode } from "../../data/follow-service.js";
import { seedFollowTracking } from "../../features/tracking.js";
import { tableSpec } from "../../platforms/telegram/message.js";
import { sendMessageSpec } from "../../platforms/telegram/render.js";
import { fetchXUser } from "../../platforms/x/feed.js";
import { escapeHtml } from "../../util.js";

function emptyChatEntity(message) {
  return {
    title: message.chat.title || message.chat.username || String(message.chat.id),
    thread: message.is_topic_message && message.message_thread_id ? message.message_thread_id : null,
    users: {},
  };
}

const VERIFY_CONCURRENCY = 4;

export async function verifyXHandles(handles) {
  const found = [];
  const missing = [];
  for (let i = 0; i < handles.length; i += VERIFY_CONCURRENCY) {
    const slice = handles.slice(i, i + VERIFY_CONCURRENCY);
    const checked = await Promise.all(
      slice.map(async (h) => [h, await fetchXUser(h).catch(() => null)])
    );
    for (const [h, user] of checked) {
      if (user?.screen_name || user?.id) found.push(h);
      else missing.push(h);
    }
  }
  return { found, missing };
}

export async function handleListCommand(ctx) {
  const { env, message, args, chatId, dest } = ctx;
  const sub = String(args[0] || "").toLowerCase();
  const track = await trackRepo.loadTrackConfig(env);
  const entity = track.chats[chatId] || emptyChatEntity(message);

  if (!sub) {
    if (Object.keys(entity.users || {}).length === 0) {
      return ctx.reply([
        "<b>Follow List</b>",
        "No X accounts followed in this chat.",
        "Add some: <code>/list add txt:msg vid:img @elonmusk</code>",
      ]);
    }
    const { table, notes } = followsView(entity);
    return sendMessageSpec(
      env,
      dest,
      tableSpec({
        title: `Follow List (${Object.keys(entity.users).length}/${TRACK_MAX_USERS_PER_CHAT})`,
        headers: table.head,
        rows: table.rows,
        notes,
        replyTo: message.message_id,
      })
    );
  }

  if (sub === "off") {
    delete track.chats[chatId];
    await trackRepo.saveTrackConfig(env, track);
    return ctx.reply("Stopped following X accounts in this chat.");
  }

  if (sub === "here") {
    entity.thread = message.is_topic_message && message.message_thread_id ? message.message_thread_id : null;
    if (Object.keys(entity.users).length > 0) {
      track.chats[chatId] = entity;
      await trackRepo.saveTrackConfig(env, track);
    }
    return ctx.reply("Updated delivery topic for this chat.");
  }

  if (sub === "add") {
    const prevHandles = new Set(Object.keys(entity.users || {}));
    const res = await addFollows(entity, args.slice(1), {
      maxUsers: TRACK_MAX_USERS_PER_CHAT,
      where: "in this chat",
      checkAccounts: verifyXHandles,
    });
    if (res.changed) {
      track.chats[chatId] = entity;
      await trackRepo.saveTrackConfig(env, track);
      const added = Object.keys(entity.users || {}).filter((h) => !prevHandles.has(h));
      await seedFollowTracking(env, `chat:${chatId}`, added).catch(() => {});
    }
    if (res.usage) return ctx.reply("Usage: <code>/list add [txt:msg] [vid:img] @user</code>");
    return ctx.reply(res.lines);
  }

  if (sub === "del" || sub === "rm" || sub === "remove") {
    const res = removeFollows(entity, args.slice(1));
    if (res.changed) {
      if (Object.keys(entity.users).length === 0) delete track.chats[chatId];
      else track.chats[chatId] = entity;
      await trackRepo.saveTrackConfig(env, track);
    }
    if (res.usage) return ctx.reply("Usage: <code>/list del @user</code>");
    return ctx.reply(res.lines);
  }

  if (sub === "fav") {
    const res = setFav(entity, args.slice(1));
    if (res.changed) {
      track.chats[chatId] = entity;
      await trackRepo.saveTrackConfig(env, track);
    }
    if (res.usage && !res.lines.length) return ctx.reply("Usage: <code>/list fav [@user] 500|off</code>");
    return ctx.reply(res.lines);
  }

  if (sub === "mode" || sub === "msg" || sub === "img") {
    const modeArgs = sub === "mode" ? args.slice(1) : [sub, ...args.slice(1)];
    const res = setMode(entity, modeArgs);
    if (res.changed) {
      track.chats[chatId] = entity;
      await trackRepo.saveTrackConfig(env, track);
    }
    return ctx.reply(res.lines.length ? res.lines : ["Usage: <code>/list mode [types] img|msg [dark|dim|light] [@user]</code>"]);
  }

  return ctx.reply(`Unknown subcommand <code>${escapeHtml(sub)}</code>. Use <code>/list [add|del|fav|mode|msg|img|here|off]</code>.`);
}
