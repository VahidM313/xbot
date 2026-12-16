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
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS state (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER)").run();
    tableReady.add(env.DB);
  }
  return env.DB;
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

export async function pruneState(env) {
  if (!hasDb(env)) return;
  await (await db(env)).prepare("DELETE FROM state WHERE exp IS NOT NULL AND exp < ?").bind(nowS()).run();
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
