import { escapeHtml } from "../../util.js";
import { makeMessageSpec, replyTextSpec, tableSpec } from "../../platforms/telegram/message.js";
import { CATEGORY_BY_ID, ITEM_BY_ID, PRICE_CATEGORIES, SOURCES } from "./catalog.js";
import { PRICE_DIFF_STEPS, deltaFromPct, tehranStamp, validNumber } from "./time.js";

function roundCompact(absVal) {
  return absVal >= 100 || Number.isInteger(absVal)
    ? Math.round(absVal).toLocaleString("en-US")
    : Number(absVal.toFixed(1)).toLocaleString("en-US");
}

function formatCompactParts(n, { allowKb = false } = {}) {
  if (!validNumber(n)) return null;
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (allowKb && abs >= 1e12) return { num: `${sign}${roundCompact(abs / 1e12)}`, mag: "KB" };
  if (abs >= 1e9) return { num: `${sign}${roundCompact(abs / 1e9)}`, mag: "B" };
  if (abs >= 1e6) return { num: `${sign}${Number((abs / 1e6).toFixed(1)).toLocaleString("en-US")}`, mag: "M" };
  if (abs >= 1e3) return { num: `${sign}${Number((abs / 1e3).toFixed(1)).toLocaleString("en-US")}`, mag: "K" };
  if (abs >= 100) return { num: `${sign}${Math.round(abs).toLocaleString("en-US")}`, mag: "" };
  return { num: `${sign}${Number(abs.toFixed(2)).toLocaleString("en-US")}`, mag: "" };
}

export function formatCompactNumber(n) {
  const parts = formatCompactParts(n);
  return parts ? `${parts.num}${parts.mag}` : "-";
}

export function formatCompactWithUnit(n, unit, lang = "en", { tomanWord = false } = {}) {
  const parts = formatCompactParts(n, { allowKb: unit === "toman" });
  if (!parts) return "-";
  const { num, mag } = parts;
  if (!mag) return `${num}${unitSuffix(unit, lang, { tomanWord })}`;
  if (unit === "toman" && tomanWord && lang === "fa") return `${num}${mag} تومان`;
  const sym = unitSuffix(unit, lang, { tomanWord }).trim();
  return `${num}${mag}${sym}`;
}

export function formatExactNumber(n, { decimals } = {}) {
  if (!validNumber(n)) return "-";
  const digits = decimals ?? (Math.abs(n) >= 100 ? 0 : Math.abs(n) >= 1 ? 2 : 4);
  return Number(n).toLocaleString("en-US", {
    minimumFractionDigits: decimals ?? 0,
    maximumFractionDigits: digits,
  });
}

const RTL_CHAR_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

export function unitSuffix(unit, lang = "en", { tomanWord = false } = {}) {
  if (unit === "toman") return tomanWord && lang === "fa" ? " تومان" : "T";
  if (unit === "usd") return "$";
  if (unit === "pt") return "pt";
  return "";
}

export function formatMcapSuffix(snap, lang = "fa", { tomanWord = false } = {}) {
  if (!snap || !validNumber(snap.mcap) || snap.mcap <= 0) return "";
  return formatCompactWithUnit(snap.mcap, snap.mcapUnit || "usd", lang, { tomanWord });
}

export function formatPriceCell(snap, lang = "fa", { compact = false, showMcap = false, tomanWord = false } = {}) {
  if (!snap || !validNumber(snap.price)) return "-";
  const num = compact ? formatCompactNumber(snap.price) : formatExactNumber(snap.price);
  const base = `${num}${unitSuffix(snap.unit, lang, { tomanWord })}`;
  const mcapText = showMcap ? formatMcapSuffix(snap, lang, { tomanWord }) : "";
  if (!mcapText) return base;
  if (lang !== "fa") return `${base} · ${mcapText}`;
  const baseRtl = RTL_CHAR_RE.test(base);
  const mcapRtl = RTL_CHAR_RE.test(mcapText);
  const safeBase = baseRtl ? base : `\u200E${base}\u200E`;
  const safeMcap = mcapRtl ? mcapText : `\u200E${mcapText}\u200E`;
  return `${safeBase} \u200F· ${safeMcap}`;
}

function formatDiffCell(snap, stepKey, lang = "en") {
  const pct = snap?.[stepKey];
  if (!validNumber(pct)) return "-";
  const sign = pct > 0 ? "+" : "";
  const pctStr = `${sign}${pct.toFixed(1)}%`;

  const stockMcap = validNumber(snap.mcap) && snap.mcap > 0 ? snap.mcap : snap.mcapRef;
  if (snap.cat === "stock" && validNumber(stockMcap)) {
    const mcapDelta = stockMcap * (pct / 100);
    const mcapStr = `${mcapDelta >= 0 ? "+" : ""}${formatCompactWithUnit(mcapDelta, snap.mcapUnit || "usd", lang)}`;
    return `${pctStr} · ${mcapStr}`;
  }

  const delta = deltaFromPct(snap.price, pct);
  if (!validNumber(delta)) return pctStr;
  const deltaStr = `${delta >= 0 ? "+" : ""}${formatCompactWithUnit(delta, snap.unit, lang)}`;
  return `${pctStr} · ${deltaStr}`;
}

export function formatPriceTables(snaps, nowMs, { lang = "fa", showDiffs = false, catId = null, replyTo = null } = {}) {
  const byCat = new Map();
  for (const snap of snaps) {
    if (!validNumber(snap?.price)) continue;
    if (!byCat.has(snap.cat)) byCat.set(snap.cat, []);
    byCat.get(snap.cat).push(snap);
  }

  const order = catId ? [CATEGORY_BY_ID.get(catId)].filter(Boolean) : PRICE_CATEGORIES.filter((c) => byCat.has(c.id));
  const rtl = lang === "fa";
  const specs = [];

  for (const cat of order) {
    const list = byCat.get(cat.id) || [];
    if (list.length === 0) continue;

    const isStock = cat.id === "stock";
    if (!showDiffs) {
      const headers = isStock
        ? (rtl ? ["نام", "شاخص", "ارزش بازار", "منبع", "زمان"] : ["Name", "Index", "Market Cap", "Src", "Time"])
        : (rtl ? ["نام", "قیمت", "منبع", "زمان"] : ["Name", "Price", "Src", "Time"]);
      const rows = list.map((s) =>
        isStock
          ? [
              escapeHtml(rtl ? s.fa : s.en),
              escapeHtml(formatPriceCell(s, lang, { showMcap: false })),
              escapeHtml(formatMcapSuffix(s, lang) || "-"),
              escapeHtml(SOURCES[s.source]?.short || s.source || "-"),
              escapeHtml(s.time || "-"),
            ]
          : [
              escapeHtml(rtl ? s.fa : s.en),
              escapeHtml(formatPriceCell(s, lang)),
              escapeHtml(SOURCES[s.source]?.short || s.source || "-"),
              escapeHtml(s.time || "-"),
            ]
      );
      specs.push(tableSpec({ title: "", headers, rows, rtl, replyTo: specs.length === 0 ? replyTo : null }));
    } else {
      const headers = [
        rtl ? "نام" : "Name",
        ...(isStock ? [rtl ? "شاخص" : "Index", rtl ? "ارزش بازار" : "Market Cap"] : [rtl ? "قیمت" : "Price"]),
        ...PRICE_DIFF_STEPS.map((st) => st.label),
        rtl ? "منبع" : "Src",
      ];
      const rows = list.map((s) => [
        escapeHtml(rtl ? s.fa : s.en),
        ...(isStock
          ? [escapeHtml(formatPriceCell(s, lang, { showMcap: false })), escapeHtml(formatMcapSuffix(s, lang) || "-")]
          : [escapeHtml(formatPriceCell(s, lang))]),
        ...PRICE_DIFF_STEPS.map((st) => escapeHtml(formatDiffCell(s, st.key, lang))),
        escapeHtml(SOURCES[s.source]?.short || s.source || "-"),
      ]);
      specs.push(tableSpec({ title: "", headers, rows, rtl, replyTo: specs.length === 0 ? replyTo : null }));
    }
  }

  return specs;
}

export function buildPriceDashboardPayload(snaps, nowMs, { lang = "en", theme = "dark" } = {}) {
  const byId = new Map(snaps.map((s) => [s.id, s]));
  const pickIds = (ids) => ids.map((id) => byId.get(id)).filter((s) => s && validNumber(s.price));

  const formatTile = (s) => ({
    id: s.id,
    name: lang === "fa" ? s.fa : s.en,
    short: s.id.toUpperCase(),
    price: formatPriceCell(s, lang, { compact: s.price >= 1_000_000 }),
    exactPrice: formatPriceCell(s, lang, { compact: false }),
    source: SOURCES[s.source]?.short || s.source || "",
    d1h: validNumber(s.d1h) ? Number(s.d1h.toFixed(2)) : null,
    d24h: validNumber(s.d24h) ? Number(s.d24h.toFixed(2)) : null,
    d7d: validNumber(s.d7d) ? Number(s.d7d.toFixed(2)) : null,
    d1m: validNumber(s.d1m) ? Number(s.d1m.toFixed(2)) : null,
    d1y: validNumber(s.d1y) ? Number(s.d1y.toFixed(2)) : null,
    delta24Text: formatDiffCell(s, "d24h", lang),
  });

  const sections = [
    { title: lang === "fa" ? "ارز و یورو" : "Currencies", items: pickIds(["usd", "eur", "gbp", "cny", "nimausd", "sanadusd"]).map(formatTile) },
    { title: lang === "fa" ? "طلا و سکه" : "Gold & Coins", items: pickIds(["gold18", "gold24", "coin_emami", "coin_bahar", "coin_nim", "coin_rob", "coin_gerami", "oz"]).map(formatTile) },
    { title: lang === "fa" ? "رمزارز" : "Crypto", items: pickIds(["usdt", "usdc", "btc", "eth", "bnb", "sol"]).map(formatTile) },
    { title: lang === "fa" ? "نفت و انرژی" : "Energy", items: pickIds(["brent", "wti", "natgas", "us_gas"]).map(formatTile) },
    { title: lang === "fa" ? "بورس ایران و جهان" : "Stock Markets", items: pickIds(["tedpix", "spx", "ndx", "dji"]).map(formatTile) },
  ].filter((sec) => sec.items.length > 0);

  return {
    theme,
    lang,
    title: lang === "fa" ? "داشبورد لحظه‌ای بازار" : "Market Pulse Dashboard",
    subtitle: tehranStamp(nowMs, lang),
    sections,
  };
}

export function formatAlertDuration(elapsedMs) {
  if (!validNumber(elapsedMs) || elapsedMs < 0) return "-";
  const totalMin = Math.round(elapsedMs / 60_000);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  return `${days}d:${hours}h:${mins}m`;
}

function isStockEvent(ev) {
  return ev?.snap?.cat === "stock" || ev?.snap?.unit === "pt" || ITEM_BY_ID.get(ev?.itemId)?.cat === "stock";
}

function buildAlertTablesSpec(events, rtl, getHeaders, mapRow) {
  const priceEvents = events.filter((ev) => !isStockEvent(ev));
  const stockEvents = events.filter((ev) => isStockEvent(ev));
  const groups = [];
  if (priceEvents.length > 0) groups.push({ isStock: false, list: priceEvents });
  if (stockEvents.length > 0) groups.push({ isStock: true, list: stockEvents });
  const sections = groups.map(({ isStock, list }) => ({
    type: "table",
    headers: getHeaders(isStock, rtl),
    rows: list.map(mapRow),
    rtl,
  }));
  return makeMessageSpec({ sections });
}

export function formatAlertNotification(events, _nowMs, { lang = "fa" } = {}) {
  const rtl = lang === "fa";
  const getHeaders = (isStock, isRtl) =>
    isStock
      ? (isRtl ? ["هشدار شاخص", "شاخص", "تغییر", "درصد", "شاخص قبلی", "مدت"] : ["Index alert", "Index", "Change", "%", "Before", "Duration"])
      : (isRtl ? ["هشدار قیمت", "قیمت", "تغییر", "درصد", "قیمت قبلی", "مدت"] : ["Price alert", "Price", "Change", "%", "Before", "Duration"]);
  return buildAlertTablesSpec(events, rtl, getHeaders, (ev) => {
    const name = `<b>${escapeHtml(rtl ? ev.fa : ev.en)}</b>`;
    const price = ev.snap?.price;
    const prev = validNumber(ev.prevPrice) ? ev.prevPrice : price;
    const diff = validNumber(price) && validNumber(prev) ? price - prev : 0;
    const pct = validNumber(prev) && prev > 0 ? (diff / prev) * 100 : 0;
    const suffix = unitSuffix(ev.snap?.unit, lang);
    const diffStr =
      ev.stepKind === "mcap" && validNumber(ev.mcapDelta)
        ? `${ev.mcapDelta < 0 ? "" : "+"}${formatCompactWithUnit(ev.mcapDelta, ev.snap?.mcapUnit || "usd", lang)}`
        : `${diff < 0 ? "-" : "+"}${formatExactNumber(Math.abs(diff))}${suffix}`;
    const pctStr = `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`;
    const prevStr = `${formatExactNumber(prev)}${suffix}`;
    const durStr = formatAlertDuration(ev.elapsedMs);
    return [name, escapeHtml(formatPriceCell(ev.snap, lang)), escapeHtml(diffStr), escapeHtml(pctStr), escapeHtml(prevStr), escapeHtml(durStr)];
  });
}

export function formatTargetAlertNotification(events, _nowMs, { lang = "fa" } = {}) {
  const rtl = lang === "fa";
  const getHeaders = (isStock, isRtl) =>
    isStock
      ? (isRtl ? ["هشدار هدف", "شاخص", "هدف", "مدت"] : ["Target alert", "Index", "Target", "Duration"])
      : (isRtl ? ["هشدار هدف", "قیمت", "هدف", "مدت"] : ["Target alert", "Price", "Target", "Duration"]);
  return buildAlertTablesSpec(events, rtl, getHeaders, (ev) => {
    const icon = ev.dir === "above" ? "🔺" : "🔻";
    const name = `${icon} <b>${escapeHtml(rtl ? ev.fa : ev.en)}</b>`;
    const val = escapeHtml(formatPriceCell(ev.snap, lang));
    const goal = `${ev.dir === "above" ? "≥" : "≤"} ${formatExactNumber(ev.target)}${unitSuffix(ev.snap?.unit, lang)}`;
    const durStr = formatAlertDuration(ev.elapsedMs);
    return [name, val, escapeHtml(goal), escapeHtml(durStr)];
  });
}
