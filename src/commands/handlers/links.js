import { parseXTarget } from "../../platforms/x/target.js";
import { extractTargets, processGifTargets, processImgTargets, processTargets } from "../../platforms/target-router.js";

function targetsFromCommandOrReply(message, args) {
  const inline = extractTargets(args.join(" "));
  if (inline.length > 0) return inline;
  const rep = message.reply_to_message;
  if (!rep) return [];
  return extractTargets(rep.text || rep.caption || "", rep.entities || rep.caption_entities || []);
}

function parseTopCount(args) {
  const nArg = args.find((a) => /^\d+$/.test(String(a)));
  const n = nArg ? Number(nArg) : 5;
  return Math.min(Math.max(n, 1), 10);
}

export async function handleUpCommand(ctx) {
  const targets = targetsFromCommandOrReply(ctx.message, ctx.args);
  if (targets.length === 0) return ctx.reply("Pass or reply to an X/Instagram/Reddit link.");
  const noblur = ctx.args.some((a) => a.toLowerCase() === "noblur");
  return processTargets(ctx.env, ctx.dest, targets, { replyTo: ctx.replyTo, up: true, noblur });
}

export async function handleTopCommand(ctx) {
  const targets = targetsFromCommandOrReply(ctx.message, ctx.args);
  if (targets.length === 0) return ctx.reply("Pass or reply to an X/Reddit link.");
  const up = ctx.args.some((a) => a.toLowerCase() === "up");
  const top = parseTopCount(ctx.args);
  return processTargets(ctx.env, ctx.dest, targets, { replyTo: ctx.replyTo, up, top });
}

export async function handleImgCommand(ctx) {
  const targets = targetsFromCommandOrReply(ctx.message, ctx.args);
  return processImgTargets(ctx.env, ctx.dest, targets, ctx.args, { replyTo: ctx.replyTo });
}

export async function handleGifCommand(ctx) {
  const targets = targetsFromCommandOrReply(ctx.message, ctx.args);
  return processGifTargets(ctx.env, ctx.dest, targets, { replyTo: ctx.replyTo });
}

export async function handleThreadLookupCommand(ctx) {
  const id = String(ctx.args?.[0] || "").trim();
  const target = /^\d+$/.test(id) ? parseXTarget(`https://x.com/i/status/${id}`) : null;
  if (!target) return null;
  return processTargets(ctx.env, ctx.dest, [target], { replyTo: ctx.replyTo });
}
