import { UPDATE_DEDUPE_PREFIX, UPDATE_DEDUPE_TTL_S } from "../config.js";
import { envFlag } from "../util.js";

const KV_CACHE_MS = 2 * 60 * 1000;
const kvCaches = new WeakMap();
const tableReady = new WeakSet();
const recentUpdateIds = new Set();

function cacheFor(env) {
  const kv = env?.GROUP_SETTINGS;
  if (!kv) return null;
  if (!kvCaches.has(kv)) kvCaches.set(kv, new Map());
  return kvCaches.get(kv);
}

function rememberKv(cache, key, value) {
  if (!cache) return;
  cache.delete(key);
  cache.set(key, { value, until: Date.now() + KV_CACHE_MS });
  if (cache.size > 1000) cache.delete(cache.keys().next().value);
}

export async function kvGet(env, key, { cache = true } = {}) {
  const kv = env?.GROUP_SETTINGS;
  if (!kv) return null;
  const c = cache ? cacheFor(env) : null;
  const hit = c?.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  let value = null;
  try {
    value = await kv.get(key);
  } catch {
    value = null;
  }
  if (c) rememberKv(c, key, value);
  return value;
}

export async function kvPut(env, key, value, { ttl = 0, cache = true } = {}) {
  const kv = env?.GROUP_SETTINGS;
  if (!kv) return false;
  const str = String(value);
  if (!ttl && cache && (await kvGet(env, key)) === str) return true;
  await kv.put(key, str, ttl ? { expirationTtl: Math.max(60, ttl) } : undefined);
  if (cache) rememberKv(cacheFor(env), key, str);
  return true;
}

export async function kvDelete(env, key) {
  const kv = env?.GROUP_SETTINGS;
  if (!kv) return false;
  cacheFor(env)?.delete(key);
  await kv.delete(key).catch(() => {});
  return true;
}

export async function kvGetJson(env, key, opts) {
  try {
    const raw = await kvGet(env, key, opts);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function kvPutJson(env, key, value, opts) {
  return kvPut(env, key, JSON.stringify(value), opts);
}

/* ---------- D1 / High-churn State ---------- */

function hasDb(env) {
  return typeof env?.DB?.prepare === "function";
}

async function db(env) {
  if (!tableReady.has(env.DB)) {
    const d = env.DB;
    await runBatch(d, [
      d.prepare("CREATE TABLE IF NOT EXISTS state (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER)"),
      d.prepare("CREATE INDEX IF NOT EXISTS idx_state_exp ON state (exp) WHERE exp IS NOT NULL"),
      d.prepare("CREATE TABLE IF NOT EXISTS track_seen (k TEXT PRIMARY KEY, v TEXT NOT NULL)"),
      d.prepare("CREATE TABLE IF NOT EXISTS track_liked (k TEXT PRIMARY KEY, ts INTEGER NOT NULL)"),
      d.prepare("CREATE INDEX IF NOT EXISTS idx_track_liked_ts ON track_liked (ts)"),
      d.prepare("CREATE TABLE IF NOT EXISTS price_history (item_id TEXT NOT NULL, jday TEXT NOT NULL, price REAL NOT NULL, PRIMARY KEY (item_id, jday))"),
      d.prepare("CREATE INDEX IF NOT EXISTS idx_price_history_jday ON price_history (jday)"),
      d.prepare("CREATE TABLE IF NOT EXISTS price_alerts (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, item_id TEXT NOT NULL, data TEXT NOT NULL)"),
      d.prepare("CREATE INDEX IF NOT EXISTS idx_price_alerts_chat ON price_alerts (chat_id)"),
      d.prepare("CREATE TABLE IF NOT EXISTS price_routines (chat_id TEXT PRIMARY KEY, data TEXT NOT NULL)"),
      d.prepare("CREATE TABLE IF NOT EXISTS update_dedupe (id INTEGER PRIMARY KEY, exp INTEGER NOT NULL, tok TEXT NOT NULL)"),
      d.prepare("CREATE INDEX IF NOT EXISTS idx_update_dedupe_exp ON update_dedupe (exp)"),
    ]);
    tableReady.add(d);
  }
  return env.DB;
}

async function runBatch(d, stmts) {
  if (!stmts.length) return;
  if (typeof d.batch === "function") {
    await d.batch(stmts);
    return;
  }
  for (const s of stmts) await s.run();
}

export async function kvMapLoad(env, table, legacyStateKey, { numeric = false, kvFallback = false } = {}) {
  if (!hasDb(env)) {
    const raw = await kvGetJson(env, legacyStateKey, { cache: false });
    return { map: raw && typeof raw === "object" ? raw : {}, fromLegacy: false };
  }
  const d = await db(env);
  const valCol = numeric ? "ts" : "v";
  const res = await d.prepare(`SELECT k, ${valCol} FROM ${table}`).all();
  const rows = res?.results || [];
  if (rows.length > 0) {
    const map = {};
    for (const r of rows) {
      map[r.k] = numeric ? Number(r.ts) : parseMaybeJson(r.v);
    }
    return { map, fromLegacy: false };
  }
  const legacyRow = await d.prepare("SELECT v FROM state WHERE k = ?").bind(legacyStateKey).first();
  if (legacyRow?.v) {
    try {
      const parsed = JSON.parse(legacyRow.v);
      if (parsed && typeof parsed === "object") return { map: parsed, fromLegacy: true };
    } catch {
      // ignore invalid legacy JSON
    }
  }
  if (kvFallback && env?.GROUP_SETTINGS) {
    const kvVal = await kvGetJson(env, legacyStateKey, { cache: false });
    if (kvVal && typeof kvVal === "object") return { map: kvVal, fromLegacy: true };
  }
  return { map: {}, fromLegacy: false };
}

function parseMaybeJson(v) {
  if (typeof v === "string" && (v.startsWith("{") || v.startsWith("["))) {
    try {
      return JSON.parse(v);
    } catch {
      return v;
    }
  }
  return v;
}

function encodeCellValue(v) {
  return typeof v === "string" ? v : JSON.stringify(v);
}

export async function kvMapSaveDelta(env, table, nextMap, prevMap = {}, { numeric = false, legacyStateKey = null, dropLegacy = false } = {}) {
  if (!hasDb(env)) {
    return kvPutJson(env, legacyStateKey, nextMap, { cache: false });
  }
  const d = await db(env);
  const valCol = numeric ? "ts" : "v";
  const stmts = [];
  const upsert = d.prepare(`INSERT INTO ${table} (k, ${valCol}) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET ${valCol} = excluded.${valCol}`);
  const del = d.prepare(`DELETE FROM ${table} WHERE k = ?`);

  for (const [k, rawVal] of Object.entries(nextMap || {})) {
    if (rawVal === undefined || rawVal === null) continue;
    const val = numeric ? Number(rawVal) : encodeCellValue(rawVal);
    if (numeric && !Number.isFinite(val)) continue;
    const hasPrev = Object.prototype.hasOwnProperty.call(prevMap || {}, k);
    const prevVal = hasPrev ? (numeric ? Number(prevMap[k]) : encodeCellValue(prevMap[k])) : undefined;
    if (!hasPrev || prevVal !== val) {
      stmts.push(upsert.bind(k, val));
    }
  }
  for (const k of Object.keys(prevMap || {})) {
    if (!Object.prototype.hasOwnProperty.call(nextMap || {}, k)) {
      stmts.push(del.bind(k));
    }
  }
  if (dropLegacy && legacyStateKey) {
    stmts.push(d.prepare("DELETE FROM state WHERE k = ?").bind(legacyStateKey));
  }
  await runBatch(d, stmts);
  return stmts.length;
}

export async function priceHistLoad(env, legacyStateKey = "price:hist:all") {
  if (!hasDb(env)) {
    const raw = await kvGetJson(env, legacyStateKey, { cache: false });
    return { map: raw && typeof raw === "object" ? raw : {}, fromLegacy: false };
  }
  const d = await db(env);
  const res = await d.prepare("SELECT item_id, jday, price FROM price_history").all();
  const rows = res?.results || [];
  if (rows.length > 0) {
    const map = {};
    for (const r of rows) {
      if (!map[r.item_id]) map[r.item_id] = {};
      map[r.item_id][r.jday] = Number(r.price);
    }
    return { map, fromLegacy: false };
  }
  const legacyRow = await d.prepare("SELECT v FROM state WHERE k = ?").bind(legacyStateKey).first();
  if (legacyRow?.v) {
    try {
      const parsed = JSON.parse(legacyRow.v);
      if (parsed && typeof parsed === "object") return { map: parsed, fromLegacy: true };
    } catch {
      // ignore invalid legacy JSON
    }
  }
  return { map: {}, fromLegacy: false };
}

export async function priceHistSaveDelta(env, nextHist, prevHist = {}, { legacyStateKey = "price:hist:all", dropLegacy = false } = {}) {
  if (!hasDb(env)) {
    return kvPutJson(env, legacyStateKey, nextHist, { cache: false });
  }
  const d = await db(env);
  const stmts = [];
  const upsert = d.prepare(
    "INSERT INTO price_history (item_id, jday, price) VALUES (?, ?, ?) ON CONFLICT(item_id, jday) DO UPDATE SET price = excluded.price"
  );
  const del = d.prepare("DELETE FROM price_history WHERE item_id = ? AND jday = ?");

  for (const [itemId, days] of Object.entries(nextHist || {})) {
    const prevDays = prevHist?.[itemId] || {};
    for (const [jday, rawPrice] of Object.entries(days || {})) {
      const price = Number(rawPrice);
      if (!Number.isFinite(price)) continue;
      if (prevDays[jday] !== price) stmts.push(upsert.bind(itemId, jday, price));
    }
  }
  for (const [itemId, prevDays] of Object.entries(prevHist || {})) {
    const nextDays = nextHist?.[itemId] || {};
    for (const jday of Object.keys(prevDays || {})) {
      if (!Object.prototype.hasOwnProperty.call(nextDays, jday)) {
        stmts.push(del.bind(itemId, jday));
      }
    }
  }
  if (dropLegacy && legacyStateKey) {
    stmts.push(d.prepare("DELETE FROM state WHERE k = ?").bind(legacyStateKey));
  }
  await runBatch(d, stmts);
  return stmts.length;
}

const nowS = () => Math.floor(Date.now() / 1000);
const FROM_KV = new Set(["track:seen"]);

export async function stateGet(env, key) {
  if (hasDb(env)) {
    const row = await (await db(env)).prepare("SELECT v, exp FROM state WHERE k = ?").bind(key).first();
    if (!row) return FROM_KV.has(key) ? kvGet(env, key, { cache: false }) : null;
    if (row.exp != null && row.exp < nowS()) return null;
    return row.v;
  }
  return kvGet(env, key, { cache: false });
}

export async function statePut(env, key, value, { ttl = 0 } = {}) {
  if (hasDb(env)) {
    await (await db(env))
      .prepare("INSERT INTO state (k, v, exp) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, exp = excluded.exp")
      .bind(key, String(value), ttl ? nowS() + ttl : null)
      .run();
    return true;
  }
  return kvPut(env, key, String(value), { ttl, cache: false });
}

export async function stateDelete(env, key) {
  if (hasDb(env)) {
    await (await db(env)).prepare("DELETE FROM state WHERE k = ?").bind(key).run();
  }
  if (env?.GROUP_SETTINGS) await kvDelete(env, key);
}

export async function stateGetJson(env, key) {
  try {
    const raw = await stateGet(env, key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function statePutJson(env, key, value, opts) {
  return statePut(env, key, JSON.stringify(value), opts);
}

export function hasD1(env) {
  return hasDb(env);
}

export async function getDb(env) {
  return hasDb(env) ? db(env) : null;
}

export async function runD1Batch(env, stmts) {
  if (!stmts.length || !hasDb(env)) return;
  const d = await db(env);
  await runBatch(d, stmts);
}

function didMutate(res) {
  if (typeof res?.meta?.changes === "number") return res.meta.changes > 0;
  if (typeof res?.changes === "number") return res.changes > 0;
  return null;
}

const claimedFallbackKeys = new Map();

export async function claimStateKey(env, key, { ttl = 3600 } = {}) {
  const now = nowS();
  if (!hasDb(env)) {
    const exp = claimedFallbackKeys.get(key) || 0;
    if (exp > now) return false;
    claimedFallbackKeys.set(key, now + ttl);
    if (claimedFallbackKeys.size > 1000) claimedFallbackKeys.delete(claimedFallbackKeys.keys().next().value);
    return true;
  }
  const token = `${now}:${Math.random().toString(36).slice(2, 10)}`;
  const d = await db(env);
  const res = await d
    .prepare(
      "INSERT INTO state (k, v, exp) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, exp = excluded.exp WHERE state.exp IS NOT NULL AND state.exp < ?"
    )
    .bind(key, token, now + ttl, now)
    .run();
  const changed = didMutate(res);
  if (changed !== null) return changed;
  const row = await d.prepare("SELECT v FROM state WHERE k = ?").bind(key).first();
  return row?.v === token;
}

export async function pruneState(env) {
  if (!hasDb(env)) return;
  const now = nowS();
  const d = await db(env);
  await runBatch(d, [
    d.prepare("DELETE FROM state WHERE exp IS NOT NULL AND exp < ?").bind(now),
    d.prepare("DELETE FROM track_liked WHERE ts < ?").bind(now - 2 * 86400),
    d.prepare("DELETE FROM update_dedupe WHERE exp < ?").bind(now),
  ]);
}

export function runMinutes(env) {
  return hasDb(env) ? 1 : 5;
}

export function runsThisMinute(env, nowMs) {
  return Math.floor(nowMs / 60000) % runMinutes(env) === 0;
}

export async function isDuplicateUpdate(env, updateId) {
  if (typeof updateId !== "number") return false;
  if (recentUpdateIds.has(updateId)) return true;
  recentUpdateIds.add(updateId);
  if (recentUpdateIds.size > 1000) recentUpdateIds.delete(recentUpdateIds.values().next().value);

  if (hasDb(env) && envFlag(env?.DEDUPE_D1, true)) {
    try {
      const now = nowS();
      const token = `${now}:${Math.random().toString(36).slice(2, 10)}`;
      const d = await db(env);
      const res = await d
        .prepare(
          "INSERT INTO update_dedupe (id, exp, tok) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET exp = excluded.exp, tok = excluded.tok WHERE update_dedupe.exp < ?"
        )
        .bind(updateId, now + UPDATE_DEDUPE_TTL_S, token, now)
        .run();
      const changed = didMutate(res);
      if (changed !== null) return !changed;
      const row = await d.prepare("SELECT tok FROM update_dedupe WHERE id = ?").bind(updateId).first();
      return row?.tok !== token;
    } catch {
      // Fall through to KV / isolate dedupe if D1 is unavailable.
    }
  }

  if (!env?.GROUP_SETTINGS || !envFlag(env?.DEDUPE_KV, false)) return false;
  try {
    const key = `${UPDATE_DEDUPE_PREFIX}${updateId}`;
    if (await kvGet(env, key, { cache: false })) return true;
    await kvPut(env, key, "1", { ttl: UPDATE_DEDUPE_TTL_S, cache: false });
  } catch {
    // Isolate set still guards retries.
  }
  return false;
}
