import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { applyConfig } from "../src/config.js";
import { dispatchCommand } from "../src/commands/router.js";
import { clearPriceCaches } from "../src/features/prices/bot.js";
import { parseAlanchandLive, parseTgju } from "../src/features/prices/sources.js";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  applyConfig({});
  clearPriceCaches();
});

function makeEnv(extra = {}) {
  const db = new Database(":memory:");
  const kvStore = new Map();
  const statement = (sql, args = []) => ({
    bind: (...a) => statement(sql, a),
    first: async () => db.query(sql).get(...args) ?? null,
    all: async () => ({ results: db.query(sql).all(...args) }),
    run: async () => { db.query(sql).run(...args); return { success: true }; },
  });
  return {
    BOT_TOKEN: "123:tok",
    BOT_USERNAME: "xbot_test",
    OWNER_CHAT_ID: "999",
    GROUP_SETTINGS: {
      get: async (k) => (kvStore.has(k) ? kvStore.get(k) : null),
      put: async (k, v) => { kvStore.set(k, String(v)); },
      delete: async (k) => { kvStore.delete(k); },
    },
    DB: { prepare: (sql) => statement(sql) },
    ...extra,
  };
}

describe("user round-2 refinements: headerless /status with Vercel+CF bars, /usage removed, source-only clock times, Persian /exc", () => {
  test("/usage is removed and headerless /status shows Vercel 4 key metrics + CF CPU, requests, KV, D1 all with ASCII bars", async () => {
    const env = makeEnv({
      CF_ACCOUNT_ID: "cf1",
      CF_API_TOKEN: "cftok",
      VERCEL_TOKEN: "vtok",
      VERCEL_TEAM_ID: "vteam",
    });
    const tgCalls = [];
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("api.telegram.org")) {
        tgCalls.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }));
      }
      if (u.includes("api.cloudflare.com/client/v4/graphql")) {
        return new Response(
          JSON.stringify({
            data: {
              viewer: {
                accounts: [{
                  workersInvocationsAdaptive: [{ sum: { requests: 25000, subrequests: 50000, errors: 0 }, quantiles: { cpuTimeP99: 4500 } }],
                  kvOperationsAdaptiveGroups: [{ sum: { requests: 250 }, dimensions: { actionType: "write" } }],
                  d1AnalyticsAdaptiveGroups: [{ sum: { rowsRead: 100000, rowsWritten: 20000 } }],
                }],
              },
            },
          }),
          { status: 200 }
        );
      }
      if (u.includes("api.vercel.com/v1/billing/pricing")) {
        return new Response(
          JSON.stringify({
            products: [
              { slug: "active-cpu", name: "Active CPU", included: { quantity: 4 }, unit: { plural: "hours" } },
              { slug: "provisioned-memory", name: "Provisioned Memory", included: { quantity: 360 }, unit: { plural: "GB-hours" } },
              { slug: "function-invocations", name: "Function Invocations", included: { quantity: 1000000 }, unit: { plural: "invocations" } },
              { slug: "fast-data-transfer", name: "Fast Data Transfer", included: { quantity: 100 }, unit: { plural: "GB" } },
            ],
          }),
          { status: 200 }
        );
      }
      if (u.includes("api.vercel.com/v1/usage-metrics/query")) {
        const body = JSON.parse(init.body);
        const byMetric = {
          fluid_cpu_duration: { results: { totalValue: 7200000 }, metric: { unit: { kind: "duration", name: "millisecond" } } },
          fluid_duration: { results: { totalValue: 360 * 1e9 * 3600 * 0.1 }, metric: { unit: { kind: "computeTime", name: "gigabyte-hour" } } },
          function_invocations: { results: { totalValue: 100000 }, metric: { unit: { kind: "count", name: "count" } } },
          fast_data_transfer: { results: { totalValue: 10 * 1e9 }, metric: { unit: { kind: "digitalStorage", name: "byte" } } },
        };
        return new Response(JSON.stringify(byMetric[body.metric]), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };

    const usageOk = await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 999 }, text: "/usage", message_id: 1 });
    expect(usageOk).toBe(false);

    const statusOk = await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 999 }, text: "/status", message_id: 2 });
    expect(statusOk).toBe(true);
    const html = tgCalls.at(-1).rich_message.html;
    expect(html).not.toContain("وضعیت سیستم");
    expect(html).toContain("Active CPU");
    expect(html).toContain("Function Invocations");
    expect(html).toContain("CF Requests");
    expect(html).toContain("CF CPU");
    expect(html).toContain("CF KV");
    expect(html).toContain("CF D1");
    expect(html).toContain("█");
  });

  test("tables have no heading, single item has no diff by default, and item/category src overrides work with cache", async () => {
    const env = makeEnv();
    const tgCalls = [];
    let tgjuFetches = 0;
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("api.telegram.org")) {
        tgCalls.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true, result: { message_id: tgCalls.length } }));
      }
      if (u.includes("api.tgju.org/v1/widget/tmp")) {
        tgjuFetches++;
        return new Response(
          JSON.stringify({
            response: {
              indicators: [
                { name: "price_dollar_rl", p: "1000000", dp: 2.5, dt: "high", t: "۱۸ آذر", updated_at: "2026-12-11 07:01:05" },
                { name: "crypto-tether-irr", p: "1020000", dp: 0.5, dt: "high", t: "۰۸:۵۵:۱۰" },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (u.includes("alanchand.com/live")) {
        return new Response(
          JSON.stringify({ ts: 1797000000, items: { "c.usd": { n: 101000, p: 0.2 }, "x.usdt": { n: 105000, p: 0.3 } } }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 200 });
    };

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 999 }, text: "/cfg src usdt alch", message_id: 1 });
    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/price usd", message_id: 2 });
    const fetchesAfterFirst = tgjuFetches;
    expect(fetchesAfterFirst).toBeGreaterThan(0);
    const usdHtml = tgCalls.at(-1).rich_message.html;
    expect(usdHtml).not.toContain("+2.5%");
    expect(usdHtml).toContain("100,000 تومان");
    expect(usdHtml).toContain("07:01");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/price usdt", message_id: 3 });
    expect(tgCalls.at(-1).rich_message.html).toContain("105,000 تومان");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/price us", message_id: 4 });
    const tabHtml = tgCalls.at(-1).rich_message.html;
    expect(tabHtml).not.toContain("<h3>");
    expect(tabHtml).toContain("<table");
    // Sources cache prevented redundant HTTP fetches across calls with overrides
    expect(tgjuFetches).toBe(fetchesAfterFirst);
  });

  test("parseTgju and parseAlanchandLive only emit source timestamps (never local Date.now), and /exc includes all Persian coins without header or English duplicates", async () => {
    const tgju = parseTgju([
      { name: "price_dollar_rl", p: "1000000", t: "۱۸ آذر", updated_at: "2026-12-11 07:01:05" },
      { name: "crypto-tether-irr", p: "1020000", t: "۰۸:۵۵:۱۰" },
      { name: "geram18", p: "50000000", t: "۱۹ آذر" },
    ]);
    expect(tgju.price_dollar_rl.time).toBe("07:01");
    expect(tgju["crypto-tether-irr"].time).toBe("08:55");
    expect(tgju.geram18.time).toBe("19 آذر");

    const alchWithTs = parseAlanchandLive({ ts: Math.floor(Date.UTC(2026, 11, 10, 6, 35) / 1000), items: { "c.usd": { n: 101000, p: 0.1 } } });
    expect(alchWithTs["c.usd"].time).toBe("10:05");
    const alchNoTs = parseAlanchandLive({ items: { "c.usd": { n: 101000, p: 0.1 } } });
    expect(alchNoTs["c.usd"].time).toBe("-");

    const env = makeEnv();
    const tgCalls = [];
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("api.telegram.org")) {
        tgCalls.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true, result: { message_id: tgCalls.length } }));
      }
      if (u.includes("api.tgju.org/v1/widget/tmp")) {
        return new Response(
          JSON.stringify({
            response: {
              indicators: [
                { name: "price_dollar_rl", p: "1000000", t: "10:00:00" },
                { name: "crypto-tether-irr", p: "1020000", t: "10:00:00" },
                { name: "sekee", p: "500000000", t: "10:00:00" },
                { name: "sekeb", p: "450000000", t: "10:00:00" },
                { name: "nim", p: "260000000", t: "10:00:00" },
                { name: "rob", p: "160000000", t: "10:00:00" },
                { name: "gerami", p: "80000000", t: "10:00:00" },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (u.includes("signalpardazgroup.com")) {
        return new Response(
          JSON.stringify({
            data: {
              cryptocurrency_site: [
                { unique: "bitcoin", close: "50000", time: "10:00:00" },
                { unique: "binance-coin", close: "500", time: "10:00:00" },
                { unique: "xrp", close: "2", time: "10:00:00" },
                { unique: "tron", close: "0.25", time: "10:00:00" },
                { unique: "polygon-prev-matic", close: "0.5", time: "10:00:00" },
                { unique: "dogecoin", close: "0.3", time: "10:00:00" },
              ],
            },
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 200 });
    };

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/exc toman 10M", message_id: 1 });
    const html = tgCalls.at(-1).rich_message.html;
    expect(html).toContain("<table");
    expect(html).not.toContain("<th>");
    expect(html).not.toContain("<h3>");
    expect(html).toContain("بی‌ان‌بی");
    expect(html).toContain("ریپل");
    expect(html).toContain("ترون");
    expect(html).toContain("پالیگان");
    expect(html).toContain("دوج‌کوین");
    expect(html).toContain("سکه امامی");
    expect(html).toContain("سکه گرمی");
    expect(html).not.toContain("دلار USD");
    expect(html).not.toContain("بیت‌کوین BTC");
  });
});
