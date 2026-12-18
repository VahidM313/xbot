export const SOURCES = {
  tgju: { id: "tgju", short: "tgju" },
  isig: { id: "isig", short: "isig" },
  alch: { id: "alch", short: "alch" },
  yh: { id: "yh", short: "yh" },
  aaa: { id: "aaa", short: "aaa" },
};

export const PRICE_CATEGORIES = [
  { id: "us", fa: "ارز و یورو", en: "Currencies", main: true },
  { id: "ir", fa: "نرخ رسمی و نیما", en: "Official Rates", main: false },
  { id: "crypto", fa: "رمزارز", en: "Crypto", main: true },
  { id: "gold", fa: "طلا و سکه", en: "Gold & Coins", main: true },
  { id: "oil", fa: "نفت و انرژی", en: "Energy", main: false },
  { id: "stock", fa: "بورس ایران و جهان", en: "Stock Markets", main: true },
];

export const DEFAULT_MAIN_CATEGORIES = PRICE_CATEGORIES.filter((c) => c.main).map((c) => c.id);

export const PRICE_ITEMS = [
  // Currencies (Toman)
  { id: "usd", cat: "us", fa: "دلار آمریکا", en: "US Dollar", unit: "toman", sources: { tgju: "price_dollar_rl", isig: "currency:usdollar", alch: "c.usd" }, pref: "tgju", aliases: ["dollar", "دلار", "دلار آمریکا", "d", "$", "usdtoman"] },
  { id: "eur", cat: "us", fa: "یورو", en: "Euro", unit: "toman", sources: { tgju: "price_eur", isig: "currency:euro", alch: "c.eur" }, pref: "tgju", aliases: ["euro", "یورو"] },
  { id: "gbp", cat: "us", fa: "پوند انگلیس", en: "British Pound", unit: "toman", sources: { tgju: "price_gbp", isig: "currency:gbpound", alch: "c.gbp" }, pref: "tgju", aliases: ["pound", "پوند"] },
  { id: "cny", cat: "us", fa: "یوان چین", en: "Chinese Yuan", unit: "toman", sources: { tgju: "price_cny", isig: "currency:chinayuan", alch: "c.cny" }, pref: "tgju", aliases: ["yuan", "یوان", "rmb"] },

  // Official / Nima (Toman)
  { id: "nimausd", cat: "ir", fa: "دلار نیما", en: "Nima USD", unit: "toman", sources: { alch: "c.nima", tgju: "nima_buy_usd" }, pref: "alch", aliases: ["nima", "نیما", "دلار نیما"] },
  { id: "sanadusd", cat: "ir", fa: "دلار سنا", en: "Sana USD", unit: "toman", sources: { tgju: "sana_buy_usd" }, pref: "tgju", aliases: ["sana", "سنا", "دلار سنا"] },

  // Crypto
  { id: "usdt", cat: "crypto", fa: "تتر", en: "Tether", unit: "toman", sources: { tgju: "crypto-tether-irr", isig: "tether:tether", alch: "x.usdt" }, pref: "isig", aliases: ["tether", "تتر"] },
  { id: "usdc", cat: "crypto", fa: "یواس‌دی کوین", en: "USD Coin", unit: "toman", sources: { tgju: "crypto-usd-coin-irr", isig: "tether:usd-coin" }, pref: "isig", aliases: ["usdcoin", "یواس‌دی کوین", "یواس دی کوین", "یو اس دی کوین"] },
  { id: "btc", cat: "crypto", fa: "بیت‌کوین", en: "Bitcoin", unit: "usd", sources: { isig: "crypto:bitcoin", tgju: "crypto-bitcoin", alch: "xu.btc" }, pref: "isig", aliases: ["bitcoin", "بیت کوین", "بیتکوین"] },
  { id: "eth", cat: "crypto", fa: "اتریوم", en: "Ethereum", unit: "usd", sources: { isig: "crypto:ethereum", tgju: "crypto-ethereum", alch: "xu.eth" }, pref: "isig", aliases: ["ethereum", "اتریوم"] },
  { id: "bnb", cat: "crypto", fa: "بی‌ان‌بی", en: "BNB", unit: "usd", sources: { isig: "crypto:binance-coin", tgju: "crypto-binance-coin", alch: "xu.bnb" }, pref: "isig", aliases: ["binance", "binance coin", "بایننس", "بی ان بی"] },
  { id: "sol", cat: "crypto", fa: "سولانا", en: "Solana", unit: "usd", sources: { isig: "crypto:solana", tgju: "crypto-solana", alch: "xu.sol" }, pref: "isig", aliases: ["solana", "سولانا"] },
  { id: "xrp", cat: "crypto", fa: "ریپل", en: "XRP", unit: "usd", sources: { isig: "crypto:xrp", tgju: "crypto-ripple", alch: "xu.xrp" }, pref: "isig", aliases: ["ripple", "ریپل"] },
  { id: "trx", cat: "crypto", fa: "ترون", en: "TRON", unit: "usd", sources: { isig: "crypto:tron", tgju: "crypto-tron", alch: "xu.trx" }, pref: "isig", aliases: ["tron", "ترون"] },
  { id: "pol", cat: "crypto", fa: "پالیگان", en: "Polygon (POL)", unit: "usd", sources: { isig: "crypto:polygon-prev-matic" }, pref: "isig", aliases: ["polygon", "matic", "پالیگان", "پلیگان", "متیک"] },
  { id: "doge", cat: "crypto", fa: "دوج‌کوین", en: "Dogecoin", unit: "usd", sources: { isig: "crypto:dogecoin", tgju: "crypto-dogecoin", alch: "xu.doge" }, pref: "isig", aliases: ["dogecoin", "دوج", "دوج کوین", "دوجکوین"] },

  // Gold & Coins
  { id: "gold18", cat: "gold", fa: "طلای ۱۸ عیار", en: "Gold 18K (g)", unit: "toman", sources: { tgju: "geram18", isig: "gold:geram18", alch: "g.18ayar" }, pref: "tgju", aliases: ["18g", "g18", "18k", "طلا 18", "طلای 18", "طلای 18 عیار", "گرم طلا"] },
  { id: "gold24", cat: "gold", fa: "طلای ۲۴ عیار", en: "Gold 24K (g)", unit: "toman", sources: { tgju: "geram24", isig: "gold:geram24" }, pref: "tgju", aliases: ["24g", "g24", "24k", "طلا 24", "طلای 24", "طلای 24 عیار", "gram"] },
  { id: "coin_emami", cat: "gold", fa: "سکه امامی", en: "Emami Coin", unit: "toman", sources: { tgju: "sekee", isig: "coin:sekeemam", alch: "g.sekkeh" }, pref: "tgju", aliases: ["emami", "سکه", "سکه امامی", "امامی"] },
  { id: "coin_bahar", cat: "gold", fa: "سکه بهار آزادی", en: "Bahar Azadi", unit: "toman", sources: { tgju: "sekeb", isig: "coin:sekebaharazadi", alch: "g.bahar" }, pref: "tgju", aliases: ["bahar", "سکه بهار", "بهار آزادی", "بهار"] },
  { id: "coin_nim", cat: "gold", fa: "نیم سکه", en: "Half Coin", unit: "toman", sources: { tgju: "nim", isig: "coin:nim", alch: "g.nim" }, pref: "tgju", aliases: ["nim", "نیم", "نیم سکه"] },
  { id: "coin_rob", cat: "gold", fa: "ربع سکه", en: "Quarter Coin", unit: "toman", sources: { tgju: "rob", isig: "coin:rob", alch: "g.rob" }, pref: "tgju", aliases: ["rob", "ربع", "ربع سکه"] },
  { id: "coin_gerami", cat: "gold", fa: "سکه گرمی", en: "Gram Coin", unit: "toman", sources: { tgju: "gerami", isig: "coin:gerami", alch: "g.sek" }, pref: "tgju", aliases: ["gerami", "گرمی", "سکه گرمی"] },
  { id: "oz", cat: "gold", fa: "انس جهانی طلا", en: "Gold Oz", unit: "usd", supplyOz: 6_953_000_000, mcapUnit: "usd", sources: { tgju: "ons", isig: "ounce:gold", alch: "g.usd_xau" }, pref: "tgju", aliases: ["ons", "ounce", "xau", "اونس", "انس", "انس طلا", "انس جهانی طلا"] },
  { id: "silver1g", cat: "gold", fa: "نقره ۱ گرم", en: "Silver 1g", unit: "toman", sources: { tgju: "silver_999" }, pref: "tgju", aliases: ["silver", "silver1g", "silver 1g", "g999", "999", "نقره", "نقره 1 گرم", "نقره ۱ گرم", "گرم نقره"] },
  { id: "silver_oz", cat: "gold", fa: "انس جهانی نقره", en: "Silver Oz", unit: "usd", supplyOz: 56_296_000_000, mcapUnit: "usd", sources: { tgju: "silver", isig: "ounce:silver" }, pref: "tgju", aliases: ["silver_oz", "silveroz", "xag", "silver oz", "انس نقره", "انس جهانی نقره", "اونس نقره"] },

  // Energy
  { id: "brent", cat: "oil", fa: "نفت برنت", en: "Brent Crude", unit: "usd", sources: { yh: "BZ=F", isig: "market:brent-oil", alch: "m.brent-oil" }, pref: "yh", aliases: ["برنت", "نفت برنت"] },
  { id: "wti", cat: "oil", fa: "نفت WTI", en: "WTI Crude", unit: "usd", sources: { yh: "CL=F", isig: "market:crude-oil", alch: "page:energy/wti-oil" }, pref: "yh", aliases: ["نفت وست تگزاس"] },
  { id: "natgas", cat: "oil", fa: "گاز طبیعی", en: "Natural Gas", unit: "usd", sources: { yh: "NG=F", isig: "market:henry-hub-natural-gas" }, pref: "yh", aliases: ["gas", "گاز", "گاز طبیعی"] },
  {
    id: "us_gas",
    cat: "oil",
    fa: "بنزین آمریکا (گالن)",
    en: "US Gas (gal)",
    unit: "usd",
    sources: { aaa: "regular" },
    pref: "aaa",
    aliases: [
      "gasoline",
      "us gas",
      "us gasoline",
      "بنزین",
      "بنزین امریکا",
      "بنزین آمریکا",
      "میانگین بنزین",
      "میانگین بنزین امریکا",
      "میانگین بنزین آمریکا",
      "میانگین قیمت بنزین",
      "میانگین قیمت بنزین امریکا",
      "میانگین قیمت بنزین آمریکا",
      "میانگین قیمت بنزین در امریکا",
      "میانگین قیمت بنزین در آمریکا",
    ],
  },

  // Unified Stock Markets (Iran + US)
  {
    id: "tedpix",
    cat: "stock",
    fa: "بورس تهران",
    en: "TEDPIX (Iran)",
    unit: "pt",
    mcapRef: 100_000_000_000_000,
    mcapUnit: "toman",
    sources: { tgju: "bourse" },
    pref: "tgju",
    aliases: ["bourse", "tse", "بورس", "شاخص کل", "شاخص کل بورس", "بورس تهران"],
  },
  {
    id: "spx",
    cat: "stock",
    fa: "شاخص S&P 500",
    en: "S&P 500",
    unit: "pt",
    mcapRef: 50_000_000_000_000,
    mcapUnit: "usd",
    sources: { yh: "^GSPC", isig: "market:spx" },
    pref: "yh",
    aliases: ["sp500", "s&p"],
  },
  {
    id: "ndx",
    cat: "stock",
    fa: "شاخص نزدک 100",
    en: "NASDAQ 100",
    unit: "pt",
    mcapRef: 26_000_000_000_000,
    mcapUnit: "usd",
    sources: { yh: "^NDX", isig: "market:ndx" },
    pref: "yh",
    aliases: ["nasdaq", "نزدک"],
  },
  {
    id: "dji",
    cat: "stock",
    fa: "شاخص داوجونز",
    en: "Dow Jones",
    unit: "pt",
    mcapRef: 18_000_000_000_000,
    mcapUnit: "usd",
    sources: { yh: "^DJI", isig: "market:dji" },
    pref: "yh",
    aliases: ["dow", "داوجونز"],
  },
];

export const ITEM_BY_ID = new Map(PRICE_ITEMS.map((i) => [i.id, i]));
export const CATEGORY_BY_ID = new Map(PRICE_CATEGORIES.map((c) => [c.id, c]));

export function normalizePriceWords(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u200c\u200d\u00a0_-]/g, " ")
    .replace(/[\u064b-\u065f\u0640]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[\s.!?؟,،:;"'«»()]+|[\s.!?؟,،:;"'«»()]+$/g, "");
}

const CATEGORY_ALIASES = new Map([
  ["us", "us"], ["fx", "us"], ["currency", "us"], ["currencies", "us"], ["ارز", "us"], ["ارزها", "us"],
  ["ir", "ir"], ["official", "ir"], ["nima", "ir"], ["نیما", "ir"], ["سنا", "ir"], ["دولتی", "ir"],
  ["crypto", "crypto"], ["رمزارز", "crypto"], ["رمزارزها", "crypto"], ["رمز ارز", "crypto"], ["ارز دیجیتال", "crypto"], ["ارزهای دیجیتال", "crypto"], ["کریپتو", "crypto"],
  ["gold", "gold"], ["طلا", "gold"], ["طلا و سکه", "gold"], ["سکه ها", "gold"], ["coins", "gold"],
  ["oil", "oil"], ["energy", "oil"], ["نفت", "oil"], ["انرژی", "oil"],
  ["stock", "stock"], ["stocks", "stock"], ["market", "stock"], ["markets", "stock"], ["بورس", "stock"], ["سهام", "stock"], ["شاخص", "stock"],
]);

export function parsePriceCategory(raw) {
  const key = normalizePriceWords(raw);
  return CATEGORY_ALIASES.get(key) || null;
}

const ITEM_LOOKUP_MAP = new Map();
for (const item of PRICE_ITEMS) {
  ITEM_LOOKUP_MAP.set(normalizePriceWords(item.id), item);
  const faKey = normalizePriceWords(item.fa);
  const enKey = normalizePriceWords(item.en);
  if (faKey && !ITEM_LOOKUP_MAP.has(faKey)) ITEM_LOOKUP_MAP.set(faKey, item);
  if (enKey && !ITEM_LOOKUP_MAP.has(enKey)) ITEM_LOOKUP_MAP.set(enKey, item);
  for (const a of item.aliases || []) {
    const ak = normalizePriceWords(a);
    if (ak && !ITEM_LOOKUP_MAP.has(ak)) ITEM_LOOKUP_MAP.set(ak, item);
  }
}

export function findPriceItem(query) {
  const q = normalizePriceWords(query);
  if (!q) return null;
  return ITEM_LOOKUP_MAP.get(q) || null;
}

const PERSIAN_RE = /[\u0600-\u06ff]/;
const PRICE_PREFIX_RE = /^(?:قیمت|نرخ|price(?: of)?)\s+/;
const DIFF_SUFFIX_RE = /\s*(?:با\s*تغییر(?:ات)?|diff(?:s)?)$/;

export function matchPriceWords(text) {
  const raw = String(text || "");
  if (!raw || raw.length > 48 || raw.includes("\n") || raw.startsWith("/") || /https?:\/\//i.test(raw)) return null;
  const lang = PERSIAN_RE.test(raw) ? "fa" : "en";
  let norm = normalizePriceWords(raw);
  const diff = DIFF_SUFFIX_RE.test(norm);
  norm = norm.replace(DIFF_SUFFIX_RE, "").trim();

  if (["قیمت ها", "قیمتها", "قیمت", "همه قیمت ها", "prices", "all prices"].includes(norm)) {
    return { text: raw, what: "all", catOrAll: true, diff, lang };
  }
  const body = norm.replace(PRICE_PREFIX_RE, "").trim();
  const cat = parsePriceCategory(body);
  if (cat) return { text: raw, what: cat, catOrAll: true, diff, lang };
  const item = findPriceItem(body);
  if (item) return { text: raw, what: item.id, catOrAll: false, diff, lang };
  return null;
}
