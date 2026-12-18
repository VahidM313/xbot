import { config } from "../../config.js";
import { chatRepo, priceRepo } from "../../data/repos.js";
import { offload, offloadAvailable } from "../../slave/client.js";
import { deepEqualJson, escapeHtml } from "../../util.js";
import { messageDestination, recordSentMessages } from "../../platforms/telegram/client.js";
import { replyTextSpec, tableSpec } from "../../platforms/telegram/message.js";
import { sendMessageSpec } from "../../platforms/telegram/render.js";
import { getCommandHelpLines } from "../../commands/help.js";
import { DEFAULT_MAIN_CATEGORIES, ITEM_BY_ID, PRICE_ITEMS, SOURCES, findPriceItem, matchPriceWords, parsePriceCategory } from "./catalog.js";
import { buildPriceFetchPlan } from "./schedule.js";
import { fetchAllPriceSources, fetchIsig, fetchTgjuHistory } from "./sources.js";
import {
  ALERT_COOLDOWN_MS,
  DAYS_PER_MONTH,
  DAYS_PER_WEEK,
  DAYS_PER_YEAR,
  jalaliDayKey,
  jalaliDaysBack,
  pctDiff,
  tehranMinuteOfDay,
  validNumber,
} from "./time.js";
import {
  formatAlertNotification,
  formatCompactNumber,
  formatCompactWithUnit,
  formatExactNumber,
  formatPriceCell,
  formatPriceTables,
  formatTargetAlertNotification,
  unitSuffix,
} from "./view.js";

export const PRICE_CRON = "*/5 * * * *";
const HISTORY_KEEP_DAYS = DAYS_PER_YEAR + 5;
const HISTORY_WRITE_INTERVAL_MS = 60 * 60_000;
const LOCAL_BACKFILL_BATCH = 8;
const CACHE_TTL_MS = 60_000;
const STALE_SOURCE_GAP_MS = 30 * 60_000;

let sourcesCache = { ts: 0, sources: null, hasStocks: false, hasYahoo: false, hasEnergyPages: false };

export function clearPriceCaches() {
  sourcesCache = { ts: 0, sources: null, hasStocks: false, hasYahoo: false, hasEnergyPages: false };
}

function buildDiffLookupWindows(nowMs) {
  const maxDays = DAYS_PER_YEAR + 3;
  const targets = jalaliDaysBack(nowMs, maxDays);
  const windowFor = (daysAgo) =>
    [0, -1, 1, -2, 2]
      .map((offset) => daysAgo - 1 + offset)
      .filter((idx) => idx >= 0 && idx < targets.length)
      .map((idx) => targets[idx]);
  return {
    d24h: windowFor(1),
    d7d: windowFor(DAYS_PER_WEEK),
    d1m: windowFor(DAYS_PER_MONTH),
    d1y: windowFor(DAYS_PER_YEAR),
  };
}

function lookupHistoryWindow(itemHistory, keys) {
  if (!itemHistory) return null;
  for (const k of keys) {
    if (validNumber(itemHistory[k])) return itemHistory[k];
  }
  return null;
}

async function loadSourcesFast(nowMs, { fresh = false, needStocks = true, needEnergyPages = true, plan = null, cacheBust = true } = {}) {
  const needYahoo = plan ? Boolean(plan.yhSymbols?.length) : needStocks || needEnergyPages;
  const cacheFresh = !fresh && sourcesCache.sources && nowMs - sourcesCache.ts < CACHE_TTL_MS;
  if (
    cacheFresh &&
    (!needStocks || sourcesCache.hasStocks) &&
    (!needYahoo || sourcesCache.hasYahoo) &&
    (!needEnergyPages || sourcesCache.hasEnergyPages)
  ) {
    return sourcesCache.sources;
  }
  if (offloadAvailable("prices") && needYahoo) {
    const out = await offload("prices", { nowMs, ...(plan ? { plan } : {}) }, 9_000);
    if (out.ok && out.result) {
      sourcesCache = { ts: nowMs, sources: out.result, hasStocks: true, hasYahoo: true, hasEnergyPages: true };
      return out.result;
    }
  }
  const res = await fetchAllPriceSources(nowMs, { needStocks, needEnergyPages, plan, cacheBust });
  const prev = sourcesCache.sources || {};
  const merged = {
    tgju: { ...(prev.tgju || {}), ...(res.tgju || {}) },
    isig: { ...(prev.isig || {}), ...(res.isig || {}) },
    alch: { ...(prev.alch || {}), ...(res.alch || {}) },
    yh: { ...(prev.yh || {}), ...(res.yh || {}) },
    aaa: { ...(prev.aaa || {}), ...(res.aaa || {}) },
  };
  sourcesCache = {
    ts: nowMs,
    sources: plan ? merged : {
      ...(cacheFresh ? prev : {}),
      ...res,
      yh: needYahoo ? res.yh : (cacheFresh ? prev.yh || {} : {}),
      aaa: needEnergyPages ? res.aaa : (cacheFresh ? prev.aaa || {} : {}),
    },
    hasStocks: needStocks || (cacheFresh && sourcesCache.hasStocks),
    hasYahoo: needYahoo || (cacheFresh && sourcesCache.hasYahoo),
    hasEnergyPages: needEnergyPages || (cacheFresh && sourcesCache.hasEnergyPages),
  };
  return sourcesCache.sources;
}

function buildSnapshotsFromSources(sources, history, intraday, nowMs, { preferredSrc = null, priceSources = null } = {}) {
  const hourPrices = intraday && nowMs - (intraday.ts || 0) <= 95 * 60_000 && nowMs - (intraday.ts || 0) >= 35 * 60_000 ? intraday.prices || {} : {};
  const windows = buildDiffLookupWindows(nowMs);

  const snaps = [];
  for (const item of PRICE_ITEMS) {
    const explicitSrc = preferredSrc || priceSources?.items?.[item.id] || priceSources?.cats?.[item.cat] || priceSources?.default || null;
    const srcOrder = [
      preferredSrc,
      priceSources?.items?.[item.id],
      priceSources?.cats?.[item.cat],
      priceSources?.default,
      item.pref,
      ...Object.keys(item.sources),
    ].filter((s, i, a) => s && a.indexOf(s) === i);
    const validEntries = srcOrder
      .map((src) => {
        const key = item.sources[src];
        const entry = key ? sources[src]?.[key] : null;
        return entry && validNumber(entry.price) ? entry : null;
      })
      .filter(Boolean);
    let chosen = validEntries[0] || null;
    if (chosen && !explicitSrc && validNumber(chosen.updatedAtMs) && nowMs - chosen.updatedAtMs > STALE_SOURCE_GAP_MS) {
      const fresher = validEntries.find(
        (alt) => validNumber(alt.updatedAtMs) && nowMs - alt.updatedAtMs <= STALE_SOURCE_GAP_MS
      );
      if (fresher) chosen = fresher;
    }
    if (!chosen) continue;

    const itemHist = { ...(chosen.history || {}), ...(history?.[item.id] || {}) };
    const price = chosen.price;
    const d1h = validNumber(chosen.d1h) ? chosen.d1h : pctDiff(price, hourPrices[item.id]);
    const d24h = validNumber(chosen.d24h) ? chosen.d24h : pctDiff(price, lookupHistoryWindow(itemHist, windows.d24h));
    const d7d = validNumber(chosen.d7d) ? chosen.d7d : pctDiff(price, lookupHistoryWindow(itemHist, windows.d7d));
    const d1m = validNumber(chosen.d1m) ? chosen.d1m : pctDiff(price, lookupHistoryWindow(itemHist, windows.d1m));
    const d1y = validNumber(chosen.d1y) ? chosen.d1y : pctDiff(price, lookupHistoryWindow(itemHist, windows.d1y));

    const allSources = Object.fromEntries(
      Object.entries(item.sources)
        .map(([s, k]) => [s, sources[s]?.[k] || null])
        .filter(([, e]) => e && validNumber(e.price))
    );
    const liveMcap =
      validNumber(chosen.mcap) && chosen.mcap > 0
        ? chosen.mcap
        : Object.values(allSources).find((e) => validNumber(e.mcap) && e.mcap > 0)?.mcap ?? null;
    const mcap =
      liveMcap ??
      (validNumber(item.supplyOz) ? price * item.supplyOz : null) ??
      (validNumber(item.mcapRef) ? item.mcapRef : null);
    const mcapUnit = item.mcapUnit || (validNumber(mcap) ? "usd" : undefined);

    snaps.push({
      ...item,
      price,
      mcap,
      ...(mcapUnit ? { mcapUnit } : {}),
      source: chosen.source,
      time: chosen.time || "",
      d1h,
      d24h,
      d7d,
      d1m,
      d1y,
      _allSources: allSources,
      _liveHistory: chosen.history || null,
    });
  }

  return snaps;
}

export async function getPriceSnapshots(
  env,
  nowMs = Date.now(),
  { fresh = false, needHistory = true, needStocks = true, needEnergyPages = true, preferredSrc = null, priceSources = null, plan = null, cacheBust = true } = {}
) {
  const [sources, history, intraday] = await Promise.all([
    loadSourcesFast(nowMs, { fresh, needStocks, needEnergyPages, plan, cacheBust }),
    needHistory ? priceRepo.getPriceHistory(env, "all").catch(() => ({})) : Promise.resolve({}),
    needHistory ? priceRepo.getPriceSnapshot(env, "hour1").catch(() => null) : Promise.resolve(null),
  ]);
  return buildSnapshotsFromSources(sources, history, intraday, nowMs, { preferredSrc, priceSources });
}

function pruneHistory(hist, nowMs) {
  const keepSet = new Set([jalaliDayKey(nowMs), ...jalaliDaysBack(nowMs, HISTORY_KEEP_DAYS)]);
  const out = {};
  for (const [id, dates] of Object.entries(hist || {})) {
    if (!dates || typeof dates !== "object") continue;
    const kept = {};
    for (const [k, v] of Object.entries(dates)) {
      if (keepSet.has(k) && validNumber(v)) kept[k] = v;
    }
    if (Object.keys(kept).length > 0) out[id] = kept;
  }
  return out;
}

async function sendPriceTablesTo(env, dest, snaps, nowMs, { lang = "fa", showDiffs = false, catId = null, replyTo = null } = {}) {
  const specs = formatPriceTables(snaps, nowMs, { lang, showDiffs, catId, replyTo });
  let firstId = null;
  for (const spec of specs) {
    const id = await sendMessageSpec(env, dest, spec);
    if (!firstId && id) firstId = id;
  }
  return firstId;
}

function mergeLegacySources(kvSources, cfg, chatId) {
  const leg = cfg?.legacySrc?.[chatId];
  if (!leg || !Object.keys(leg).length) return kvSources;
  return {
    ...kvSources,
    items: { ...leg, ...(kvSources?.items || {}) },
  };
}

export async function sendPricesView(env, message, { args = [], nowMs = Date.now(), forceAll = false } = {}) {
  const chatId = String(message.chat.id);
  const dest = messageDestination(message);
  const [{ lang: storedLang, priceSources: kvPriceSources }, priceCfg] = await Promise.all([
    chatRepo.getChatPricePrefs(env, chatId),
    priceRepo.loadPriceConfig(env),
  ]);
  const priceSources = mergeLegacySources(kvPriceSources, priceCfg, chatId);
  const lang = storedLang || "fa";

  const lowered = args.map((a) => String(a).toLowerCase());
  if (lowered[0] === "help") {
    return sendMessageSpec(env, dest, replyTextSpec(getCommandHelpLines("price"), { replyTo: message.message_id }));
  }

  const isCmp = lowered[0] === "cmp" || lowered[0] === "compare";
  let preferredSrc = null;
  let filterArgs = lowered;
  if (lowered[0] === "src") {
    const a1 = lowered[1];
    const a2 = lowered[2];
    if (["off", "reset", "default"].includes(a1)) {
      await chatRepo.setPriceSource(env, chatId, null, { scope: "default" });
      return sendMessageSpec(env, dest, replyTextSpec(["منبع قیمت به حالت پیش‌فرض برگشت."], { replyTo: message.message_id }));
    }
    const catTarget = a2 ? parsePriceCategory(a1) : null;
    const itemTarget = a2 && !catTarget ? findPriceItem(a1) : null;
    if ((catTarget || itemTarget) && a2) {
      const nextSrc = ["off", "reset", "default"].includes(a2) ? null : SOURCES[a2] ? a2 : undefined;
      if (nextSrc === undefined) {
        return sendMessageSpec(env, dest, replyTextSpec(["منابع معتبر: <code>tgju</code> · <code>isig</code> · <code>alch</code> · <code>yh</code> · <code>aaa</code> · <code>off</code>"], { replyTo: message.message_id }));
      }
      await chatRepo.setPriceSource(env, chatId, nextSrc, {
        scope: catTarget ? "cat" : "item",
        key: catTarget || itemTarget.id,
      });
      return sendMessageSpec(
        env,
        dest,
        replyTextSpec([`منبع <b>${escapeHtml(catTarget || itemTarget.fa)}</b>: <code>${escapeHtml(nextSrc || "پیش‌فرض")}</code>`], {
          replyTo: message.message_id,
        })
      );
    }
    if (!a1 || !SOURCES[a1]) {
      return sendMessageSpec(env, dest, replyTextSpec(["منابع معتبر: <code>tgju</code> · <code>isig</code> · <code>alch</code> · <code>yh</code> · <code>aaa</code>"], { replyTo: message.message_id }));
    }
    preferredSrc = a1;
    filterArgs = lowered.slice(2);
    if (filterArgs.length === 0) {
      await chatRepo.setPriceSource(env, chatId, a1, { scope: "default" });
      return sendMessageSpec(env, dest, replyTextSpec([`منبع پیش‌فرض قیمت روی <code>${escapeHtml(a1)}</code> تنظیم شد.`], { replyTo: message.message_id }));
    }
  }

  const isTab = filterArgs.some((a) => ["tab", "table", "جدول"].includes(a));
  const showDiffs = filterArgs.some((a) => ["diff", "diffs", "chg", "change", "تغییر", "تغییرات"].includes(a));
  const allFlag = forceAll || filterArgs.some((a) => ["all", "همه"].includes(a));
  const queryTokens = filterArgs.filter(
    (a) => !["tab", "table", "جدول", "diff", "diffs", "chg", "change", "تغییر", "تغییرات", "all", "همه"].includes(a)
  );
  const joinedQuery = queryTokens.join(" ");

  const joinedCat = joinedQuery ? parsePriceCategory(joinedQuery) : null;
  const joinedItem = !joinedCat && joinedQuery ? findPriceItem(joinedQuery) : null;
  const catArg = joinedCat || (!joinedItem ? queryTokens.map(parsePriceCategory).find(Boolean) : null) || null;
  const itemArg = joinedItem || (!catArg ? queryTokens.map(findPriceItem).find(Boolean) : null);

  const snaps = await getPriceSnapshots(env, nowMs, {
    preferredSrc,
    priceSources,
    needHistory: showDiffs,
    needStocks: catArg === "stock" || (!catArg && !itemArg) || itemArg?.cat === "stock",
    needEnergyPages: catArg === "oil" || (!catArg && !itemArg) || itemArg?.cat === "oil",
    cacheBust: false,
  });
  if (snaps.length === 0) {
    return sendMessageSpec(env, dest, replyTextSpec(["منابع قیمت موقتاً در دسترس نیستند."], { replyTo: message.message_id }));
  }

  if (isCmp && itemArg) {
    const snap = snaps.find((s) => s.id === itemArg.id);
    if (!snap) return sendMessageSpec(env, dest, replyTextSpec(["آیتم یافت نشد."], { replyTo: message.message_id }));
    const rows = Object.entries(snap._allSources || {}).map(([s, entry]) => [
      escapeHtml(s),
      escapeHtml(formatPriceCell({ ...snap, price: entry.price }, lang, { showMcap: false })),
      escapeHtml(validNumber(entry.d24h) ? `${entry.d24h >= 0 ? "+" : ""}${entry.d24h.toFixed(1)}%` : "-"),
      escapeHtml(entry.time || "-"),
    ]);
    return sendMessageSpec(
      env,
      dest,
      tableSpec({
        title: "",
        headers: lang === "fa" ? ["منبع", snap.cat === "stock" ? "شاخص" : "قیمت", "24h", "زمان"] : ["Src", snap.cat === "stock" ? "Index" : "Price", "24h", "Time"],
        rows,
        rtl: lang === "fa",
        replyTo: message.message_id,
      })
    );
  }

  if (itemArg && !isTab && !catArg) {
    const snap = snaps.find((s) => s.id === itemArg.id);
    if (!snap) {
      return sendMessageSpec(env, dest, replyTextSpec([itemArg.cat === "stock" ? "شاخص این مورد در حال حاضر موجود نیست." : "قیمت این مورد در حال حاضر موجود نیست."], { replyTo: message.message_id }));
    }
    const rtl = lang === "fa";
    const name = rtl ? snap.fa : snap.en;
    const priceText = formatPriceCell(snap, lang, { showMcap: true, tomanWord: rtl });
    const hasRtl = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF\u200F]/.test(priceText);
    const safePriceHtml = rtl && !hasRtl ? `\u200E${escapeHtml(priceText)}\u200E` : escapeHtml(priceText);
    const sep = rtl ? " \u200F· " : " · ";
    const metaHtml = [snap.time, snap.source]
      .filter(Boolean)
      .map((p) => (rtl ? `\u200E${escapeHtml(p)}\u200E` : escapeHtml(p)))
      .join(sep);
    const base = `<b>${escapeHtml(name)}:</b> <code>${safePriceHtml}</code>${metaHtml ? `${sep}<code>${metaHtml}</code>` : ""}`;
    if (!showDiffs) {
      return sendMessageSpec(env, dest, replyTextSpec([base], { replyTo: message.message_id }));
    }
    const diffs = [
      validNumber(snap.d1h) ? `1h ${snap.d1h >= 0 ? "+" : ""}${snap.d1h.toFixed(1)}%` : null,
      validNumber(snap.d24h) ? `24h ${snap.d24h >= 0 ? "+" : ""}${snap.d24h.toFixed(1)}%` : null,
      validNumber(snap.d7d) ? `7d ${snap.d7d >= 0 ? "+" : ""}${snap.d7d.toFixed(1)}%` : null,
      validNumber(snap.d1m) ? `1M ${snap.d1m >= 0 ? "+" : ""}${snap.d1m.toFixed(1)}%` : null,
      validNumber(snap.d1y) ? `1Y ${snap.d1y >= 0 ? "+" : ""}${snap.d1y.toFixed(1)}%` : null,
    ].filter(Boolean);
    const diffHtml = diffs.map((d) => (rtl ? `\u200E${escapeHtml(d)}\u200E` : escapeHtml(d))).join(sep);
    const oneLine = diffs.length ? `${base}${sep}${diffHtml}` : base;
    return sendMessageSpec(env, dest, replyTextSpec([oneLine], { replyTo: message.message_id }));
  }

  const filtered = catArg
    ? snaps.filter((s) => s.cat === catArg)
    : allFlag
      ? snaps
      : snaps.filter((s) => DEFAULT_MAIN_CATEGORIES.includes(s.cat));

  return sendPriceTablesTo(env, dest, filtered, nowMs, {
    lang,
    showDiffs,
    catId: catArg,
    replyTo: message.message_id,
  });
}

export async function handlePriceCommand(env, message, args = [], nowMs = Date.now()) {
  return sendPricesView(env, message, { args, nowMs });
}

export async function answerPriceWords(env, message, matchOrText, nowMs = Date.now()) {
  const m = typeof matchOrText === "object" && matchOrText ? matchOrText : matchPriceWords(matchOrText) || { text: String(matchOrText || "") };
  const args = [];
  if (m.what === "all") args.push("all");
  else if (m.what) args.push(m.what);
  if (m.diff) args.push("diff");
  return sendPricesView(env, message, {
    args,
    nowMs,
    forceAll: m.what === "all",
  });
}

/* ---------- /exc Converter ---------- */

const MULTIPLIERS = { k: 1e3, m: 1e6, b: 1e9 };

const EXC_ALIASES = new Map([
  ["t", "toman"], ["tmn", "toman"], ["toman", "toman"], ["تومان", "toman"], ["تومن", "toman"],
  ["$", "usdt"],
  ["d", "usd"], ["usd", "usd"], ["dollar", "usd"], ["دلار", "usd"],
  ["eur", "eur"], ["euro", "eur"], ["€", "eur"], ["یورو", "eur"],
  ["gbp", "gbp"], ["pound", "gbp"], ["£", "gbp"], ["پوند", "gbp"],
  ["cny", "cny"], ["yuan", "cny"], ["rmb", "cny"], ["یوان", "cny"],
  ["usdt", "usdt"], ["tether", "usdt"], ["تتر", "usdt"],
  ["usdc", "usdc"],
  ["btc", "btc"], ["bitcoin", "btc"], ["بیتکوین", "btc"],
  ["eth", "eth"], ["ethereum", "eth"], ["اتریوم", "eth"],
  ["bnb", "bnb"], ["sol", "sol"], ["solana", "sol"], ["xrp", "xrp"], ["trx", "trx"], ["pol", "pol"], ["matic", "pol"], ["doge", "doge"],
  ["18g", "gold18"], ["g18", "gold18"], ["gold18", "gold18"], ["18k", "gold18"], ["طلا", "gold18"],
  ["24g", "gold24"], ["g24", "gold24"], ["gold24", "gold24"], ["24k", "gold24"], ["gram", "gold24"],
  ["oz", "oz"], ["ons", "oz"], ["ounce", "oz"], ["اونس", "oz"],
  ["silver", "silver1g"], ["silver1g", "silver1g"], ["g999", "silver1g"], ["نقره", "silver1g"],
  ["xag", "silver_oz"], ["silveroz", "silver_oz"], ["silver_oz", "silver_oz"], ["انس نقره", "silver_oz"],
  ["emami", "coin_emami"], ["coin", "coin_emami"], ["سکه", "coin_emami"],
  ["bahar", "coin_bahar"], ["بهار", "coin_bahar"],
  ["nim", "coin_nim"], ["نیم", "coin_nim"],
  ["rob", "coin_rob"], ["ربع", "coin_rob"],
  ["gerami", "coin_gerami"], ["گرمی", "coin_gerami"],
]);

function normalizeExcUnit(raw) {
  const key = String(raw || "").trim().toLowerCase();
  return EXC_ALIASES.get(key) || findPriceItem(key)?.id || null;
}

function parseAmountToken(token) {
  const raw = String(token || "").replace(/,/g, "").trim();
  const m = raw.match(/^(\d+(?:\.\d+)?)([a-z\u0600-\u06ff$€£]*)$/i);
  if (!m) return null;
  const num = Number(m[1]);
  if (!Number.isFinite(num) || num <= 0) return null;
  const tail = m[2] || "";
  if (!tail) return { amount: num, unit: null, explicitUnit: false };

  // Prefer matching the exact trailing string as a unit (so `10btc` and `2bahar` are never
  // split as `10 * 1e9 * "tc"`). Only split leading `k`/`m`/`b` as a numeric multiplier when
  // the remainder is empty or a short currency code (e.g. `10mt`, `500k`, `2.5m$`, `10md`).
  const directUnit = normalizeExcUnit(tail);
  if (directUnit) return { amount: num, unit: directUnit, explicitUnit: true };

  const lead = tail[0].toLowerCase();
  const rest = tail.slice(1);
  if (MULTIPLIERS[lead]) {
    if (!rest) return { amount: num * MULTIPLIERS[lead], unit: null, explicitUnit: false };
    const restUnit = normalizeExcUnit(rest);
    if (restUnit) return { amount: num * MULTIPLIERS[lead], unit: restUnit, explicitUnit: true };
  }
  return null;
}

function tomanPerUnit(unitId, byId) {
  if (unitId === "toman") return 1;
  const usdToman = byId.get("usd")?.price;
  if (unitId === "gold24") {
    const p24 = byId.get("gold24")?.price;
    if (validNumber(p24)) return p24;
    const p18 = byId.get("gold18")?.price;
    return validNumber(p18) ? p18 * (24 / 18) : null;
  }
  const snap = byId.get(unitId);
  if (!snap || !validNumber(snap.price)) return null;
  if (snap.unit === "toman") return snap.price;
  if (snap.unit === "usd") return validNumber(usdToman) ? snap.price * usdToman : null;
  return null;
}

function formatExcOutput(unitId, val, lang = "fa", { tomanWord = false } = {}) {
  const rtl = lang === "fa";
  const labels = {
    toman: { label: rtl ? "تومان" : "Toman", suffix: tomanWord && rtl ? " تومان" : "T", decimals: 0 },
    usd: { label: rtl ? "دلار" : "USD", suffix: "$", decimals: 2 },
    eur: { label: rtl ? "یورو" : "EUR", suffix: "€", decimals: 2 },
    gbp: { label: rtl ? "پوند" : "GBP", suffix: "£", decimals: 2 },
    cny: { label: rtl ? "یوان" : "CNY", suffix: " CNY", decimals: 2 },
    usdt: { label: rtl ? "تتر" : "USDT", suffix: " USDT", decimals: 2 },
    usdc: { label: rtl ? "یواس‌دی کوین" : "USDC", suffix: " USDC", decimals: 2 },
    btc: { label: rtl ? "بیت‌کوین" : "BTC", suffix: " BTC", decimals: 6 },
    eth: { label: rtl ? "اتریوم" : "ETH", suffix: " ETH", decimals: 4 },
    bnb: { label: rtl ? "بی‌ان‌بی" : "BNB", suffix: " BNB", decimals: 4 },
    sol: { label: rtl ? "سولانا" : "SOL", suffix: " SOL", decimals: 3 },
    xrp: { label: rtl ? "ریپل" : "XRP", suffix: " XRP", decimals: 2 },
    trx: { label: rtl ? "ترون" : "TRX", suffix: " TRX", decimals: 2 },
    pol: { label: rtl ? "پالیگان" : "POL", suffix: " POL", decimals: 2 },
    doge: { label: rtl ? "دوج‌کوین" : "DOGE", suffix: " DOGE", decimals: 2 },
    gold18: { label: rtl ? "طلای ۱۸ عیار" : "Gold 18K", suffix: " g", decimals: 2 },
    gold24: { label: rtl ? "طلای ۲۴ عیار" : "Gold 24K", suffix: " g", decimals: 2 },
    oz: { label: rtl ? "انس جهانی طلا" : "Gold Oz", suffix: " oz", decimals: 3 },
    silver1g: { label: rtl ? "نقره ۱ گرم" : "Silver 1g", suffix: " g", decimals: 2 },
    silver_oz: { label: rtl ? "انس جهانی نقره" : "Silver Oz", suffix: " oz", decimals: 3 },
    coin_emami: { label: rtl ? "سکه امامی" : "Emami Coin", suffix: rtl ? " سکه" : " coin", decimals: 4 },
    coin_bahar: { label: rtl ? "سکه بهار آزادی" : "Bahar Coin", suffix: rtl ? " سکه" : " coin", decimals: 4 },
    coin_nim: { label: rtl ? "نیم سکه" : "Half Coin", suffix: rtl ? " سکه" : " coin", decimals: 4 },
    coin_rob: { label: rtl ? "ربع سکه" : "Quarter Coin", suffix: rtl ? " سکه" : " coin", decimals: 4 },
    coin_gerami: { label: rtl ? "سکه گرمی" : "Gram Coin", suffix: rtl ? " سکه" : " coin", decimals: 4 },
  };
  const info = labels[unitId] || { label: unitId.toUpperCase(), suffix: ` ${unitId.toUpperCase()}`, decimals: 2 };
  const dec = unitId === "toman" ? 0 : val >= 1000 ? 0 : info.decimals;
  const formatted = Number(val).toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
  return { label: info.label, text: `${formatted}${info.suffix}` };
}

export async function handleExcCommand(env, message, args = [], nowMs = Date.now()) {
  const dest = messageDestination(message);
  if (args.length === 0) {
    return sendMessageSpec(
      env,
      dest,
      replyTextSpec(
        [
          "<b>Currency, Crypto &amp; Gold Converter</b>",
          "• <code>/exc 1000t</code> → USDT",
          "• <code>/exc 100$</code> or <code>/exc 100d</code> → Toman",
          "• <code>/exc usd 100</code> → All currencies, crypto &amp; gold",
          "• <code>/exc 10mt 18g</code> · <code>/exc 0.5 btc eur</code>",
        ],
        { replyTo: message.message_id }
      )
    );
  }

  let amount = null;
  let fromUnit = null;
  let toUnit = null;

  if (args.length === 1) {
    const parsed = parseAmountToken(args[0]);
    if (parsed && parsed.unit === "toman") {
      amount = parsed.amount;
      fromUnit = "toman";
      toUnit = "usdt";
    } else if (parsed && (parsed.unit === "usd" || parsed.unit === "usdt")) {
      amount = parsed.amount;
      fromUnit = parsed.unit;
      toUnit = "toman";
    } else if (parsed && parsed.unit) {
      amount = parsed.amount;
      fromUnit = parsed.unit;
    }
  } else if (args.length === 2) {
    const p0 = parseAmountToken(args[0]);
    const p1 = parseAmountToken(args[1]);
    const u0 = normalizeExcUnit(args[0]);
    const u1 = normalizeExcUnit(args[1]);
    if (p0 && p0.unit && u1) {
      amount = p0.amount;
      fromUnit = p0.unit;
      toUnit = u1;
    } else if (u0 && p1 && !p1.explicitUnit) {
      amount = p1.amount;
      fromUnit = u0;
    } else if (p0 && !p0.explicitUnit && u1) {
      amount = p0.amount;
      fromUnit = u1;
    }
  } else {
    const u0 = normalizeExcUnit(args[0]);
    const p0 = parseAmountToken(args[0]);
    const p1 = parseAmountToken(args[1]);
    const u1 = normalizeExcUnit(args[1]);
    const u2 = normalizeExcUnit(args[2]);
    if (u0 && p1 && !p1.explicitUnit && u2) {
      amount = p1.amount;
      fromUnit = u0;
      toUnit = u2;
    } else if (p0 && !p0.explicitUnit && u1 && u2) {
      amount = p0.amount;
      fromUnit = u1;
      toUnit = u2;
    }
  }

  if (!amount || !fromUnit) {
    return sendMessageSpec(
      env,
      dest,
      replyTextSpec(["Could not parse conversion. Try <code>/exc 100$</code>, <code>/exc usd 100</code>, or <code>/exc 10mt 18g</code>."], {
        replyTo: message.message_id,
      })
    );
  }

  const chatId = String(message.chat.id);
  const [{ lang: storedLang, priceSources: kvPriceSources }, priceCfg] = await Promise.all([
    chatRepo.getChatPricePrefs(env, chatId),
    priceRepo.loadPriceConfig(env),
  ]);
  const priceSources = mergeLegacySources(kvPriceSources, priceCfg, chatId);
  const lang = storedLang || "fa";

  const snaps = await getPriceSnapshots(env, nowMs, {
    priceSources,
    needHistory: false,
    needStocks: false,
    needEnergyPages: false,
    cacheBust: false,
  });
  const byId = new Map(snaps.map((s) => [s.id, s]));
  const fromRate = tomanPerUnit(fromUnit, byId);
  if (!validNumber(fromRate)) {
    return sendMessageSpec(env, dest, replyTextSpec([`نرخ <b>${escapeHtml(fromUnit)}</b> در حال حاضر موجود نیست.`], { replyTo: message.message_id }));
  }

  const totalToman = amount * fromRate;

  if (toUnit) {
    const toRate = tomanPerUnit(toUnit, byId);
    if (!validNumber(toRate) || toRate <= 0) {
      return sendMessageSpec(env, dest, replyTextSpec([`نرخ <b>${escapeHtml(toUnit)}</b> در حال حاضر موجود نیست.`], { replyTo: message.message_id }));
    }
    const outVal = totalToman / toRate;
    const fromOut = formatExcOutput(fromUnit, amount, lang, { tomanWord: true });
    const toOut = formatExcOutput(toUnit, outVal, lang, { tomanWord: true });
    return sendMessageSpec(
      env,
      dest,
      replyTextSpec([`<code>${escapeHtml(fromOut.text)}</code> = <b><code>${escapeHtml(toOut.text)}</code></b>`], {
        replyTo: message.message_id,
      })
    );
  }

  const targets = [
    "toman", "usd", "eur", "gbp", "cny",
    "usdt", "usdc", "btc", "eth", "bnb", "sol", "xrp", "trx", "pol", "doge",
    "gold18", "gold24", "oz", "silver1g", "silver_oz",
    "coin_emami", "coin_bahar", "coin_nim", "coin_rob", "coin_gerami",
  ].filter((t) => t !== fromUnit);

  const rows = [];
  for (const t of targets) {
    const r = tomanPerUnit(t, byId);
    if (!validNumber(r) || r <= 0) continue;
    const out = formatExcOutput(t, totalToman / r, lang);
    rows.push([escapeHtml(out.label), escapeHtml(out.text)]);
  }

  const rtl = lang === "fa";
  return sendMessageSpec(
    env,
    dest,
    tableSpec({
      title: "",
      headers: [],
      rows,
      rtl,
      replyTo: message.message_id,
    })
  );
}

/* ---------- /alert & Cron Routine ---------- */

let alertIdSeq = 0;

function newAlertId(itemId) {
  alertIdSeq = (alertIdSeq + 1) % 1296;
  const t = Date.now().toString(36).slice(-4);
  const s = alertIdSeq.toString(36).padStart(2, "0");
  return `${itemId}_${t}${s}`;
}

function parseAlertStep(raw, item) {
  const s = String(raw || "").trim().replace(/,/g, "");
  const m = s.match(/^\$?(\d+(?:\.\d+)?)\s*(%|p|k|m|b|t|d|\$|b\$|m\$|bt|mt)?\$?$/i);
  if (!m) return null;
  const num = Number(m[1]);
  const unit = (m[2] || "").toLowerCase();
  if (!Number.isFinite(num) || num <= 0) return null;
  if (unit === "%" || unit === "p") return { stepKind: "pct", stepVal: num, label: `${num}%` };

  if (item?.mcapRef && ["m", "b", "m$", "b$", "mt", "bt", "t"].includes(unit)) {
    const mult = unit === "t" ? 1e12 : unit.startsWith("b") ? 1e9 : 1e6;
    const stepVal = num * mult;
    return {
      stepKind: "mcap",
      stepVal,
      label: formatCompactWithUnit(stepVal, item.mcapUnit || "usd"),
    };
  }

  const mult = unit === "b" ? 1e9 : unit === "m" ? 1e6 : unit === "k" ? 1e3 : 1;
  return { stepKind: "abs", stepVal: num * mult, label: s };
}

export async function handleAlertCommand(env, message, args = []) {
  const dest = messageDestination(message);
  const chatId = String(message.chat.id);
  const rawSub = String(args[0] || "").toLowerCase();
  const isShorthandAdd = args.length >= 2 && !["add", "del", "every", "off", "list"].includes(rawSub) && Boolean(findPriceItem(args[0]));
  const sub = isShorthandAdd ? "add" : rawSub;
  const effArgs = isShorthandAdd ? ["add", ...args] : args;
  const cfg = await priceRepo.loadPriceConfig(env);

  if (sub === "off") {
    await priceRepo.clearChatAlerts(env, chatId);
    return sendMessageSpec(env, dest, replyTextSpec(["Cleared all price alerts for this chat."], { replyTo: message.message_id }));
  }

  if (sub === "del" && args[1]) {
    const id = args[1];
    await priceRepo.deletePriceAlert(env, chatId, id);
    return sendMessageSpec(env, dest, replyTextSpec([`Removed alert <code>${escapeHtml(id)}</code>.`], { replyTo: message.message_id }));
  }

  if (sub === "every" && args[1]) {
    const step = Number(args[1]);
    if (!Number.isFinite(step) || step < 5 || step > 1440) {
      return sendMessageSpec(env, dest, replyTextSpec(["Usage: <code>/alert every 60</code> (minutes)"], { replyTo: message.message_id }));
    }
    await priceRepo.savePriceRoutine(env, chatId, { ...(cfg.routines?.[chatId] || {}), enabled: true, everyMin: Math.round(step) });
    return sendMessageSpec(env, dest, replyTextSpec([`Routine interval set to every ${Math.round(step)} min.`], { replyTo: message.message_id }));
  }

  if (sub === "add" && effArgs.length >= 3) {
    const item = findPriceItem(effArgs[1]);
    // Step alert (`/alert add usd 5000t`, `2%`, or `/alert add spx 500B`) vs threshold (`/alert add usd > 105000`)
    if (effArgs.length === 3) {
      const parsed = parseAlertStep(effArgs[2], item);
      if (!item || !parsed) {
        return sendMessageSpec(
          env,
          dest,
          replyTextSpec(
            ["Usage: <code>/alert add usd &gt; 105000</code>, <code>/alert add usd 2%</code>, or <code>/alert add spx 500B</code>"],
            { replyTo: message.message_id }
          )
        );
      }
      const now = validNumber(message?.date) ? message.date * 1000 : Date.now();
      const alert = {
        id: newAlertId(item.id),
        chatId,
        itemId: item.id,
        kind: "step",
        stepKind: parsed.stepKind,
        stepVal: parsed.stepVal,
        anchor: null,
        anchorAt: 0,
        createdAt: now,
        lastFiredAt: 0,
      };
      await priceRepo.addPriceAlert(env, alert);
      return sendMessageSpec(
        env,
        dest,
        replyTextSpec([`Step alert saved (<code>${escapeHtml(alert.id)}</code>): <b>${escapeHtml(item.en)}</b> every ±${escapeHtml(parsed.label)}`], {
          replyTo: message.message_id,
        })
      );
    }

    const op = effArgs[2];
    const target = Number(String(effArgs[3]).replace(/,/g, ""));
    if (!item || !["above", "below", ">", "<"].includes(op) || !Number.isFinite(target) || target <= 0) {
      return sendMessageSpec(env, dest, replyTextSpec(["Usage: <code>/alert add usd &gt; 105000</code>"], { replyTo: message.message_id }));
    }
    const dir = op === ">" || op === "above" ? "above" : "below";
    const now = validNumber(message?.date) ? message.date * 1000 : Date.now();
    const alert = {
      id: newAlertId(item.id),
      chatId,
      itemId: item.id,
      dir,
      target,
      createdAt: now,
      lastFiredAt: 0,
    };
    await priceRepo.addPriceAlert(env, alert);
    return sendMessageSpec(
      env,
      dest,
      replyTextSpec([`Alert saved (<code>${escapeHtml(alert.id)}</code>): <b>${escapeHtml(item.en)}</b> ${dir === "above" ? "≥" : "≤"} ${formatExactNumber(target)}`], {
        replyTo: message.message_id,
      })
    );
  }

  const mine = (cfg.alerts || []).filter((a) => String(a.chatId) === chatId);
  if (mine.length === 0) {
    return sendMessageSpec(
      env,
      dest,
      replyTextSpec(
        [
          "<b>Price Alerts</b>",
          "No active alerts in this chat.",
          "Add one: <code>/alert add usd &gt; 105000</code> or <code>/alert add usd 2%</code>",
        ],
        { replyTo: message.message_id }
      )
    );
  }
  const lines = ["<b>Price Alerts</b>", ""];
  for (const a of mine) {
    const item = ITEM_BY_ID.get(a.itemId);
    const ruleStr =
      a.kind === "step"
        ? a.stepKind === "mcap"
          ? `±${formatCompactWithUnit(a.stepVal, item?.mcapUnit || "usd")}`
          : `±${a.stepVal}${a.stepKind === "pct" ? "%" : ""}`
        : `${a.dir === "above" ? "≥" : "≤"} ${formatExactNumber(a.target)}`;
    lines.push(`• <code>${escapeHtml(a.id)}</code> · <b>${escapeHtml(item?.en || a.itemId)}</b> ${ruleStr}`);
  }
  return sendMessageSpec(env, dest, replyTextSpec(lines, { replyTo: message.message_id }));
}

function pickAlertStartMs(a, nowMs) {
  const candidates = a.kind === "step"
    ? [a.anchorAt, a.lastFiredAt, a.createdAt]
    : [a.lastFiredAt, a.startedAt, a.createdAt];
  for (const ts of candidates) {
    if (validNumber(ts) && ts > 0 && ts <= nowMs) return ts;
  }
  return null;
}

function evaluateAlert(a, snap, nowMs, eventsByChat) {
  if (!snap) return a;
  if (a.kind === "step") {
    if (!validNumber(a.anchor)) return { ...a, anchor: snap.price, anchorAt: nowMs };
    const mcapRef = (validNumber(snap.mcap) && snap.mcap > 0 ? snap.mcap : null) ?? ITEM_BY_ID.get(a.itemId)?.mcapRef ?? snap.mcapRef;
    const mcapDelta =
      a.stepKind === "mcap" && validNumber(mcapRef) && a.anchor > 0
        ? mcapRef * ((snap.price - a.anchor) / a.anchor)
        : null;
    const diff =
      a.stepKind === "mcap"
        ? Math.abs(mcapDelta || 0)
        : a.stepKind === "pct"
          ? Math.abs(((snap.price - a.anchor) / a.anchor) * 100)
          : Math.abs(snap.price - a.anchor);
    if (diff < a.stepVal || nowMs - (a.lastFiredAt || 0) < ALERT_COOLDOWN_MS) return a;
    const dir = snap.price >= a.anchor ? "above" : "below";
    const startMs = pickAlertStartMs(a, nowMs);
    const elapsedMs = validNumber(startMs) ? Math.max(0, nowMs - startMs) : null;
    if (!eventsByChat.has(a.chatId)) eventsByChat.set(a.chatId, []);
    eventsByChat.get(a.chatId).push({ ...a, dir, prevPrice: a.anchor, target: snap.price, mcapDelta, elapsedMs, fa: snap.fa, en: snap.en, snap });
    return { ...a, anchor: snap.price, anchorAt: nowMs, lastFiredAt: nowMs };
  }

  const needsStart = !validNumber(a.startedAt) && (!validNumber(a.createdAt) || a.createdAt <= 0 || a.createdAt > nowMs);
  if (nowMs - (a.lastFiredAt || 0) < ALERT_COOLDOWN_MS) {
    return needsStart ? { ...a, startedAt: nowMs } : a;
  }
  const hit = a.dir === "above" ? snap.price >= a.target : snap.price <= a.target;
  if (!hit) {
    return needsStart ? { ...a, startedAt: nowMs } : a;
  }
  const startMs = pickAlertStartMs(a, nowMs);
  const elapsedMs = validNumber(startMs) ? Math.max(0, nowMs - startMs) : null;
  if (!eventsByChat.has(a.chatId)) eventsByChat.set(a.chatId, []);
  eventsByChat.get(a.chatId).push({ ...a, elapsedMs, fa: snap.fa, en: snap.en, snap });
  return { ...a, lastFiredAt: nowMs };
}

const CRYPTO_ITEM_IDS = new Set(PRICE_ITEMS.filter((i) => i.cat === "crypto").map((i) => i.id));

function stripHistories(sources) {
  const out = {};
  for (const [src, map] of Object.entries(sources || {})) {
    if (!map || typeof map !== "object") continue;
    const clean = {};
    for (const [k, entry] of Object.entries(map)) {
      if (!entry || !validNumber(entry.price)) continue;
      const { history: _omit, ...rest } = entry;
      clean[k] = rest;
    }
    if (Object.keys(clean).length) out[src] = clean;
  }
  return out;
}

function mergeSources(base, fresh) {
  return {
    tgju: { ...(base?.tgju || {}), ...(fresh?.tgju || {}) },
    isig: { ...(base?.isig || {}), ...(fresh?.isig || {}) },
    alch: { ...(base?.alch || {}), ...(fresh?.alch || {}) },
    yh: { ...(base?.yh || {}), ...(fresh?.yh || {}) },
    aaa: { ...(base?.aaa || {}), ...(fresh?.aaa || {}) },
  };
}

async function dispatchAlertNotifications(env, triggeredByChat, nowMs, langByChat = null) {
  let sentAlerts = 0;
  for (const [chatId, events] of triggeredByChat) {
    const lang = (langByChat?.get(String(chatId)) ?? (await chatRepo.getLang(env, chatId))) || "fa";
    const stepEvents = events.filter((e) => e.kind === "step");
    const targetEvents = events.filter((e) => e.kind !== "step");
    const sentIds = await recordSentMessages(chatId, async () => {
      if (stepEvents.length > 0) {
        const id = await sendMessageSpec(env, chatId, formatAlertNotification(stepEvents, nowMs, { lang }));
        if (id) sentAlerts++;
      }
      if (targetEvents.length > 0) {
        const id = await sendMessageSpec(env, chatId, formatTargetAlertNotification(targetEvents, nowMs, { lang }));
        if (id) sentAlerts++;
      }
    });
    if (sentIds.length) await chatRepo.rememberRmIds(env, chatId, sentIds).catch(() => {});
  }
  return sentAlerts;
}

// Lightweight 1-minute tick for 24/7 crypto alerts only (1 HTTP POST to isig; 0 D1 writes when idle).
export async function runCryptoPricesTick(env, nowMs = Date.now()) {
  const cfg = await priceRepo.loadPriceConfig(env);
  const cryptoAlerts = (cfg.alerts || []).filter((a) => CRYPTO_ITEM_IDS.has(a.itemId));
  if (cryptoAlerts.length === 0) return { checked: false, sentAlerts: 0 };

  const cryptoChatIds = [...new Set(cryptoAlerts.map((a) => String(a.chatId)))];
  const prefsEntries = await Promise.all(
    cryptoChatIds.map(async (cid) => [cid, await chatRepo.getChatPricePrefs(env, cid)])
  );
  const sourcesByChat = new Map(
    prefsEntries.map(([cid, prefs]) => [cid, mergeLegacySources(prefs.priceSources, cfg, cid)])
  );
  const langByChat = new Map(prefsEntries.map(([cid, prefs]) => [cid, prefs.lang]));

  const eligibleAlerts = cryptoAlerts.filter((a) => {
    const item = ITEM_BY_ID.get(a.itemId);
    const chatSrc = sourcesByChat.get(String(a.chatId));
    const overrideSrc = chatSrc?.items?.[a.itemId] || (item ? chatSrc?.cats?.[item.cat] : null) || chatSrc?.default || null;
    // Skip alerts explicitly pinned to a non-isig source; runPrices evaluates those against the chosen source.
    return !overrideSrc || overrideSrc === "isig";
  });
  if (eligibleAlerts.length === 0) return { checked: false, sentAlerts: 0 };

  const isig = await fetchIsig();
  if (!isig || Object.keys(isig).length === 0) return { checked: false, sentAlerts: 0 };

  const prev = sourcesCache.sources || { tgju: {}, isig: {}, alch: {}, yh: {}, aaa: {} };
  sourcesCache = { ...sourcesCache, ts: nowMs, sources: { ...prev, isig: { ...(prev.isig || {}), ...isig } } };

  const snaps = buildSnapshotsFromSources({ isig }, null, null, nowMs);
  const byId = new Map(snaps.map((s) => [s.id, s]));
  const triggeredByChat = new Map();
  const changedAlerts = [];
  for (const a of eligibleAlerts) {
    const snap = byId.get(a.itemId);
    const updated = evaluateAlert(a, snap, nowMs, triggeredByChat);
    if (updated !== a) changedAlerts.push(updated);
  }

  const sentAlerts = triggeredByChat.size > 0 ? await dispatchAlertNotifications(env, triggeredByChat, nowMs, langByChat) : 0;
  if (changedAlerts.length > 0) {
    await priceRepo.updatePriceAlerts(env, changedAlerts);
  }
  return { checked: true, sentAlerts };
}

export async function runPrices(env, nowMs = Date.now(), { enforceMarketHours = false } = {}) {
  const today = jalaliDayKey(nowMs);
  const minNow = tehranMinuteOfDay(nowMs);
  const hourNow = Math.floor(minNow / 60);
  const minInHour = minNow % 60;
  const slotId = hourNow % 6 === 0 && minInHour <= 25 ? `${today}:${hourNow}` : null;

  const [cfg, hist, hourSnap, meta, lastSaved] = await Promise.all([
    priceRepo.loadPriceConfig(env),
    priceRepo.getPriceHistory(env, "all"),
    priceRepo.getPriceSnapshot(env, "hour1").catch(() => null),
    enforceMarketHours ? priceRepo.getPriceMeta(env).catch(() => null) : Promise.resolve(null),
    enforceMarketHours ? priceRepo.getPriceLast(env).catch(() => null) : Promise.resolve(null),
  ]);

  const nextRoutines = { ...(cfg.routines || {}) };
  for (const [cid, legacy] of Object.entries(cfg.chats || {})) {
    if (!nextRoutines[cid] && legacy?.routine) {
      nextRoutines[cid] = { enabled: true, thread: legacy.thread || null };
    }
  }
  const hasDueRoutine = Object.values(nextRoutines).some((r) => {
    if (!r?.enabled) return false;
    if (r.everyMin) return nowMs - (r.lastSentAt || 0) >= r.everyMin * 60_000;
    return Boolean(slotId && r.lastSlot !== slotId);
  });

  const plan = enforceMarketHours ? buildPriceFetchPlan(nowMs, meta || {}, { forceRoutine: hasDueRoutine }) : null;
  const freshSources = await loadSourcesFast(nowMs, { fresh: true, plan });
  const sources = enforceMarketHours && lastSaved ? mergeSources(lastSaved, freshSources) : freshSources;
  if (enforceMarketHours && lastSaved) {
    sourcesCache = { ...sourcesCache, ts: nowMs, sources };
  }
  const snaps = buildSnapshotsFromSources(sources, hist, hourSnap, nowMs);
  if (snaps.length === 0) return { updated: false, sentRoutines: 0, sentAlerts: 0 };

  const nextHist = { ...(hist || {}) };
  let histDirty = meta?.lastHistWriteAt ? nowMs - meta.lastHistWriteAt >= HISTORY_WRITE_INTERVAL_MS : true;

  const shallowTgju = snaps.filter((s) => s.sources?.tgju && Object.keys(nextHist[s.id] || {}).length < 30);
  if (shallowTgju.length > 0) {
    const canOffload = offloadAvailable("priceWeeks");
    const batch = canOffload ? shallowTgju : shallowTgju.slice(0, LOCAL_BACKFILL_BATCH);
    const keys = batch.map((s) => s.sources.tgju);
    const offloaded = canOffload ? await offload("priceWeeks", { keys, length: HISTORY_KEEP_DAYS }, 15_000) : null;
    const fetched = offloaded?.ok && offloaded.result ? offloaded.result : await fetchTgjuHistory(keys, HISTORY_KEEP_DAYS);
    for (const s of batch) {
      const m = fetched[s.sources.tgju];
      if (m && Object.keys(m).length) {
        nextHist[s.id] = { ...(nextHist[s.id] || {}), ...m };
        histDirty = true;
      }
    }
  }

  const pricesNow = {};
  for (const s of snaps) {
    if (!nextHist[s.id]?.[today]) histDirty = true;
    nextHist[s.id] = { ...(nextHist[s.id] || {}), ...(s._liveHistory || {}), [today]: s.price };
    pricesNow[s.id] = s.price;
  }
  let histWrites = 0;
  if (histDirty) {
    histWrites = (await priceRepo.savePriceHistory(env, "all", pruneHistory(nextHist, nowMs))) || 0;
  }

  if (!hourSnap || nowMs - (hourSnap.ts || 0) >= 55 * 60_000) {
    await priceRepo.savePriceSnapshot(env, "hour1", { ts: nowMs, prices: pricesNow }).catch(() => {});
  }

  if (enforceMarketHours && plan) {
    const nextMeta = {
      ...(meta || {}),
      ...(plan.needDailyHist ? { lastDailyHistDay: today } : {}),
      ...(plan.aaa ? { lastAaaAt: nowMs } : {}),
      ...(plan.tseCap ? { lastTseCapAt: nowMs } : {}),
      ...(plan.usCap ? { lastUsCapAt: nowMs } : {}),
      ...(plan.windows?.iranOfficial ? { lastOfficialAt: nowMs } : {}),
      ...(histDirty ? { lastHistWriteAt: nowMs } : {}),
    };
    const metaChanged = !deepEqualJson(nextMeta, meta || {});
    const stripped = stripHistories(sources);
    const lastChanged = !deepEqualJson(stripped, lastSaved || {});
    const writes = [];
    if (metaChanged) writes.push(priceRepo.savePriceMeta(env, nextMeta).catch(() => {}));
    if (lastChanged) writes.push(priceRepo.savePriceLast(env, stripped).catch(() => {}));
    if (writes.length) await Promise.all(writes);
  }

  const byId = new Map(snaps.map((s) => [s.id, s]));
  const alertChatIds = [...new Set((cfg.alerts || []).map((a) => String(a.chatId)))];
  const alertPrefs = await Promise.all(
    alertChatIds.map(async (cid) => [cid, await chatRepo.getChatPricePrefs(env, cid)])
  );
  const alertSourcesByChat = new Map(
    alertPrefs.map(([cid, prefs]) => [cid, mergeLegacySources(prefs.priceSources, cfg, cid)])
  );
  const alertLangByChat = new Map(alertPrefs.map(([cid, prefs]) => [cid, prefs.lang]));
  const triggeredByChat = new Map();
  const changedAlerts = [];
  for (const a of cfg.alerts || []) {
    const baseSnap = byId.get(a.itemId);
    const chatSrc = alertSourcesByChat.get(String(a.chatId));
    const overrideSrc = chatSrc?.items?.[a.itemId] || (baseSnap ? chatSrc?.cats?.[baseSnap.cat] : null) || chatSrc?.default || null;
    const altEntry = overrideSrc && baseSnap?._allSources?.[overrideSrc];
    const snap = altEntry && validNumber(altEntry.price)
      ? { ...baseSnap, price: altEntry.price, source: altEntry.source, time: altEntry.time || "" }
      : baseSnap;
    const updated = evaluateAlert(a, snap, nowMs, triggeredByChat);
    if (updated !== a) changedAlerts.push(updated);
  }

  const sentAlerts = await dispatchAlertNotifications(env, triggeredByChat, nowMs, alertLangByChat);

  // 6h fixed routine notifications: 00:00, 06:00, 12:00, 18:00 Tehran time (as tables)
  const dueRoutines = Object.entries(nextRoutines).filter(([, r]) => {
    if (!r?.enabled) return false;
    if (r.everyMin) return nowMs - (r.lastSentAt || 0) >= r.everyMin * 60_000;
    return Boolean(slotId && r.lastSlot !== slotId);
  });
  let sentRoutines = 0;
  const changedRoutines = [];
  const ROUTINE_CONCURRENCY = 3;

  for (let i = 0; i < dueRoutines.length; i += ROUTINE_CONCURRENCY) {
    const slice = dueRoutines.slice(i, i + ROUTINE_CONCURRENCY);
    await Promise.all(
      slice.map(async ([chatId, r]) => {
        const { lang: storedLang, priceSources: kvPriceSources } = await chatRepo.getChatPricePrefs(env, chatId);
        const priceSources = mergeLegacySources(kvPriceSources, cfg, chatId);
        const lang = storedLang || "fa";
        const dest = r.thread ? { chat_id: chatId, message_thread_id: r.thread } : chatId;
        const hasSrc = Boolean(
          priceSources?.default || Object.keys(priceSources?.cats || {}).length || Object.keys(priceSources?.items || {}).length
        );
        const chatSnaps = hasSrc ? buildSnapshotsFromSources(sources, hist, hourSnap, nowMs, { priceSources }) : snaps;
        const filtered = chatSnaps.filter((s) => DEFAULT_MAIN_CATEGORIES.includes(s.cat));
        let id = null;
        const sentIds = await recordSentMessages(chatId, async () => {
          id = await sendPriceTablesTo(env, dest, filtered, nowMs, { lang, showDiffs: false });
        });
        if (sentIds.length) await chatRepo.rememberRmIds(env, chatId, sentIds).catch(() => {});
        if (id) {
          sentRoutines++;
          const updatedRoutine = { ...r, ...(slotId ? { lastSlot: slotId } : {}), lastDay: today, lastSentAt: nowMs };
          nextRoutines[chatId] = updatedRoutine;
          changedRoutines.push([chatId, updatedRoutine]);
        }
      })
    );
  }

  const stateWrites = [];
  if (changedAlerts.length > 0) stateWrites.push(priceRepo.updatePriceAlerts(env, changedAlerts));
  if (changedRoutines.length > 0) stateWrites.push(priceRepo.updatePriceRoutines(env, changedRoutines));
  if (stateWrites.length > 0) await Promise.all(stateWrites);

  return { updated: true, sentRoutines, sentAlerts, histWrites, windows: plan?.windows || null };
}
