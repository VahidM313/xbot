import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { applyConfig } from "../src/config.js";
import {
  buildPriceFetchPlan,
  isGlobalFuturesOpen,
  isIranMarketOpen,
  isIranOfficialOpen,
  isIranTseOpen,
  isUsStocksOpen,
} from "../src/features/prices/schedule.js";
import { clearPriceCaches, runCryptoPricesTick, runPrices } from "../src/features/prices/bot.js";
import { buildApproveCallbackData, createDeliveryCache, deliverTrackedPost, handleTrackCallback } from "../src/features/tracking.js";
import { findPriceItem } from "../src/features/prices/catalog.js";
import { parseStockAnalysisMcap } from "../src/features/prices/sources.js";
import { exportUserIds, seedUserIds } from "../src/platforms/x/feed.js";
import { resolveRedditLocal } from "../src/platforms/reddit/fetch.js";
import { parseRedditTarget } from "../src/platforms/reddit/target.js";
import { clearUserIdCache, fetchOwnPosts } from "../src/platforms/x/feed.js";
import { processTelegramUpdate } from "../src/platforms/telegram/webhook.js";
import { offload, offloadAvailable, resetOffload, slaveStatus } from "../src/slave/client.js";
import { priceRepo, trackRepo } from "../src/data/repos.js";
import { pruneState } from "../src/data/store.js";
import { fetchTgju } from "../src/features/prices/sources.js";
import worker from "../src/master/worker.js";
import { jalaliDayKey } from "../src/features/prices/time.js";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  applyConfig({});
  resetOffload();
  clearPriceCaches();
  clearUserIdCache();
});

function createFakeD1() {
  const db = new Database(":memory:");
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.query(sql).get(...args) ?? null,
    all: async () => ({ results: db.query(sql).all(...args) }),
    run: async () => {
      db.query(sql).run(...args);
      return { success: true };
    },
  });
  return { prepare: (sql) => stmt(sql), db };
}

function createCountingKV() {
  const store = new Map();
  let gets = 0;
  return {
    get gets() { return gets; },
    async get(k) { gets++; return store.has(k) ? store.get(k) : null; },
    async put(k, v) { store.set(k, String(v)); },
    async delete(k) { store.delete(k); },
  };
}

describe("tiered market-hours price scheduler", () => {
  test("detects Iran TSE, Official, Free FX/Gold, US Stocks, and Global Futures hours", () => {
    // Tuesday 2026-12-15 07:30 UTC = 11:00 IRST (TSE + Official + Bazaar all open) = 02:30 ET (US stocks closed, futures open)
    const tueIranOpen = Date.UTC(2026, 11, 15, 7, 30);
    expect(isIranTseOpen(tueIranOpen)).toBe(true);
    expect(isIranOfficialOpen(tueIranOpen)).toBe(true);
    expect(isIranMarketOpen(tueIranOpen)).toBe(true);
    expect(isUsStocksOpen(tueIranOpen)).toBe(false);
    expect(isGlobalFuturesOpen(tueIranOpen)).toBe(true);

    // Tuesday 2026-12-15 16:00 UTC = 19:30 IRST (TSE & Official closed, Bazaar open) = 11:00 ET (US stocks & futures open)
    const tueUsOpen = Date.UTC(2026, 11, 15, 16, 0);
    expect(isIranTseOpen(tueUsOpen)).toBe(false);
    expect(isIranOfficialOpen(tueUsOpen)).toBe(false);
    expect(isIranMarketOpen(tueUsOpen)).toBe(true);
    expect(isUsStocksOpen(tueUsOpen)).toBe(true);
    expect(isGlobalFuturesOpen(tueUsOpen)).toBe(true);

    // Saturday 2026-12-19 07:30 UTC = 11:00 IRST (Iran open, US & global futures closed)
    const sat = Date.UTC(2026, 11, 19, 7, 30);
    expect(isIranTseOpen(sat)).toBe(true);
    expect(isUsStocksOpen(sat)).toBe(false);
    expect(isGlobalFuturesOpen(sat)).toBe(false);

    // Friday 2026-12-18 07:30 UTC = 11:00 IRST (Iran fully closed)
    const fri = Date.UTC(2026, 11, 18, 7, 30);
    expect(isIranTseOpen(fri)).toBe(false);
    expect(isIranOfficialOpen(fri)).toBe(false);
    expect(isIranMarketOpen(fri)).toBe(false);
  });

  test("buildPriceFetchPlan skips closed markets, throttles AAA/caps, and uses 5d Yahoo after daily 1y", () => {
    const fri = Date.UTC(2026, 11, 18, 7, 30); // Friday 11:00 IRST, 02:30 ET
    const today = jalaliDayKey(fri);
    const plan = buildPriceFetchPlan(fri, {
      lastDailyHistDay: today,
      lastAaaAt: fri - 10 * 60_000,
      lastTseCapAt: fri - 10 * 60_000,
      lastUsCapAt: fri - 10 * 60_000,
      lastOfficialAt: fri - 10 * 60_000,
    });
    expect(plan.isig).toBe(true);
    expect(plan.alchLive).toBe(false);
    expect(plan.aaa).toBe(false);
    expect(plan.tseCap).toBe(false);
    expect(plan.usCap).toBe(false);
    expect(plan.yhRange).toBe("5d");
    // Only futures symbols remain (US stocks closed)
    expect(plan.yhSymbols).toEqual(["BZ=F", "CL=F", "NG=F"]);
    // Only crypto TGJU keys + global metals (no bourse/nima/free FX)
    expect(plan.tgjuKeys).toContain("crypto-bitcoin");
    expect(plan.tgjuKeys).toContain("ons");
    expect(plan.tgjuKeys).not.toContain("bourse");
    expect(plan.tgjuKeys).not.toContain("price_dollar_rl");

    // forceRoutine overrides business hours and grabs full set
    const routinePlan = buildPriceFetchPlan(fri, { lastDailyHistDay: today, lastAaaAt: fri }, { forceRoutine: true });
    expect(routinePlan.alchLive).toBe(true);
    expect(routinePlan.aaa).toBe(true);
    expect(routinePlan.yhRange).toBe("1y");
    expect(routinePlan.tgjuKeys).toContain("price_dollar_rl");
    expect(routinePlan.tgjuKeys).toContain("bourse");
  });

  test("runCryptoPricesTick skips HTTP when no crypto alerts exist and checks isig only when one does", async () => {
    const env = { DB: createFakeD1(), GROUP_SETTINGS: createCountingKV(), BOT_TOKEN: "123:abc" };
    let calls = [];
    globalThis.fetch = async (url) => {
      calls.push(String(url));
      if (String(url).includes("signalpardazgroup.com")) {
        return new Response(JSON.stringify({
          data: {
            cryptocurrency_site: [{ unique: "bitcoin", close: 100000, time: "12:00" }],
          },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
    };

    const idle = await runCryptoPricesTick(env, Date.now());
    expect(idle).toEqual({ checked: false, sentAlerts: 0 });
    expect(calls.length).toBe(0);

    await priceRepo.savePriceConfig(env, {
      alerts: [{ id: "btc_1", chatId: "99", itemId: "btc", dir: "above", target: 95000, createdAt: 1000, lastFiredAt: 0 }],
    });
    const active = await runCryptoPricesTick(env, Date.now());
    expect(active.checked).toBe(true);
    expect(active.sentAlerts).toBe(1);
    expect(calls.some((u) => u.includes("signalpardazgroup.com"))).toBe(true);
    expect(calls.some((u) => u.includes("tgju.org"))).toBe(false);
    expect(calls.some((u) => u.includes("yahoo.com"))).toBe(false);
  });
});

describe("hot-path & concurrency optimizations", () => {
  test("webhook skips KV getPlatformFlags on non-link messages", async () => {
    const kv = createCountingKV();
    const env = { GROUP_SETTINGS: kv, DB: createFakeD1(), BOT_TOKEN: "123:abc" };
    await processTelegramUpdate(env, {
      update_id: 1,
      message: { message_id: 1, chat: { id: -100, type: "supergroup" }, from: { id: 5 }, text: "hello everyone" },
    });
    expect(kv.gets).toBe(0);
  });

  test("slave/client isolates 5xx backoff per job while 401 pauses globally", async () => {
    applyConfig({ RENDER_URL: "https://xbot.vercel.app/api/card", RENDER_SECRET: "sec" });
    globalThis.fetch = async () => new Response("err", { status: 502 });
    await offload("prices", {}, 2000);
    expect(offloadAvailable("prices")).toBe(false);
    expect(offloadAvailable("upload")).toBe(true);
    expect(offloadAvailable("feeds")).toBe(true);
    expect(slaveStatus().state).toBe("active");
    expect(slaveStatus().pausedJobs).toEqual(["prices"]);

    globalThis.fetch = async () => new Response("unauthorized", { status: 401 });
    await offload("feeds", {}, 2000);
    expect(offloadAvailable("upload")).toBe(false);
    expect(slaveStatus().state).toBe("paused");
  });

  test("fetchOwnPosts tries fxtwitter profile statuses directly before vxtwitter user lookup", async () => {
    const urls = [];
    globalThis.fetch = async (url) => {
      urls.push(String(url));
      return new Response(JSON.stringify({
        code: 200,
        results: [{ id: "10", author: { screen_name: "alice", id: "42" }, text: "hi" }],
      }), { status: 200 });
    };
    const res = await fetchOwnPosts("alice", false);
    expect(res.posts).toHaveLength(1);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("api.fxtwitter.com/2/profile/alice/statuses");
  });

  test("resolveRedditLocal skips proxy mirrors when official API returns non-video post", async () => {
    const urls = [];
    globalThis.fetch = async (url) => {
      urls.push(String(url));
      return new Response(JSON.stringify([
        { data: { children: [{ data: { id: "p1", title: "Text post", author: "u", subreddit: "test", selftext: "body", is_self: true } }] } },
        { data: { children: [] } },
      ]), { status: 200 });
    };
    const res = await resolveRedditLocal({}, parseRedditTarget("https://reddit.com/r/test/comments/p1/text_post/"));
    expect(res.kind).toBe("api");
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("reddit.com/r/test/comments/p1/text_post.json");
  });

  test("buildApproveCallbackData uses short D1 token when direct callback_data exceeds 64 bytes", async () => {
    const env = { DB: createFakeD1(), GROUP_SETTINGS: createCountingKV(), BOT_TOKEN: "123:abc", OWNER_CHAT_ID: "42" };
    const shortData = await buildApproveCallbackData(env, { listName: "n", handle: "a", postId: "123", dest: "@ch" });
    expect(shortData).toBe("tr:ok:n:a:123:@ch");

    const longData = await buildApproveCallbackData(env, {
      listName: "very_long_list_name",
      handle: "some_long_handle",
      postId: "1234567890123456789",
      dest: "-1001234567890123",
    });
    expect(new TextEncoder().encode(longData).byteLength).toBeLessThanOrEqual(64);
    expect(longData.startsWith("tr:t:")).toBe(true);

    const tgCalls = [];
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.includes("api.telegram.org")) {
        tgCalls.push({ u, body: JSON.parse(init.body) });
        return new Response(JSON.stringify({ ok: true, result: { message_id: 77 } }), { status: 200 });
      }
      if (u.includes("fxtwitter.com")) {
        return new Response(JSON.stringify({
          thread: [{ id: "1234567890123456789", text: "Approved!", author: { screen_name: "some_long_handle", name: "User" }, media: {} }],
        }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    };
    const handled = await handleTrackCallback(env, {
      id: "cq1",
      from: { id: 42 },
      data: longData,
      message: { chat: { id: 42 }, message_id: 5 },
    });
    expect(handled).toBe(true);
    expect(tgCalls.some((c) => c.u.includes("answerCallbackQuery") && c.body.text === "Posted to channel")).toBe(true);
  });

  test("deliverTrackedPost reuses per-cycle delivery cache across multiple destinations", async () => {
    const env = { DB: createFakeD1(), GROUP_SETTINGS: createCountingKV(), BOT_TOKEN: "123:abc" };
    let fxCalls = 0;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("fxtwitter.com")) {
        fxCalls++;
        return new Response(JSON.stringify({
          thread: [{ id: "555", text: "Cached post", author: { screen_name: "bob", name: "Bob" }, media: {} }],
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, result: { message_id: 99 } }), { status: 200 });
    };
    const cache = createDeliveryCache();
    await deliverTrackedPost(env, "@ch1", { postId: "555", handle: "bob", cache });
    await deliverTrackedPost(env, "@ch2", { postId: "555", handle: "bob", cache });
    expect(fxCalls).toBe(1);
  });

  test("price:last persists closed-market snapshot, ALIAS_MAP resolves fast, mcap slices tbody, and seedUserIds works", async () => {
    expect(findPriceItem("بورس تهران")?.id).toBe("tedpix");
    expect(findPriceItem("sp500")?.id).toBe("spx");

    const html = `<div><a href="/stocks/FAKE/">Fake</a><td>Ignored</td><td>999T</td></div>
      <tbody><tr><td><a href="/stocks/AAPL/">AAPL</a></td><td>Apple Inc</td><td>3.5T</td></tr></tbody>`;
    expect(parseStockAnalysisMcap(html)).toBe(3.5e12);

    seedUserIds({ testuser: "123456789012345678" });
    expect(exportUserIds().testuser).toBe("123456789012345678");

    const env = { DB: createFakeD1(), GROUP_SETTINGS: createCountingKV(), BOT_TOKEN: "123:abc" };
    await priceRepo.savePriceLast(env, { yh: { "^GSPC": { price: 6100, source: "yh", time: "16:00" } } });
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("signalpardazgroup.com")) {
        return new Response(JSON.stringify({ data: { cryptocurrency_site: [{ unique: "bitcoin", close: 99000, time: "12:00" }] } }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };
    // Friday 11:00 IRST (US stocks closed): runPrices still preserves last saved ^GSPC from D1
    await runPrices(env, Date.UTC(2026, 11, 18, 7, 30), { enforceMarketHours: true });
    const saved = await priceRepo.getPriceLast(env);
    expect(saved?.yh?.["^GSPC"]?.price).toBe(6100);
    expect(saved?.isig?.["crypto:bitcoin"]?.price).toBe(99000);
  });

  test("normalized D1 tables migrate legacy state blobs, write deltas only, and prune expired track_liked", async () => {
    const db = createFakeD1();
    const env = { DB: db, GROUP_SETTINGS: createCountingKV() };
    await db.prepare("CREATE TABLE IF NOT EXISTS state (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER)").run();
    await db.prepare("INSERT INTO state (k, v, exp) VALUES (?, ?, NULL)").bind("track:seen", JSON.stringify({ a: "10", b: "20" })).run();
    await db.prepare("INSERT INTO state (k, v, exp) VALUES (?, ?, NULL)").bind("price:hist:all", JSON.stringify({ usd: { "14050920": 100 } })).run();

    // Reads transparently from legacy state rows
    const seen = await trackRepo.loadTrackSeen(env);
    expect(seen).toEqual({ a: "10", b: "20" });
    // First save migrates all keys into track_seen and drops legacy state row
    const migratedWrites = await trackRepo.saveTrackSeen(env, { ...seen, a: "11" });
    expect(migratedWrites).toBe(3); // 2 upserts + 1 delete of legacy state row
    expect(await db.prepare("SELECT v FROM state WHERE k = 'track:seen'").first()).toBeNull();
    // Second save writes ONLY the 1 changed key
    const deltaWrites = await trackRepo.saveTrackSeen(env, { a: "12", b: "20" });
    expect(deltaWrites).toBe(1);

    // Price history migrates and writes cell deltas only
    const hist = await priceRepo.getPriceHistory(env, "all");
    expect(hist).toEqual({ usd: { "14050920": 100 } });
    await priceRepo.savePriceHistory(env, "all", { usd: { "14050920": 100, "14050921": 105 } });
    expect(await db.prepare("SELECT v FROM state WHERE k = 'price:hist:all'").first()).toBeNull();
    const histDelta = await priceRepo.savePriceHistory(env, "all", { usd: { "14050920": 100, "14050921": 106 } });
    expect(histDelta).toBe(1);

    // pruneState deletes expired track_liked rows
    const nowS = Math.floor(Date.now() / 1000);
    await trackRepo.loadTrackLiked(env);
    await trackRepo.saveTrackLiked(env, { old: nowS - 3 * 86400, fresh: nowS });
    await pruneState(env);
    const left = await trackRepo.loadTrackLiked(env);
    expect(left.old).toBeUndefined();
    expect(left.fresh).toBe(nowS);
  });

  test("worker returns OK immediately via ctx.waitUntil and fetchTgju omits cache-buster when requested", async () => {
    const requestedUrls = [];
    globalThis.fetch = async (url) => {
      requestedUrls.push(String(url));
      return new Response(JSON.stringify({ response: { indicators: [] } }), { status: 200 });
    };
    await fetchTgju({ keys: ["price_dollar_rl"], cacheBust: false });
    expect(requestedUrls[0]).not.toContain("&_=");

    let waited = null;
    const env = { WEBHOOK_SECRET: "sec", DB: createFakeD1(), GROUP_SETTINGS: createCountingKV(), BOT_TOKEN: "123:abc" };
    const req = new Request("https://xbot.workers.dev/", {
      method: "POST",
      headers: { "X-Telegram-Bot-Api-Secret-Token": "sec", "content-type": "application/json" },
      body: JSON.stringify({ update_id: 99, message: { message_id: 1, chat: { id: 1, type: "private" }, from: { id: 1 }, text: "hi" } }),
    });
    const res = await worker.fetch(req, env, { waitUntil: (p) => { waited = p; } });
    expect(res.status).toBe(200);
    expect(waited).toBeInstanceOf(Promise);
    await waited;
  });
});
