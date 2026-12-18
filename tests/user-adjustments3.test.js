import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { applyConfig } from "../src/config.js";
import { dispatchCommand } from "../src/commands/router.js";
import { clearPriceCaches, runPrices } from "../src/features/prices/bot.js";
import { presentX } from "../src/platforms/telegram/presenters/x.js";
import { renderRich } from "../src/platforms/telegram/render.js";
import { tableSpec } from "../src/platforms/telegram/message.js";
import { resetOffload } from "../src/slave/client.js";
import { resolveX } from "../src/platforms/x/service.js";
import { parseXTarget } from "../src/platforms/x/target.js";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  applyConfig({});
  clearPriceCaches();
  resetOffload();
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
    },
    DB: { prepare: (sql) => statement(sql) },
  };
}

describe("user round-3 adjustments", () => {
  test("nested quotes nest inside <blockquote> with L1/L2 citations and badge sits after name", async () => {
    const sent = [];
    globalThis.fetch = async (_u, init) => {
      sent.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }));
    };

    await presentX(
      { BOT_TOKEN: "1:t" },
      10,
      null,
      {
        platform: "x",
        kind: "post",
        post: { id: "1", text: "Root" },
        chain: [
          { id: "1", text: "Root", author: { name: "Ali", screen_name: "ali", verification: { verified: true, type: "blue" } } },
          { id: "2", text: "Mid", author: { name: "Bob", screen_name: "bob" }, media: { videos: [{ url: "https://v/1.mp4", type: "video" }] } },
          { id: "3", text: "Leaf", author: { name: "Cat", screen_name: "cat" } },
        ],
      }
    );

    const html = sent[0].rich_message.html;
    expect(html).toContain("<b>Ali</b> 🔹");
    expect(html).toContain("<tg-slideshow><video src=\"https://v/1.mp4\"></video></tg-slideshow>");
    expect(html).toContain("<blockquote expandable>");
    expect(html).toContain("<cite>Quote L1</cite>");
    expect(html).toContain("<cite>Quote L2</cite>");
    expect(html).not.toContain("Original");
  });

  test("alert notifications render as table without source or time columns", async () => {
    const env = makeEnv();
    const sent = [];
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("api.telegram.org")) {
        sent.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }));
      }
      if (u.includes("api.tgju.org/v1/widget/tmp")) {
        return new Response(
          JSON.stringify({ response: { indicators: [{ name: "price_dollar_rl", p: "1100000", t: "07:00:00" }] } }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 200 });
    };

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 999 }, text: "/alert add usd > 105000", message_id: 1 });
    await runPrices(env, Date.now());
    const html = sent.at(-1).rich_message.html;
    expect(html).toContain("<table");
    expect(html).toContain("110,000T");
    expect(html).not.toContain("tgju");
    expect(html).not.toContain("07:00");
  });

  test("strict RTL table cells lock direction on mobile/desktop with BiDi markers and silver 1g + silver oz appear in gold & /exc", async () => {
    const html = renderRich(tableSpec({ headers: ["نام", "قیمت"], rows: [["دلار", "100,000 T"]], rtl: true }));
    expect(html).toContain('dir="rtl"');
    expect(html).toContain("\u200Fدلار");
    expect(html).toContain("\u200E100,000 T");

    const env = makeEnv();
    const sent = [];
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("api.telegram.org")) {
        sent.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }));
      }
      if (u.includes("api.tgju.org/v1/widget/tmp")) {
        return new Response(
          JSON.stringify({
            response: {
              indicators: [
                { name: "price_dollar_rl", p: "1000000", t: "07:00:00" },
                { name: "geram18", p: "50000000", t: "07:00:00" },
                { name: "ons", p: "2600", t: "07:00:00" },
                { name: "silver_999", p: "4378000", t: "07:00:00" },
                { name: "silver", p: "42.64", t: "07:20:37" },
              ],
            },
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 200 });
    };

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/price gold", message_id: 1 });
    const goldHtml = sent.at(-1).rich_message.html;
    expect(goldHtml).toContain("نقره ۱ گرم");
    expect(goldHtml).toContain("انس جهانی نقره");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/exc toman 10M", message_id: 2 });
    const excHtml = sent.at(-1).rich_message.html;
    expect(excHtml).toContain("نقره ۱ گرم");
    expect(excHtml).toContain("انس جهانی نقره");
  });

  test("resolveX runs directly on Cloudflare without unnecessary Vercel offload round-trip", async () => {
    applyConfig({ RENDER_URL: "https://xbot.vercel.app/api/card", RENDER_SECRET: "sec" });
    let workCalls = 0;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("/api/work")) {
        workCalls++;
        return new Response("{}", { status: 500 });
      }
      if (u.includes("api.fxtwitter.com")) {
        return new Response(JSON.stringify({ tweet: { id: "5", text: "fast cf edge", author: { screen_name: "a", name: "A" } } }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    };

    const res = await resolveX(parseXTarget("https://x.com/a/status/5"));
    expect(workCalls).toBe(0);
    expect(res?.post?.text).toBe("fast cf edge");
  });

  test("single-item replies show mcap with · & B$, general tables omit mcap except stock table (شاخص/ارزش بازار), and بورس تهران resolves", async () => {
    const env = makeEnv();
    const sent = [];
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("api.telegram.org")) {
        sent.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
      }
      if (u.includes("api.tgju.org/v1/widget/tmp")) {
        return new Response(
          JSON.stringify({
            response: {
              indicators: [
                { name: "crypto-tether-irr", p: "2904310", t: "10:25:00" },
                { name: "bourse", p: "2500000", t: "10:25:00" },
                { name: "ons", p: "3670", t: "10:25:00" },
                { name: "silver", p: "42.14", t: "10:25:00" },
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
                { unique: "tether", close: "1", toomanPrice: "290431", mrktCap: "171700000000", time: "10:25:00" },
                { unique: "bitcoin", close: "44469", chg24h: 1.5, mrktCap: "894700000000", time: "10:25:00" },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (u.includes("finance.yahoo.com")) {
        return new Response(
          JSON.stringify({
            chart: { result: [{ meta: { regularMarketPrice: 6893, chartPreviousClose: 6900, regularMarketTime: Math.floor(Date.UTC(2026, 11, 16, 6, 55) / 1000) }, timestamp: [], indicators: { quote: [{}] } }] },
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 200 });
    };

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/price usdt", message_id: 1 });
    const faUsdt = sent.at(-1).rich_message.html;
    expect(faUsdt).toBe("<p><b>تتر:</b> <code>290,431 تومان \u200F· \u200E172B$\u200E</code> \u200F· <code>\u200E10:25\u200E \u200F· \u200Eisig\u200E</code></p>");
    expect(faUsdt).not.toContain("(");
    expect(faUsdt).not.toContain(")");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/price btc", message_id: 2 });
    expect(sent.at(-1).rich_message.html).toBe("<p><b>بیت‌کوین:</b> <code>\u200E44,469$\u200E \u200F· \u200E895B$\u200E</code> \u200F· <code>\u200E10:25\u200E \u200F· \u200Eisig\u200E</code></p>");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/price oz", message_id: 3 });
    expect(sent.at(-1).rich_message.html).toContain("\u200E3,670$\u200E \u200F· \u200E25,518B$\u200E");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/price silver_oz", message_id: 4 });
    expect(sent.at(-1).rich_message.html).toContain("\u200E42.14$\u200E \u200F· \u200E2,372B$\u200E");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/price spx", message_id: 5 });
    expect(sent.at(-1).rich_message.html).toContain("\u200E6,893pt\u200E \u200F· \u200E50,000B$\u200E");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/price بورس تهران", message_id: 6 });
    expect(sent.at(-1).rich_message.html).toBe(
      "<p><b>بورس تهران:</b> <code>\u200E2,500,000pt\u200E \u200F· 100KB تومان</code> \u200F· <code>\u200E10:25\u200E \u200F· \u200Etgju\u200E</code></p>"
    );

    // General crypto table omits market cap
    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/price crypto diff", message_id: 7 });
    const cryptoTable = sent.at(-1).rich_message.html;
    expect(cryptoTable).toContain("44,469$");
    expect(cryptoTable).not.toContain("895B$");
    expect(cryptoTable).not.toContain("172B$");
    expect(cryptoTable).toContain("+1.5% ·");
    expect(cryptoTable).not.toContain("(");

    // Stock table uses شاخص and ارزش بازار instead of قیمت, and uses T/BT in tables
    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/price stock", message_id: 8 });
    const stockTable = sent.at(-1).rich_message.html;
    expect(stockTable).toContain("شاخص");
    expect(stockTable).toContain("ارزش بازار");
    expect(stockTable).not.toContain("قیمت");
    expect(stockTable).toContain("بورس تهران");
    expect(stockTable).toContain("100KBT");
    expect(stockTable).toContain("50,000B$");
    expect(stockTable).not.toContain("تومان");
    expect(stockTable).not.toContain("(");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 999 }, text: "/cfg lang en", message_id: 9 });
    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/price usdt", message_id: 10 });
    expect(sent.at(-1).rich_message.html).toBe("<p><b>Tether:</b> <code>290,431T · 172B$</code> · <code>10:25 · isig</code></p>");
  });
});
