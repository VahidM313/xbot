import { IG_GROUP_KEY_PREFIX, TELEGRAPH_TOKEN_KV_KEY } from "../config.js";
import {
  getDb,
  hasD1,
  kvDelete,
  kvGet,
  kvGetJson,
  kvMapLoad,
  kvMapSaveDelta,
  kvPut,
  kvPutJson,
  priceHistLoad,
  priceHistSaveDelta,
  runD1Batch,
  stateDelete,
  stateGetJson,
  statePutJson,
} from "./store.js";
import { normalizeTrackConfig } from "./follow-service.js";

const GUARD_KEY = "cfg:guard";
const IG_MIRROR_ORDER_KEY = "ig:mirror_order";
const PRIV_KEY_PREFIX = "priv:";
const CHAT_CFG_PREFIX = "chatcfg:";
const RM_KEY_PREFIX = "rm:";
const RM_TTL_S = 48 * 3600;
const RM_MAX_IDS = 100;

const TRACK_CONFIG_KEY = "track:config";
const TRACK_SEEN_KEY = "track:seen";
const TRACK_LIKED_KEY = "track:liked";

const PRICE_CFG_KEY = "price:cfg";
const PRICE_SNAP_PREFIX = "price:snap:";
const PRICE_HIST_PREFIX = "price:hist:";
const PRICE_WEEK_PREFIX = "price:week:";
const PRICE_KEEP_S = 370 * 86400;

export const GUARDED_COMMANDS = ["list", "cfg", "price", "alert", "del"];
const LEGACY_PRIV_MAP = { insta: "cfg", rm: "del" };

const rmCaches = new WeakMap();
const fallbackRmCache = new Map();

function rmCacheFor(env) {
  const keyObj = env?.DB || env?.GROUP_SETTINGS;
  if (!keyObj || typeof keyObj !== "object") return fallbackRmCache;
  if (!rmCaches.has(keyObj)) rmCaches.set(keyObj, new Map());
  return rmCaches.get(keyObj);
}

function cleanRmIdList(list) {
  return (Array.isArray(list) ? list : []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
}

function normalizeRmState(raw) {
  if (Array.isArray(raw)) {
    const ids = cleanRmIdList(raw).slice(-RM_MAX_IDS);
    return { ids, last: ids };
  }
  if (raw && typeof raw === "object") {
    return {
      ids: cleanRmIdList(raw.ids).slice(-RM_MAX_IDS),
      last: cleanRmIdList(raw.last),
    };
  }
  return { ids: [], last: [] };
}

const RM_CACHE_TTL_MS = 5 * 60 * 1000;

function cacheRmState(env, key, state) {
  const cache = rmCacheFor(env);
  cache.delete(key);
  cache.set(key, { state, until: Date.now() + RM_CACHE_TTL_MS });
  if (cache.size > 1000) cache.delete(cache.keys().next().value);
}

export function isOwner(env, userId) {
  return Boolean(env?.OWNER_CHAT_ID) && String(env.OWNER_CHAT_ID) === String(userId);
}

export function isOwnerMessage(env, message) {
  return isOwner(env, message?.from?.id) && !message?.sender_chat;
}

export function isGroupChat(chat) {
  return chat?.type === "group" || chat?.type === "supergroup";
}

function privilegeKeys(from) {
  return [from?.username ? `@${String(from.username).toLowerCase()}` : null, from?.id ? String(from.id) : null].filter(Boolean);
}

function normalizePrivCmd(cmd) {
  const mapped = LEGACY_PRIV_MAP[cmd] || cmd;
  return GUARDED_COMMANDS.includes(mapped) ? mapped : null;
}

export const globalRepo = {
  async isGuardOn(env) {
    return (await kvGet(env, GUARD_KEY)) !== "off";
  },
  setGuard(env, on) {
    return kvPut(env, GUARD_KEY, on ? "on" : "off");
  },
  getTelegraphToken(env) {
    if (env?.TELEGRAPH_TOKEN) return Promise.resolve(env.TELEGRAPH_TOKEN);
    return kvGet(env, TELEGRAPH_TOKEN_KV_KEY);
  },
  setTelegraphToken(env, token) {
    return kvPut(env, TELEGRAPH_TOKEN_KV_KEY, token);
  },
  async getIgMirrorOrder(env) {
    if (!env?.GROUP_SETTINGS) return [];
    const raw = await kvGetJson(env, IG_MIRROR_ORDER_KEY);
    return Array.isArray(raw) ? raw.filter((h) => typeof h === "string" && /^[a-z0-9.-]+$/.test(h)) : [];
  },
  async setIgMirrorOrder(env, hosts) {
    if (!env?.GROUP_SETTINGS || !Array.isArray(hosts)) return false;
    const clean = [...new Set(hosts.map((h) => String(h || "").trim().toLowerCase()).filter((h) => /^[a-z0-9.-]+$/.test(h)))].slice(0, 12);
    if (clean.length === 0) return false;
    return kvPutJson(env, IG_MIRROR_ORDER_KEY, clean);
  },
};

function parseLegacyIgFlag(raw) {
  if (raw === null || raw === undefined) return true;
  if (raw === "off" || raw === "false") return false;
  if (raw === "on" || raw === "true") return true;
  try {
    return JSON.parse(raw)?.enabled !== false;
  } catch {
    return true;
  }
}

export const chatRepo = {
  async getPlatformFlags(env, chatId) {
    const id = String(chatId || "");
    if (!id || !env?.GROUP_SETTINGS) return { x: true, ig: true, reddit: true };
    const [igRaw, cfg] = await Promise.all([
      kvGet(env, `${IG_GROUP_KEY_PREFIX}${id}`),
      kvGetJson(env, `${CHAT_CFG_PREFIX}${id}`),
    ]);
    return {
      x: cfg?.x !== false,
      ig: cfg?.ig !== undefined ? cfg.ig !== false : parseLegacyIgFlag(igRaw),
      reddit: cfg?.reddit !== false,
    };
  },

  async getChatPricePrefs(env, chatId) {
    const empty = { default: null, cats: {}, items: {} };
    if (!env?.GROUP_SETTINGS || !chatId) return { lang: null, priceSources: empty };
    const cfg = await kvGetJson(env, `${CHAT_CFG_PREFIX}${String(chatId)}`);
    const raw = cfg?.priceSrc;
    const priceSources = !raw
      ? empty
      : typeof raw === "string"
        ? { default: raw, cats: {}, items: {} }
        : {
            default: raw.default || null,
            cats: raw.cats && typeof raw.cats === "object" ? { ...raw.cats } : {},
            items: raw.items && typeof raw.items === "object" ? { ...raw.items } : {},
          };
    return { lang: cfg?.lang || null, priceSources };
  },

  async setPlatformFlag(env, chatId, platform, enabled, actor = null) {
    if (!env?.GROUP_SETTINGS || !chatId) return false;
    const p = platform === "instagram" ? "ig" : platform;
    if (p === "words") return chatRepo.setWordsEnabled(env, chatId, enabled, actor);
    if (!["x", "ig", "reddit"].includes(p)) return false;
    const id = String(chatId);
    const current = (await kvGetJson(env, `${CHAT_CFG_PREFIX}${id}`)) || {};
    const curFlag = p === "ig" && current.ig === undefined
      ? parseLegacyIgFlag(await kvGet(env, `${IG_GROUP_KEY_PREFIX}${id}`))
      : current[p] !== false;
    if (curFlag === Boolean(enabled)) return true;
    const next = {
      ...current,
      [p]: Boolean(enabled),
      updatedAt: new Date().toISOString(),
      updatedBy: actor?.id || null,
    };
    return kvPutJson(env, `${CHAT_CFG_PREFIX}${id}`, next);
  },

  async getWordsEnabled(env, chatId) {
    if (!env?.GROUP_SETTINGS || !chatId) return true;
    const cfg = await kvGetJson(env, `${CHAT_CFG_PREFIX}${String(chatId)}`);
    return cfg?.words !== false;
  },

  async setWordsEnabled(env, chatId, enabled, actor = null) {
    if (!env?.GROUP_SETTINGS || !chatId) return false;
    const id = String(chatId);
    const current = (await kvGetJson(env, `${CHAT_CFG_PREFIX}${id}`)) || {};
    return kvPutJson(env, `${CHAT_CFG_PREFIX}${id}`, {
      ...current,
      words: Boolean(enabled),
      updatedAt: new Date().toISOString(),
      updatedBy: actor?.id || null,
    });
  },

  async getLang(env, chatId) {
    if (!env?.GROUP_SETTINGS || !chatId) return null;
    const cfg = await kvGetJson(env, `${CHAT_CFG_PREFIX}${String(chatId)}`);
    return cfg?.lang || null;
  },

  async setLang(env, chatId, lang) {
    if (!env?.GROUP_SETTINGS || !chatId) return false;
    const id = String(chatId);
    const current = (await kvGetJson(env, `${CHAT_CFG_PREFIX}${id}`)) || {};
    return kvPutJson(env, `${CHAT_CFG_PREFIX}${id}`, { ...current, lang });
  },

  async getTranslateFa(env, chatId) {
    if (!env?.GROUP_SETTINGS || !chatId) return false;
    const raw = String(chatId).trim();
    const id = raw.startsWith("@") ? raw.toLowerCase() : raw;
    const cfg = await kvGetJson(env, `${CHAT_CFG_PREFIX}${id}`);
    return cfg?.trFa === true;
  },

  async setTranslateFa(env, chatId, enabled, actor = null) {
    if (!env?.GROUP_SETTINGS || !chatId) return false;
    const raw = String(chatId).trim();
    const id = raw.startsWith("@") ? raw.toLowerCase() : raw;
    const current = (await kvGetJson(env, `${CHAT_CFG_PREFIX}${id}`)) || {};
    return kvPutJson(env, `${CHAT_CFG_PREFIX}${id}`, {
      ...current,
      trFa: Boolean(enabled),
      updatedAt: new Date().toISOString(),
      updatedBy: actor?.id || null,
    });
  },

  async getPriceSources(env, chatId) {
    const empty = { default: null, cats: {}, items: {} };
    if (!env?.GROUP_SETTINGS || !chatId) return empty;
    const cfg = await kvGetJson(env, `${CHAT_CFG_PREFIX}${String(chatId)}`);
    const raw = cfg?.priceSrc;
    if (!raw) return empty;
    if (typeof raw === "string") return { default: raw, cats: {}, items: {} };
    return {
      default: raw.default || null,
      cats: raw.cats && typeof raw.cats === "object" ? { ...raw.cats } : {},
      items: raw.items && typeof raw.items === "object" ? { ...raw.items } : {},
    };
  },

  async getPriceSource(env, chatId) {
    return (await chatRepo.getPriceSources(env, chatId)).default;
  },

  async setPriceSource(env, chatId, src, { scope = "default", key = "" } = {}) {
    if (!env?.GROUP_SETTINGS || !chatId) return false;
    const id = String(chatId);
    const current = (await kvGetJson(env, `${CHAT_CFG_PREFIX}${id}`)) || {};
    const raw = current.priceSrc;
    const prev = !raw
      ? { default: null, cats: {}, items: {} }
      : typeof raw === "string"
        ? { default: raw, cats: {}, items: {} }
        : {
            default: raw.default || null,
            cats: raw.cats && typeof raw.cats === "object" ? { ...raw.cats } : {},
            items: raw.items && typeof raw.items === "object" ? { ...raw.items } : {},
          };
    const next = { default: prev.default, cats: { ...prev.cats }, items: { ...prev.items } };
    if (scope === "cat" && key) {
      if (src) next.cats[key] = src;
      else delete next.cats[key];
    } else if (scope === "item" && key) {
      if (src) next.items[key] = src;
      else delete next.items[key];
    } else {
      next.default = src || null;
    }
    return kvPutJson(env, `${CHAT_CFG_PREFIX}${id}`, { ...current, priceSrc: next });
  },

  async isInstagramEnabled(env, chatId) {
    return (await chatRepo.getPlatformFlags(env, chatId)).ig;
  },

  setInstagramEnabled(env, chatId, enabled, actor = null) {
    return chatRepo.setPlatformFlag(env, chatId, "ig", enabled, actor);
  },

  async getPrivileges(env, chatId) {
    const raw = await kvGet(env, `${PRIV_KEY_PREFIX}${chatId}`);
    const keep = (list) =>
      new Set(Array.isArray(list) ? list.map(normalizePrivCmd).filter(Boolean) : []);
    try {
      const data = raw ? JSON.parse(raw) : [];
      if (Array.isArray(data)) return { all: keep(data), users: new Map() };
      const users = new Map(
        Object.entries(data.users || {})
          .map(([who, list]) => [who, keep(list)])
          .filter(([, set]) => set.size)
      );
      return { all: keep(data.all), users };
    } catch {
      return { all: new Set(), users: new Map() };
    }
  },

  setPrivileges(env, chatId, { all, users }) {
    const list = (set) => GUARDED_COMMANDS.filter((c) => set.has(c));
    const byUser = Object.fromEntries([...users].map(([who, set]) => [who, list(set)]).filter(([, l]) => l.length));
    const value = Object.keys(byUser).length ? { all: list(all), users: byUser } : list(all);
    return kvPutJson(env, `${PRIV_KEY_PREFIX}${chatId}`, value);
  },

  async canUseCommand(env, message, command) {
    if (isOwnerMessage(env, message)) return true;
    if (!(await globalRepo.isGuardOn(env))) return true;
    if (!isGroupChat(message?.chat)) return false;
    const cmd = normalizePrivCmd(command);
    if (!cmd) return false;
    const { all, users } = await chatRepo.getPrivileges(env, message.chat.id);
    if (all.has(cmd)) return true;
    return !message.sender_chat && privilegeKeys(message.from).some((k) => users.get(k)?.has(cmd));
  },

  async getRmState(env, chatId) {
    const key = String(chatId);
    const cache = rmCacheFor(env);
    const hit = cache.get(key);
    if (hit && hit.until > Date.now()) return hit.state;
    const raw = await stateGetJson(env, `${RM_KEY_PREFIX}${key}`).catch(() => null);
    const state = normalizeRmState(raw);
    cacheRmState(env, key, state);
    return state;
  },

  async rememberRmIds(env, chatId, ids) {
    const clean = cleanRmIdList(ids);
    if (!clean.length) return;
    const key = String(chatId);
    const prev = await chatRepo.getRmState(env, key);
    const seen = new Set(clean);
    const next = {
      ids: [...prev.ids.filter((id) => !seen.has(id)), ...clean].slice(-RM_MAX_IDS),
      last: clean,
    };
    cacheRmState(env, key, next);
    await statePutJson(env, `${RM_KEY_PREFIX}${key}`, next, { ttl: RM_TTL_S }).catch(() => {});
  },

  async getLastRmIds(env, chatId) {
    return (await chatRepo.getRmState(env, chatId)).last;
  },

  async getRecentRmIds(env, chatId, count) {
    const n = Math.max(0, Math.floor(Number(count) || 0));
    if (!n) return [];
    const { ids } = await chatRepo.getRmState(env, chatId);
    return ids.slice(-n);
  },

  async removeRmIds(env, chatId, ids) {
    const drop = new Set(cleanRmIdList(ids));
    if (!drop.size) return;
    const key = String(chatId);
    const prev = await chatRepo.getRmState(env, key);
    const next = {
      ids: prev.ids.filter((id) => !drop.has(id)),
      last: prev.last.filter((id) => !drop.has(id)),
    };
    cacheRmState(env, key, next);
    await statePutJson(env, `${RM_KEY_PREFIX}${key}`, next, { ttl: next.ids.length ? RM_TTL_S : 60 }).catch(() => {});
  },

  async clearRmIds(env, chatId) {
    const key = String(chatId);
    const empty = { ids: [], last: [] };
    cacheRmState(env, key, empty);
    await statePutJson(env, `${RM_KEY_PREFIX}${key}`, empty, { ttl: 60 }).catch(() => {});
  },
};

const trackSeenSnapshots = new WeakMap();
const trackLikedSnapshots = new WeakMap();
const priceHistSnapshots = new WeakMap();

function snapKey(env) {
  return env?.DB || env?.GROUP_SETTINGS || null;
}

function getSnap(wm, env) {
  const k = snapKey(env);
  return k ? wm.get(k) : null;
}

function setSnap(wm, env, val) {
  const k = snapKey(env);
  if (k) wm.set(k, val);
}

function cloneFlat(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    out[k] = v && typeof v === "object" ? { ...v } : v;
  }
  return out;
}

function cloneNested(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v && typeof v === "object") out[k] = { ...v };
  }
  return out;
}

export const trackRepo = {
  async loadTrackConfig(env) {
    const raw = await kvGetJson(env, TRACK_CONFIG_KEY, { cache: true });
    return normalizeTrackConfig(raw);
  },
  saveTrackConfig(env, cfg) {
    return kvPutJson(env, TRACK_CONFIG_KEY, cfg, { cache: true });
  },
  async loadTrackSeen(env) {
    const { map, fromLegacy } = await kvMapLoad(env, "track_seen", TRACK_SEEN_KEY, { kvFallback: true });
    setSnap(trackSeenSnapshots, env, { data: cloneFlat(map), fromLegacy });
    return map;
  },
  async saveTrackSeen(env, seen) {
    const prev = getSnap(trackSeenSnapshots, env);
    const writes = await kvMapSaveDelta(env, "track_seen", seen, prev?.fromLegacy ? {} : prev?.data || {}, {
      legacyStateKey: TRACK_SEEN_KEY,
      dropLegacy: Boolean(prev?.fromLegacy),
    });
    setSnap(trackSeenSnapshots, env, { data: cloneFlat(seen), fromLegacy: false });
    return writes;
  },
  async loadTrackLiked(env) {
    const { map, fromLegacy } = await kvMapLoad(env, "track_liked", TRACK_LIKED_KEY, { numeric: true });
    setSnap(trackLikedSnapshots, env, { data: { ...map }, fromLegacy });
    return map;
  },
  async saveTrackLiked(env, liked) {
    const prev = getSnap(trackLikedSnapshots, env);
    const writes = await kvMapSaveDelta(env, "track_liked", liked, prev?.fromLegacy ? {} : prev?.data || {}, {
      numeric: true,
      legacyStateKey: TRACK_LIKED_KEY,
      dropLegacy: Boolean(prev?.fromLegacy),
    });
    setSnap(trackLikedSnapshots, env, { data: { ...liked }, fromLegacy: false });
    return writes;
  },
};

const LEGACY_PRICE_ITEM_MAP = {
  ons: "oz",
  g18: "gold18",
  g24: "gold24",
  emami: "coin_emami",
  bahar: "coin_bahar",
  nim: "coin_nim",
  rob: "coin_rob",
  gerami: "coin_gerami",
};

function mapLegacyPriceItem(id) {
  return LEGACY_PRICE_ITEM_MAP[id] || id;
}

export function normalizePriceConfig(raw) {
  const base = raw && typeof raw === "object" ? raw : {};
  const chats = base.chats && typeof base.chats === "object" ? base.chats : {};
  const alerts = Array.isArray(base.alerts) ? [...base.alerts] : [];
  const routines = base.routines && typeof base.routines === "object" ? { ...base.routines } : {};
  const legacySrc = base.legacySrc && typeof base.legacySrc === "object" ? { ...base.legacySrc } : {};
  const migratedChats = base.migratedChats && typeof base.migratedChats === "object" ? { ...base.migratedChats } : {};

  for (const [cid, legacy] of Object.entries(chats)) {
    if (!legacy || typeof legacy !== "object") continue;
    if (legacy.src && typeof legacy.src === "object" && !legacySrc[cid]) {
      const mapped = {};
      for (const [rawId, src] of Object.entries(legacy.src)) mapped[mapLegacyPriceItem(rawId)] = src;
      if (Object.keys(mapped).length) legacySrc[cid] = mapped;
    }
    if (!migratedChats[cid]) {
      if (!routines[cid] && legacy.routine !== false) {
        routines[cid] = {
          enabled: true,
          thread: legacy.thread || null,
          ...(legacy.slot ? { lastDay: String(legacy.slot).split("-").slice(0, 3).join("") } : {}),
        };
      }
      for (const [rawId, a] of Object.entries(legacy.alerts || {})) {
        const itemId = mapLegacyPriceItem(rawId);
        const id = `leg_${cid}_${itemId}`;
        if (alerts.some((x) => x.id === id)) continue;
        const kind = a?.kind || "p";
        const n = Number(a?.n ?? a?.pct ?? 1);
        if (!Number.isFinite(n) || n <= 0) continue;
        alerts.push({
          id,
          chatId: String(cid),
          itemId,
          kind: "step",
          stepKind: kind === "p" ? "pct" : "abs",
          stepVal: kind === "t" ? n * 1000 : n,
          anchor: typeof a?.base === "number" && Number.isFinite(a.base) ? a.base : null,
          lastFiredAt: 0,
        });
      }
      migratedChats[cid] = true;
    }
  }
  return { ...base, chats, alerts, routines, legacySrc, migratedChats };
}

async function migrateLegacyPriceTables(env, rawCfg) {
  const cfg = normalizePriceConfig(rawCfg);
  const d = await getDb(env);
  if (!d) return cfg;
  const needAlerts = !cfg.alertsMigrated;
  const needRoutines = !cfg.routinesMigrated;
  if (!needAlerts && !needRoutines) return cfg;

  const stmts = [];
  if (needAlerts) {
    const insertAlert = d.prepare(
      "INSERT INTO price_alerts (id, chat_id, item_id, data) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING"
    );
    for (const a of cfg.alerts || []) {
      if (!a?.id || !a?.chatId || !a?.itemId) continue;
      stmts.push(insertAlert.bind(String(a.id), String(a.chatId), String(a.itemId), JSON.stringify(a)));
    }
  }
  if (needRoutines) {
    const insertRoutine = d.prepare(
      "INSERT INTO price_routines (chat_id, data) VALUES (?, ?) ON CONFLICT(chat_id) DO NOTHING"
    );
    for (const [cid, r] of Object.entries(cfg.routines || {})) {
      if (!r || typeof r !== "object") continue;
      stmts.push(insertRoutine.bind(String(cid), JSON.stringify(r)));
    }
  }
  await runD1Batch(env, stmts);

  const metaOnly = { ...cfg };
  delete metaOnly.alerts;
  delete metaOnly.routines;
  metaOnly.alertsMigrated = true;
  metaOnly.routinesMigrated = true;
  await statePutJson(env, PRICE_CFG_KEY, metaOnly);
  return { ...metaOnly, alerts: cfg.alerts, routines: cfg.routines };
}

export const priceRepo = {
  async loadPriceConfig(env) {
    const raw = await stateGetJson(env, PRICE_CFG_KEY).catch(() => null);
    if (!hasD1(env)) return normalizePriceConfig(raw);
    const migrated = raw && (!raw.alertsMigrated || !raw.routinesMigrated)
      ? await migrateLegacyPriceTables(env, raw)
      : normalizePriceConfig(raw);
    const d = await getDb(env);
    const [alertRows, routineRows] = await Promise.all([
      d.prepare("SELECT data FROM price_alerts").all(),
      d.prepare("SELECT chat_id, data FROM price_routines").all(),
    ]);
    const alerts = [];
    for (const r of alertRows?.results || []) {
      try {
        alerts.push(JSON.parse(r.data));
      } catch {
        // skip corrupted row
      }
    }
    const routines = {};
    for (const r of routineRows?.results || []) {
      try {
        routines[String(r.chat_id)] = JSON.parse(r.data);
      } catch {
        // skip corrupted row
      }
    }
    return { ...migrated, alerts, routines, alertsMigrated: true, routinesMigrated: true };
  },
  async savePriceConfig(env, cfg) {
    if (!hasD1(env)) return statePutJson(env, PRICE_CFG_KEY, cfg);
    const normalized = normalizePriceConfig(cfg);
    const d = await getDb(env);
    const stmts = [
      d.prepare("DELETE FROM price_alerts"),
      d.prepare("DELETE FROM price_routines"),
    ];
    const insertAlert = d.prepare(
      "INSERT INTO price_alerts (id, chat_id, item_id, data) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET chat_id = excluded.chat_id, item_id = excluded.item_id, data = excluded.data"
    );
    for (const a of normalized.alerts || []) {
      if (!a?.id || !a?.chatId || !a?.itemId) continue;
      stmts.push(insertAlert.bind(String(a.id), String(a.chatId), String(a.itemId), JSON.stringify(a)));
    }
    const insertRoutine = d.prepare(
      "INSERT INTO price_routines (chat_id, data) VALUES (?, ?) ON CONFLICT(chat_id) DO UPDATE SET data = excluded.data"
    );
    for (const [cid, r] of Object.entries(normalized.routines || {})) {
      if (!r || typeof r !== "object") continue;
      stmts.push(insertRoutine.bind(String(cid), JSON.stringify(r)));
    }
    await runD1Batch(env, stmts);
    const metaOnly = { ...normalized };
    delete metaOnly.alerts;
    delete metaOnly.routines;
    metaOnly.alertsMigrated = true;
    metaOnly.routinesMigrated = true;
    return statePutJson(env, PRICE_CFG_KEY, metaOnly);
  },
  async loadPriceAlerts(env) {
    return (await priceRepo.loadPriceConfig(env)).alerts || [];
  },
  async addPriceAlert(env, alert) {
    if (!hasD1(env)) {
      const cfg = await priceRepo.loadPriceConfig(env);
      return statePutJson(env, PRICE_CFG_KEY, { ...cfg, alerts: [...(cfg.alerts || []), alert] });
    }
    await priceRepo.loadPriceConfig(env); // ensure legacy migration ran once
    const d = await getDb(env);
    await d
      .prepare(
        "INSERT INTO price_alerts (id, chat_id, item_id, data) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET chat_id = excluded.chat_id, item_id = excluded.item_id, data = excluded.data"
      )
      .bind(String(alert.id), String(alert.chatId), String(alert.itemId), JSON.stringify(alert))
      .run();
    return true;
  },
  async updatePriceAlerts(env, alerts) {
    if (!Array.isArray(alerts) || alerts.length === 0) return;
    if (!hasD1(env)) {
      const cfg = await priceRepo.loadPriceConfig(env);
      const byId = new Map(alerts.map((a) => [String(a.id), a]));
      const next = (cfg.alerts || []).map((a) => byId.get(String(a.id)) || a);
      return statePutJson(env, PRICE_CFG_KEY, { ...cfg, alerts: next });
    }
    const d = await getDb(env);
    const stmt = d.prepare("UPDATE price_alerts SET data = ? WHERE id = ?");
    await runD1Batch(
      env,
      alerts.map((a) => stmt.bind(JSON.stringify(a), String(a.id)))
    );
  },
  async deletePriceAlert(env, chatId, alertId) {
    if (!hasD1(env)) {
      const cfg = await priceRepo.loadPriceConfig(env);
      const next = (cfg.alerts || []).filter((a) => !(String(a.chatId) === String(chatId) && String(a.id) === String(alertId)));
      return statePutJson(env, PRICE_CFG_KEY, { ...cfg, alerts: next });
    }
    const d = await getDb(env);
    await d.prepare("DELETE FROM price_alerts WHERE id = ? AND chat_id = ?").bind(String(alertId), String(chatId)).run();
    return true;
  },
  async clearChatAlerts(env, chatId) {
    if (!hasD1(env)) {
      const cfg = await priceRepo.loadPriceConfig(env);
      const next = (cfg.alerts || []).filter((a) => String(a.chatId) !== String(chatId));
      return statePutJson(env, PRICE_CFG_KEY, { ...cfg, alerts: next });
    }
    const d = await getDb(env);
    await d.prepare("DELETE FROM price_alerts WHERE chat_id = ?").bind(String(chatId)).run();
    return true;
  },
  async savePriceRoutine(env, chatId, routine) {
    if (!hasD1(env)) {
      const cfg = await priceRepo.loadPriceConfig(env);
      const routines = { ...(cfg.routines || {}), [String(chatId)]: routine };
      return statePutJson(env, PRICE_CFG_KEY, { ...cfg, routines });
    }
    await priceRepo.loadPriceConfig(env); // ensure legacy migration ran once
    const d = await getDb(env);
    await d
      .prepare("INSERT INTO price_routines (chat_id, data) VALUES (?, ?) ON CONFLICT(chat_id) DO UPDATE SET data = excluded.data")
      .bind(String(chatId), JSON.stringify(routine))
      .run();
    return true;
  },
  async updatePriceRoutines(env, entries) {
    if (!Array.isArray(entries) || entries.length === 0) return;
    if (!hasD1(env)) {
      const cfg = await priceRepo.loadPriceConfig(env);
      const routines = { ...(cfg.routines || {}) };
      for (const [cid, r] of entries) routines[String(cid)] = r;
      return statePutJson(env, PRICE_CFG_KEY, { ...cfg, routines });
    }
    const d = await getDb(env);
    const stmt = d.prepare("UPDATE price_routines SET data = ? WHERE chat_id = ?");
    await runD1Batch(
      env,
      entries.map(([cid, r]) => stmt.bind(JSON.stringify(r), String(cid)))
    );
  },
  async deletePriceRoutine(env, chatId) {
    if (!hasD1(env)) {
      const cfg = await priceRepo.loadPriceConfig(env);
      const routines = { ...(cfg.routines || {}) };
      delete routines[String(chatId)];
      return statePutJson(env, PRICE_CFG_KEY, { ...cfg, routines });
    }
    const d = await getDb(env);
    await d.prepare("DELETE FROM price_routines WHERE chat_id = ?").bind(String(chatId)).run();
    return true;
  },
  getPriceSnapshot(env, src) {
    return stateGetJson(env, `${PRICE_SNAP_PREFIX}${src}`);
  },
  savePriceSnapshot(env, src, snap) {
    return statePutJson(env, `${PRICE_SNAP_PREFIX}${src}`, snap, { ttl: PRICE_KEEP_S });
  },
  async getPriceHistory(env, src) {
    if (src === "all") {
      const { map, fromLegacy } = await priceHistLoad(env, `${PRICE_HIST_PREFIX}all`);
      setSnap(priceHistSnapshots, env, { data: cloneNested(map), fromLegacy });
      return map;
    }
    return stateGetJson(env, `${PRICE_HIST_PREFIX}${src}`);
  },
  async savePriceHistory(env, src, hist) {
    if (src === "all") {
      const prev = getSnap(priceHistSnapshots, env);
      const writes = await priceHistSaveDelta(env, hist, prev?.fromLegacy ? {} : prev?.data || {}, {
        legacyStateKey: `${PRICE_HIST_PREFIX}all`,
        dropLegacy: Boolean(prev?.fromLegacy),
      });
      setSnap(priceHistSnapshots, env, { data: cloneNested(hist), fromLegacy: false });
      return writes;
    }
    return statePutJson(env, `${PRICE_HIST_PREFIX}${src}`, hist);
  },
  getPriceWeek(env, src) {
    return stateGetJson(env, `${PRICE_WEEK_PREFIX}${src}`);
  },
  savePriceWeek(env, src, week) {
    return statePutJson(env, `${PRICE_WEEK_PREFIX}${src}`, week, { ttl: PRICE_KEEP_S });
  },
  getPriceMeta(env) {
    return stateGetJson(env, "price:meta");
  },
  savePriceMeta(env, meta) {
    return statePutJson(env, "price:meta", meta);
  },
  getPriceLast(env) {
    return stateGetJson(env, "price:last");
  },
  savePriceLast(env, last) {
    return statePutJson(env, "price:last", last);
  },
};

export async function forgetChat(env, chatId) {
  if (!chatId) return;
  const id = String(chatId);
  rmCacheFor(env).delete(id);

  if (env?.GROUP_SETTINGS) {
    const track = await trackRepo.loadTrackConfig(env);
    if (track.chats[id]) {
      delete track.chats[id];
      await trackRepo.saveTrackConfig(env, track);
    }
    await Promise.all([
      kvDelete(env, `${IG_GROUP_KEY_PREFIX}${id}`),
      kvDelete(env, `${CHAT_CFG_PREFIX}${id}`),
      kvDelete(env, `${PRIV_KEY_PREFIX}${id}`),
    ]);
  }

  const price = await priceRepo.loadPriceConfig(env);
  if (price.chats?.[id]) {
    const nextChats = { ...price.chats };
    delete nextChats[id];
    const metaOnly = { ...price, chats: nextChats };
    delete metaOnly.alerts;
    delete metaOnly.routines;
    if (hasD1(env)) await statePutJson(env, PRICE_CFG_KEY, metaOnly);
    else await priceRepo.savePriceConfig(env, { ...price, chats: nextChats });
  }
  await Promise.all([
    priceRepo.clearChatAlerts(env, id),
    priceRepo.deletePriceRoutine(env, id),
  ]);
  await stateDelete(env, `${RM_KEY_PREFIX}${id}`).catch(() => {});
}
