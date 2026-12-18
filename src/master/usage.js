import { config } from "../config.js";
import { runsThisMinute } from "../data/store.js";
import { messageDestination } from "../platforms/telegram/client.js";
import { replyTextSpec } from "../platforms/telegram/message.js";
import { sendMessageSpec } from "../platforms/telegram/render.js";
import { slaveStatus } from "../slave/client.js";
import { escapeHtml, fetchWithTimeout } from "../util.js";

const CF_GRAPHQL_URL = "https://api.cloudflare.com/client/v4/graphql";
const VERCEL_API = "https://api.vercel.com";

const CF_LIMITS = {
  requests: 100_000,
  cpuMs: 10,
  kvWrites: 1_000,
  kvReads: 100_000,
  d1RowsWritten: 100_000,
  d1RowsRead: 5_000_000,
};

const VERCEL_METRICS = {
  "active-cpu": { metric: "fluid_cpu_duration", unit: { kind: "duration", name: "hour" }, priority: 1 },
  "provisioned-memory": { metric: "fluid_duration", unit: { kind: "computeTime", name: "gigabyte-hour" }, priority: 2 },
  "function-invocations": { metric: "function_invocations", priority: 3 },
  "fast-data-transfer": { metric: "fast_data_transfer", unit: { kind: "digitalStorage", name: "gigabyte" }, priority: 4 },
  "cdn-requests": { metric: "edge_requests", priority: 5 },
};

const UNIT_SIZES = {
  byte: 1, kilobyte: 1e3, megabyte: 1e6, gigabyte: 1e9,
  microsecond: 0.001, millisecond: 1, second: 1e3, minute: 6e4, hour: 36e5,
  "byte-millisecond": 1, "megabyte-millisecond": 1e6, "gigabyte-hour": 1e9 * 36e5,
};

function progressBar(ratio, width = 10) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  const filled = Math.round(clamped * width);
  return `${"█".repeat(filled)}${"░".repeat(width - filled)} ${(Math.max(0, ratio) * 100).toFixed(0)}%`;
}

async function fetchCfUsage(env, nowMs) {
  if (!env?.CF_ACCOUNT_ID || !env?.CF_API_TOKEN) return null;
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const from = `${day}T00:00:00Z`;
  const to = new Date(nowMs).toISOString();
  const query = `query ($a: String!, $from: Time!, $to: Time!, $day: Date!) {
    viewer { accounts(filter: { accountTag: $a }) {
      workersInvocationsAdaptive(limit: 100, filter: { datetime_geq: $from, datetime_leq: $to }) {
        sum { requests subrequests errors }
        quantiles { cpuTimeP50 cpuTimeP99 }
      }
      kvOperationsAdaptiveGroups(limit: 100, filter: { date_geq: $day, date_leq: $day }) {
        sum { requests }
        dimensions { actionType }
      }
      d1AnalyticsAdaptiveGroups(limit: 100, filter: { date_geq: $day, date_leq: $day }) {
        sum { rowsRead rowsWritten }
      }
    } }
  }`;

  const res = await fetchWithTimeout(
    CF_GRAPHQL_URL,
    {
      method: "POST",
      headers: { authorization: `Bearer ${env.CF_API_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ query, variables: { a: env.CF_ACCOUNT_ID, from, to, day } }),
    },
    6000
  ).catch(() => null);
  if (!res?.ok) return null;
  const data = await res.json().catch(() => null);
  const acct = data?.data?.viewer?.accounts?.[0];
  if (!acct) return null;

  const wRows = acct.workersInvocationsAdaptive || [];
  const requests = wRows.reduce((s, r) => s + Number(r.sum?.requests || 0), 0);
  const cpuP99Ms = wRows.reduce((m, r) => Math.max(m, Number(r.quantiles?.cpuTimeP99 || 0) / 1000), 0);

  const kvRows = acct.kvOperationsAdaptiveGroups || [];
  const kvOf = (t) => kvRows.filter((r) => String(r.dimensions?.actionType || "").toLowerCase().includes(t)).reduce((s, r) => s + Number(r.sum?.requests || 0), 0);

  const d1Rows = acct.d1AnalyticsAdaptiveGroups || [];
  const d1Written = d1Rows.reduce((s, r) => s + Number(r.sum?.rowsWritten || 0), 0);
  const d1Read = d1Rows.reduce((s, r) => s + Number(r.sum?.rowsRead || 0), 0);

  return {
    requests,
    cpuP99Ms,
    kvWrites: kvOf("write"),
    kvReads: kvOf("read"),
    d1Written,
    d1Read,
  };
}

async function vercelQuery(env, path, body) {
  const res = await fetchWithTimeout(
    `${VERCEL_API}${path}?teamId=${encodeURIComponent(env.VERCEL_TEAM_ID)}`,
    {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${env.VERCEL_TOKEN}`, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    },
    6000
  ).catch(() => null);
  if (!res?.ok) return null;
  return res.json().catch(() => null);
}

async function fetchVercelUsage(env, nowMs) {
  const token = String(env?.VERCEL_TOKEN || "").trim();
  const teamId = String(env?.VERCEL_TEAM_ID || "").trim();
  if (!token) return null;

  const from = new Date(nowMs - 30 * 86_400_000).toISOString();
  const to = new Date(nowMs).toISOString();
  const pricing = teamId ? await vercelQuery(env, "/v1/billing/pricing") : null;
  const products = (pricing?.products || [])
    .filter((p) => p?.included && VERCEL_METRICS[p.slug])
    .sort((a, b) => VERCEL_METRICS[a.slug].priority - VERCEL_METRICS[b.slug].priority)
    .slice(0, 4);

  if (products.length === 0) return { items: [] };

  const items = await Promise.all(
    products.map(async (p) => {
      const cfg = VERCEL_METRICS[p.slug];
      const got = await vercelQuery(env, "/v1/usage-metrics/query", {
        metric: cfg.metric,
        from,
        to,
        format: "scalar",
        views: { total: { groupBy: [] } },
      });
      let used = Number(got?.results?.totalValue) || 0;
      if (cfg.unit && got?.metric?.unit?.name && UNIT_SIZES[got.metric.unit.name]) {
        used = (used * UNIT_SIZES[got.metric.unit.name]) / UNIT_SIZES[cfg.unit.name];
      }
      const included = Number(p.included.quantity) || 0;
      return {
        name: p.name || p.slug,
        used,
        included,
        decimal: Boolean(cfg.unit),
        unit: p.unit?.plural || "",
      };
    })
  );

  return { items };
}

function fmtVercelVal(n, decimal) {
  if (!decimal) return Math.round(n).toLocaleString("en-US");
  return n > 0 && n < 0.01 ? "<0.01" : Number(n).toFixed(2);
}

function formatVercelLines(vUsage) {
  if (!vUsage?.items?.length) return [];
  return vUsage.items.map((it) => {
    const ratio = it.included > 0 ? it.used / it.included : 0;
    return `• <b>${escapeHtml(it.name)}:</b> <code>${escapeHtml(progressBar(ratio))}</code> (${fmtVercelVal(it.used, it.decimal)} / ${fmtVercelVal(it.included, false)} ${escapeHtml(it.unit)})`;
  });
}

function formatCfLines(cf) {
  if (!cf) return [];
  return [
    `• <b>CF Requests:</b> <code>${escapeHtml(progressBar(cf.requests / CF_LIMITS.requests))}</code> (${cf.requests.toLocaleString()}/100k)`,
    `• <b>CF CPU (P99):</b> <code>${escapeHtml(progressBar(cf.cpuP99Ms / CF_LIMITS.cpuMs))}</code> (${cf.cpuP99Ms.toFixed(1)}/10 ms)`,
    `• <b>CF KV Writes:</b> <code>${escapeHtml(progressBar(cf.kvWrites / CF_LIMITS.kvWrites))}</code> (${cf.kvWrites.toLocaleString()}/1k · Reads ${cf.kvReads.toLocaleString()})`,
    `• <b>CF D1 Writes:</b> <code>${escapeHtml(progressBar(cf.d1Written / CF_LIMITS.d1RowsWritten))}</code> (${cf.d1Written.toLocaleString()}/100k · Reads ${cf.d1Read.toLocaleString()})`,
  ];
}

async function dbRowCount(env) {
  if (!env?.DB?.prepare) return null;
  const tables = ["state", "track_seen", "track_liked", "price_history", "price_alerts", "price_routines", "update_dedupe"];
  let total = 0;
  let sawAny = false;
  for (const t of tables) {
    try {
      const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first();
      total += Number(row?.n || 0);
      sawAny = true;
    } catch {
      // Table may not exist yet on a fresh or legacy DB.
    }
  }
  return sawAny ? total : null;
}

export async function handleStatusCommand(env, message, nowMs = Date.now()) {
  const dest = messageDestination(message);
  const [rows, cf, vercel] = await Promise.all([
    dbRowCount(env),
    fetchCfUsage(env, nowMs),
    fetchVercelUsage(env, nowMs),
  ]);

  const cardConfigured = Boolean(env?.RENDER_URL && env?.RENDER_SECRET);
  const s = slaveStatus();
  const slaveLabel = !env?.RENDER_URL && !s.configured ? "disabled (no RENDER_URL)" : s.state;
  const cronMode = env?.DB ? "1m (D1 active)" : "5m (KV fallback)";

  const lines = [
    `• <b>Master (Cloudflare):</b> <code>${escapeHtml(cronMode)}</code>${runsThisMinute(env, nowMs) ? " · due" : ""}`,
    ...formatCfLines(cf),
    `• <b>D1 Rows:</b> <code>${rows === null ? "n/a" : rows}</code> · <b>KV:</b> <code>${env?.GROUP_SETTINGS ? "connected" : "missing"}</code>`,
    `• <b>Slave (Vercel):</b> <code>${escapeHtml(slaveLabel)}</code> · <b>Renderer:</b> <code>${cardConfigured ? "ready" : "off"}</code>`,
    ...formatVercelLines(vercel),
    `<i>Zone: ${escapeHtml(config.timezone)} · Translate: ${escapeHtml(config.translateTo || "off")}</i>`,
  ];

  return sendMessageSpec(env, dest, replyTextSpec(lines, { replyTo: message.message_id }));
}
