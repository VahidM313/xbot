import { tableSpec, replyTextSpec } from "../platforms/telegram/message.js";
import { escapeHtml } from "../util.js";
import {
  MONTHS_FA,
  TEHRAN_OFFSET_MS,
  WEEKDAYS_FA,
  gregorianToJalali,
  jalaliToGregorian,
  latinDigits,
  tehranDate,
} from "./prices/time.js";

const GREG_MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const JALALI_MONTH_ALIASES = new Map([
  ["farvardin", 1], ["far", 1], ["فروردین", 1],
  ["ordibehesht", 2], ["ord", 2], ["اردیبهشت", 2],
  ["khordad", 3], ["kho", 3], ["خرداد", 3],
  ["tir", 4], ["تیر", 4],
  ["mordad", 5], ["mor", 5], ["amordad", 5], ["مرداد", 5], ["امرداد", 5],
  ["shahrivar", 6], ["sha", 6], ["شهریور", 6],
  ["mehr", 7], ["meh", 7], ["مهر", 7],
  ["aban", 8], ["aba", 8], ["آبان", 8], ["ابان", 8],
  ["azar", 9], ["aza", 9], ["آذر", 9], ["اذر", 9],
  ["dey", 10], ["dai", 10], ["دی", 10],
  ["bahman", 11], ["bah", 11], ["بهمن", 11],
  ["esfand", 12], ["esf", 12], ["espand", 12], ["اسفند", 12],
]);

const GREG_MONTH_ALIASES = new Map([
  ["january", 1], ["jan", 1], ["ژانویه", 1],
  ["february", 2], ["feb", 2], ["فوریه", 2],
  ["march", 3], ["mar", 3], ["مارس", 3],
  ["april", 4], ["apr", 4], ["آوریل", 4], ["اوریل", 4],
  ["may", 5], ["مه", 5], ["می", 5],
  ["june", 6], ["jun", 6], ["ژوئن", 6],
  ["july", 7], ["jul", 7], ["ژوئیه", 7], ["جولای", 7],
  ["august", 8], ["aug", 8], ["اوت", 8], ["آگوست", 8], ["اگوست", 8],
  ["september", 9], ["sep", 9], ["sept", 9], ["سپتامبر", 9],
  ["october", 10], ["oct", 10], ["اکتبر", 10],
  ["november", 11], ["nov", 11], ["نوامبر", 11],
  ["december", 12], ["dec", 12], ["دسامبر", 12],
]);

function isValidGregorian(gy, gm, gd) {
  if (!Number.isInteger(gy) || !Number.isInteger(gm) || !Number.isInteger(gd)) return false;
  if (gy < 1 || gm < 1 || gm > 12 || gd < 1 || gd > 31) return false;
  const d = new Date(Date.UTC(gy, gm - 1, gd));
  d.setUTCFullYear(gy);
  return d.getUTCFullYear() === gy && d.getUTCMonth() + 1 === gm && d.getUTCDate() === gd;
}

function isValidJalali(jy, jm, jd) {
  if (!Number.isInteger(jy) || !Number.isInteger(jm) || !Number.isInteger(jd)) return false;
  if (jy < 1 || jm < 1 || jm > 12 || jd < 1 || jd > 31) return false;
  const [gy, gm, gd] = jalaliToGregorian(jy, jm, jd);
  const [ry, rm, rd] = gregorianToJalali(gy, gm, gd);
  return ry === jy && rm === jm && rd === jd;
}

function expandJalaliYear(y) {
  if (y >= 1000) return y;
  if (y >= 100) return 1000 + y;
  return y <= 50 ? 1400 + y : 1300 + y;
}

function expandGregorianYear(y) {
  if (y >= 100) return y;
  return y <= 69 ? 2000 + y : 1900 + y;
}

function currentTehranParts(nowMs = Date.now()) {
  const t = tehranDate(nowMs);
  const gy = t.getUTCFullYear();
  const gm = t.getUTCMonth() + 1;
  const gd = t.getUTCDate();
  const [jy, jm, jd] = gregorianToJalali(gy, gm, gd);
  return { gy, gm, gd, jy, jm, jd };
}

export function parseCvdDate(raw, nowMs = Date.now()) {
  const cleaned = latinDigits(String(raw || ""))
    .replace(/\u200c/g, " ")
    .replace(/,/g, " ")
    .trim();
  if (!cleaned) return null;

  const today = currentTehranParts(nowMs);
  if (/^(?:now|today|امروز)$/i.test(cleaned)) {
    return { source: "gregorian", gy: today.gy, gm: today.gm, gd: today.gd, jy: today.jy, jm: today.jm, jd: today.jd };
  }

  const tokens = cleaned.split(/[\s/.\-]+/).filter(Boolean);
  let monthIdx = -1;
  let monthKind = null;
  let monthVal = 0;

  for (let i = 0; i < tokens.length; i++) {
    const low = tokens[i].toLowerCase();
    if (JALALI_MONTH_ALIASES.has(low)) {
      monthIdx = i;
      monthKind = "jalali";
      monthVal = JALALI_MONTH_ALIASES.get(low);
      break;
    }
    if (GREG_MONTH_ALIASES.has(low)) {
      monthIdx = i;
      monthKind = "gregorian";
      monthVal = GREG_MONTH_ALIASES.get(low);
      break;
    }
  }

  if (monthKind) {
    const nums = tokens
      .filter((_, i) => i !== monthIdx)
      .map((t) => (/^\d+$/.test(t) ? Number(t) : NaN));
    if (nums.some(Number.isNaN) || nums.length === 0 || nums.length > 2) return null;

    let day;
    let year;
    if (nums.length === 1) {
      day = nums[0];
      year = monthKind === "jalali" ? today.jy : today.gy;
    } else if (nums[0] > 31) {
      year = nums[0];
      day = nums[1];
    } else {
      day = nums[0];
      year = nums[1];
    }

    if (monthKind === "jalali") {
      const jy = expandJalaliYear(year);
      if (!isValidJalali(jy, monthVal, day)) return null;
      const [gy, gm, gd] = jalaliToGregorian(jy, monthVal, day);
      return { source: "jalali", gy, gm, gd, jy, jm: monthVal, jd: day };
    }

    const gy = expandGregorianYear(year);
    if (!isValidGregorian(gy, monthVal, day)) return null;
    const [jy, jm, jd] = gregorianToJalali(gy, monthVal, day);
    return { source: "gregorian", gy, gm: monthVal, gd: day, jy, jm, jd };
  }

  if (tokens.length === 3 && tokens.every((t) => /^\d+$/.test(t))) {
    const [a, b, c] = tokens.map(Number);
    // YYYY/M/D (Gregorian >=1600, Jalali 1200..1599 or 3-digit 300..999 like 405/12/3 or 381/9/12)
    if (a >= 1600) {
      if (!isValidGregorian(a, b, c)) return null;
      const [jy, jm, jd] = gregorianToJalali(a, b, c);
      return { source: "gregorian", gy: a, gm: b, gd: c, jy, jm, jd };
    }
    if (a >= 300) {
      const jy = expandJalaliYear(a);
      if (!isValidJalali(jy, b, c)) return null;
      const [gy, gm, gd] = jalaliToGregorian(jy, b, c);
      return { source: "jalali", gy, gm, gd, jy, jm: b, jd: c };
    }
    if (c >= 1600) {
      const [gm, gd] = b > 12 ? [a, b] : [b, a];
      if (!isValidGregorian(c, gm, gd)) return null;
      const [jy, jm, jd] = gregorianToJalali(c, gm, gd);
      return { source: "gregorian", gy: c, gm, gd, jy, jm, jd };
    }
    if (c >= 300) {
      const jy = expandJalaliYear(c);
      if (!isValidJalali(jy, b, a)) return null;
      const [gy, gm, gd] = jalaliToGregorian(jy, b, a);
      return { source: "jalali", gy, gm, gd, jy, jm: b, jd: a };
    }
  }

  return null;
}

export function formatRelativeDateDiff(gy, gm, gd, nowMs = Date.now()) {
  const today = currentTehranParts(nowMs);
  const targetUtc = Date.UTC(gy, gm - 1, gd);
  const todayUtc = Date.UTC(today.gy, today.gm - 1, today.gd);
  const deltaDays = Math.round((targetUtc - todayUtc) / 86400000);
  if (deltaDays === 0) return { deltaDays: 0, text: "امروز" };

  const [y1, m1, d1] = deltaDays > 0 ? [today.gy, today.gm, today.gd] : [gy, gm, gd];
  const [y2, m2, d2] = deltaDays > 0 ? [gy, gm, gd] : [today.gy, today.gm, today.gd];

  let years = y2 - y1;
  let months = m2 - m1;
  let days = d2 - d1;
  if (days < 0) {
    months--;
    const prevMonth = m2 === 1 ? 12 : m2 - 1;
    const prevYear = m2 === 1 ? y2 - 1 : y2;
    days += new Date(Date.UTC(prevYear, prevMonth, 0)).getUTCDate();
  }
  if (months < 0) {
    years--;
    months += 12;
  }

  const parts = [];
  if (years > 0) parts.push(`${years} سال`);
  if (months > 0) parts.push(`${months} ماه`);
  if (days > 0) parts.push(`${days} روز`);
  const verb = deltaDays > 0 ? "مانده" : "گذشته";
  const absDays = Math.abs(deltaDays).toLocaleString("en-US");
  const extra = years > 0 || months > 0 ? ` (${absDays} روز)` : "";
  return { deltaDays, text: `${parts.join(" و ")} ${verb}${extra}` };
}

export function buildCvdSpec(rawInput, nowMs = Date.now(), replyTo = null) {
  const parsed = parseCvdDate(rawInput, nowMs);
  if (!parsed) {
    return replyTextSpec(
      [
        "<b>تبدیل تاریخ (شمسی ⇄ میلادی)</b>",
        "• <code>/cvd 1405/12/3</code>",
        "• <code>/cvd 2026/5/12</code>",
        "• <code>/cvd 12 dec 26</code>",
        "• <code>/cvd 12 azar 405</code> یا <code>/cvd 12 azar 381</code>",
      ],
      { replyTo }
    );
  }

  const { gy, gm, gd, jy, jm, jd } = parsed;
  const d = new Date(Date.UTC(gy, gm - 1, gd));
  const dow = d.getUTCDay();
  const jalaliIso = `${jy}/${String(jm).padStart(2, "0")}/${String(jd).padStart(2, "0")}`;
  const gregIso = `${gy}-${String(gm).padStart(2, "0")}-${String(gd).padStart(2, "0")}`;
  const jalaliNamed = `${jd} ${MONTHS_FA[jm - 1]} ${jy} (${WEEKDAYS_FA[dow]})`;
  const gregNamed = `${WEEKDAYS_EN[dow]}, ${gd} ${GREG_MONTHS_EN[gm - 1]} ${gy}`;
  const rel = formatRelativeDateDiff(gy, gm, gd, nowMs);
  const relIcon = rel.deltaDays === 0 ? "📌" : rel.deltaDays > 0 ? "⏳" : "🕰️";

  return replyTextSpec(
    [
      `📅 <b>شمسی:</b> <code>${escapeHtml(jalaliIso)}</code> · ${escapeHtml(jalaliNamed)}`,
      `🗓 <b>میلادی:</b> <code>${escapeHtml(gregIso)}</code> · ${escapeHtml(gregNamed)}`,
      `${relIcon} <b>فاصله زمانی:</b> ${escapeHtml(rel.text)}`,
    ],
    { replyTo }
  );
}

/* ---------- /time World Clocks ---------- */

const WORLD_CITIES = [
  { fa: "ساموآ", zone: "Pacific/Pago_Pago" },
  { fa: "نیووی", zone: "Pacific/Niue" },
  { fa: "میدوی", zone: "Pacific/Midway" },
  { fa: "هونولولو", zone: "Pacific/Honolulu" },
  { fa: "تاهیتی", zone: "Pacific/Tahiti" },
  { fa: "انکوریج", zone: "America/Anchorage" },
  { fa: "گامبیه", zone: "Pacific/Gambier" },
  { fa: "لس‌آنجلس", zone: "America/Los_Angeles" },
  { fa: "ونکوور", zone: "America/Vancouver" },
  { fa: "سانفرانسیسکو", zone: "America/Los_Angeles" },
  { fa: "دنور", zone: "America/Denver" },
  { fa: "فینیکس", zone: "America/Phoenix" },
  { fa: "کلگری", zone: "America/Edmonton" },
  { fa: "شیکاگو", zone: "America/Chicago" },
  { fa: "مکزیکوسیتی", zone: "America/Mexico_City" },
  { fa: "وینیپگ", zone: "America/Winnipeg" },
  { fa: "نیویورک", zone: "America/New_York" },
  { fa: "تورنتو", zone: "America/Toronto" },
  { fa: "بوگوتا", zone: "America/Bogota" },
  { fa: "سانتو دومینگو", zone: "America/Santo_Domingo" },
  { fa: "لاپاز", zone: "America/La_Paz" },
  { fa: "مانائوس", zone: "America/Manaus" },
  { fa: "سائوپائولو", zone: "America/Sao_Paulo" },
  { fa: "بوئنوس‌آیرس", zone: "America/Argentina/Buenos_Aires" },
  { fa: "مونته‌ویدئو", zone: "America/Montevideo" },
  { fa: "سانتیاگو", zone: "America/Santiago" },
  { fa: "جورجیای جنوبی", zone: "Atlantic/South_Georgia" },
  { fa: "نورونیا", zone: "America/Noronha" },
  { fa: "کیپ ورد", zone: "Atlantic/Cape_Verde" },
  { fa: "آزور", zone: "Atlantic/Azores" },
  { fa: "لندن", zone: "Europe/London" },
  { fa: "لیسبون", zone: "Europe/Lisbon" },
  { fa: "دوبلین", zone: "Europe/Dublin" },
  { fa: "ریکیاویک", zone: "Atlantic/Reykjavik" },
  { fa: "پاریس", zone: "Europe/Paris" },
  { fa: "برلین", zone: "Europe/Berlin" },
  { fa: "رم", zone: "Europe/Rome" },
  { fa: "قاهره", zone: "Africa/Cairo" },
  { fa: "آتن", zone: "Europe/Athens" },
  { fa: "ژوهانسبورگ", zone: "Africa/Johannesburg" },
  { fa: "مسکو", zone: "Europe/Moscow" },
  { fa: "استانبول", zone: "Europe/Istanbul" },
  { fa: "ریاض", zone: "Asia/Riyadh" },
  { fa: "دبی", zone: "Asia/Dubai" },
  { fa: "باکو", zone: "Asia/Baku" },
  { fa: "مسقط", zone: "Asia/Muscat" },
  { fa: "کراچی", zone: "Asia/Karachi" },
  { fa: "تاشکند", zone: "Asia/Tashkent" },
  { fa: "مالدیو", zone: "Indian/Maldives" },
  { fa: "داکا", zone: "Asia/Dhaka" },
  { fa: "آلماتی", zone: "Asia/Almaty" },
  { fa: "بیشکک", zone: "Asia/Bishkek" },
  { fa: "بانکوک", zone: "Asia/Bangkok" },
  { fa: "جاکارتا", zone: "Asia/Jakarta" },
  { fa: "هوشی‌مین", zone: "Asia/Ho_Chi_Minh" },
  { fa: "پکن", zone: "Asia/Shanghai" },
  { fa: "سنگاپور", zone: "Asia/Singapore" },
  { fa: "هنگ‌کنگ", zone: "Asia/Hong_Kong" },
  { fa: "توکیو", zone: "Asia/Tokyo" },
  { fa: "سئول", zone: "Asia/Seoul" },
  { fa: "بریزبن", zone: "Australia/Brisbane" },
  { fa: "گوآم", zone: "Pacific/Guam" },
  { fa: "پورت مورزبی", zone: "Pacific/Port_Moresby" },
  { fa: "سیدنی", zone: "Australia/Sydney" },
  { fa: "ملبورن", zone: "Australia/Melbourne" },
  { fa: "نومئا", zone: "Pacific/Noumea" },
  { fa: "فیجی", zone: "Pacific/Fiji" },
  { fa: "تاراوا", zone: "Pacific/Tarawa" },
  { fa: "کامچاتکا", zone: "Asia/Kamchatka" },
  { fa: "اوکلند", zone: "Pacific/Auckland" },
  { fa: "تونگا", zone: "Pacific/Tongatapu" },
  { fa: "آپیا", zone: "Pacific/Apia" },
];

const COUNTRIES = [
  {
    keys: ["us", "usa", "united states", "america", "آمریکا", "امریکا", "ایالات متحده"],
    zones: [
      { label: "شرقی · نیویورک", zone: "America/New_York" },
      { label: "مرکزی · شیکاگو", zone: "America/Chicago" },
      { label: "کوهستانی · دنور", zone: "America/Denver" },
      { label: "غربی · لس‌آنجلس", zone: "America/Los_Angeles" },
      { label: "آلاسکا · انکوریج", zone: "America/Anchorage" },
      { label: "هاوایی · هونولولو", zone: "Pacific/Honolulu" },
    ],
  },
  {
    keys: ["ca", "can", "canada", "کانادا"],
    zones: [
      { label: "نیوفاندلند · سنت جانز", zone: "America/St_Johns" },
      { label: "آتلانتیک · هالیفاکس", zone: "America/Halifax" },
      { label: "شرقی · تورنتو", zone: "America/Toronto" },
      { label: "مرکزی · وینیپگ", zone: "America/Winnipeg" },
      { label: "کوهستانی · کلگری", zone: "America/Edmonton" },
      { label: "غربی · ونکوور", zone: "America/Vancouver" },
    ],
  },
  {
    keys: ["au", "aus", "australia", "استرالیا"],
    zones: [
      { label: "شرقی · سیدنی", zone: "Australia/Sydney" },
      { label: "کوئینزلند · بریزبن", zone: "Australia/Brisbane" },
      { label: "مرکزی · آدلاید", zone: "Australia/Adelaide" },
      { label: "شمالی · داروین", zone: "Australia/Darwin" },
      { label: "غربی · پرت", zone: "Australia/Perth" },
    ],
  },
  {
    keys: ["ru", "rus", "russia", "روسیه"],
    zones: [
      { label: "کالینینگراد", zone: "Europe/Kaliningrad" },
      { label: "مسکو", zone: "Europe/Moscow" },
      { label: "یکاترینبورگ", zone: "Asia/Yekaterinburg" },
      { label: "نووسیبیرسک", zone: "Asia/Novosibirsk" },
      { label: "ایرکوتسک", zone: "Asia/Irkutsk" },
      { label: "ولادی‌وستوک", zone: "Asia/Vladivostok" },
    ],
  },
  {
    keys: ["br", "brazil", "برزیل"],
    zones: [
      { label: "سائوپائولو", zone: "America/Sao_Paulo" },
      { label: "مانائوس", zone: "America/Manaus" },
      { label: "ریو برانکو", zone: "America/Rio_Branco" },
    ],
  },
  {
    keys: ["mx", "mexico", "مکزیک"],
    zones: [
      { label: "مکزیکوسیتی", zone: "America/Mexico_City" },
      { label: "چی‌هواهوا", zone: "America/Chihuahua" },
      { label: "تیخوانا", zone: "America/Tijuana" },
    ],
  },
  {
    keys: ["id", "indonesia", "اندونزی"],
    zones: [
      { label: "جاکارتا (WIB)", zone: "Asia/Jakarta" },
      { label: "ماکاسار (WITA)", zone: "Asia/Makassar" },
      { label: "جایاپورا (WIT)", zone: "Asia/Jayapura" },
    ],
  },
  { keys: ["ir", "iran", "ایران"], zones: [{ label: "تهران", zone: "Asia/Tehran" }] },
  { keys: ["gb", "uk", "england", "britain", "انگلیس", "بریتانیا"], zones: [{ label: "لندن", zone: "Europe/London" }] },
  { keys: ["de", "germany", "آلمان", "المان"], zones: [{ label: "برلین", zone: "Europe/Berlin" }] },
  { keys: ["fr", "france", "فرانسه"], zones: [{ label: "پاریس", zone: "Europe/Paris" }] },
  { keys: ["it", "italy", "ایتالیا"], zones: [{ label: "رم", zone: "Europe/Rome" }] },
  { keys: ["es", "spain", "اسپانیا"], zones: [{ label: "مادرید", zone: "Europe/Madrid" }] },
  { keys: ["nl", "netherlands", "holland", "هلند"], zones: [{ label: "آمستردام", zone: "Europe/Amsterdam" }] },
  { keys: ["ch", "switzerland", "سوئیس"], zones: [{ label: "زوریخ", zone: "Europe/Zurich" }] },
  { keys: ["se", "sweden", "سوئد"], zones: [{ label: "استکهلم", zone: "Europe/Stockholm" }] },
  { keys: ["no", "norway", "نروژ"], zones: [{ label: "اسلو", zone: "Europe/Oslo" }] },
  { keys: ["tr", "turkey", "turkiye", "ترکیه"], zones: [{ label: "استانبول", zone: "Europe/Istanbul" }] },
  { keys: ["ae", "uae", "dubai", "امارات", "دبی"], zones: [{ label: "دبی", zone: "Asia/Dubai" }] },
  { keys: ["sa", "ksa", "saudi", "عربستان"], zones: [{ label: "ریاض", zone: "Asia/Riyadh" }] },
  { keys: ["qa", "qatar", "قطر"], zones: [{ label: "دوحه", zone: "Asia/Qatar" }] },
  { keys: ["iq", "iraq", "عراق"], zones: [{ label: "بغداد", zone: "Asia/Baghdad" }] },
  { keys: ["af", "afghanistan", "افغانستان"], zones: [{ label: "کابل", zone: "Asia/Kabul" }] },
  { keys: ["pk", "pakistan", "پاکستان"], zones: [{ label: "کراچی", zone: "Asia/Karachi" }] },
  { keys: ["in", "india", "هند"], zones: [{ label: "دهلی / بمبئی", zone: "Asia/Kolkata" }] },
  { keys: ["cn", "china", "چین"], zones: [{ label: "پکن", zone: "Asia/Shanghai" }] },
  { keys: ["jp", "japan", "ژاپن"], zones: [{ label: "توکیو", zone: "Asia/Tokyo" }] },
  { keys: ["kr", "korea", "south korea", "کره"], zones: [{ label: "سئول", zone: "Asia/Seoul" }] },
  { keys: ["sg", "singapore", "سنگاپور"], zones: [{ label: "سنگاپور", zone: "Asia/Singapore" }] },
  { keys: ["th", "thailand", "تایلند"], zones: [{ label: "بانکوک", zone: "Asia/Bangkok" }] },
  { keys: ["eg", "egypt", "مصر"], zones: [{ label: "قاهره", zone: "Africa/Cairo" }] },
  { keys: ["za", "south africa", "آفریقای جنوبی"], zones: [{ label: "ژوهانسبورگ", zone: "Africa/Johannesburg" }] },
  { keys: ["ar", "argentina", "آرژانتین"], zones: [{ label: "بوئنوس‌آیرس", zone: "America/Argentina/Buenos_Aires" }] },
  { keys: ["nz", "new zealand", "نیوزیلند"], zones: [{ label: "اوکلند", zone: "Pacific/Auckland" }] },
];

const TIMEZONE_SHORTCUTS = new Map([
  ["et", { label: "شرقی آمریکا (ET)", zone: "America/New_York" }],
  ["est", { label: "شرقی آمریکا (EST)", zone: "America/New_York" }],
  ["edt", { label: "شرقی آمریکا (EDT)", zone: "America/New_York" }],
  ["ct", { label: "مرکزی آمریکا (CT)", zone: "America/Chicago" }],
  ["cst", { label: "مرکزی آمریکا (CST)", zone: "America/Chicago" }],
  ["cdt", { label: "مرکزی آمریکا (CDT)", zone: "America/Chicago" }],
  ["mt", { label: "کوهستانی آمریکا (MT)", zone: "America/Denver" }],
  ["mst", { label: "کوهستانی آمریکا (MST)", zone: "America/Denver" }],
  ["mdt", { label: "کوهستانی آمریکا (MDT)", zone: "America/Denver" }],
  ["pt", { label: "غربی آمریکا (PT)", zone: "America/Los_Angeles" }],
  ["pst", { label: "غربی آمریکا (PST)", zone: "America/Los_Angeles" }],
  ["pdt", { label: "غربی آمریکا (PDT)", zone: "America/Los_Angeles" }],
  ["akt", { label: "آلاسکا (AKT)", zone: "America/Anchorage" }],
  ["hst", { label: "هاوایی (HST)", zone: "Pacific/Honolulu" }],
  ["utc", { label: "UTC", zone: "UTC" }],
  ["gmt", { label: "GMT", zone: "UTC" }],
  ["bst", { label: "لندن (BST/GMT)", zone: "Europe/London" }],
  ["cet", { label: "اروپای مرکزی (CET)", zone: "Europe/Berlin" }],
  ["cest", { label: "اروپای مرکزی (CEST)", zone: "Europe/Berlin" }],
  ["jst", { label: "ژاپن (JST)", zone: "Asia/Tokyo" }],
  ["gst", { label: "خلیج فارس (GST)", zone: "Asia/Dubai" }],
  ["ist", { label: "هند (IST)", zone: "Asia/Kolkata" }],
  ["nyc", { label: "نیویورک", zone: "America/New_York" }],
  ["ny", { label: "نیویورک", zone: "America/New_York" }],
  ["la", { label: "لس‌آنجلس", zone: "America/Los_Angeles" }],
  ["chicago", { label: "شیکاگو", zone: "America/Chicago" }],
  ["denver", { label: "دنور", zone: "America/Denver" }],
  ["toronto", { label: "تورنتو", zone: "America/Toronto" }],
  ["vancouver", { label: "ونکوور", zone: "America/Vancouver" }],
  ["london", { label: "لندن", zone: "Europe/London" }],
  ["paris", { label: "پاریس", zone: "Europe/Paris" }],
  ["berlin", { label: "برلین", zone: "Europe/Berlin" }],
  ["dubai", { label: "دبی", zone: "Asia/Dubai" }],
  ["tokyo", { label: "توکیو", zone: "Asia/Tokyo" }],
  ["seoul", { label: "سئول", zone: "Asia/Seoul" }],
  ["sydney", { label: "سیدنی", zone: "Australia/Sydney" }],
  ["moscow", { label: "مسکو", zone: "Europe/Moscow" }],
  ["istanbul", { label: "استانبول", zone: "Europe/Istanbul" }],
]);

const fmtMap = new Map();
function zonedParts(zone, nowMs) {
  let fmt = fmtMap.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      hourCycle: "h23",
    });
    fmtMap.set(zone, fmt);
  }
  const map = {};
  for (const p of fmt.formatToParts(nowMs)) {
    if (p.type !== "literal") map[p.type] = Number(p.value);
  }
  const hour = map.hour === 24 ? 0 : map.hour;
  const hhmm = `${String(hour).padStart(2, "0")}:${String(map.minute).padStart(2, "0")}`;
  const localUtc = Date.UTC(map.year, map.month - 1, map.day, hour, map.minute);
  const utcDay = Math.floor(nowMs / 60000) * 60000;
  const offsetMin = Math.round((localUtc - utcDay) / 60000);
  const dayUtc = Date.UTC(map.year, map.month - 1, map.day);
  return { year: map.year, month: map.month, day: map.day, hour, minute: map.minute, hhmm, offsetMin, dayUtc };
}

function zonedWallToUtcMs(y, m, d, hh, mm, zone) {
  const targetAsUtc = Date.UTC(y, m - 1, d, hh, mm);
  let guess = targetAsUtc;
  for (let i = 0; i < 3; i++) {
    const z = zonedParts(zone, guess);
    guess = targetAsUtc - z.offsetMin * 60_000;
  }
  return guess;
}

function formatTehranDiff(diffMin) {
  if (diffMin === 0) return "0";
  const sign = diffMin > 0 ? "+" : "-";
  const abs = Math.abs(diffMin);
  return `${sign}${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, "0")}`;
}

function tehranDayUtc(nowMs) {
  const t = new Date(nowMs + TEHRAN_OFFSET_MS);
  return Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
}

function formatRelativeMs(targetMs, nowMs) {
  const diffMs = targetMs - nowMs;
  const absMin = Math.round(Math.abs(diffMs) / 60_000);
  if (absMin === 0) return "الان";
  const days = Math.floor(absMin / 1440);
  const hours = Math.floor((absMin % 1440) / 60);
  const mins = absMin % 60;
  const parts = [];
  if (days > 0) parts.push(`${days} روز`);
  if (hours > 0) parts.push(`${hours} ساعت`);
  if (mins > 0) parts.push(`${mins} دقیقه`);
  return `${parts.join(" و ")} ${diffMs >= 0 ? "مانده" : "گذشته"}`;
}

function formatZoneRow(label, zone, nowMs, tehOffset, tehDay) {
  const z = zonedParts(zone, nowMs);
  const diffMin = z.offsetMin - tehOffset;
  const dayShift = Math.round((z.dayUtc - tehDay) / 86400000);
  const dayTag = dayShift < 0 ? " (دیروز)" : dayShift > 0 ? " (فردا)" : "";
  return {
    diffMin,
    row: [escapeHtml(label), `${z.hhmm}${dayTag}`, formatTehranDiff(diffMin)],
  };
}

function resolveZonesTarget(rawQuery) {
  const q = latinDigits(String(rawQuery || "")).trim().toLowerCase();
  if (!q) return null;
  if (TIMEZONE_SHORTCUTS.has(q)) {
    return { kind: "single", zones: [TIMEZONE_SHORTCUTS.get(q)] };
  }
  const country = COUNTRIES.find((c) => c.keys.some((k) => k === q))
    || COUNTRIES.find((c) => q.length >= 2 && c.keys.some((k) => k.includes(q) || q.includes(k)));
  if (country) {
    return { kind: country.zones.length > 1 ? "multi" : "single", zones: country.zones };
  }
  const cityHits = WORLD_CITIES.filter((c) => c.fa === q || c.zone.toLowerCase().includes(q));
  if (cityHits.length > 0) {
    return {
      kind: cityHits.length > 1 ? "multi" : "single",
      zones: cityHits.map((c) => ({ label: c.fa, zone: c.zone })),
    };
  }
  return null;
}

function parseClockToken(raw) {
  const s = latinDigits(String(raw || "")).trim().toLowerCase();
  let m = s.match(/^(\d{1,2}):(\d{2})(?:\s*(am|pm))?$/i);
  if (m) {
    let h = Number(m[1]);
    const min = Number(m[2]);
    const ap = m[3]?.toLowerCase();
    if (ap) {
      if (h < 1 || h > 12) return null;
      if (ap === "pm" && h < 12) h += 12;
      if (ap === "am" && h === 12) h = 0;
    }
    if (h >= 0 && h <= 23 && min >= 0 && min <= 59) return { hour: h, minute: min };
    return null;
  }
  m = s.match(/^(\d{1,2})(am|pm)$/i);
  if (m) {
    let h = Number(m[1]);
    const ap = m[2].toLowerCase();
    if (h < 1 || h > 12) return null;
    if (ap === "pm" && h < 12) h += 12;
    if (ap === "am" && h === 12) h = 0;
    return { hour: h, minute: 0 };
  }
  return null;
}

function extractTimeZoneDate(rawArgs = [], { allowBareHour = false, nowMs = Date.now() } = {}) {
  const tokens = latinDigits(Array.isArray(rawArgs) ? rawArgs.join(" ") : String(rawArgs || ""))
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  let time = null;
  let target = null;
  const dateTokens = [];

  for (const tok of tokens) {
    if (!time) {
      const t = parseClockToken(tok) || (allowBareHour && /^\d{1,2}$/.test(tok) && Number(tok) <= 23 ? { hour: Number(tok), minute: 0 } : null);
      if (t) {
        time = t;
        continue;
      }
    }
    if (!target) {
      const z = resolveZonesTarget(tok);
      if (z) {
        target = z;
        continue;
      }
    }
    dateTokens.push(tok);
  }

  // Fallback for two-word country/city names at the tail or middle if target still null
  if (!target && dateTokens.length >= 2) {
    for (let i = 0; i < dateTokens.length - 1; i++) {
      const pair = `${dateTokens[i]} ${dateTokens[i + 1]}`;
      const z = resolveZonesTarget(pair);
      if (z) {
        target = z;
        dateTokens.splice(i, 2);
        break;
      }
    }
  }

  const parsedDate = dateTokens.length > 0 ? parseCvdDate(dateTokens.join(" "), nowMs) : null;
  return { time, target, parsedDate, rawDateTokens: dateTokens };
}

export const TIME_HELP_LINES = [
  "<b>راهنمای دستورات ساعت (/time, /cvt, /cvtt)</b>",
  "• <code>/time</code> · ساعت تمام مناطق با چند شهر جایگزین (منفی‌ها بالا، تهران وسط، مثبت‌ها پایین)",
  "• <code>/time us</code> · مناطق زمانی یک کشور (<code>us</code>, <code>ca</code>, <code>au</code>, <code>ru</code>, <code>uk</code>, <code>de</code>, <code>fr</code>, <code>tr</code>, <code>ae</code>, <code>jp</code>...)",
  "• <code>/cvt 13:45 et</code> یا <code>/cvt 13:45 us</code> · تبدیل ساعت مبدا به وقت تهران + فاصله زمانی",
  "• <code>/cvtt 10:45 us</code> · تبدیل ساعت تهران به منطقه/کشور مقصد",
  "• <code>/cvdt 14:34 et 12 dec 26</code> · تبدیل تاریخ و ساعت خارجی به شمسی و تهران",
  "• <code>/cvdti us 14:35 12 azar 1405</code> · تبدیل تاریخ شمسی و ساعت تهران به مقصد",
  "",
  "<b>کدهای منطقه زمانی (Zone Codes)</b>",
  "• آمریکا: <code>et</code> / <code>est</code> / <code>edt</code> · <code>ct</code> / <code>cst</code> · <code>mt</code> / <code>mst</code> · <code>pt</code> / <code>pst</code> · <code>akt</code> · <code>hst</code>",
  "• جهان: <code>utc</code> · <code>gmt</code> · <code>bst</code> (لندن) · <code>cet</code> / <code>cest</code> (اروپا) · <code>gst</code> (دبی) · <code>ist</code> (هند) · <code>jst</code> (ژاپن)",
  "",
  "<b>کد شهرها و کشورها</b>",
  "• شهرها: <code>nyc</code> · <code>ny</code> · <code>la</code> · <code>chicago</code> · <code>denver</code> · <code>toronto</code> · <code>vancouver</code> · <code>london</code> · <code>paris</code> · <code>berlin</code> · <code>dubai</code> · <code>istanbul</code> · <code>moscow</code> · <code>tokyo</code> · <code>seoul</code> · <code>sydney</code>",
  "• کشورها: <code>us</code>/<code>usa</code> · <code>ca</code> · <code>uk</code>/<code>gb</code> · <code>au</code> · <code>ru</code> · <code>de</code> · <code>fr</code> · <code>it</code> · <code>es</code> · <code>nl</code> · <code>ch</code> · <code>se</code> · <code>no</code> · <code>tr</code> · <code>ae</code> · <code>sa</code> · <code>qa</code> · <code>iq</code> · <code>ir</code> · <code>af</code> · <code>pk</code> · <code>in</code> · <code>cn</code> · <code>jp</code> · <code>kr</code> · <code>sg</code> · <code>th</code> · <code>id</code> · <code>br</code> · <code>mx</code> · <code>ar</code> · <code>eg</code> · <code>za</code> · <code>nz</code> (یا فارسی مثل <code>آمریکا</code>، <code>آلمان</code>، <code>ژاپن</code>)",
  "• فرمت ساعت: <code>13:45</code> · <code>1:45pm</code> · <code>14</code> · <code>10am</code>",
];

export const DATE_HELP_LINES = [
  "<b>راهنمای دستورات تاریخ (/date, /cvd, /cvdt, /cvdti)</b>",
  "• <code>/date</code> · نمایش تاریخ امروز (شمسی و میلادی) + ساعت تهران",
  "• <code>/cvd 1405/12/3</code> · تبدیل شمسی به میلادی + مدت مانده/گذشته",
  "• <code>/cvd 2026/5/12</code> · تبدیل میلادی به شمسی + مدت مانده/گذشته",
  "• <code>/cvd 12 dec 26</code> · تاریخ میلادی با ماه حروفی و سال ۲ رقمی",
  "• <code>/cvd 12 azar 405</code> یا <code>12 azar 381</code> · تاریخ شمسی با سال ۳ یا ۴ رقمی",
  "",
  "<b>کلمات و فرمت‌های مجاز تاریخ</b>",
  "• کلمات ویژه: <code>today</code> · <code>now</code> · <code>امروز</code> (ارقام فارسی ۱۲۳ یا انگلیسی 123)",
  "• سال کوتاه شمسی: ۳ رقمی <code>405</code> → <code>1405</code>، <code>381</code> → <code>1381</code> (و ۲ رقمی <code>05</code>/<code>81</code>)",
  "• ماه‌های شمسی (فینگلیش/فارسی): <code>farvardin</code>/<code>far</code> · <code>ordibehesht</code>/<code>ord</code> · <code>khordad</code>/<code>kho</code> · <code>tir</code> · <code>mordad</code>/<code>mor</code> · <code>shahrivar</code>/<code>sha</code> · <code>mehr</code>/<code>meh</code> · <code>aban</code>/<code>aba</code> · <code>azar</code>/<code>aza</code> · <code>dey</code>/<code>dai</code> · <code>bahman</code>/<code>bah</code> · <code>esfand</code>/<code>esf</code> (یا <code>فروردین</code> تا <code>اسفند</code>)",
  "• ماه‌های میلادی: <code>jan</code> · <code>feb</code> · <code>mar</code> · <code>apr</code> · <code>may</code> · <code>jun</code> · <code>jul</code> · <code>aug</code> · <code>sep</code>/<code>sept</code> · <code>oct</code> · <code>nov</code> · <code>dec</code> (نام کامل یا فارسی مثل <code>دسامبر</code>)",
];

const HELP_WORDS = new Set(["help", "h", "?", "-h", "--help", "راهنما"]);
export const isDateTimeHelpQuery = (raw) => HELP_WORDS.has(latinDigits(String(raw || "")).trim().toLowerCase());

export function buildTimeHelpSpec(replyTo = null) {
  return replyTextSpec(TIME_HELP_LINES, { replyTo });
}

export function buildDateHelpSpec(replyTo = null) {
  return replyTextSpec(DATE_HELP_LINES, { replyTo });
}

export function buildDateSpec(nowMs = Date.now(), replyTo = null) {
  const today = currentTehranParts(nowMs);
  const teh = zonedParts("Asia/Tehran", nowMs);
  const d = new Date(Date.UTC(today.gy, today.gm - 1, today.gd));
  const dow = d.getUTCDay();
  const jalaliIso = `${today.jy}/${String(today.jm).padStart(2, "0")}/${String(today.jd).padStart(2, "0")}`;
  const gregIso = `${today.gy}-${String(today.gm).padStart(2, "0")}-${String(today.gd).padStart(2, "0")}`;
  const jalaliNamed = `${today.jd} ${MONTHS_FA[today.jm - 1]} ${today.jy} (${WEEKDAYS_FA[dow]})`;
  const gregNamed = `${WEEKDAYS_EN[dow]}, ${today.gd} ${GREG_MONTHS_EN[today.gm - 1]} ${today.gy}`;
  return replyTextSpec(
    [
      `📅 <b>امروز (شمسی):</b> <code>${escapeHtml(jalaliIso)}</code> · ${escapeHtml(jalaliNamed)}`,
      `🗓 <b>میلادی:</b> <code>${escapeHtml(gregIso)}</code> · ${escapeHtml(gregNamed)}`,
      `🕒 <b>ساعت تهران:</b> <code>${escapeHtml(teh.hhmm)}</code>`,
    ],
    { replyTo }
  );
}

export function buildTimeSpec(query = "", nowMs = Date.now(), replyTo = null) {
  if (isDateTimeHelpQuery(query)) return buildTimeHelpSpec(replyTo);

  const teh = zonedParts("Asia/Tehran", nowMs);
  const tehOffset = teh.offsetMin;
  const tehDay = tehranDayUtc(nowMs);
  const target = resolveZonesTarget(query);

  if (String(query || "").trim()) {
    if (target) {
      const rows = target.zones.map((z) => formatZoneRow(z.label, z.zone, nowMs, tehOffset, tehDay).row);
      return tableSpec({ title: "", headers: ["منطقه / شهر", "ساعت", "اختلاف با تهران"], rows, rtl: true, replyTo });
    }
    return replyTextSpec(
      [`کشور یا منطقه «<b>${escapeHtml(query.trim())}</b>» پیدا نشد. برای لیست کامل <code>/time help</code> را بزنید.`],
      { replyTo }
    );
  }

  // Group up to 3 cities per live offset and sort negatives on top -> Tehran (0) -> positives below.
  const groups = new Map();
  for (const city of WORLD_CITIES) {
    const z = zonedParts(city.zone, nowMs);
    const diffMin = z.offsetMin - tehOffset;
    if (diffMin === 0) continue;
    let g = groups.get(diffMin);
    if (!g) {
      const dayShift = Math.round((z.dayUtc - tehDay) / 86400000);
      const dayTag = dayShift < 0 ? " (دیروز)" : dayShift > 0 ? " (فردا)" : "";
      g = { diffMin, timeCol: `${z.hhmm}${dayTag}`, names: [] };
      groups.set(diffMin, g);
    }
    if (g.names.length < 3 && !g.names.includes(city.fa)) {
      g.names.push(city.fa);
    }
  }
  const toRow = (g) => [escapeHtml(g.names.join(" · ")), g.timeCol, formatTehranDiff(g.diffMin)];
  const vals = [...groups.values()];
  const rows = [
    ...vals.filter((x) => x.diffMin < 0).sort((a, b) => a.diffMin - b.diffMin).map(toRow),
    ["تهران", teh.hhmm, "0"],
    ...vals.filter((x) => x.diffMin > 0).sort((a, b) => a.diffMin - b.diffMin).map(toRow),
  ];

  return tableSpec({ title: "", headers: ["شهرها", "ساعت", "اختلاف با تهران"], rows, rtl: true, replyTo });
}

function daySuffixInTehran(instMs, refDayUtc) {
  const t = zonedParts("Asia/Tehran", instMs);
  const shift = Math.round((t.dayUtc - refDayUtc) / 86400000);
  if (shift < 0) return " (دیروز)";
  if (shift > 0) return " (فردا)";
  return "";
}

function jalaliStampAt(instMs) {
  const t = zonedParts("Asia/Tehran", instMs);
  const [jy, jm, jd] = gregorianToJalali(t.year, t.month, t.day);
  return {
    hhmm: t.hhmm,
    iso: `${jy}/${String(jm).padStart(2, "0")}/${String(jd).padStart(2, "0")}`,
    named: `${jd} ${MONTHS_FA[jm - 1]} ${jy}`,
  };
}

function gregStampAt(instMs, zone) {
  const z = zonedParts(zone, instMs);
  const iso = `${z.year}-${String(z.month).padStart(2, "0")}-${String(z.day).padStart(2, "0")}`;
  return { hhmm: z.hhmm, iso, named: `${z.day} ${GREG_MONTHS_EN[z.month - 1]} ${z.year}` };
}

export function buildCvtSpec(rawArgs, nowMs = Date.now(), replyTo = null) {
  const { time, target } = extractTimeZoneDate(rawArgs, { allowBareHour: true, nowMs });
  if (!time || !target) {
    return replyTextSpec(
      ["استفاده: <code>/cvt 13:45 us</code> یا <code>/cvt 13:45 et</code> (تبدیل ساعت مبدا به وقت تهران)"],
      { replyTo }
    );
  }
  const tehToday = zonedParts("Asia/Tehran", nowMs).dayUtc;
  if (target.zones.length === 1) {
    const zInfo = target.zones[0];
    const srcNow = zonedParts(zInfo.zone, nowMs);
    const utcMs = zonedWallToUtcMs(srcNow.year, srcNow.month, srcNow.day, time.hour, time.minute, zInfo.zone);
    const tehAt = zonedParts("Asia/Tehran", utcMs);
    const diffStr = formatTehranDiff(tehAt.offsetMin - srcNow.offsetMin);
    const srcClock = `${String(time.hour).padStart(2, "0")}:${String(time.minute).padStart(2, "0")}`;
    return replyTextSpec(
      [
        `🕒 <b>${escapeHtml(srcClock)} ${escapeHtml(zInfo.label)}</b> → <b><code>${escapeHtml(tehAt.hhmm)}</code> تهران${escapeHtml(daySuffixInTehran(utcMs, tehToday))}</b>`,
        `⏱ <b>فاصله تا الان:</b> ${escapeHtml(formatRelativeMs(utcMs, nowMs))} (اختلاف ${escapeHtml(diffStr)})`,
      ],
      { replyTo }
    );
  }
  const rows = target.zones.map((zInfo) => {
    const srcNow = zonedParts(zInfo.zone, nowMs);
    const utcMs = zonedWallToUtcMs(srcNow.year, srcNow.month, srcNow.day, time.hour, time.minute, zInfo.zone);
    const tehAt = zonedParts("Asia/Tehran", utcMs);
    return [escapeHtml(zInfo.label), `${tehAt.hhmm}${daySuffixInTehran(utcMs, tehToday)}`, formatRelativeMs(utcMs, nowMs)];
  });
  return tableSpec({ title: "", headers: ["منطقه مبدا", "ساعت تهران", "فاصله تا الان"], rows, rtl: true, replyTo });
}

export function buildCvttSpec(rawArgs, nowMs = Date.now(), replyTo = null) {
  const { time, target } = extractTimeZoneDate(rawArgs, { allowBareHour: true, nowMs });
  if (!time || !target) {
    return replyTextSpec(
      ["استفاده: <code>/cvtt 10:45 us</code> یا <code>/cvtt 10:45 uk</code> (تبدیل ساعت تهران به کشور/منطقه مقصد)"],
      { replyTo }
    );
  }
  const tehNow = zonedParts("Asia/Tehran", nowMs);
  const utcMs = zonedWallToUtcMs(tehNow.year, tehNow.month, tehNow.day, time.hour, time.minute, "Asia/Tehran");
  const rel = formatRelativeMs(utcMs, nowMs);

  if (target.zones.length === 1) {
    const zInfo = target.zones[0];
    const dst = zonedParts(zInfo.zone, utcMs);
    const shift = Math.round((dst.dayUtc - tehNow.dayUtc) / 86400000);
    const dayTag = shift < 0 ? " (دیروز)" : shift > 0 ? " (فردا)" : "";
    const diffStr = formatTehranDiff(dst.offsetMin - tehNow.offsetMin);
    return replyTextSpec(
      [
        `🕒 <b>${escapeHtml(String(time.hour).padStart(2, "0"))}:${String(time.minute).padStart(2, "0")} تهران</b> → <b><code>${escapeHtml(dst.hhmm)}</code> ${escapeHtml(zInfo.label)}${escapeHtml(dayTag)}</b>`,
        `⏱ <b>اختلاف با تهران:</b> ${escapeHtml(diffStr)} · ${escapeHtml(rel)}`,
      ],
      { replyTo }
    );
  }
  const rows = target.zones.map((zInfo) => {
    const dst = zonedParts(zInfo.zone, utcMs);
    const shift = Math.round((dst.dayUtc - tehNow.dayUtc) / 86400000);
    const dayTag = shift < 0 ? " (دیروز)" : shift > 0 ? " (فردا)" : "";
    return [escapeHtml(zInfo.label), `${dst.hhmm}${dayTag}`, formatTehranDiff(dst.offsetMin - tehNow.offsetMin)];
  });
  return tableSpec({ title: "", headers: ["منطقه مقصد", "ساعت مقصد", "اختلاف با تهران"], rows, rtl: true, replyTo });
}

export function buildCvdtSpec(rawArgs, nowMs = Date.now(), replyTo = null) {
  const { time, target, parsedDate, rawDateTokens } = extractTimeZoneDate(rawArgs, { allowBareHour: false, nowMs });
  if (!time || !target || (rawDateTokens.length > 0 && !parsedDate)) {
    return replyTextSpec(
      ["استفاده: <code>/cvdt 14:34 et 12 dec 26</code> (تبدیل تاریخ و ساعت مبدا به شمسی و وقت تهران)"],
      { replyTo }
    );
  }

  if (target.zones.length === 1) {
    const zInfo = target.zones[0];
    const base = parsedDate || zonedParts(zInfo.zone, nowMs);
    const gy = parsedDate ? parsedDate.gy : base.year;
    const gm = parsedDate ? parsedDate.gm : base.month;
    const gd = parsedDate ? parsedDate.gd : base.day;
    const utcMs = zonedWallToUtcMs(gy, gm, gd, time.hour, time.minute, zInfo.zone);
    const j = jalaliStampAt(utcMs);
    const rel = formatRelativeMs(utcMs, nowMs);
    const srcClock = `${String(time.hour).padStart(2, "0")}:${String(time.minute).padStart(2, "0")}`;
    return replyTextSpec(
      [
        `🕒 <b>${escapeHtml(srcClock)} ${escapeHtml(zInfo.label)}</b> → <b><code>${escapeHtml(j.hhmm)}</code> تهران</b>`,
        `📅 <b>تاریخ شمسی:</b> <code>${escapeHtml(j.iso)}</code> · ${escapeHtml(j.named)}`,
        `⏱ <b>فاصله تا الان:</b> ${escapeHtml(rel)}`,
      ],
      { replyTo }
    );
  }

  const rows = target.zones.map((zInfo) => {
    const base = parsedDate || zonedParts(zInfo.zone, nowMs);
    const gy = parsedDate ? parsedDate.gy : base.year;
    const gm = parsedDate ? parsedDate.gm : base.month;
    const gd = parsedDate ? parsedDate.gd : base.day;
    const utcMs = zonedWallToUtcMs(gy, gm, gd, time.hour, time.minute, zInfo.zone);
    const j = jalaliStampAt(utcMs);
    return [escapeHtml(zInfo.label), `${j.hhmm} · ${j.iso}`, formatRelativeMs(utcMs, nowMs)];
  });
  return tableSpec({ title: "", headers: ["منطقه مبدا", "تهران و شمسی", "فاصله تا الان"], rows, rtl: true, replyTo });
}

export function buildCvdtiSpec(rawArgs, nowMs = Date.now(), replyTo = null) {
  const { time, target, parsedDate, rawDateTokens } = extractTimeZoneDate(rawArgs, { allowBareHour: false, nowMs });
  if (!time || !target || (rawDateTokens.length > 0 && !parsedDate)) {
    return replyTextSpec(
      ["استفاده: <code>/cvdti us 14:35 12 azar 1405</code> (تبدیل تاریخ شمسی و ساعت تهران به کشور/منطقه مقصد)"],
      { replyTo }
    );
  }

  const tehNow = zonedParts("Asia/Tehran", nowMs);
  const gy = parsedDate ? parsedDate.gy : tehNow.year;
  const gm = parsedDate ? parsedDate.gm : tehNow.month;
  const gd = parsedDate ? parsedDate.gd : tehNow.day;
  const utcMs = zonedWallToUtcMs(gy, gm, gd, time.hour, time.minute, "Asia/Tehran");
  const rel = formatRelativeMs(utcMs, nowMs);

  if (target.zones.length === 1) {
    const zInfo = target.zones[0];
    const g = gregStampAt(utcMs, zInfo.zone);
    return replyTextSpec(
      [
        `🕒 <b>${escapeHtml(zInfo.label)}:</b> <code>${escapeHtml(g.hhmm)}</code>`,
        `🗓 <b>تاریخ میلادی:</b> <code>${escapeHtml(g.iso)}</code> · ${escapeHtml(g.named)}`,
        `⏱ <b>فاصله تا الان:</b> ${escapeHtml(rel)}`,
      ],
      { replyTo }
    );
  }

  const rows = target.zones.map((zInfo) => {
    const g = gregStampAt(utcMs, zInfo.zone);
    return [escapeHtml(zInfo.label), g.hhmm, g.iso];
  });
  return tableSpec({ title: "", headers: ["منطقه مقصد", "ساعت", "تاریخ میلادی"], rows, rtl: true, notes: [`<i>فاصله تا الان: ${escapeHtml(rel)}</i>`], replyTo });
}
