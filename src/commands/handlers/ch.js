import {
  TRACK_LIST_NAME_RE,
  TRACK_MAX_USERS_PER_LIST,
  addFollows,
  channelSignature,
  followsView,
  normalizeChannelRef,
  removeFollows,
  setFav,
  setMode,
} from "../../data/follow-service.js";
import { trackRepo } from "../../data/repos.js";
import { deliverTrackedPost, fetchLatestCandidates, resolveChannelSignature, runLatestFromChannelList, runTrackingCycle, seedFollowTracking, seedFollowTrackingBatch } from "../../features/tracking.js";
import { tableSpec } from "../../platforms/telegram/message.js";
import { sendMessageSpec } from "../../platforms/telegram/render.js";
import { parseXTarget } from "../../platforms/x/target.js";
import { escapeHtml } from "../../util.js";
import { verifyXHandles } from "./list.js";

function emptyListEntity() {
  return { users: {}, channels: [], prev: true, stats: true, signature: "" };
}

export async function handleChCommand(ctx) {
  if (!ctx.isOwner) return ctx.reply("Owner only.");
  const { env, message, args, dest } = ctx;
  const rawName = String(args[0] || "").toLowerCase();

  const track = await trackRepo.loadTrackConfig(env);

  if (!rawName) {
    const names = Object.keys(track.lists || {}).sort();
    if (names.length === 0) {
      return ctx.reply(["<b>Channel Lists</b>", "None configured.", "Create one: <code>/ch news dest @mychannel</code>"]);
    }
    const lines = ["<b>Channel Lists</b>", ""];
    for (const name of names) {
      const list = track.lists[name];
      const destStr = (list.channels || []).join(", ") || "unset";
      lines.push(`• <b>${escapeHtml(name)}</b> → <code>${escapeHtml(destStr)}</code> (${Object.keys(list.users || {}).length} accounts)`);
    }
    return ctx.reply(lines);
  }

  if (!TRACK_LIST_NAME_RE.test(rawName)) {
    return ctx.reply("List name must be 1–20 lowercase alphanumeric or underscore chars.");
  }

  const sub = String(args[1] || "").toLowerCase();
  const list = track.lists[rawName] || emptyListEntity();

  if (!sub) {
    if (!track.lists[rawName]) return ctx.reply(`Channel list <b>${escapeHtml(rawName)}</b> does not exist yet.`);
    const { table, notes } = followsView(list);
    const sig = channelSignature(list);
    const sigNote = list.signature === "off" ? "off" : sig || "auto";
    return sendMessageSpec(
      env,
      dest,
      tableSpec({
        title: `Channel List: ${rawName} (${(list.channels || []).join(", ") || "no dest"})`,
        headers: table.head,
        rows: table.rows,
        notes: [...notes, `Review: ${list.prev ? "on" : "off"} · Stats: ${list.stats ? "on" : "off"} · Sig: ${sigNote}`],
        replyTo: message.message_id,
      })
    );
  }

  if (sub === "dest" || sub === "to" || sub === "channel") {
    if (args[2] === "del" || args[2] === "drop") {
      const ref = normalizeChannelRef(args[3]);
      list.channels = (list.channels || []).filter((c) => c !== ref);
      track.lists[rawName] = list;
      await trackRepo.saveTrackConfig(env, track);
      return ctx.reply(`Updated channels for <b>${escapeHtml(rawName)}</b>.`);
    }
    const ref = normalizeChannelRef(args[2]);
    if (!ref) return ctx.reply("Provide a valid @channel or -100... id.");
    const isNewDest = !(list.channels || []).includes(ref);
    list.channels = [...new Set([...(list.channels || []), ref])];
    track.lists[rawName] = list;
    await trackRepo.saveTrackConfig(env, track);
    if (isNewDest) await seedFollowTracking(env, `list:${rawName}:${ref}`, Object.keys(list.users || {})).catch(() => {});
    return ctx.reply(`Channel <b>${escapeHtml(rawName)}</b> destinations: <code>${escapeHtml(list.channels.join(", "))}</code>.`);
  }

  if (sub === "drop" || sub === "delete") {
    delete track.lists[rawName];
    await trackRepo.saveTrackConfig(env, track);
    return ctx.reply(`Deleted channel list <b>${escapeHtml(rawName)}</b>.`);
  }

  if (sub === "stats") {
    const v = String(args[2] || "").toLowerCase();
    if (!["on", "off"].includes(v)) return ctx.reply("Usage: <code>/ch &lt;name&gt; stats on|off</code>");
    list.stats = v === "on";
    track.lists[rawName] = list;
    await trackRepo.saveTrackConfig(env, track);
    return ctx.reply(`Channel stats turned <b>${v}</b>.`);
  }

  if (sub === "review") {
    const v = String(args[2] || "").toLowerCase();
    if (v === "here") {
      track.review = { chat_id: ctx.chatId, ...(message.is_topic_message && message.message_thread_id ? { message_thread_id: message.message_thread_id } : {}) };
      await trackRepo.saveTrackConfig(env, track);
      return ctx.reply("Review alerts will be sent here.");
    }
    if (!["on", "off"].includes(v)) return ctx.reply("Usage: <code>/ch &lt;name&gt; review on|off|here</code>");
    list.prev = v === "on";
    track.lists[rawName] = list;
    await trackRepo.saveTrackConfig(env, track);
    return ctx.reply(`Channel review turned <b>${v}</b>.`);
  }

  if (sub === "sig") {
    const rawSig = args.slice(2).join(" ").trim();
    const low = rawSig.toLowerCase();
    list.signature = low === "off" ? "off" : low === "default" || low === "auto" || low === "on" ? "" : rawSig;
    track.lists[rawName] = list;
    await trackRepo.saveTrackConfig(env, track);
    return ctx.reply("Updated channel signature.");
  }

  if (sub === "add") {
    const prevHandles = new Set(Object.keys(list.users || {}));
    const res = await addFollows(list, args.slice(2), {
      maxUsers: TRACK_MAX_USERS_PER_LIST,
      where: `in ${rawName}`,
      checkAccounts: verifyXHandles,
    });
    if (res.changed) {
      track.lists[rawName] = list;
      await trackRepo.saveTrackConfig(env, track);
      const added = Object.keys(list.users || {}).filter((h) => !prevHandles.has(h));
      const prefixes = (list.channels || []).map((chDest) => `list:${rawName}:${chDest}`);
      await seedFollowTrackingBatch(env, prefixes, added).catch(() => {});
    }
    return ctx.reply(res.lines.length ? res.lines : ["Usage: <code>/ch &lt;name&gt; add [filters] @user</code>"]);
  }

  if (sub === "del" || sub === "rm") {
    const res = removeFollows(list, args.slice(2));
    if (res.changed) {
      track.lists[rawName] = list;
      await trackRepo.saveTrackConfig(env, track);
    }
    return ctx.reply(res.lines.length ? res.lines : ["Usage: <code>/ch &lt;name&gt; del @user</code>"]);
  }

  if (sub === "fav") {
    const res = setFav(list, args.slice(2));
    if (res.changed) {
      track.lists[rawName] = list;
      await trackRepo.saveTrackConfig(env, track);
    }
    return ctx.reply(res.lines.length ? res.lines : ["Usage: <code>/ch &lt;name&gt; fav [@user] 500|off</code>"]);
  }

  if (sub === "mode" || sub === "msg" || sub === "img") {
    const modeArgs = sub === "mode" ? args.slice(2) : [sub, ...args.slice(2)];
    const res = setMode(list, modeArgs);
    if (res.changed) {
      track.lists[rawName] = list;
      await trackRepo.saveTrackConfig(env, track);
    }
    return ctx.reply(res.lines.length ? res.lines : ["Usage: <code>/ch &lt;name&gt; mode [types] img|msg [theme] [@user]</code>"]);
  }

  if (sub === "check") {
    if (!list.channels?.length) return ctx.reply(`Set destination first: <code>/ch ${escapeHtml(rawName)} dest @channel</code>`);
    const handles = args.slice(2).map((h) => h.replace(/^@/, "").toLowerCase()).filter(Boolean);
    const r = await runTrackingCycle(env, { listNames: [rawName], onlyHandles: handles.length ? handles : null });
    return ctx.reply(`Checked <b>${escapeHtml(rawName)}</b>: sent ${r.sent} post(s).`);
  }

  if (sub === "latest") {
    const count = /^\d+$/.test(args[2] || "") ? Number(args[2]) : 1;
    const r = await runLatestFromChannelList(env, rawName, dest, { count, replyTo: message.message_id });
    if (r.sent === 0) return ctx.reply("No matching recent posts found.");
    return null;
  }

  if (sub === "post") {
    if (!list.channels?.length) return ctx.reply("Channel destination not set.");
    const linkTarget = args.slice(2).map(parseXTarget).find(Boolean);
    if (linkTarget?.id) {
      let sent = 0;
      for (const chDest of list.channels) {
        const signature = await resolveChannelSignature(env, list, chDest);
        const id = await deliverTrackedPost(env, chDest, {
          postId: linkTarget.id,
          handle: linkTarget.username,
          channel: { stats: list.stats, signature },
        });
        if (id) sent++;
      }
      return ctx.reply(`Posted X link to ${sent} channel(s).`);
    }
    const count = /^\d+$/.test(args[2] || "") ? Number(args[2]) : 1;
    const preloaded = await fetchLatestCandidates(env, rawName, { count });
    let totalSent = 0;
    for (const chDest of list.channels) {
      const r = await runLatestFromChannelList(env, rawName, chDest, { count, preloaded });
      totalSent += r.sent;
    }
    return ctx.reply(`Posted ${totalSent} latest item(s).`);
  }

  return ctx.reply("Unknown <code>/ch</code> subcommand.");
}
