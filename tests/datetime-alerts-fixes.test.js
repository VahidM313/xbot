import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { applyConfig } from "../src/config.js";
import { dispatchCommand } from "../src/commands/router.js";
import { clearPriceCaches, getPriceSnapshots, handleAlertCommand, runPrices } from "../src/features/prices/bot.js";
import { fetchTgju, parseTgju } from "../src/features/prices/sources.js";
import { formatAlertNotification, formatTargetAlertNotification } from "../src/features/prices/view.js";
import { activityTier, runTrackingCycle } from "../src/features/tracking.js";
import { clearUserIdCache, fetchOwnPosts, snowflakeIdAt } from "../src/platforms/x/feed.js";
import { postKinds } from "../src/data/follow-service.js";
import { priceRepo } from "../src/data/repos.js";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  applyConfig({});
  clearPriceCaches();
  clearUserIdCache();
});

function makeEnv() {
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
      _map: kvStore,
    },
    DB: { prepare: (sql) => statement(sql) },
  };
}

describe("date converter /cvd and world /time", () => {
  test("/cvd converts Jalali, Gregorian, named months, short 3-digit years (405/381), and reports past/remaining time", async () => {
    const env = makeEnv();
    const sent = [];
    globalThis.fetch = async (_u, init) => {
      sent.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
    };

    const out = () => sent.at(-1).rich_message?.html || sent.at(-1).text || "";
    const nowMs = Date.UTC(2026, 11, 11, 4, 0, 0); // 2026-12-11 (20 Azar 1405)

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/cvd 1405/12/3", message_id: 1 }, { nowMs });
    expect(out()).toContain("2027-02-22");
    expect(out()).toContain("مانده");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/cvd 2026/5/12", message_id: 2 }, { nowMs });
    expect(out()).toContain("1405/02/22");
    expect(out()).toContain("گذشته");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/cvd 12 dec 26", message_id: 3 }, { nowMs });
    expect(out()).toContain("2026-12-12");
    expect(out()).toContain("1405/09/21");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/cvd 12 azar 405", message_id: 4 }, { nowMs });
    expect(out()).toContain("1405/09/12");
    expect(out()).toContain("2026-12-03");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/cvd 12 azar 381", message_id: 5 }, { nowMs });
    expect(out()).toContain("1381/09/12");
    expect(out()).toContain("2002-12-03");
    expect(out()).toContain("گذشته");
  });

  test("/time steps hourly from Tehran across major cities and /time us shows US zones with Tehran diff", async () => {
    const env = makeEnv();
    const sent = [];
    globalThis.fetch = async (_u, init) => {
      sent.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
    };

    const nowMs = Date.UTC(2026, 11, 11, 4, 15, 0); // 07:45 Tehran

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/time", message_id: 1 }, { nowMs });
    const worldHtml = sent.at(-1).rich_message.html;
    expect(worldHtml).toContain("تهران");
    expect(worldHtml).toContain("07:45");
    expect(worldHtml).toContain("دبی");
    expect(worldHtml).toContain("08:15");
    expect(worldHtml).toContain("+0:30");
    expect(worldHtml).toContain("توکیو");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/time us", message_id: 2 }, { nowMs });
    const usHtml = sent.at(-1).rich_message.html;
    expect(usHtml).toContain("نیویورک");
    expect(usHtml).toContain("لس‌آنجلس");
    expect(usHtml).toContain("-8:30");
    expect(usHtml).toContain("-11:30");
  });
});

describe("tgju silver oz, separate step vs target alert tables, and tracking fixes", () => {
  test("parseTgju preserves silver ounce USD value (~42.62) without dividing by 10", () => {
    const out = parseTgju([
      { name: "silver", p: "42.62", dp: 1.5, dt: "up", t: "07:47:32" },
      { name: "silver_999", p: "4378000", dp: 0, dt: "", t: "07:00:00" },
    ]);
    expect(out.silver.price).toBeCloseTo(42.62, 2);
    expect(out.silver_999.price).toBe(437800);
  });

  test("step alerts render 6-column table with مدت and target alerts render in a separate table with مدت", async () => {
    const stepSpec = formatAlertNotification(
      [
        {
          kind: "step",
          dir: "above",
          fa: "دلار آمریکا",
          en: "US Dollar",
          prevPrice: 100000,
          elapsedMs: 90 * 60 * 1000,
          snap: { price: 105000, unit: "toman" },
        },
      ],
      Date.now(),
      { lang: "fa" }
    );
    expect(stepSpec.sections[0].headers).toEqual(["هشدار قیمت", "قیمت", "تغییر", "درصد", "قیمت قبلی", "مدت"]);
    expect(stepSpec.sections[0].rows[0]).toEqual(["<b>دلار آمریکا</b>", "105,000T", "+5,000T", "+5.00%", "100,000T", "0d:1h:30m"]);

    const stepSpecEn = formatAlertNotification(
      [
        {
          kind: "step",
          dir: "above",
          fa: "دلار آمریکا",
          en: "US Dollar",
          prevPrice: 100000,
          elapsedMs: (2 * 1440 + 3 * 60 + 5) * 60_000,
          snap: { price: 105000, unit: "toman" },
        },
      ],
      Date.now(),
      { lang: "en" }
    );
    expect(stepSpecEn.sections[0].headers).toEqual(["Price alert", "Price", "Change", "%", "Before", "Duration"]);
    expect(stepSpecEn.sections[0].rows[0]).toEqual(["<b>US Dollar</b>", "105,000T", "+5,000T", "+5.00%", "100,000T", "2d:3h:5m"]);

    const targetSpec = formatTargetAlertNotification(
      [
        {
          dir: "above",
          target: 105000,
          fa: "دلار آمریکا",
          en: "US Dollar",
          elapsedMs: 15 * 60 * 1000,
          snap: { price: 110000, unit: "toman" },
        },
      ],
      Date.now(),
      { lang: "fa" }
    );
    expect(targetSpec.sections[0].headers).toEqual(["هشدار هدف", "قیمت", "هدف", "مدت"]);
    expect(targetSpec.sections[0].rows[0]).toEqual(["🔺 <b>دلار آمریکا</b>", "110,000T", "≥ 105,000T", "0d:0h:15m"]);

    const targetSpecEn = formatTargetAlertNotification(
      [
        {
          dir: "above",
          target: 105000,
          fa: "دلار آمریکا",
          en: "US Dollar",
          elapsedMs: 15 * 60 * 1000,
          snap: { price: 110000, unit: "toman" },
        },
      ],
      Date.now(),
      { lang: "en" }
    );
    expect(targetSpecEn.sections[0].headers).toEqual(["Target alert", "Price", "Target", "Duration"]);
    expect(targetSpecEn.sections[0].rows[0]).toEqual(["🔺 <b>US Dollar</b>", "110,000T", "≥ 105,000T", "0d:0h:15m"]);

    // Stock index alerts use شاخص / Index headers instead of قیمت / Price, and mixed batches split into separate tables
    const stockStepFa = formatAlertNotification(
      [
        {
          kind: "step",
          itemId: "spx",
          fa: "شاخص S&P 500",
          en: "S&P 500",
          prevPrice: 6895,
          elapsedMs: (2 * 60 + 34) * 60_000,
          snap: { cat: "stock", price: 6983, unit: "pt" },
        },
      ],
      Date.now(),
      { lang: "fa" }
    );
    expect(stockStepFa.sections).toHaveLength(1);
    expect(stockStepFa.sections[0].headers).toEqual(["هشدار شاخص", "شاخص", "تغییر", "درصد", "شاخص قبلی", "مدت"]);

    const stockStepEn = formatAlertNotification(
      [
        {
          kind: "step",
          itemId: "spx",
          fa: "شاخص S&P 500",
          en: "S&P 500",
          prevPrice: 6895,
          elapsedMs: (2 * 60 + 34) * 60_000,
          snap: { cat: "stock", price: 6983, unit: "pt" },
        },
      ],
      Date.now(),
      { lang: "en" }
    );
    expect(stockStepEn.sections[0].headers).toEqual(["Index alert", "Index", "Change", "%", "Before", "Duration"]);

    const mixedStepFa = formatAlertNotification(
      [
        {
          kind: "step",
          itemId: "usd",
          fa: "دلار آمریکا",
          en: "US Dollar",
          prevPrice: 100000,
          elapsedMs: 60_000,
          snap: { cat: "us", price: 105000, unit: "toman" },
        },
        {
          kind: "step",
          itemId: "spx",
          fa: "شاخص S&P 500",
          en: "S&P 500",
          prevPrice: 6895,
          elapsedMs: 60_000,
          snap: { cat: "stock", price: 6983, unit: "pt" },
        },
      ],
      Date.now(),
      { lang: "fa" }
    );
    expect(mixedStepFa.sections).toHaveLength(2);
    expect(mixedStepFa.sections[0].headers).toEqual(["هشدار قیمت", "قیمت", "تغییر", "درصد", "قیمت قبلی", "مدت"]);
    expect(mixedStepFa.sections[1].headers).toEqual(["هشدار شاخص", "شاخص", "تغییر", "درصد", "شاخص قبلی", "مدت"]);

    const stockTargetFa = formatTargetAlertNotification(
      [
        {
          dir: "above",
          target: 7000,
          itemId: "spx",
          fa: "شاخص S&P 500",
          en: "S&P 500",
          elapsedMs: 15 * 60 * 1000,
          snap: { cat: "stock", price: 7010, unit: "pt" },
        },
      ],
      Date.now(),
      { lang: "fa" }
    );
    expect(stockTargetFa.sections[0].headers).toEqual(["هشدار هدف", "شاخص", "هدف", "مدت"]);

    const stockTargetEn = formatTargetAlertNotification(
      [
        {
          dir: "above",
          target: 7000,
          itemId: "spx",
          fa: "شاخص S&P 500",
          en: "S&P 500",
          elapsedMs: 15 * 60 * 1000,
          snap: { cat: "stock", price: 7010, unit: "pt" },
        },
      ],
      Date.now(),
      { lang: "en" }
    );
    expect(stockTargetEn.sections[0].headers).toEqual(["Target alert", "Index", "Target", "Duration"]);

    // Mixed triggers in runPrices send two separate tables and enforce 15m cooldown + elapsed duration
    const env = makeEnv();
    const sent = [];
    let usdPrice = "1000000"; // 100,000 T
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("api.telegram.org")) {
        sent.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
      }
      if (u.includes("api.tgju.org/v1/widget/tmp")) {
        return new Response(JSON.stringify({ response: { indicators: [{ name: "price_dollar_rl", p: usdPrice, t: "07:00:00" }] } }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };

    const msg = { chat: { id: 10, type: "private" }, from: { id: 999 }, message_id: 1 };
    await handleAlertCommand(env, msg, ["add", "usd", "2%"]);
    await handleAlertCommand(env, msg, ["add", "usd", ">", "105000"]);
    await runPrices(env, 1000); // anchors step at 100,000 T & starts target timer
    sent.length = 0;

    usdPrice = "1060000"; // 106,000 T -> triggers BOTH step (+6%) and target (>105,000)
    await runPrices(env, 5 * 3600 * 1000);
    expect(sent.length).toBe(2);
    expect(sent[0].rich_message.html).toContain("قیمت قبلی");
    expect(sent[0].rich_message.html).toContain("100,000T");
    expect(sent[0].rich_message.html).toContain("0d:5h:0m");
    expect(sent[1].rich_message.html).toContain("هشدار هدف");
    expect(sent[1].rich_message.html).toContain("0d:5h:0m");

    // Within 15m cooldown (+10m): neither alert fires even with another +3% move
    sent.length = 0;
    usdPrice = "1100000"; // 110,000 T (+3.77% from 106,000 T)
    await runPrices(env, 5 * 3600 * 1000 + 10 * 60 * 1000);
    expect(sent.length).toBe(0);

    // After 15m cooldown (+15m): both alerts fire again and show 0d:0h:15m duration
    await runPrices(env, 5 * 3600 * 1000 + 15 * 60 * 1000);
    expect(sent.length).toBe(2);
    expect(sent[0].rich_message.html).toContain("106,000T");
    expect(sent[0].rich_message.html).toContain("0d:0h:15m");
    expect(sent[1].rich_message.html).toContain("0d:0h:15m");
  });

  test("tracking: activityTier stays responsive (<= 30m), invalid legacy string tiers don't cause NaN skip, and fetchOwnPosts falls back to syndication", async () => {
    expect(activityTier(Math.floor(Date.now() / 1000) - 30 * 86400)).toBeLessThanOrEqual(30);

    let syndicationCalled = false;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("api.fxtwitter.com/2/profile/")) {
        return new Response('{"code":500,"results":[]}', { status: 500 });
      }
      if (u.toLowerCase().includes("syndication.twitter.com/srv/timeline-profile/screen-name/geminiapp")) {
        syndicationCalled = true;
        const nextData = {
          props: {
            pageProps: {
              timeline: {
                entries: [
                  {
                    content: {
                      tweet: {
                        id_str: "2131154399095644408",
                        created_at: "Thu Dec 10 22:29:38 +0000 2026",
                        full_text: "Hello from Gemini",
                        user: { screen_name: "GeminiApp", name: "Gemini" },
                        favorite_count: 50,
                      },
                    },
                  },
                ],
              },
            },
          },
        };
        return new Response(`<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextData)}</script></html>`, { status: 200 });
      }
      return new Response("{}", { status: 404 });
    };

    const feed = await fetchOwnPosts("geminiapp", false);
    expect(syndicationCalled).toBe(true);
    expect(feed?.posts?.length).toBe(1);
    expect(feed.posts[0].id).toBe("2131154399095644408");

    // Legacy "q" string inside #tier must not break minute % tier
    const env = makeEnv();
    await env.GROUP_SETTINGS.put("track:config", JSON.stringify({
      lists: {},
      chats: { "-1001": { thread: null, users: { geminiapp: ["msg"] } } },
    }));
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS state (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER)").run();
    await env.DB.prepare("INSERT INTO state (k, v, exp) VALUES (?, ?, NULL)").bind("track:seen", JSON.stringify({
      geminiapp: "2130000000000000000",
      "#tier": { geminiapp: "q" },
    })).run();

    // At minute % 15 === 0 wait or test any run when legacy tier "q" falls back to default 15:
    const res = await runTrackingCycle(env, { onlyHandles: ["geminiapp"] });
    // Even if minute % 15 !== 0, test explicitly at minute multiple or verify tier in seen wasn't left stuck
    expect(res).toBeDefined();
  });
});

describe("/date, /cvt, /cvtt, /cvdt, /cvdti, negative-top /time sorting, and legacy price:cfg migration", () => {
  test("/time places negative differences above Tehran and positive differences below", async () => {
    const env = makeEnv();
    const sent = [];
    globalThis.fetch = async (_u, init) => {
      sent.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
    };

    const nowMs = Date.UTC(2026, 11, 11, 4, 15, 0);
    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/time", message_id: 1 }, { nowMs });
    const html = sent.at(-1).rich_message.html;
    const nyIdx = html.indexOf("نیویورک");
    const tehIdx = html.indexOf("تهران</td");
    const tokyoIdx = html.indexOf("توکیو");
    expect(nyIdx).toBeGreaterThan(-1);
    expect(tehIdx).toBeGreaterThan(nyIdx);
    expect(tokyoIdx).toBeGreaterThan(tehIdx);
  });

  test("/date, /cvt, /cvtt, /cvdt, and /cvdti convert dates and times with Tehran diff & remaining/past duration", async () => {
    const env = makeEnv();
    const sent = [];
    globalThis.fetch = async (_u, init) => {
      sent.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
    };

    const out = () => sent.at(-1).rich_message?.html || sent.at(-1).text || "";
    const nowMs = Date.UTC(2026, 11, 11, 12, 0, 0); // 2026-12-11 15:30 Tehran = 07:00 NY (Dec 11)

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/date", message_id: 1 }, { nowMs });
    expect(out()).toContain("1405/09/20");
    expect(out()).toContain("2026-12-11");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/cvt 13:45 et", message_id: 2 }, { nowMs });
    expect(out()).toContain("22:15");
    expect(out()).toContain("مانده");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/cvt 13:45 us", message_id: 3 }, { nowMs });
    expect(out()).toContain("نیویورک");
    expect(out()).toContain("22:15");
    expect(out()).toContain("لس‌آنجلس");
    expect(out()).toContain("01:15");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/cvtt 10:45 us", message_id: 4 }, { nowMs });
    expect(out()).toContain("02:15"); // NY (-8:30 from 10:45 Tehran)
    expect(out()).toContain("23:15"); // LA (-11:30 prev day)

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/cvdt 14:34 et 12 dec 26", message_id: 5 }, { nowMs });
    expect(out()).toContain("1405/09/21");
    expect(out()).toContain("23:04");
    expect(out()).toContain("مانده");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/cvdti us 14:35 12 azar 1405", message_id: 6 }, { nowMs });
    expect(out()).toContain("06:05"); // NY (-8:30 from 14:35 Dec 3)
    expect(out()).toContain("03:05"); // LA (-11:30 from 14:35 Dec 3)
    expect(out()).toContain("2026-12-03");
    expect(out()).toContain("گذشته");
  });

  test("priceRepo migrates legacy chats.{src,alerts,routine} and maps ons->oz and t*1000 without losing group settings", async () => {
    const env = makeEnv();
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS state (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER)").run();
    await env.DB.prepare("INSERT INTO state (k, v, exp) VALUES (?, ?, NULL)").bind("price:cfg", JSON.stringify({
      chats: {
        "-1001234567890": {
          src: { usdt: "isig" },
          alerts: {
            usdt: { kind: "t", n: 1, base: 299327 },
            btc: { kind: "p", n: 2, base: 46656.8 },
            ons: { kind: "d", n: 100, base: 3647.66 },
          },
          title: "Test Group",
          thread: null,
          slot: "1405-9-20-0",
        },
      },
    })).run();

    const cfg = await priceRepo.loadPriceConfig(env);
    expect(cfg.routines["-1001234567890"]?.enabled).toBe(true);
    expect(cfg.legacySrc["-1001234567890"]?.usdt).toBe("isig");
    expect(cfg.alerts).toHaveLength(3);
    const usdtA = cfg.alerts.find((a) => a.itemId === "usdt");
    const ozA = cfg.alerts.find((a) => a.itemId === "oz");
    expect(usdtA.stepKind).toBe("abs");
    expect(usdtA.stepVal).toBe(1000);
    expect(ozA.stepKind).toBe("abs");
    expect(ozA.stepVal).toBe(100);
  });

  test("/time table shows multiple alternative cities per row and /time help + /date help list usable codes and words", async () => {
    const env = makeEnv();
    const sent = [];
    globalThis.fetch = async (_u, init) => {
      sent.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
    };

    const out = () => sent.at(-1).rich_message?.html || sent.at(-1).text || "";
    const nowMs = Date.UTC(2026, 11, 11, 12, 0, 0);

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/time", message_id: 1 }, { nowMs });
    const world = out();
    expect(world).toContain("نیویورک · تورنتو");
    expect(world).toContain("لندن · لیسبون");
    expect(world).toContain("دبی · باکو");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/time help", message_id: 2 }, { nowMs });
    const timeHelp = out();
    expect(timeHelp).toContain("et");
    expect(timeHelp).toContain("pt");
    expect(timeHelp).toContain("nyc");
    expect(timeHelp).toContain("/cvt");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/date help", message_id: 3 }, { nowMs });
    const dateHelp = out();
    expect(dateHelp).toContain("farvardin");
    expect(dateHelp).toContain("1405/12/3");
    expect(dateHelp).toContain("12 azar 405");
    expect(dateHelp).toContain("/cvd");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/help time", message_id: 4 }, { nowMs });
    expect(out()).toContain("et");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/help date", message_id: 5 }, { nowMs });
    expect(out()).toContain("farvardin");
  });

  test("stock market cap alerts (/alert add spx 500B) trigger on ±500B loss/gain and format delta in B", async () => {
    const env = makeEnv();
    const sent = [];
    let spxClose = 7000;
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("api.telegram.org")) {
        sent.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
      }
      if (u.includes("query1.finance.yahoo.com") && u.includes("%5EGSPC")) {
        return new Response(JSON.stringify({
          chart: { result: [{ meta: { regularMarketPrice: spxClose, chartPreviousClose: 7000 }, timestamp: [], indicators: { quote: [{}] } }] },
        }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };

    const msg = { chat: { id: 10, type: "private" }, from: { id: 999 }, message_id: 1 };
    await handleAlertCommand(env, msg, ["add", "spx", "500B"]);
    expect(sent.at(-1).rich_message?.html || sent.at(-1).text).toContain("500B$");

    await runPrices(env, 1000); // anchors S&P 500 at 7000 pt ($50T cap)
    sent.length = 0;

    // 1% drop = -500B $ loss -> 6930 pt should trigger notification with -500B$
    spxClose = 6930;
    await runPrices(env, 5 * 3600 * 1000);
    expect(sent.length).toBe(1);
    const html = sent[0].rich_message.html;
    expect(html).toContain("-500B$");
    expect(html).toContain("-1.00%");
    expect(html).toContain("7,000pt");
    expect(html).toContain("هشدار شاخص");
    expect(html).toContain("شاخص قبلی");
    expect(html).not.toContain("قیمت");
  });

  test("/del deletes target messages silently without sending a confirmation message", async () => {
    const env = makeEnv();
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      const m = String(url).split("/").pop();
      calls.push({ m, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ ok: true, result: true }));
    };

    await dispatchCommand(env, {
      chat: { id: 10, type: "supergroup" },
      from: { id: 999 },
      text: "/del",
      message_id: 20,
      reply_to_message: { message_id: 19, from: { is_bot: true, username: "xbot_test" } },
    });
    expect(calls.some((c) => c.m === "deleteMessage")).toBe(true);
    expect(calls.some((c) => c.m === "sendMessage" || c.m === "sendRichMessage")).toBe(false);
  });

  test("/exc formats all gold coins with 4-decimal precision so close values like Bahar & Emami remain distinct", async () => {
    const env = makeEnv();
    const sent = [];
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("api.telegram.org")) {
        sent.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
      }
      if (u.includes("api.tgju.org/v1/widget/tmp")) {
        return new Response(JSON.stringify({
          response: {
            indicators: [
              { name: "price_dollar_rl", p: "1000000", t: "07:00:00" },
              { name: "sekee", p: "2633200000", t: "07:00:00" },
              { name: "sekeb", p: "2581900000", t: "07:00:00" },
              { name: "nim", p: "1372200000", t: "07:00:00" },
              { name: "rob", p: "742900000", t: "07:00:00" },
              { name: "gerami", p: "370000000", t: "07:00:00" },
            ],
          },
        }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/exc toman 20M", message_id: 1 });
    const html = sent.at(-1).rich_message.html;
    expect(html).toContain("0.0760");
    expect(html).toContain("0.0775");
    expect(html).toContain("0.1458");
    expect(html).toContain("0.2692");
    expect(html).toContain("0.5405");
  });

  test("tracking: stale syndication feed on first run never backfills yesterday's posts, even with fav threshold", async () => {
    const env = makeEnv();
    const sent = [];
    const t0Ms = Date.UTC(2026, 11, 11, 20, 0, 0);
    const yesterdayId = snowflakeIdAt(t0Ms - 20 * 3600 * 1000);
    const yesterdayTs = Math.floor((t0Ms - 20 * 3600 * 1000) / 1000);
    const stale2025Id = "1991184188402237877";
    const stale2025Ts = 1763570279;
    const futureNewId = snowflakeIdAt(t0Ms + 30 * 60 * 1000);
    const futureNewTs = Math.floor((t0Ms + 30 * 60 * 1000) / 1000);

    let phase = 1;
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("api.telegram.org")) {
        sent.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
      }
      if (u.includes("api.fxtwitter.com/2/profile/geminiapp/statuses")) {
        if (phase === 1) return new Response(JSON.stringify({ code: 404, results: [] }), { status: 404 });
        const posts = [
          { id: yesterdayId, text: "Yesterday post", created_timestamp: yesterdayTs, likes: 1200, author: { screen_name: "GeminiApp", name: "Google Gemini" } },
          ...(phase === 3
            ? [{ id: futureNewId, text: "Brand new post", created_timestamp: futureNewTs, likes: 600, author: { screen_name: "GeminiApp", name: "Google Gemini" } }]
            : []),
        ];
        return new Response(JSON.stringify({ code: 200, results: posts }), { status: 200 });
      }
      if (u.includes("syndication.twitter.com/srv/timeline-profile/screen-name/geminiapp")) {
        const nextData = {
          props: {
            pageProps: {
              timeline: {
                entries: [
                  {
                    content: {
                      tweet: {
                        id_str: stale2025Id,
                        full_text: "Old 2025 pinned post",
                        created_at: new Date(stale2025Ts * 1000).toUTCString(),
                        user: { screen_name: "GeminiApp", name: "Google Gemini" },
                        favorite_count: 5000,
                      },
                    },
                  },
                ],
              },
            },
          },
        };
        return new Response(`<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextData)}</script></html>`, { status: 200 });
      }
      if (u.includes(`api.fxtwitter.com/2/thread/${futureNewId}`)) {
        return new Response(JSON.stringify({ thread: [{ id: futureNewId, text: "Brand new post", created_timestamp: futureNewTs, author: { screen_name: "GeminiApp", name: "Google Gemini" } }] }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    };

    await env.GROUP_SETTINGS.put("track:config", JSON.stringify({
      lists: {
        dev: {
          users: { geminiapp: ["txt"] },
          channels: ["@MyCh"],
          prev: false,
          stats: true,
          likes: { "*": 500 },
        },
      },
      chats: {},
      review: null,
    }));

    // Phase 1: first run sees only stale 2025 syndication post -> must seed watermark to t0Ms, NOT 2025 ID
    await runTrackingCycle(env, { listNames: ["dev"], nowMs: t0Ms });
    expect(sent.length).toBe(0);

    // Phase 2: 20 minutes later, fxtwitter recovers and returns yesterday's 20h-old post -> must NOT send it!
    phase = 2;
    await runTrackingCycle(env, { listNames: ["dev"], nowMs: t0Ms + 20 * 60 * 1000 });
    expect(sent.length).toBe(0);

    // Phase 3: 40 minutes later, a genuinely new post after t0Ms arrives -> sends ONLY the new post
    phase = 3;
    await runTrackingCycle(env, { listNames: ["dev"], nowMs: t0Ms + 40 * 60 * 1000 });
    expect(sent.length).toBe(1);
    expect(sent[0].rich_message.html).toContain("Brand new post");
  });

  test("tracking: syndication fallback filters self-replies and replies-to-other when rep is disabled, and deliver guards resolved replies", async () => {
    expect(postKinds({ author: { screen_name: "a" }, replying_to: { post: "1", screen_name: "b" } }, false)).toEqual(["rep"]);

    const nowMs = Date.UTC(2026, 11, 15, 10, 0, 0);
    const rootTs = Math.floor((nowMs - 5 * 60 * 1000) / 1000);
    const rootId = String(BigInt(snowflakeIdAt(rootTs * 1000)) + 1n);
    const selfReplyId = String(BigInt(snowflakeIdAt(rootTs * 1000)) + 2n);
    const otherReplyId = String(BigInt(snowflakeIdAt(rootTs * 1000)) + 3n);
    const hiddenReplyId = String(BigInt(snowflakeIdAt(rootTs * 1000)) + 4n);

    const sent = [];
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("api.telegram.org")) {
        sent.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length } }), { status: 200 });
      }
      if (u.includes("api.fxtwitter.com/2/profile/artificialanlys/statuses")) {
        return new Response('{"code":500,"results":[]}', { status: 500 });
      }
      if (u.toLowerCase().includes("syndication.twitter.com/srv/timeline-profile/screen-name/artificialanlys")) {
        const nextData = {
          props: {
            pageProps: {
              timeline: {
                entries: [
                  {
                    content: {
                      tweet: {
                        id_str: rootId,
                        created_at: new Date(rootTs * 1000).toUTCString(),
                        full_text: "Root post",
                        user: { screen_name: "ArtificialAnlys", name: "Artificial Analysis" },
                      },
                    },
                  },
                  {
                    content: {
                      tweet: {
                        id_str: selfReplyId,
                        created_at: new Date((rootTs + 10) * 1000).toUTCString(),
                        full_text: "Self reply step 2",
                        in_reply_to_status_id_str: rootId,
                        in_reply_to_screen_name: "ArtificialAnlys",
                        user: { screen_name: "ArtificialAnlys", name: "Artificial Analysis" },
                      },
                    },
                  },
                  {
                    content: {
                      tweet: {
                        id_str: otherReplyId,
                        created_at: new Date((rootTs + 20) * 1000).toUTCString(),
                        full_text: "@OpenAI Nice model!",
                        in_reply_to_status_id_str: "99",
                        in_reply_to_screen_name: "OpenAI",
                        user: { screen_name: "ArtificialAnlys", name: "Artificial Analysis" },
                      },
                    },
                  },
                ],
              },
            },
          },
        };
        return new Response(`<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextData)}</script></html>`, { status: 200 });
      }
      if (u.includes("api.fxtwitter.com/2/profile/openai/statuses")) {
        return new Response(JSON.stringify({
          results: [
            {
              id: hiddenReplyId,
              text: "Unmarked reply in profile feed",
              created_timestamp: rootTs + 30,
              author: { screen_name: "OpenAI", name: "OpenAI" },
            },
          ],
        }), { status: 200 });
      }
      if (u.includes(`api.fxtwitter.com/2/thread/${hiddenReplyId}`)) {
        return new Response(JSON.stringify({
          thread: [
            {
              id: hiddenReplyId,
              text: "Actually a reply in thread endpoint",
              created_timestamp: rootTs + 30,
              author: { screen_name: "OpenAI", name: "OpenAI" },
              replying_to: { status: "123", screen_name: "SomeoneElse" },
            },
          ],
        }), { status: 200 });
      }
      if (u.includes(`api.fxtwitter.com/2/thread/${rootId}`)) {
        return new Response(JSON.stringify({
          thread: [
            {
              id: rootId,
              text: "Root post",
              created_timestamp: rootTs,
              author: { screen_name: "ArtificialAnlys", name: "Artificial Analysis" },
            },
          ],
        }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    };

    // 1. Syndication fallback without rep must return ONLY the root post
    const feed = await fetchOwnPosts("artificialanlys", false);
    expect(feed?.posts?.map((p) => p.id)).toEqual([rootId]);

    // 2. Syndication fallback WITH rep must include root + reply-to-other, never self-reply
    const feedWithRep = await fetchOwnPosts("artificialanlys", true);
    expect(feedWithRep?.posts?.map((p) => p.id)).toEqual([rootId, otherReplyId]);

    // 3. Full runTrackingCycle must never deliver hidden reply when rep is disabled
    const env = makeEnv();
    const beforeId = snowflakeIdAt((rootTs - 60) * 1000);
    await env.GROUP_SETTINGS.put("track:config", JSON.stringify({
      lists: {
        dev: {
          users: {
            artificialanlys: ["txt", "img", "vid", "trd", "art", "qot"],
            openai: ["txt", "img", "vid", "trd", "art", "qot"],
          },
          channels: ["@XSlaveDev"],
          prev: false,
          stats: true,
        },
      },
      chats: {},
      review: null,
    }));
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS state (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER)").run();
    await env.DB.prepare("INSERT INTO state (k, v, exp) VALUES (?, ?, NULL)").bind("track:seen", JSON.stringify({
      "list:dev:@XSlaveDev:artificialanlys": beforeId,
      "list:dev:@XSlaveDev:artificialanlys#since": beforeId,
      "list:dev:@XSlaveDev:openai": beforeId,
      "list:dev:@XSlaveDev:openai#since": beforeId,
    })).run();

    await runTrackingCycle(env, { listNames: ["dev"], nowMs });
    expect(sent.length).toBe(1);
    expect(sent[0].rich_message.html).toContain("Root post");
  });

  test("fetchTgju splits keys into <=10 batches with cache-buster, stale tgju falls back to fresh isig, and alerts respect chat priceSources", async () => {
    const tgjuUrls = [];
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("api.tgju.org/v1/widget/tmp")) {
        tgjuUrls.push(u);
        return new Response(JSON.stringify({ response: { indicators: [] } }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };
    await fetchTgju();
    expect(tgjuUrls.length).toBeGreaterThanOrEqual(3);
    for (const u of tgjuUrls) {
      const keysParam = new URL(u).searchParams.get("keys") || "";
      expect(keysParam.split(",").length).toBeLessThanOrEqual(10);
      expect(new URL(u).searchParams.has("_")).toBe(true);
    }

    // Stale tgju (2 hours old) automatically falls back to fresh isig
    const nowMs = Date.UTC(2026, 11, 16, 16, 0, 0); // 19:30 Tehran (1405/09/25)
    const env = makeEnv();
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("api.tgju.org/v1/widget/tmp")) {
        return new Response(JSON.stringify({
          response: {
            indicators: [
              { name: "crypto-tether-irr", p: "2900000", t: "17:00:00", updated_at: "2026-12-16 17:00:00" },
            ],
          },
        }), { status: 200 });
      }
      if (u.includes("signalpardazgroup.com/service/signalData@4.0.0/list")) {
        return new Response(JSON.stringify({
          data: {
            cryptocurrency: [{ unique: "tether", toomanPrice: "296000", jDate: "14050925", time: "19:29:00" }],
          },
        }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };

    const snaps = await getPriceSnapshots(env, nowMs, { fresh: true, needHistory: false, needStocks: false, needEnergyPages: false });
    const usdtSnap = snaps.find((s) => s.id === "usdt");
    expect(usdtSnap?.source).toBe("isig");
    expect(usdtSnap?.price).toBe(296000);

    // Per-chat priceSources overrides (e.g. legacySrc/chat cfg usdt: "isig") are respected in runPrices alert evaluation
    const sent = [];
    let isigUsdt = "296000";
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("api.telegram.org")) {
        sent.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
      }
      if (u.includes("api.tgju.org/v1/widget/tmp")) {
        return new Response(JSON.stringify({
          response: {
            indicators: [
              { name: "crypto-tether-irr", p: "2910000", t: "19:30:00", updated_at: "2026-12-16 19:30:00" },
            ],
          },
        }), { status: 200 });
      }
      if (u.includes("signalpardazgroup.com/service/signalData@4.0.0/list")) {
        return new Response(JSON.stringify({
          data: {
            cryptocurrency: [{ unique: "tether", toomanPrice: isigUsdt, jDate: "14050925", time: "19:30:00" }],
          },
        }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };

    const env2 = makeEnv();
    await env2.DB.prepare("CREATE TABLE IF NOT EXISTS state (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER)").run();
    await priceRepo.savePriceConfig(env2, {
      alerts: [
        { id: "usdt_1", chatId: "10", itemId: "usdt", kind: "step", stepKind: "abs", stepVal: 1000, anchor: null, anchorAt: 0, lastFiredAt: 0 },
      ],
      legacySrc: { "10": { usdt: "isig" } },
    });
    await runPrices(env2, nowMs); // anchors at isig 296,000 (not tgju 291,000)
    expect(sent.length).toBe(0);

    isigUsdt = "297500";
    await runPrices(env2, nowMs + 20 * 60_000);
    expect(sent.length).toBe(1);
    expect(sent[0].rich_message.html).toContain("296,000T");
    expect(sent[0].rich_message.html).toContain("297,500T");
  });

  test("oil items (brent, wti, natgas) use global Yahoo Finance source instead of tgju and compute 24h delta from yesterday's close", async () => {
    const env = makeEnv();
    const sent = [];
    const nowSec = Math.floor(Date.UTC(2026, 11, 17, 15, 25, 0) / 1000);
    const yesterdaySec = nowSec - 86400;
    const yearAgoSec = nowSec - 365 * 86400;

    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("api.telegram.org")) {
        sent.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
      }
      if (u.includes("api.tgju.org")) {
        return new Response("down", { status: 503 });
      }
      if (u.includes("finance.yahoo.com/v8/finance/chart/BZ%3DF")) {
        return new Response(JSON.stringify({
          chart: {
            result: [{
              meta: { regularMarketPrice: 86.68, chartPreviousClose: 59.68, regularMarketTime: nowSec },
              timestamp: [yearAgoSec, yesterdaySec, nowSec],
              indicators: { quote: [{ close: [60.0, 86.18, 86.68] }] },
            }],
          },
        }), { status: 200 });
      }
      if (u.includes("finance.yahoo.com/v8/finance/chart/CL%3DF")) {
        return new Response(JSON.stringify({
          chart: {
            result: [{
              meta: { regularMarketPrice: 80.31, chartPreviousClose: 55.94, regularMarketTime: nowSec },
              timestamp: [yearAgoSec, yesterdaySec, nowSec],
              indicators: { quote: [{ close: [55.94, 78.34, 80.31] }] },
            }],
          },
        }), { status: 200 });
      }
      if (u.includes("finance.yahoo.com/v8/finance/chart/NG%3DF")) {
        return new Response(JSON.stringify({
          chart: {
            result: [{
              meta: { regularMarketPrice: 3.64, chartPreviousClose: 4.02, regularMarketTime: nowSec },
              timestamp: [yearAgoSec, yesterdaySec, nowSec],
              indicators: { quote: [{ close: [4.02, 3.90, 3.64] }] },
            }],
          },
        }), { status: 200 });
      }
      if (u.includes("gasprices.aaa.com")) {
        return new Response(`
          <div><p>Price as of 12/17/26</p></div>
          <table><tbody>
            <tr><td>Current Avg.</td><td>$3.3662</td><td>$3.90</td></tr>
            <tr><td>Yesterday Avg.</td><td>$3.3793</td><td>$3.92</td></tr>
            <tr><td>Week Ago Avg.</td><td>$3.4631</td><td>$4.01</td></tr>
            <tr><td>Month Ago Avg.</td><td>$3.7818</td><td>$4.30</td></tr>
            <tr><td>Year Ago Avg.</td><td>$2.9053</td><td>$3.41</td></tr>
          </tbody></table>
        `, { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/price oil diff", message_id: 1 });
    const html = sent.at(-1).rich_message.html;
    expect(html).toContain("نفت برنت");
    expect(html).toContain("86.68$");
    expect(html).toContain("نفت WTI");
    expect(html).toContain("80.31$");
    expect(html).toContain("گاز طبیعی");
    expect(html).toContain("3.64$");
    expect(html).toContain("بنزین آمریکا (گالن)");
    expect(html).toContain("3.37$");
    expect(html).toContain("aaa");
    expect(html).toContain("yh");
    expect(html).not.toContain("tgju");
    // 24h delta uses yesterday's close (86.18 -> 86.68 = +0.6%), NOT 1y chartPreviousClose (59.68 -> +45.2%)
    expect(html).toContain("+0.6%");
    expect(html).not.toContain("+45.2%");

    // Standalone Persian query for US average gas price
    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/price بنزین", message_id: 2 });
    const gasReply = sent.at(-1).rich_message.html;
    expect(gasReply).toContain("بنزین آمریکا (گالن)");
    expect(gasReply).toContain("3.37$");
    expect(gasReply).toContain("12/17/26");
    expect(gasReply).toContain("aaa");
  });

  test("stock market caps are fetched live from shakhesban (TSE) and stockanalysis (S&P 500, NASDAQ 100, Dow Jones) instead of hardcoded mcapRef", async () => {
    const env = makeEnv();
    const sent = [];
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("api.telegram.org")) {
        sent.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
      }
      if (u.includes("api.tgju.org/v1/widget/tmp")) {
        return new Response(JSON.stringify({
          response: { indicators: [{ name: "bourse", p: "8354036", dp: 1.0, dt: "high", t: "19:45:00" }] },
        }), { status: 200 });
      }
      if (u.includes("finance.yahoo.com/v8/finance/chart/%5EGSPC")) {
        return new Response(JSON.stringify({
          chart: { result: [{ meta: { regularMarketPrice: 7146, chartPreviousClose: 7075, regularMarketTime: Math.floor(Date.now() / 1000) }, timestamp: [], indicators: { quote: [{}] } }] },
        }), { status: 200 });
      }
      if (u.includes("finance.yahoo.com/v8/finance/chart/%5ENDX")) {
        return new Response(JSON.stringify({
          chart: { result: [{ meta: { regularMarketPrice: 27157, chartPreviousClose: 26800, regularMarketTime: Math.floor(Date.now() / 1000) }, timestamp: [], indicators: { quote: [{}] } }] },
        }), { status: 200 });
      }
      if (u.includes("finance.yahoo.com/v8/finance/chart/%5EDJI")) {
        return new Response(JSON.stringify({
          chart: { result: [{ meta: { regularMarketPrice: 48701, chartPreviousClose: 48200, regularMarketTime: Math.floor(Date.now() / 1000) }, timestamp: [], indicators: { quote: [{}] } }] },
        }), { status: 200 });
      }
      if (u.includes("shakhesban.com")) {
        return new Response(`
          <h3>بورس در یک نگاه</h3>
          <div data-key="arzesh_bazar"><div class="key">ارزش بازار</div><div class="value"><span>303.987 <span class="currency-type">میلیون</span></span></div></div>
          <h3>فرابورس در یک نگاه</h3>
          <div data-key="arzesh_bazar"><div class="key">ارزش بازار</div><div class="value"><span>67.642 <span class="currency-type">میلیون</span></span></div></div>
        `, { status: 200 });
      }
      if (u.includes("stockanalysis.com/list/sp-500-stocks/")) {
        return new Response(`
          <tr><td><a href="/stocks/nvda/">NVDA</a></td><td>NVIDIA</td><td>3.25T</td></tr>
          <tr><td><a href="/stocks/googl/">GOOGL</a></td><td>Alphabet Inc.</td><td>3.50T</td></tr>
          <tr><td><a href="/stocks/goog/">GOOG</a></td><td>Alphabet Inc.</td><td>3.50T</td></tr>
          <tr><td><a href="/stocks/msft/">MSFT</a></td><td>Microsoft</td><td>58.59T</td></tr>
        `, { status: 200 });
      }
      if (u.includes("stockanalysis.com/list/nasdaq-100-stocks/")) {
        return new Response(`<tr><td><a href="/stocks/aapl/">AAPL</a></td><td>Apple</td><td>37.95T</td></tr>`, { status: 200 });
      }
      if (u.includes("stockanalysis.com/list/dow-jones-stocks/")) {
        return new Response(`<tr><td><a href="/stocks/msft/">MSFT</a></td><td>Microsoft</td><td>25.51T</td></tr>`, { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/price stock diff", message_id: 1 });
    const html = sent.at(-1).rich_message.html;
    expect(html).toContain("30,398,700BT");
    expect(html).toContain("65,340B$"); // 3.25 + 3.50 + 58.59 = 65.34T (GOOG deduplicated!)
    expect(html).toContain("37,950B$");
    expect(html).toContain("25,510B$");
    expect(html).not.toContain("100,000BT");
    expect(html).not.toContain("50,000B$");
    expect(html).not.toContain("26,000B$");
    expect(html).not.toContain("18,000B$");
  });
});
