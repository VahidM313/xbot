import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { applyConfig } from "../src/config.js";
import { priceRepo } from "../src/data/repos.js";
import { clearPriceCaches } from "../src/features/prices/bot.js";
import { resetRichSupport } from "../src/platforms/telegram/render.js";
import { resetOffload } from "../src/slave/client.js";
import worker from "../src/master/worker.js";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  applyConfig({});
  clearPriceCaches();
  resetRichSupport();
  resetOffload();
});

function createFakeD1() {
  const db = new Database(":memory:");
  const statement = (sql, args = []) => ({
    bind: (...a) => statement(sql, a),
    first: async () => db.query(sql).get(...args) ?? null,
    all: async () => ({ results: db.query(sql).all(...args) }),
    run: async () => {
      db.query(sql).run(...args);
      return { success: true };
    },
  });
  return { prepare: (sql) => statement(sql), db };
}

function createMemoryKV() {
  const store = new Map();
  return {
    store,
    async get(k) {
      return store.has(k) ? store.get(k) : null;
    },
    async put(k, v) {
      store.set(k, String(v));
    },
    async delete(k) {
      store.delete(k);
    },
  };
}

function makeEnv(extra = {}) {
  return {
    BOT_TOKEN: "123:tok",
    WEBHOOK_SECRET: "sec",
    BOT_USERNAME: "xbot_test",
    OWNER_CHAT_ID: "999",
    GROUP_SETTINGS: createMemoryKV(),
    DB: createFakeD1(),
    ...extra,
  };
}

function webhookReq(update, secret = "sec") {
  return new Request("https://xbot.workers.dev/", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": secret },
    body: JSON.stringify(update),
  });
}

describe("xbot master worker fetch and scheduled handlers", () => {
  test("verifies WEBHOOK_SECRET fail-closed and answers non-POST probes with OK", async () => {
    const resGet = await worker.fetch(new Request("https://xbot.workers.dev/"), makeEnv());
    expect(resGet.status).toBe(200);

    const noSecret = await worker.fetch(webhookReq({ update_id: 1 }), makeEnv({ WEBHOOK_SECRET: "" }));
    expect(noSecret.status).toBe(503);

    const badSecret = await worker.fetch(webhookReq({ update_id: 1 }, "wrong"), makeEnv());
    expect(badSecret.status).toBe(401);
  });

  test("processes X link, standalone price word, /cfg ig off, my_chat_member cleanup, and cron triggers", async () => {
    const env = makeEnv();
    const tgCalls = [];

    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("api.telegram.org")) {
        const method = u.split("/").pop();
        const body = typeof init.body === "string" ? JSON.parse(init.body) : {};
        tgCalls.push({ method, body });
        return new Response(JSON.stringify({ ok: true, result: { message_id: tgCalls.length + 100 } }));
      }
      if (u.includes("api.fxtwitter.com")) {
        return new Response(
          JSON.stringify({
            tweet: {
              id: "12345",
              text: "Hello XBot",
              author: { screen_name: "jack", name: "Jack", verification: { verified: true, type: "blue" } },
              media: {},
            },
          }),
          { status: 200 }
        );
      }
      if (u.includes("api.tgju.org/v1/widget/tmp")) {
        return new Response(
          JSON.stringify({
            response: {
              indicators: [
                { name: "price_dollar_rl", p: "1000000", dp: 1.0, dt: "high", t: "10:00:00" },
              ],
            },
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 200 });
    };

    // 1. Plain X link in group
    const r1 = await worker.fetch(
      webhookReq({
        update_id: 10,
        message: { message_id: 1, chat: { id: -500, type: "supergroup" }, from: { id: 5 }, text: "check https://x.com/jack/status/12345" },
      }),
      env
    );
    expect(r1.status).toBe(200);
    expect(tgCalls.at(-1).body.rich_message.html).toContain("Hello XBot");
    expect(tgCalls.at(-1).body.rich_message.html).toContain("🔹");

    // 2. Standalone price keyword in DM
    await worker.fetch(
      webhookReq({
        update_id: 11,
        message: { message_id: 2, chat: { id: 200, type: "private" }, from: { id: 200 }, text: "دلار" },
      }),
      env
    );
    expect(tgCalls.at(-1).body.rich_message.html).toContain("100,000");

    // 3. Kicked from group forgets settings
    await env.GROUP_SETTINGS.put("chatcfg:-500", JSON.stringify({ ig: false }));
    await worker.fetch(
      webhookReq({
        update_id: 12,
        my_chat_member: { chat: { id: -500, type: "supergroup" }, new_chat_member: { status: "left" } },
      }),
      env
    );
    expect(await env.GROUP_SETTINGS.get("chatcfg:-500")).toBeNull();

    // 4. Scheduled price cron updates state history
    await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: Date.UTC(2026, 11, 10, 5, 30) }, env, {});
    const hist = await priceRepo.getPriceHistory(env, "all");
    expect(hist?.usd).toBeDefined();
  });
});
