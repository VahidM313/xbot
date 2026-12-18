import { normalizeChannelRef } from "../../data/follow-service.js";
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
    const [flags, words, lang, trEnFa, srcs, prices] = await Promise.all([
      chatRepo.getPlatformFlags(env, chatId),
      chatRepo.getWordsEnabled(env, chatId),
      chatRepo.getLang(env, chatId),
      chatRepo.getTranslateFa(env, chatId),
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
      `• کلمات قیمت: <code>${words ? "on" : "off"}</code> · زبان: <code>${escapeHtml(lang || "fa")}</code> · ترجمه به فارسی (Grok): <code>${trEnFa ? "on" : "off"}</code>`,
      `• منبع قیمت: <code>${escapeHtml(srcParts.join(", "))}</code>`,
      `• ارسال ۶ ساعته قیمت (۰۰، ۰۶، ۱۲، ۱۸): <code>${r?.enabled ? "on" : "off"}</code>`,
      "<i>مثال: /cfg tr on · /cfg tr @channel on · /cfg src usdt alch</i>",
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

  if (sub === "tr" || sub === "translate" || sub === "fa") {
    const a1 = String(args[1] || "").trim();
    const a2 = String(args[2] || "").trim().toLowerCase();
    const looksLikeChannel = /^(@|-100\d{5,}|https?:\/\/t\.me\/)/i.test(a1);
    const targetRef = looksLikeChannel ? normalizeChannelRef(a1) : null;
    if (looksLikeChannel) {
      if (!ctx.isOwner) return ctx.reply("Owner only.");
      if (!targetRef) return ctx.reply("Usage: <code>/cfg tr @channel|-100... on|off</code>");
      if (!a2) {
        const cur = await chatRepo.getTranslateFa(env, targetRef);
        return ctx.reply(`ترجمه به فارسی (Grok) برای <code>${escapeHtml(targetRef)}</code>: <code>${cur ? "on" : "off"}</code>`);
      }
      if (!["on", "off"].includes(a2)) {
        return ctx.reply("Usage: <code>/cfg tr @channel|-100... on|off</code>");
      }
      await chatRepo.setTranslateFa(env, targetRef, a2 === "on", ctx.message?.from);
      return ctx.reply(`ترجمه به فارسی (Grok) برای <code>${escapeHtml(targetRef)}</code>: <code>${a2}</code>`);
    }
    const val = a1.toLowerCase();
    if (!val) {
      const cur = await chatRepo.getTranslateFa(env, chatId);
      return ctx.reply(`ترجمه به فارسی (Grok): <code>${cur ? "on" : "off"}</code>`);
    }
    if (!["on", "off"].includes(val)) {
      return ctx.reply("Usage: <code>/cfg tr on|off</code> یا <code>/cfg tr @channel|-100... on|off</code>");
    }
    await chatRepo.setTranslateFa(env, chatId, val === "on", ctx.message?.from);
    return ctx.reply(`ترجمه به فارسی (Grok): <code>${val}</code>`);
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
    const cur = cfg.routines?.[chatId] || { enabled: false };
    const v = String(args[1] || "").toLowerCase();
    let next;
    if (v === "off") {
      next = { ...cur, enabled: false };
    } else if (v === "on") {
      const thread = ctx.message.is_topic_message && ctx.message.message_thread_id ? ctx.message.message_thread_id : cur.thread || null;
      next = { ...cur, enabled: true, mode: "6h", thread };
    } else {
      return ctx.reply("Usage: <code>/cfg routine on|off</code> (۰۰:۰۰، ۰۶:۰۰، ۱۲:۰۰، ۱۸:۰۰)");
    }
    await priceRepo.savePriceRoutine(env, chatId, next);
    return ctx.reply(`ارسال ۶ ساعته قیمت: <code>${next.enabled ? "on" : "off"}</code>`);
  }

  return ctx.reply("Usage: <code>/cfg [x|ig|reddit|words|lang|tr|src|routine] ...</code>");
}
