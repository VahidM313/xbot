import { GUARDED_COMMANDS, chatRepo, globalRepo } from "../../data/repos.js";
import { handleStatusCommand } from "../../master/usage.js";
import { escapeHtml } from "../../util.js";
import { getCommandHelpLines, isHelpOption } from "../help.js";
import { COMMAND_LIST } from "../registry.js";

function normalizeTgUserKey(raw) {
  const s = String(raw || "").trim();
  if (/^\d+$/.test(s)) return s;
  const un = s.replace(/^@/, "").toLowerCase();
  return /^[a-z][a-z0-9_]{2,31}$/.test(un) ? `@${un}` : null;
}

export async function handleHelpCommand(ctx) {
  const specific = String(ctx.args[0] || "").replace(/^\//, "").toLowerCase();
  if (specific) {
    const lines = isHelpOption(specific) ? getCommandHelpLines("help") : getCommandHelpLines(specific);
    if (lines) return ctx.reply(lines);
    return ctx.reply([`Unknown command <code>/${escapeHtml(specific)}</code>. Send <code>/help</code> to see all ${COMMAND_LIST.length} commands.`]);
  }

  const sections = [
    "<b>XBot Command Guide</b>",
    "",
    "<b>Media &amp; Links</b>",
    "• <code>/up</code> · Fetch X post with parent context",
    "• <code>/top [n]</code> · Include top N replies in expandable quotes",
    "• <code>/img [dark|dim|light] [up|top]</code> · Render X post card PNG",
    "• <code>/gif &lt;x_link&gt;</code> · Send GIF from X post as a raw animation",
    "• <code>/del [last|N|links]</code> · Remove bot messages",
    "",
    "<b>بازار و تبدیل ارز</b>",
    "• <code>/price</code> · جدول قیمت‌ها (<code>diff</code> برای تغییرات، <code>stock</code> بورس)",
    "• <code>/price src &lt;tgju|isig|alch|yh&gt;</code> · تغییر منبع پیش‌فرض",
    "• <code>/exc toman 10M</code> · تبدیل فشرده به تمام ارزها، رمزارز و طلا",
    "• <code>/exc 1000t</code> → تتر · <code>/exc 100$</code> → تومان · <code>/exc 10mt 18g</code>",
    "• <code>/alert</code> · هشدار قیمت (<code>/alert add usd &gt; 105000</code> یا <code>/alert add usd 2%</code>)",
    "• <code>/date</code> · تاریخ امروز (شمسی و میلادی) · <code>/cvd 1405/12/3</code> · تبدیل تاریخ",
    "• <code>/time [us]</code> · ساعت شهرهای جهان و اختلاف با تهران",
    "• <code>/cvt 13:45 et</code> · تبدیل به تهران · <code>/cvtt 10:45 us</code> · تبدیل از تهران",
    "• <code>/cvdt 14:34 et 12 dec 26</code> ⇄ <code>/cvdti us 14:35 12 azar 1405</code>",
    "",
    "<b>پیگیری و تنظیمات</b>",
    "• <code>/list</code> · ارسال خودکار X (<code>/list add txt:msg vid:img @user</code>)",
    "• <code>/cfg</code> · پلتفرم‌ها، منبع قیمت، زبان و ارسال ۶ ساعته (۰۰، ۰۶، ۱۲، ۱۸)",
  ];

  if (ctx.isOwner) {
    sections.push("");
    sections.push("<b>دستورات مالک</b>");
    sections.push("• <code>/ch</code> · مدیریت لیست کانال‌ها");
    sections.push("• <code>/perm</code> · سطح دسترسی دستورات در گروه");
    sections.push("• <code>/status</code> · وضعیت سرور و مصرف سهمیه Vercel / Cloudflare");
    sections.push("• <code>/health</code> · تست سلامت سرویس‌های X، اینستاگرام و ردیت");
  }

  sections.push("");
  sections.push(`<i>Pass /help &lt;cmd&gt; or /&lt;cmd&gt; help for detailed options (${COMMAND_LIST.length} commands).</i>`);

  return ctx.reply(sections);
}

export async function handlePermCommand(ctx) {
  if (!ctx.isOwner) return ctx.reply("Owner only.");
  if (!ctx.isGroup && ctx.args.length === 0) {
    return ctx.reply("Run <code>/perm</code> in a group to view or update group permissions.");
  }

  const [guardOn, priv] = await Promise.all([
    globalRepo.isGuardOn(ctx.env),
    chatRepo.getPrivileges(ctx.env, ctx.chatId),
  ]);
  const a0 = String(ctx.args[0] || "").toLowerCase();

  if (!a0) {
    const lines = [
      "<b>Group Permissions</b>",
      `• <b>Guard:</b> <code>${guardOn ? "on" : "off"}</code>`,
      "",
    ];
    for (const cmd of GUARDED_COMMANDS) {
      const everyone = priv.all.has(cmd);
      const who = [...priv.users.entries()].filter(([, s]) => s.has(cmd)).map(([u]) => u);
      const detail = everyone ? "all" : who.length ? who.join(", ") : "owner only";
      lines.push(`• <code>/${cmd}</code>: <code>${escapeHtml(detail)}</code>`);
    }
    lines.push("");
    lines.push("<i>Use /perm guard on|off or /perm &lt;cmd|all&gt; on|off [@user]</i>");
    return ctx.reply(lines);
  }

  if (a0 === "guard") {
    const val = String(ctx.args[1] || "").toLowerCase();
    if (!["on", "off"].includes(val)) return ctx.reply("Usage: <code>/perm guard on|off</code>");
    await globalRepo.setGuard(ctx.env, val === "on");
    return ctx.reply(`Permission guard turned <b>${val}</b>.`);
  }

  const rawCmd = a0.replace(/^\//, "");
  const targetCmds = rawCmd === "all" ? [...GUARDED_COMMANDS] : GUARDED_COMMANDS.includes(rawCmd) ? [rawCmd] : null;
  if (!targetCmds) {
    return ctx.reply(`Unknown guarded command <code>/${escapeHtml(rawCmd)}</code>.`);
  }

  const arg1 = String(ctx.args[1] || "").toLowerCase();
  if (!["on", "off"].includes(arg1)) {
    return ctx.reply(`Usage: <code>/perm ${escapeHtml(rawCmd)} on|off [@user]</code>`);
  }

  const userArgs = ctx.args.slice(2);
  let targetUsers = [];
  if (userArgs.length > 0) {
    const invalid = [];
    for (const rawUser of userArgs) {
      const k = normalizeTgUserKey(rawUser);
      if (k) targetUsers.push(k);
      else invalid.push(rawUser);
    }
    if (invalid.length > 0 || targetUsers.length === 0) {
      return ctx.reply(`Invalid Telegram user(s): <code>${escapeHtml(invalid.join(", ") || userArgs.join(" "))}</code>`);
    }
  } else if (ctx.message.reply_to_message?.from && !ctx.message.reply_to_message.from.is_bot) {
    const repFrom = ctx.message.reply_to_message.from;
    const key = repFrom.username ? `@${String(repFrom.username).toLowerCase()}` : String(repFrom.id);
    targetUsers = [key];
  }

  for (const cmd of targetCmds) {
    if (arg1 === "off") {
      if (targetUsers.length === 0) {
        priv.all.delete(cmd);
        for (const [, set] of priv.users) set.delete(cmd);
      } else {
        for (const u of targetUsers) priv.users.get(u)?.delete(cmd);
      }
    } else {
      if (targetUsers.length === 0) {
        priv.all.add(cmd);
      } else {
        for (const u of targetUsers) {
          if (!priv.users.has(u)) priv.users.set(u, new Set());
          priv.users.get(u).add(cmd);
        }
      }
    }
  }

  await chatRepo.setPrivileges(ctx.env, ctx.chatId, priv);
  return ctx.reply(`Updated permissions for <code>/${escapeHtml(rawCmd)}</code>.`);
}

export async function handleStatusCmd(ctx) {
  if (!ctx.isOwner) return ctx.reply("Owner only.");
  return handleStatusCommand(ctx.env, ctx.message);
}
