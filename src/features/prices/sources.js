import { PRICE_ITEMS } from "./catalog.js";
import { fetchWithTimeout } from "../../util.js";
import { TEHRAN_OFFSET_MS, gregorianToJalaliKey, jalaliToGregorian, latinDigits, normalizeClockTime, parseNum, pctDiff } from "./time.js";

const UA = "Mozilla/5.0 (compatible; XBot/2.1)";
const TIMEOUT_MS = 4500;
const ISIG_TIMEOUT_MS = 7000;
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

export async function fetchTgju({ skipIds = false } = {}) {
  const keys = [...new Set(PRICE_ITEMS.map((i) => i.sources.tgju).filter(Boolean))];
  const names = keys.filter((k) => !/^\d+$/.test(k));
  const ids = skipIds ? [] : keys.filter((k) => /^\d+$/.test(k));
  const cacheBust = Date.now();
  const ask = async (list) => {
    if (!list.length) return [];
    const res = await fetchWithTimeout(
      `https://api.tgju.org/v1/widget/tmp?keys=${encodeURIComponent(list.join(","))}&_=${cacheBust}`,
      { headers: { "User-Agent": UA, "Cache-Control": "no-cache", Pragma: "no-cache" } },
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

export async function fetchAlch({ skipPages = false } = {}) {
  const keys = [...new Set(PRICE_ITEMS.map((i) => i.sources.alch).filter(Boolean))];
  const live = keys.filter((k) => !k.startsWith("page:"));
  const pages = skipPages ? [] : keys.filter((k) => k.startsWith("page:"));

  const [liveRes, ...pageHtml] = await Promise.all([
    fetchWithTimeout(`https://alanchand.com/live?k=${encodeURIComponent(live.join(","))}`, { headers: { "User-Agent": UA } }, TIMEOUT_MS).catch(() => null),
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

export async function fetchYahoo(nowMs = Date.now()) {
  const symbols = [...new Set(PRICE_ITEMS.map((i) => i.sources.yh).filter(Boolean))];
  const out = {};
  const nowSec = Math.floor(nowMs / 1000);
  await Promise.all(
    symbols.map(async (sym) => {
      const res = await fetchWithTimeout(
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=1y&interval=1d`,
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

export async function fetchAllPriceSources(nowMs = Date.now(), { needStocks = true, needEnergyPages = true } = {}) {
  const needYahoo = needStocks || needEnergyPages;
  const [tgju, isig, alch, yh, aaa] = await Promise.all([
    fetchTgju({ skipIds: !needEnergyPages }),
    fetchIsig(),
    fetchAlch({ skipPages: !needEnergyPages }),
    needYahoo ? fetchYahoo(nowMs) : Promise.resolve({}),
    needEnergyPages ? fetchAaa() : Promise.resolve({}),
  ]);
  return { tgju, isig, alch, yh, aaa };
}
