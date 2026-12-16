import { chatRepo, priceRepo } from "../../data/repos.js";
import { SOURCES, findPriceItem, parsePriceCategory } from "../../features/prices/catalog.js";
import { escapeHtml } from "../../util.js";

const PLATFORM_MAP = {
  x: "x", twitter: "x",
  ig: "ig", instagram: "ig",
  reddit: "reddit", rd: "reddit",
  words: "words", kw: "words",
};

export async function handleCfgCommand(ctx) {
  const { env, chatId, args } = ctx;
  const sub = String(args[0] || "").toLowerCase();

  if (!sub) {
    const [flags, words, lang, srcs, prices] = await Promise.all([
      chatRepo.getPlatformFlags(env, chatId),
      chatRepo.getWordsEnabled(env, chatId),
      chatRepo.getLang(env, chatId),
      chatRepo.getPriceSources(env, chatId),
      priceRepo.loadPriceConfig(env),
    ]);
    const r = prices?.routines?.[chatId];
    const srcParts = [
      srcs.default || "پیش‌فرض",
      ...Object.entries(srcs.cats || {}).map(([k, v]) => `${k}:${v}`),
      ...Object.entries(srcs.items || {}).map(([k, v]) => `${k}:${v}`),
    ];
    return ctx.reply([
      "<b>تنظیمات چت</b>",
      `• X: <code>${flags.x ? "on" : "off"}</code> · IG: <code>${flags.ig ? "on" : "off"}</code> · Reddit: <code>${flags.reddit ? "on" : "off"}</code>`,
      `• کلمات قیمت: <code>${words ? "on" : "off"}</code> · زبان: <code>${escapeHtml(lang || "fa")}</code> · منبع: <code>${escapeHtml(srcParts.join(", "))}</code>`,
      `• ارسال ۶ ساعته قیمت (۰۰، ۰۶، ۱۲، ۱۸): <code>${r?.enabled ? "on" : "off"}</code>`,
      "<i>مثال: /cfg src usdt alch · /cfg src crypto isig · /cfg routine on</i>",
    ]);
  }

  if (sub in PLATFORM_MAP) {
    const val = String(args[1] || "").toLowerCase();
    if (!["on", "off"].includes(val)) return ctx.reply(`Usage: <code>/cfg ${escapeHtml(sub)} on|off</code>`);
    const flagName = PLATFORM_MAP[sub];
    await chatRepo.setPlatformFlag(env, chatId, flagName, val === "on");
    return ctx.reply(`تنظیم <b>${escapeHtml(flagName)}</b>: <code>${val}</code>`);
  }

  if (sub === "lang") {
    const lang = String(args[1] || "").toLowerCase();
    if (!["fa", "en"].includes(lang)) return ctx.reply("Usage: <code>/cfg lang fa|en</code>");
    await chatRepo.setLang(env, chatId, lang);
    return ctx.reply(`زبان روی <code>${lang}</code> تنظیم شد.`);
  }

  if (sub === "src" || sub === "source") {
    const a1 = String(args[1] || "").toLowerCase();
    const a2 = String(args[2] || "").toLowerCase();
    const cleanSrc = (s) => (["off", "reset", "default"].includes(s) ? null : SOURCES[s] ? s : undefined);

    if (a1 && !a2) {
      const val = cleanSrc(a1);
      if (val === undefined) return ctx.reply("منابع معتبر: <code>tgju</code> · <code>isig</code> · <code>alch</code> · <code>yh</code> · <code>off</code>");
      await chatRepo.setPriceSource(env, chatId, val, { scope: "default" });
      return ctx.reply(val ? `منبع پیش‌فرض قیمت روی <code>${escapeHtml(val)}</code> تنظیم شد.` : "منبع قیمت به حالت پیش‌فرض برگشت.");
    }

    const catId = parsePriceCategory(a1);
    const itemObj = !catId ? findPriceItem(a1) : null;
    const val = cleanSrc(a2);
    if ((!catId && !itemObj) || val === undefined) {
      return ctx.reply("مثال: <code>/cfg src usdt alch</code> · <code>/cfg src crypto isig</code> · <code>/cfg src tgju</code>");
    }
    if (catId) {
      await chatRepo.setPriceSource(env, chatId, val, { scope: "cat", key: catId });
      return ctx.reply(`منبع دسته <b>${escapeHtml(catId)}</b>: <code>${escapeHtml(val || "پیش‌فرض")}</code>`);
    }
    await chatRepo.setPriceSource(env, chatId, val, { scope: "item", key: itemObj.id });
    return ctx.reply(`منبع <b>${escapeHtml(itemObj.fa)}</b>: <code>${escapeHtml(val || "پیش‌فرض")}</code>`);
  }

  if (sub === "routine") {
    const cfg = await priceRepo.loadPriceConfig(env);
    const routines = { ...(cfg.routines || {}) };
    const cur = routines[chatId] || { enabled: false };
    const v = String(args[1] || "").toLowerCase();
    if (v === "off") {
      routines[chatId] = { ...cur, enabled: false };
    } else if (v === "on") {
      const thread = ctx.message.is_topic_message && ctx.message.message_thread_id ? ctx.message.message_thread_id : cur.thread || null;
      routines[chatId] = { ...cur, enabled: true, mode: "6h", thread };
    } else {
      return ctx.reply("Usage: <code>/cfg routine on|off</code> (۰۰:۰۰، ۰۶:۰۰، ۱۲:۰۰، ۱۸:۰۰)");
    }
    await priceRepo.savePriceConfig(env, { ...cfg, routines });
    return ctx.reply(`ارسال ۶ ساعته قیمت: <code>${routines[chatId].enabled ? "on" : "off"}</code>`);
  }

  return ctx.reply("Usage: <code>/cfg [x|ig|reddit|words|lang|src|routine] ...</code>");
}
