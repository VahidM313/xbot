export const TEHRAN_OFFSET_MS = 210 * 60 * 1000;
export const DAYS_PER_WEEK = 7;
export const DAYS_PER_MONTH = 30;
export const DAYS_PER_YEAR = 365;
export const ALERT_COOLDOWN_MS = 3 * 60 * 60 * 1000;

export const PRICE_DIFF_STEPS = [
  { key: "d1h", label: "1h" },
  { key: "d24h", label: "24h" },
  { key: "d7d", label: "7d" },
  { key: "d1m", label: "1M" },
  { key: "d1y", label: "1Y" },
];

export const WEEKDAYS_FA = ["یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه", "شنبه"];
export const MONTHS_FA = [
  "فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور",
  "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند",
];

function div(a, b) {
  return Math.trunc(a / b);
}

function mod(a, b) {
  return a - div(a, b) * b;
}

export function gregorianToJalali(gy, gm, gd) {
  const gdm = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  const gy2 = gm > 2 ? gy + 1 : gy;
  let days =
    355666 +
    365 * gy +
    div(gy2 + 3, 4) -
    div(gy2 + 99, 100) +
    div(gy2 + 399, 400) +
    gd +
    gdm[gm - 1];
  let jy = -1595 + 33 * div(days, 12053);
  days = mod(days, 12053);
  jy += 4 * div(days, 1461);
  days = mod(days, 1461);
  if (days > 365) {
    jy += div(days - 1, 365);
    days = mod(days - 1, 365);
  }
  const jm = days < 186 ? 1 + div(days, 31) : 7 + div(days - 186, 30);
  const jd = 1 + (days < 186 ? mod(days, 31) : mod(days - 186, 30));
  return [jy, jm, jd];
}

export function jalaliToGregorian(jy, jm, jd) {
  jy += 1595;
  let days =
    -355668 +
    365 * jy +
    div(jy, 33) * 8 +
    div(mod(jy, 33) + 3, 4) +
    jd +
    (jm < 7 ? (jm - 1) * 31 : (jm - 7) * 30 + 186);
  let gy = 400 * div(days, 146097);
  days = mod(days, 146097);
  if (days > 36524) {
    gy += 100 * div(--days, 36524);
    days = mod(days, 36524);
    if (days >= 365) days++;
  }
  gy += 4 * div(days, 1461);
  days = mod(days, 1461);
  if (days > 365) {
    gy += div(days - 1, 365);
    days = mod(days - 1, 365);
  }
  let gd = days + 1;
  const leap = (gy % 4 === 0 && gy % 100 !== 0) || gy % 400 === 0;
  const salA = [0, 31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let gm = 0;
  for (gm = 0; gm < 13 && gd > salA[gm]; gm++) gd -= salA[gm];
  return [gy, gm, gd];
}

export function tehranDate(nowMs = Date.now()) {
  return new Date(nowMs + TEHRAN_OFFSET_MS);
}

export function tehranMinuteOfDay(nowMs = Date.now()) {
  const d = tehranDate(nowMs);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

export function jalaliDayKey(nowMs = Date.now()) {
  const d = tehranDate(nowMs);
  const [jy, jm, jd] = gregorianToJalali(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  return `${jy}${String(jm).padStart(2, "0")}${String(jd).padStart(2, "0")}`;
}

export function tehranClock(nowMs = Date.now()) {
  const d = tehranDate(nowMs);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

export function normalizeClockTime(raw, sourceFallback = null) {
  const s = latinDigits(raw).trim();
  const m = s.match(/\b(\d{1,2}):(\d{2})(?::\d{2})?\b/);
  if (m) {
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h >= 0 && h <= 23 && min >= 0 && min <= 59) {
      return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
    }
  }
  if (typeof sourceFallback === "string" && sourceFallback) {
    return normalizeClockTime(sourceFallback, null);
  }
  if (typeof sourceFallback === "number" && Number.isFinite(sourceFallback) && sourceFallback > 0) {
    return tehranClock(sourceFallback);
  }
  return s || "-";
}

export function tehranStamp(nowMs = Date.now(), lang = "en") {
  const d = tehranDate(nowMs);
  const [jy, jm, jd] = gregorianToJalali(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  if (lang === "fa") {
    return `${WEEKDAYS_FA[d.getUTCDay()]} ${jd} ${MONTHS_FA[jm - 1]} ${jy} · ${hh}:${mm}`;
  }
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[d.getUTCMonth()]} ${d.getUTCDate()}, ${jy}/${String(jm).padStart(2, "0")}/${String(jd).padStart(2, "0")} ${hh}:${mm} IRST`;
}

export function jalaliDaysBack(nowMs = Date.now(), count = 1) {
  const keys = [];
  for (let i = 1; i <= count; i++) {
    keys.push(jalaliDayKey(nowMs - i * 86_400_000));
  }
  return keys;
}

export function gregorianToJalaliKey(epochSec) {
  const d = new Date(Number(epochSec) * 1000 + TEHRAN_OFFSET_MS);
  if (Number.isNaN(d.getTime())) return null;
  const [jy, jm, jd] = gregorianToJalali(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  return `${jy}${String(jm).padStart(2, "0")}${String(jd).padStart(2, "0")}`;
}

export function latinDigits(str) {
  return String(str ?? "")
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

export function parseNum(val) {
  if (val === null || val === undefined || val === "") return null;
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  const cleaned = latinDigits(val).replace(/[,\s%+]/g, "").trim();
  if (!/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

export function validNumber(n) {
  return typeof n === "number" && Number.isFinite(n);
}

export function pctDiff(nowVal, prevVal) {
  if (!validNumber(nowVal) || !validNumber(prevVal) || prevVal === 0) return null;
  return ((nowVal - prevVal) / prevVal) * 100;
}

export function absDiff(nowVal, prevVal) {
  if (!validNumber(nowVal) || !validNumber(prevVal)) return null;
  return nowVal - prevVal;
}

export function deltaFromPct(price, pct) {
  if (!validNumber(price) || !validNumber(pct)) return null;
  const prev = price / (1 + pct / 100);
  if (!Number.isFinite(prev) || prev === 0) return null;
  return price - prev;
}
