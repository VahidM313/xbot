import { sendMessageSpec } from "../../platforms/telegram/render.js";
import {
  buildCvdSpec,
  buildCvdtSpec,
  buildCvdtiSpec,
  buildCvtSpec,
  buildCvttSpec,
  buildDateHelpSpec,
  buildDateSpec,
  buildTimeHelpSpec,
  buildTimeSpec,
  isDateTimeHelpQuery,
} from "../../features/datetime.js";

export async function handleDateCommand(ctx) {
  const spec = isDateTimeHelpQuery(ctx.args[0]) ? buildDateHelpSpec(ctx.replyTo) : buildDateSpec(ctx.nowMs, ctx.replyTo);
  return sendMessageSpec(ctx.env, ctx.dest, spec);
}

export async function handleCvdCommand(ctx) {
  const spec = isDateTimeHelpQuery(ctx.args[0]) ? buildDateHelpSpec(ctx.replyTo) : buildCvdSpec(ctx.args.join(" "), ctx.nowMs, ctx.replyTo);
  return sendMessageSpec(ctx.env, ctx.dest, spec);
}

export async function handleTimeCommand(ctx) {
  return sendMessageSpec(ctx.env, ctx.dest, buildTimeSpec(ctx.args.join(" "), ctx.nowMs, ctx.replyTo));
}

export async function handleCvtCommand(ctx) {
  const spec = isDateTimeHelpQuery(ctx.args[0]) ? buildTimeHelpSpec(ctx.replyTo) : buildCvtSpec(ctx.args, ctx.nowMs, ctx.replyTo);
  return sendMessageSpec(ctx.env, ctx.dest, spec);
}

export async function handleCvttCommand(ctx) {
  const spec = isDateTimeHelpQuery(ctx.args[0]) ? buildTimeHelpSpec(ctx.replyTo) : buildCvttSpec(ctx.args, ctx.nowMs, ctx.replyTo);
  return sendMessageSpec(ctx.env, ctx.dest, spec);
}

export async function handleCvdtCommand(ctx) {
  const spec = isDateTimeHelpQuery(ctx.args[0]) ? buildTimeHelpSpec(ctx.replyTo) : buildCvdtSpec(ctx.args, ctx.nowMs, ctx.replyTo);
  return sendMessageSpec(ctx.env, ctx.dest, spec);
}

export async function handleCvdtiCommand(ctx) {
  const spec = isDateTimeHelpQuery(ctx.args[0]) ? buildTimeHelpSpec(ctx.replyTo) : buildCvdtiSpec(ctx.args, ctx.nowMs, ctx.replyTo);
  return sendMessageSpec(ctx.env, ctx.dest, spec);
}
