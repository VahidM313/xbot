import { PRICE_ITEMS } from "./catalog.js";
import { fetchWithTimeout } from "../../util.js";
import { TEHRAN_OFFSET_MS, gregorianToJalaliKey, jalaliToGregorian, latinDigits, normalizeClockTime, parseNum, pctDiff } from "./time.js";

const UA = "Mozilla/5.0 (compatible; XBot/2.1)";
const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const TIMEOUT_MS = 4500;
const ISIG_TIMEOUT_MS = 7000;
const MCAP_TIMEOUT_MS = 6000;
const TGJU_BATCH_SIZE = 10;

function parseTehranUpdatedAt(raw) {
  const m = String(raw || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})$/);
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])) - TEHRAN_OFFSET_MS;
  return Number.isFinite(ms) ? ms : null;
}

function parseIsigUpdatedAt(jDate, timeStr) {
  const jd = latinDigits(jDate).replace(/[^\d]/g, "");
  const tm = latinDigits(timeStr).match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!/^\d{8}$/.test(jd) || !tm) return null;
  const [gy, gm, gd] = jalaliToGregorian(Number(jd.slice(0, 4)), Number(jd.slice(4, 6)), Number(jd.slice(6, 8)));
  const ms = Date.UTC(gy, gm - 1, gd, Number(tm[1]), Number(tm[2]), Number(tm[3] || 0)) - TEHRAN_OFFSET_MS;
  return Number.isFinite(ms) ? ms : null;
}

const USD_OR_POINTS_TGJU = new Set([
  "ons", "silver", "oil_brent", "131400", "oil_natural_gas", "bourse",
  "crypto-bitcoin", "crypto-ethereum", "crypto-binance-coin", "crypto-solana",
  "crypto-ripple", "crypto-tron", "crypto-dogecoin",
]);

function normalizeTgjuPrice(key, rawPrice) {
  const n = parseNum(rawPrice);
  if (n === null || n <= 0) return null;
  if (USD_OR_POINTS_TGJU.has(String(key))) return n;
  return n / 10;
}

export function parseTgju(indicators = []) {
  const out = {};
  for (const row of indicators) {
    const k = row?.name || row?.item_id;
    if (!k) continue;
    const key = String(k);
    const price = normalizeTgjuPrice(key, row.p);
    if (price === null) continue;
    const dp = parseNum(row.dp);
    const d24h = dp === null ? null : row.dt === "low" ? -Math.abs(dp) : Math.abs(dp);
    const updatedAtMs = parseTehranUpdatedAt(row.updated_at);
    const entry = {
      price,
      d24h,
      time: normalizeClockTime(row.t, row.updated_at || null),
      source: "tgju",
      ...(updatedAtMs !== null ? { updatedAtMs } : {}),
    };
    if (row.name) out[String(row.name)] = entry;
    if (row.item_id) out[String(row.item_id)] = entry;
  }
  return out;
}

function chunkKeys(list, size = TGJU_BATCH_SIZE) {
  const batches = [];
  for (let i = 0; i < list.length; i += size) batches.push(list.slice(i, i + size));
  return batches;
}

export async function fetchTgju({ skipIds = false, keys: onlyKeys = null, cacheBust = true } = {}) {
  const allKeys = [...new Set(PRICE_ITEMS.map((i) => i.sources.tgju).filter(Boolean))];
  const keys = Array.isArray(onlyKeys) ? onlyKeys.filter((k) => allKeys.includes(k)) : allKeys;
  if (keys.length === 0) return {};
  const names = keys.filter((k) => !/^\d+$/.test(k));
  const ids = skipIds ? [] : keys.filter((k) => /^\d+$/.test(k));
  const bustParam = cacheBust ? `&_=${Date.now()}` : "";
  const fetchOpts = cacheBust
    ? { headers: { "User-Agent": UA, "Cache-Control": "no-cache", Pragma: "no-cache" } }
    : { headers: { "User-Agent": UA }, cf: { cacheTtl: 30 } };
  const ask = async (list) => {
    if (!list.length) return [];
    const res = await fetchWithTimeout(
      `https://api.tgju.org/v1/widget/tmp?keys=${encodeURIComponent(list.join(","))}${bustParam}`,
      fetchOpts,
      TIMEOUT_MS
    ).catch(() => null);
    if (!res?.ok) {
      res?.body?.cancel().catch(() => {});
      return [];
    }
    return (await res.json().catch(() => null))?.response?.indicators || [];
  };
  const batches = [...chunkKeys(names), ...chunkKeys(ids)];
  const results = await Promise.all(batches.map(ask));
  return parseTgju(results.flat());
}

const TGJU_HIST_ALIAS = { 131400: "energy-crude-oil" };

export async function fetchTgjuHistory(keys, length = 400) {
  const out = {};
  const settled = await Promise.all(
    keys.map(async (key) => {
      const name = TGJU_HIST_ALIAS[key] || key;
      const res = await fetchWithTimeout(
        `https://api.tgju.org/v1/market/indicator/summary-table-data/${encodeURIComponent(name)}?order_dir=desc&start=0&length=${length}`,
        { headers: { "User-Agent": UA } },
        TIMEOUT_MS
      ).catch(() => null);
      if (!res?.ok) {
        res?.body?.cancel().catch(() => {});
        return [key, {}];
      }
      const json = await res.json().catch(() => null);
      const map = {};
      for (const row of json?.data || []) {
        if (!Array.isArray(row)) continue;
        const jDateRaw = latinDigits(row[7] || row[6] || "").replace(/[^\d]/g, "");
        const close = normalizeTgjuPrice(key, row[3] ?? row[0]);
        if (/^\d{8}$/.test(jDateRaw) && close !== null) map[jDateRaw] = close;
      }
      return [key, map];
    })
  );
  for (const [k, v] of settled) out[k] = v;
  return out;
}

const ISIG_FILTERS = ["gold_currency", "globalMarketWatch", "cryptocurrency_site"];
const ISIG_GROUPS = {
  currency: "freeCurrency",
  tether: "cryptocurrency",
  ounce: "ounce",
  gold: "gold",
  coin: "coin",
  market: "globalMarketWatch",
  crypto: "cryptocurrency_site",
};

const listOf = (group) => (Array.isArray(group) ? group : Array.isArray(group?.data) ? group.data : []);

export function parseIsignal(data = {}) {
  const out = {};
  if (!data || typeof data !== "object") return out;

  for (const [prefix, field] of Object.entries(ISIG_GROUPS)) {
    for (const x of listOf(data[field])) {
      const unique = String(x?.unique || "").toLowerCase();
      if (!unique) continue;

      const updatedAtMs = parseIsigUpdatedAt(x.jDate, x.time);

      if (prefix === "crypto") {
        // Store both USD close (`crypto:<slug>`) and Toman price (`tether:<slug>` fallback if toomanPrice exists)
        const price = parseNum(x.close ?? x.price);
        const rawMcap = parseNum(x.mrktCap);
        const mcap = rawMcap !== null && rawMcap > 0 ? rawMcap : null;
        if (price !== null && price > 0) {
          out[`crypto:${unique}`] = {
            price,
            ...(mcap !== null ? { mcap } : {}),
            d1h: parseNum(x.chg1h),
            d24h: parseNum(x.chg24h),
            d7d: parseNum(x.chg7d),
            time: normalizeClockTime(x.time),
            source: "isig",
            ...(updatedAtMs !== null ? { updatedAtMs } : {}),
          };
        }
        const tmn = parseNum(x.toomanPrice ?? x.tooman ?? x.toman);
        if (tmn !== null && tmn > 0) {
          out[`tether:${unique}`] = {
            price: tmn,
            ...(mcap !== null ? { mcap } : {}),
            d1h: parseNum(x.chg1h),
            d24h: parseNum(x.percentChgTooman ?? x.chg24h),
            d7d: parseNum(x.chg7d),
            time: normalizeClockTime(x.time),
            source: "isig",
            ...(updatedAtMs !== null ? { updatedAtMs } : {}),
          };
        }
        continue;
      }

      if (prefix === "tether") {
        const price = parseNum(x.toomanPrice ?? x.tooman ?? x.toman ?? x.close);
        if (price !== null && price > 0) {
          out[`tether:${unique}`] = {
            price: String(x.unit || "").includes("ریال") ? price / 10 : price,
            d24h: parseNum(x.percentChgTooman ?? x.percentChange ?? x.chg24h),
            time: normalizeClockTime(x.time),
            source: "isig",
            ...(updatedAtMs !== null ? { updatedAtMs } : {}),
          };
        }
        continue;
      }

      const rawClose = parseNum(x.close ?? x.price);
      if (rawClose === null || rawClose <= 0) continue;
      const price = String(x.unit || "").includes("ریال") ? rawClose / 10 : rawClose;
      out[`${prefix}:${unique}`] = {
        price,
        d24h: parseNum(x.percentChange ?? x.chg24h),
        time: normalizeClockTime(x.time),
        source: "isig",
        ...(updatedAtMs !== null ? { updatedAtMs } : {}),
      };
    }
  }
  return out;
}

export async function fetchIsig() {
  const res = await fetchWithTimeout(
    "https://signalpardazgroup.com/service/signalData@4.0.0/list",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": UA,
        "gateway-system": "signal",
        Origin: "https://isignal.ir",
        Referer: "https://isignal.ir/",
      },
      body: JSON.stringify(ISIG_FILTERS.map((filterName) => ({ filterName }))),
    },
    ISIG_TIMEOUT_MS
  ).catch(() => null);
  if (!res?.ok) {
    res?.body?.cancel().catch(() => {});
    return {};
  }
  const json = await res.json().catch(() => null);
  return parseIsignal(json?.data);
}

export function parseAlanchandLive(data = {}) {
  const out = {};
  const ts = parseNum(data?.ts);
  const updatedAtMs = ts && ts > 1e9 ? ts * 1000 : null;
  const clock = updatedAtMs !== null ? normalizeClockTime(null, updatedAtMs) : "-";
  const items = data?.items || {};
  for (const [k, x] of Object.entries(items)) {
    const price = parseNum(x?.n ?? x?.price ?? x?.sell);
    if (price === null || price <= 0) continue;
    out[k] = {
      price,
      d24h: parseNum(x?.p ?? x?.change_percent),
      source: "alch",
      time: clock,
      ...(updatedAtMs !== null ? { updatedAtMs } : {}),
    };
  }
  return out;
}

export function parseAlanchandPage(html) {
  const mPrice = String(html || "").match(/class="v4-chero__price"[^>]*>\s*<b>([^<]+)<\/b>/);
  const price = parseNum(latinDigits(mPrice?.[1] || "").replace(/[^\d.,-]/g, ""));
  if (price === null || price <= 0) return null;
  const chg = String(html).match(/class="v4-chero__chg"[\s\S]*?<bdi[^>]*>([^<]*)<\/bdi>/);
  const pct = latinDigits(chg?.[1] || "").match(/\((-?[\d.]+)%\)/);
  const clock = latinDigits(String(html || "")).match(/زمان قیمت:\s*(\d{1,2}:\d{2})/);
  return {
    price,
    d24h: pct ? Number(pct[1]) : null,
    source: "alch",
    time: normalizeClockTime(clock?.[1] || "-"),
  };
}

export async function fetchAlch({ skipPages = false, live: includeLive = true } = {}) {
  const keys = [...new Set(PRICE_ITEMS.map((i) => i.sources.alch).filter(Boolean))];
  const live = includeLive ? keys.filter((k) => !k.startsWith("page:")) : [];
  const pages = skipPages ? [] : keys.filter((k) => k.startsWith("page:"));
  if (live.length === 0 && pages.length === 0) return {};

  const [liveRes, ...pageHtml] = await Promise.all([
    live.length > 0
      ? fetchWithTimeout(`https://alanchand.com/live?k=${encodeURIComponent(live.join(","))}`, { headers: { "User-Agent": UA } }, TIMEOUT_MS).catch(() => null)
      : Promise.resolve(null),
    ...pages.map((k) =>
      fetchWithTimeout(`https://alanchand.com/${k.slice(5)}`, { headers: { "User-Agent": UA } }, TIMEOUT_MS)
        .then((r) => (r.ok ? r.text() : ""))
        .catch(() => "")
    ),
  ]);

  let out = {};
  if (liveRes?.ok) {
    out = parseAlanchandLive(await liveRes.json().catch(() => null));
  } else {
    liveRes?.body?.cancel().catch(() => {});
  }

  pages.forEach((k, i) => {
    const entry = parseAlanchandPage(pageHtml[i]);
    if (entry) out[k] = entry;
  });
  return out;
}

function closestCloseBefore(pairs, targetSec) {
  let best = null;
  let bestDist = Infinity;
  for (const [ts, close] of pairs) {
    const dist = Math.abs(ts - targetSec);
    if (dist < bestDist) {
      bestDist = dist;
      best = close;
    }
  }
  return best;
}

export async function fetchYahoo(nowMs = Date.now(), { symbols: onlySymbols = null, range = "5d" } = {}) {
  const allSymbols = [...new Set(PRICE_ITEMS.map((i) => i.sources.yh).filter(Boolean))];
  const symbols = Array.isArray(onlySymbols) ? onlySymbols.filter((s) => allSymbols.includes(s)) : allSymbols;
  if (symbols.length === 0) return {};
  const out = {};
  const nowSec = Math.floor(nowMs / 1000);
  const safeRange = range === "1y" ? "1y" : "5d";
  await Promise.all(
    symbols.map(async (sym) => {
      const res = await fetchWithTimeout(
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=${safeRange}&interval=1d`,
        { headers: { "User-Agent": UA } },
        TIMEOUT_MS
      ).catch(() => null);
      if (!res?.ok) {
        res?.body?.cancel().catch(() => {});
        return;
      }
      const json = await res.json().catch(() => null);
      const result = json?.chart?.result?.[0];
      const meta = result?.meta || {};
      const price = parseNum(meta.regularMarketPrice);
      if (price === null) return;

      const timestamps = result?.timestamp || [];
      const closes = result?.indicators?.quote?.[0]?.close || [];
      const pairs = [];
      const history = {};
      for (let i = 0; i < timestamps.length; i++) {
        const c = parseNum(closes[i]);
        const ts = Number(timestamps[i]);
        if (c === null || !Number.isFinite(ts)) continue;
        pairs.push([ts, c]);
        const jk = gregorianToJalaliKey(ts);
        if (jk) history[jk] = c;
      }

      const marketTs = Number(meta.regularMarketTime) || 0;
      const lastPair = pairs.at(-1);
      const hasTodayBar = lastPair && (!marketTs || Math.abs(marketTs - lastPair[0]) < 20 * 3600);
      const prevBarClose = pairs.length >= 2 && hasTodayBar ? pairs.at(-2)[1] : lastPair?.[1] ?? null;
      const prevClose = parseNum(meta.previousClose) ?? prevBarClose ?? parseNum(meta.chartPreviousClose);
      const d24h = pctDiff(price, prevClose);
      const c7d = closestCloseBefore(pairs, nowSec - 7 * 86400);
      const c1m = closestCloseBefore(pairs, nowSec - 30 * 86400);
      const c1y = closestCloseBefore(pairs, nowSec - 365 * 86400);

      out[sym] = {
        price,
        d24h,
        d7d: pctDiff(price, c7d),
        d1m: pctDiff(price, c1m),
        d1y: pctDiff(price, c1y),
        history,
        source: "yh",
        time: Number(meta.regularMarketTime) > 0 ? normalizeClockTime(null, Number(meta.regularMarketTime) * 1000) : "-",
      };
    })
  );
  return out;
}

export function parseAaaGas(html) {
  const s = String(html || "");
  if (!s) return {};
  const rowPrice = (label) => {
    const m = s.match(new RegExp(`<td[^>]*>\\s*${label}\\s*<\\/td>\\s*<td[^>]*>\\s*\\$?([\\d.,]+)`, "i"));
    return m ? parseNum(m[1]) : null;
  };
  const fallbackMatch = s.match(/Today[’']s\s+AAA[\s\S]{0,200}?National\s+Average[\s\S]{0,120}?\$([\d.,]+)/i);
  const price = rowPrice("Current Avg\\.") ?? parseNum(fallbackMatch?.[1]);
  if (price === null || price <= 0) return {};

  const prev = rowPrice("Yesterday Avg\\.");
  const week = rowPrice("Week Ago Avg\\.");
  const month = rowPrice("Month Ago Avg\\.");
  const year = rowPrice("Year Ago Avg\\.");
  const dateMatch = s.match(/Price\s+as\s+of(?:<[^>]+>|\s)*(\d{1,2}\/\d{1,2}\/\d{2,4})/i);

  return {
    regular: {
      price,
      d24h: pctDiff(price, prev),
      d7d: pctDiff(price, week),
      d1m: pctDiff(price, month),
      d1y: pctDiff(price, year),
      source: "aaa",
      time: dateMatch?.[1] || "-",
    },
  };
}

export async function fetchAaa() {
  const res = await fetchWithTimeout("https://gasprices.aaa.com/", { headers: { "User-Agent": UA } }, TIMEOUT_MS).catch(() => null);
  if (!res?.ok) {
    res?.body?.cancel().catch(() => {});
    return {};
  }
  return parseAaaGas(await res.text().catch(() => ""));
}

export function parseShakhesbanBourse(html) {
  const s = String(html || "");
  if (!s) return null;
  const fIdx = s.indexOf("فرابورس در یک نگاه");
  const section = fIdx > 0 ? s.slice(0, fIdx) : s;
  const m = section.match(/data-key="arzesh_bazar"[\s\S]{0,250}?>\s*([\d.,\u06f0-\u06f9\u0660-\u0669]+)\s*(?:<span[^>]*>([^<]+)<\/span>)?/i);
  if (!m) return null;
  const val = parseNum(m[1]);
  if (val === null || val <= 0) return null;
  const unit = String(m[2] || "");
  // Shakhesban Bourse-at-a-Glance values are in billion Rials; "میلیون" means million billion Rials = 1e14 Toman.
  if (unit.includes("میلیون")) return val * 1e14;
  if (unit.includes("هزار")) return val * 1e11;
  return val * 1e8;
}

export function parseStockAnalysisMcap(html) {
  const raw = String(html || "");
  if (!raw) return null;
  const tbStart = raw.indexOf("<tbody");
  const tbEnd = tbStart >= 0 ? raw.indexOf("</tbody>", tbStart) : -1;
  const s = tbStart >= 0 && tbEnd > tbStart ? raw.slice(tbStart, tbEnd) : raw;
  const seen = new Set();
  let sum = 0;
  for (const m of s.matchAll(/<a href="\/stocks\/[^"]+">([^<]+)<\/a>[\s\S]*?<td[^>]*>([^<]+)<\/td>[\s\S]*?<td[^>]*>\s*([\d,.]+)\s*([TBMK])\s*<\/td>/g)) {
    const company = m[2].trim();
    if (seen.has(company)) continue;
    const n = parseNum(m[3]);
    if (n === null || n <= 0) continue;
    const mult = m[4] === "T" ? 1e12 : m[4] === "B" ? 1e9 : m[4] === "M" ? 1e6 : 1e3;
    seen.add(company);
    sum += n * mult;
  }
  return seen.size > 0 && sum > 0 ? sum : null;
}

async function fetchHtmlText(url) {
  const res = await fetchWithTimeout(url, { headers: { "User-Agent": BROWSER_UA } }, MCAP_TIMEOUT_MS).catch(() => null);
  if (!res?.ok) {
    res?.body?.cancel().catch(() => {});
    return "";
  }
  return res.text().catch(() => "");
}

export async function fetchStockMarketCaps({ tse = true, us = true } = {}) {
  if (!tse && !us) return {};
  const [tseHtml, spxHtml, ndxHtml, djiHtml] = await Promise.all([
    tse ? fetchHtmlText("https://www.shakhesban.com/") : Promise.resolve(""),
    us ? fetchHtmlText("https://stockanalysis.com/list/sp-500-stocks/") : Promise.resolve(""),
    us ? fetchHtmlText("https://stockanalysis.com/list/nasdaq-100-stocks/") : Promise.resolve(""),
    us ? fetchHtmlText("https://stockanalysis.com/list/dow-jones-stocks/") : Promise.resolve(""),
  ]);
  return {
    tedpix: tse ? parseShakhesbanBourse(tseHtml) : null,
    spx: us ? parseStockAnalysisMcap(spxHtml) : null,
    ndx: us ? parseStockAnalysisMcap(ndxHtml) : null,
    dji: us ? parseStockAnalysisMcap(djiHtml) : null,
  };
}

export async function fetchAllPriceSources(nowMs = Date.now(), { needStocks = true, needEnergyPages = true, plan = null, cacheBust = true } = {}) {
  const usePlan = plan && typeof plan === "object";
  const wantTgju = usePlan ? Array.isArray(plan.tgjuKeys) && plan.tgjuKeys.length > 0 : true;
  const wantIsig = usePlan ? plan.isig !== false : true;
  const wantAlchLive = usePlan ? Boolean(plan.alchLive) : true;
  const wantAlchPages = usePlan ? Boolean(plan.alchPages) : needEnergyPages;
  const wantYhSymbols = usePlan ? (plan.yhSymbols || []) : needStocks || needEnergyPages ? null : [];
  const wantYh = wantYhSymbols === null || wantYhSymbols.length > 0;
  const yhRange = usePlan ? plan.yhRange || "5d" : "1y";
  const wantAaa = usePlan ? Boolean(plan.aaa) : needEnergyPages;
  const wantTseCap = usePlan ? Boolean(plan.tseCap) : needStocks;
  const wantUsCap = usePlan ? Boolean(plan.usCap) : needStocks;

  const [tgju, isig, alch, yh, aaa, stockCaps] = await Promise.all([
    wantTgju ? fetchTgju({ skipIds: !wantAlchPages, keys: usePlan ? plan.tgjuKeys : null, cacheBust }) : Promise.resolve({}),
    wantIsig ? fetchIsig() : Promise.resolve({}),
    wantAlchLive || wantAlchPages ? fetchAlch({ skipPages: !wantAlchPages, live: wantAlchLive }) : Promise.resolve({}),
    wantYh ? fetchYahoo(nowMs, { symbols: wantYhSymbols, range: yhRange }) : Promise.resolve({}),
    wantAaa ? fetchAaa() : Promise.resolve({}),
    wantTseCap || wantUsCap ? fetchStockMarketCaps({ tse: wantTseCap, us: wantUsCap }) : Promise.resolve({}),
  ]);
  if (stockCaps?.tedpix && tgju?.bourse) tgju.bourse.mcap = stockCaps.tedpix;
  const applyMcap = (cap, yhSym, isigKey) => {
    if (!cap) return;
    if (yh?.[yhSym]) yh[yhSym].mcap = cap;
    if (isig?.[isigKey]) isig[isigKey].mcap = cap;
  };
  applyMcap(stockCaps?.spx, "^GSPC", "market:spx");
  applyMcap(stockCaps?.ndx, "^NDX", "market:ndx");
  applyMcap(stockCaps?.dji, "^DJI", "market:dji");
  return { tgju, isig, alch, yh, aaa };
}
