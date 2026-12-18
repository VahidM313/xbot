import { config } from "../config.js";
import { discardBody, fetchWithTimeout } from "../util.js";

const PAUSE_MS = 2 * 60 * 1000;
const LONG_PAUSE_MS = 15 * 60 * 1000;

let pausedUntil = 0;
const jobPausedUntil = new Map();

export function offloadAvailable(job = null) {
  if (!config.offloadUrl || !config.offloadSecret) return false;
  const now = Date.now();
  if (now < pausedUntil) return false;
  if (job) {
    const until = jobPausedUntil.get(job) || 0;
    if (now < until) return false;
    if (until) jobPausedUntil.delete(job);
  }
  return true;
}

export function resetOffload() {
  pausedUntil = 0;
  jobPausedUntil.clear();
}

export function slaveStatus() {
  if (!config.offloadUrl || !config.offloadSecret) {
    return { configured: false, state: "unconfigured", pausedUntil: 0, pausedJobs: [] };
  }
  const now = Date.now();
  const pausedJobs = [...jobPausedUntil.entries()].filter(([, t]) => now < t).map(([j]) => j);
  const active = now >= pausedUntil;
  return { configured: true, state: active ? "active" : "paused", pausedUntil: active ? 0 : pausedUntil, pausedJobs };
}

function pause(ms, why, job = null) {
  const until = Date.now() + ms;
  if (job) jobPausedUntil.set(job, until);
  else pausedUntil = until;
  console.log(`[xbot] Slave work function: ${why}; doing ${job || "the work"} locally for ${Math.round(ms / 60000)} min`);
}

export async function offload(job, payload = {}, timeoutMs = 15000) {
  if (!offloadAvailable(job)) return { ok: false, maybeRan: false };
  let res;
  try {
    res = await fetch(config.offloadUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.offloadSecret}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ job, ...payload }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
    pause(PAUSE_MS, timedOut ? `no answer in ${timeoutMs / 1000} s (${job})` : `unreachable (${err?.message || err})`, job);
    return { ok: false, maybeRan: timedOut };
  }
  if (!res.ok) {
    discardBody(res);
    const setup = [401, 402, 403, 404].includes(res.status);
    pause(setup ? LONG_PAUSE_MS : PAUSE_MS, `HTTP ${res.status} (${job})`, setup ? null : job);
    return { ok: false, maybeRan: res.status >= 500 };
  }
  try {
    const data = await res.json();
    if (data && "result" in data) return { ok: true, result: data.result };
  } catch {
    // ignore bad JSON
  }
  pause(PAUSE_MS, `an answer that isn't the job's (${job})`, job);
  return { ok: false, maybeRan: true };
}

export async function renderCardBytes(payload, { renderUrl = "", renderSecret = "" } = {}) {
  const url = String(renderUrl || "").trim();
  const secret = String(renderSecret || config.offloadSecret || "").trim();
  if (!url || !secret) return { bytes: null, type: null, error: "RENDER_URL and RENDER_SECRET must be set to render cards." };

  let lastError = "Card renderer failed";
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${secret}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
      },
      20_000
    ).catch((err) => {
      lastError = err?.message || "Card renderer unreachable";
      return null;
    });
    if (!res) continue;
    if (res.ok) {
      const buf = await res.arrayBuffer().catch(() => null);
      const ct = (res.headers.get("content-type") || "image/png").split(";")[0].trim();
      if (buf && buf.byteLength > 0) return { bytes: new Uint8Array(buf), type: ct, error: null };
      lastError = "Empty image returned from renderer";
      continue;
    }
    const errJson = await res.json().catch(() => null);
    lastError = errJson?.error || `HTTP ${res.status}`;
    if (res.status === 401 || res.status === 400) break;
  }

  return { bytes: null, type: null, error: lastError };
}
