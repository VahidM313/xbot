import { GUARDED_COMMANDS, chatRepo, globalRepo, isGroupChat, isOwnerMessage, trackRepo } from "../data/repos.js";
import { normalizeDigits } from "../util.js";
import { createCommandContext } from "./context.js";
import { OWNER_ONLY_COMMANDS, getCommandHelpLines, shouldShowCommandHelp } from "./help.js";
import { COMMAND_NAMES } from "./registry.js";
import { handleHelpCommand, handlePermCommand, handleStatusCmd } from "./handlers/admin.js";
import { handleHealthCommand } from "./handlers/health.js";
import { handleAlertCmd } from "./handlers/alert.js";
import { handleCfgCommand } from "./handlers/cfg.js";
import { handleChCommand } from "./handlers/ch.js";
import { handleDelCommand } from "./handlers/del.js";
import { handleExcCmd } from "./handlers/exc.js";
import {
  handleCvdCommand,
  handleCvdtCommand,
  handleCvdtiCommand,
  handleCvtCommand,
  handleCvttCommand,
  handleDateCommand,
  handleTimeCommand,
} from "./handlers/datetime.js";
import { handleGifCommand, handleImgCommand, handleThreadLookupCommand, handleTopCommand, handleUpCommand } from "./handlers/links.js";
import { handleListCommand } from "./handlers/list.js";
import { handlePriceCmd } from "./handlers/price.js";

const HANDLERS = {
  help: handleHelpCommand,
  up: handleUpCommand,
  top: handleTopCommand,
  img: handleImgCommand,
  gif: handleGifCommand,
  t: handleThreadLookupCommand,
  del: handleDelCommand,
  list: handleListCommand,
  cfg: handleCfgCommand,
  price: handlePriceCmd,
  exc: handleExcCmd,
  alert: handleAlertCmd,
  date: handleDateCommand,
  cvd: handleCvdCommand,
  time: handleTimeCommand,
  cvt: handleCvtCommand,
  cvtt: handleCvttCommand,
  cvdt: handleCvdtCommand,
  cvdti: handleCvdtiCommand,
  ch: handleChCommand,
  perm: handlePermCommand,
  status: handleStatusCmd,
  health: handleHealthCommand,
};

export function parseCommand(text, botUsername = "") {
  const raw = String(text || "").trim();
  if (!raw.startsWith("/")) {
    const bareDel = raw.match(/^del\s+([0-9۰-۹٠-٩]+)$/i);
    if (bareDel) return { name: "del", args: [normalizeDigits(bareDel[1])] };
    return null;
  }
  const parts = raw.split(/\s+/);
  const head = parts[0].slice(1);
  const atIdx = head.indexOf("@");
  const cmdName = (atIdx >= 0 ? head.slice(0, atIdx) : head).toLowerCase();
  const targetBot = atIdx >= 0 ? head.slice(atIdx + 1).toLowerCase() : "";
  if (targetBot && botUsername && targetBot !== String(botUsername).toLowerCase()) {
    return null;
  }
  const deepThread = cmdName === "start" ? String(parts[1] || "").match(/^t_(\d+)$/i) : null;
  if (deepThread) return { name: "t", args: [deepThread[1]] };
  const inlineThread = cmdName.match(/^t_(\d+)$/i);
  if (inlineThread) return { name: "t", args: [inlineThread[1]] };
  if (!COMMAND_NAMES.has(cmdName)) return null;
  return { name: cmdName, args: parts.slice(1) };
}

async function isCommandAllowed(env, message, cmdName) {
  if (!GUARDED_COMMANDS.includes(cmdName)) return true;
  if (isOwnerMessage(env, message)) return true;
  if (isGroupChat(message?.chat)) return chatRepo.canUseCommand(env, message, cmdName);
  // Private chats may inspect /price or convert, while mutating guarded commands obey guard flag
  if (cmdName === "price") return true;
  return !(await globalRepo.isGuardOn(env));
}

export async function dispatchCommand(env, message, { spamCheck = null, nowMs = Date.now() } = {}) {
  const parsed = parseCommand(message?.text, env?.BOT_USERNAME);
  if (!parsed) return false;

  const allowed = await isCommandAllowed(env, message, parsed.name);
  const ctx = createCommandContext(env, message, parsed.args, { nowMs });
  if (!allowed) {
    // In groups, stay silent so commands meant for other bots aren't spammed or noisy
    if (!ctx.isGroup && (!spamCheck || (await spamCheck(env, message)))) {
      await ctx.reply("Only the bot owner can use this command.");
    }
    return false;
  }

  if (spamCheck && !(await spamCheck(env, message))) return false;

  if (parsed.name !== "help" && shouldShowCommandHelp(parsed.name, parsed.args)) {
    if (OWNER_ONLY_COMMANDS.has(parsed.name) && !ctx.isOwner) {
      await ctx.reply("Owner only.");
      return true;
    }
    const isChSingleH = parsed.name === "ch" && parsed.args.length === 1 && String(parsed.args[0] || "").toLowerCase() === "h";
    if (!isChSingleH || !(await trackRepo.loadTrackConfig(env)).lists?.h) {
      const helpLines = getCommandHelpLines(parsed.name);
      if (helpLines) {
        await ctx.reply(helpLines);
        return true;
      }
    }
  }

  const handler = HANDLERS[parsed.name];
  if (!handler) return false;
  await handler(ctx);
  return true;
}
