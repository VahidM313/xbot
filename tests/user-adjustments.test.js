import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { applyConfig } from "../src/config.js";
import { dispatchCommand } from "../src/commands/router.js";
import { clearPriceCaches, runPrices } from "../src/features/prices/bot.js";
import { notifyOwnerOfTrigger } from "../src/master/notify.js";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  applyConfig({});
  clearPriceCaches();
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

describe("user adjustments: 6h price routine, persistent source, Persian default, and compact trigger", () => {
  test("6h routine fires at 00:00, 06:00, 12:00, 18:00 Tehran time as a table", async () => {
    const env = makeEnv();
    const tgCalls = [];
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("api.telegram.org")) {
        tgCalls.push({ method: u.split("/").pop(), body: JSON.parse(init.body) });
        return new Response(JSON.stringify({ ok: true, result: { message_id: tgCalls.length } }));
      }
      if (u.includes("api.tgju.org/v1/widget/tmp")) {
        return new Response(JSON.stringify({ response: { indicators: [{ name: "price_dollar_rl", p: "1000000", dp: 1, dt: "high", t: "12:00:00" }] } }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 999 }, text: "/cfg routine on", message_id: 1 });

    // 12:05 IRST (08:35 UTC) -> 12h slot fires as table (sendRichMessage)
    const noonIrst = Date.UTC(2026, 11, 10, 8, 35);
    const r1 = await runPrices(env, noonIrst);
    expect(r1.sentRoutines).toBe(1);
    expect(tgCalls.at(-1).method).toBe("sendRichMessage");
    expect(tgCalls.at(-1).body.rich_message.html).toContain("<table");

    // 12:15 IRST -> same 6h slot does NOT double-send
    const r2 = await runPrices(env, Date.UTC(2026, 11, 10, 8, 45));
    expect(r2.sentRoutines).toBe(0);

    // 18:05 IRST (14:35 UTC) -> next 6h slot fires
    const r3 = await runPrices(env, Date.UTC(2026, 11, 10, 14, 35));
    expect(r3.sentRoutines).toBe(1);
  });

  test("/cfg src persists default price source for the chat", async () => {
    const env = makeEnv();
    const tgCalls = [];
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("api.telegram.org")) {
        tgCalls.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true, result: { message_id: tgCalls.length } }));
      }
      if (u.includes("api.tgju.org/v1/widget/tmp")) {
        return new Response(JSON.stringify({ response: { indicators: [{ name: "price_dollar_rl", p: "1000000", t: "10:00:00" }] } }), { status: 200 });
      }
      if (u.includes("alanchand.com/live")) {
        return new Response(JSON.stringify({ ts: 1, items: { "c.usd": { n: 103000, p: 0.2 } } }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 999 }, text: "/cfg src alch", message_id: 1 });
    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/price usd", message_id: 2 });
    const html = tgCalls.at(-1).rich_message.html;
    expect(html).toContain("103,000 تومان");
    expect(html).toContain("alch");
  });

  test("notifyOwnerOfTrigger sends 2 compact lines without emojis", async () => {
    const env = makeEnv();
    const tgCalls = [];
    globalThis.fetch = async (_u, init) => {
      tgCalls.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }));
    };

    await notifyOwnerOfTrigger(
      env,
      { from: { id: 7, first_name: "Ali", username: "ali" }, chat: { id: -100, title: "News" }, date: 1797000000 },
      [{ xUrl: "https://x.com/u/status/1" }]
    );
    const html = tgCalls.at(-1).rich_message.html;
    expect(html.split("</p>").filter((x) => x.trim())).toHaveLength(2);
    expect(html).toContain("@ali");
    expect(html).toContain("https://x.com/u/status/1");
    expect(html).not.toContain("🔔");
    expect(html).not.toContain("🔗");
  });
});
