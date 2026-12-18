import { PRICE_ITEMS } from "./catalog.js";
import { jalaliDayKey, tehranDate } from "./time.js";

const DAY_MAP = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const AAA_REFRESH_MS = 6 * 3600 * 1000;
const CAP_REFRESH_MS = 60 * 60 * 1000;
const OFFICIAL_REFRESH_MS = 15 * 60 * 1000;

let nyFmt = null;

function getNyFormatter() {
  if (!nyFmt) {
    nyFmt = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }
  return nyFmt;
}

export function nyMarketClock(nowMs = Date.now()) {
  const parts = getNyFormatter().formatToParts(new Date(nowMs));
  const get = (t) => parts.find((p) => p.type === t)?.value || "";
  const dow = DAY_MAP[get("weekday")] ?? 0;
  const hRaw = Number(get("hour"));
  const hour = hRaw === 24 ? 0 : hRaw;
  const minute = Number(get("minute"));
  return { dow, minOfDay: hour * 60 + minute };
}

function tehranClockParts(nowMs = Date.now()) {
  const d = tehranDate(nowMs);
  return { dow: d.getUTCDay(), minOfDay: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

// Iran Stock Exchange (TSE): Sat(6)–Wed(3), ~09:00–12:30 IRST (with buffer 08:45–13:00).
export function isIranTseOpen(nowMs = Date.now()) {
  const { dow, minOfDay } = tehranClockParts(nowMs);
  const workDay = dow === 6 || (dow >= 0 && dow <= 3);
  return workDay && minOfDay >= 8 * 60 + 45 && minOfDay <= 13 * 60;
}

// Iran Official FX (Nima / Sana): Sat–Wed, ~08:30–17:30 IRST.
export function isIranOfficialOpen(nowMs = Date.now()) {
  const { dow, minOfDay } = tehranClockParts(nowMs);
  const workDay = dow === 6 || (dow >= 0 && dow <= 3);
  return workDay && minOfDay >= 8 * 60 + 30 && minOfDay <= 17 * 60 + 30;
}

// Iran free FX / gold / coins market: Sat–Thu, ~10:00–20:00 IRST.
export function isIranMarketOpen(nowMs = Date.now()) {
  const { dow, minOfDay } = tehranClockParts(nowMs);
  const openDay = dow !== 5; // closed Fridays
  return openDay && minOfDay >= 10 * 60 && minOfDay <= 20 * 60;
}

// US Stock Indices (SPX, NDX, DJI): Mon–Fri, 09:20–16:20 America/New_York (DST-aware).
export function isUsStocksOpen(nowMs = Date.now()) {
  const { dow, minOfDay } = nyMarketClock(nowMs);
  return dow >= 1 && dow <= 5 && minOfDay >= 9 * 60 + 20 && minOfDay <= 16 * 60 + 20;
}

// Global metals & energy futures: Sun 18:00 ET – Fri 17:00 ET (daily break 17:00–18:00 ET).
export function isGlobalFuturesOpen(nowMs = Date.now()) {
  const { dow, minOfDay } = nyMarketClock(nowMs);
  if (dow === 6) return false;
  if (dow === 0) return minOfDay >= 18 * 60;
  if (dow === 5) return minOfDay <= 17 * 60;
  return !(minOfDay >= 17 * 60 && minOfDay < 18 * 60);
}

const CRYPTO_TGJU_KEYS = PRICE_ITEMS.filter((i) => i.cat === "crypto" && i.sources.tgju).map((i) => i.sources.tgju);
const IRAN_MARKET_TGJU_KEYS = PRICE_ITEMS.filter((i) => (i.cat === "us" || i.cat === "gold") && i.id !== "oz" && i.id !== "silver_oz" && i.sources.tgju).map((i) => i.sources.tgju);
const IRAN_OFFICIAL_TGJU_KEYS = PRICE_ITEMS.filter((i) => i.cat === "ir" && i.sources.tgju).map((i) => i.sources.tgju);
const GLOBAL_METALS_TGJU_KEYS = PRICE_ITEMS.filter((i) => (i.id === "oz" || i.id === "silver_oz") && i.sources.tgju).map((i) => i.sources.tgju);
const TSE_TGJU_KEYS = ["bourse"];
const FUTURES_YH_SYMS = ["BZ=F", "CL=F", "NG=F"];
const US_STOCK_YH_SYMS = ["^GSPC", "^NDX", "^DJI"];

export function buildPriceFetchPlan(nowMs = Date.now(), meta = {}, { forceAll = false, forceRoutine = false } = {}) {
  const today = jalaliDayKey(nowMs);
  const full = forceAll || forceRoutine;
  const needDailyHist = full || meta?.lastDailyHistDay !== today;

  const iranMarket = full || isIranMarketOpen(nowMs);
  const iranOfficial = full || (isIranOfficialOpen(nowMs) && nowMs - (meta?.lastOfficialAt || 0) >= OFFICIAL_REFRESH_MS);
  const tseOpen = full || isIranTseOpen(nowMs);
  const usOpen = full || isUsStocksOpen(nowMs);
  const futuresOpen = full || isGlobalFuturesOpen(nowMs);

  const tgjuSet = new Set(CRYPTO_TGJU_KEYS);
  if (iranMarket) IRAN_MARKET_TGJU_KEYS.forEach((k) => tgjuSet.add(k));
  if (iranOfficial) IRAN_OFFICIAL_TGJU_KEYS.forEach((k) => tgjuSet.add(k));
  if (futuresOpen) GLOBAL_METALS_TGJU_KEYS.forEach((k) => tgjuSet.add(k));
  if (tseOpen) TSE_TGJU_KEYS.forEach((k) => tgjuSet.add(k));
  if (full) {
    PRICE_ITEMS.forEach((i) => {
      if (i.sources.tgju) tgjuSet.add(i.sources.tgju);
    });
  }

  const yhSymbols = [];
  if (futuresOpen || needDailyHist) yhSymbols.push(...FUTURES_YH_SYMS);
  if (usOpen || needDailyHist) yhSymbols.push(...US_STOCK_YH_SYMS);

  const aaa = full || !meta?.lastAaaAt || nowMs - meta.lastAaaAt >= AAA_REFRESH_MS;
  const tseCap = full || (tseOpen && (!meta?.lastTseCapAt || nowMs - meta.lastTseCapAt >= CAP_REFRESH_MS));
  const usCap = full || (usOpen && (!meta?.lastUsCapAt || nowMs - meta.lastUsCapAt >= CAP_REFRESH_MS));

  return {
    tgjuKeys: [...tgjuSet],
    isig: true,
    alchLive: full || iranMarket || iranOfficial,
    alchPages: full || futuresOpen,
    yhSymbols: [...new Set(yhSymbols)],
    yhRange: needDailyHist ? "1y" : "5d",
    aaa,
    tseCap,
    usCap,
    needDailyHist,
    windows: { iranMarket, iranOfficial, tseOpen, usOpen, futuresOpen },
  };
}
