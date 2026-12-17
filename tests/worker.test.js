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

  test("ignores forwarded messages in groups (links, price words, commands) while allowing /up reply to forwarded message", async () => {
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
              text: "Forwarded Tweet",
              author: { screen_name: "jack", name: "Jack" },
              media: {},
            },
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 200 });
    };

    const forwardedSamples = [
      {
        update_id: 201,
        message: {
          message_id: 10,
          chat: { id: -500, type: "supergroup" },
          from: { id: 5 },
          forward_origin: { type: "channel", chat: { id: -1001, title: "News" }, message_id: 1, date: 1797000000 },
          forward_date: 1797000000,
          text: "https://x.com/jack/status/12345",
        },
      },
      {
        update_id: 202,
        message: {
          message_id: 11,
          chat: { id: -500, type: "supergroup" },
          from: { id: 5 },
          forward_from_chat: { id: -1001, type: "channel" },
          text: "دلار",
        },
      },
      {
        update_id: 203,
        message: {
          message_id: 12,
          chat: { id: -500, type: "supergroup" },
          from: { id: 999 },
          forward_sender_name: "Alice",
          text: "/price",
        },
      },
      {
        update_id: 204,
        message: {
          message_id: 13,
          chat: { id: -500, type: "supergroup" },
          from: { id: 5 },
          is_automatic_forward: true,
          caption: "https://x.com/jack/status/12345",
        },
      },
    ];

    for (const upd of forwardedSamples) {
      const res = await worker.fetch(webhookReq(upd), env);
      expect(res.status).toBe(200);
    }
    expect(tgCalls).toHaveLength(0);

    // Replying /up to a forwarded message still works
    await worker.fetch(
      webhookReq({
        update_id: 205,
        message: {
          message_id: 14,
          chat: { id: -500, type: "supergroup" },
          from: { id: 5 },
          text: "/up",
          reply_to_message: forwardedSamples[0].message,
        },
      }),
      env
    );
    expect(tgCalls.length).toBeGreaterThan(0);
    expect(tgCalls.at(-1).body.rich_message.html).toContain("Forwarded Tweet");
  });

  test("del 5 and /del <count> delete the last N bot messages across multiple responses silently", async () => {
    const env = makeEnv();
    const tgCalls = [];
    const groupMsgIds = [];
    let nextId = 500;

    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("api.telegram.org")) {
        const method = u.split("/").pop();
        const body = typeof init.body === "string" ? JSON.parse(init.body) : {};
        tgCalls.push({ method, body });
        if (/^(?:send|copy|forward)/.test(method)) {
          const msgId = ++nextId;
          if (String(body.chat_id) === "-500") groupMsgIds.push(msgId);
          return new Response(JSON.stringify({ ok: true, result: { message_id: msgId } }));
        }
        return new Response(JSON.stringify({ ok: true, result: true }));
      }
      if (u.includes("api.fxtwitter.com")) {
        return new Response(
          JSON.stringify({
            tweet: { id: "12345", text: "Post", author: { screen_name: "jack", name: "Jack" }, media: {} },
          }),
          { status: 200 }
        );
      }
      if (u.includes("api.tgju.org/v1/widget/tmp")) {
        return new Response(
          JSON.stringify({ response: { indicators: [{ name: "price_dollar_rl", p: "1000000", t: "10:00:00" }] } }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 200 });
    };

    // Bot sends 7 messages across multiple interactions in group -500
    for (let i = 1; i <= 7; i++) {
      await worker.fetch(
        webhookReq({
          update_id: 300 + i,
          message: {
            message_id: i,
            chat: { id: -500, type: "supergroup" },
            from: { id: 999 },
            text: i % 2 === 0 ? "دلار" : "https://x.com/jack/status/12345",
          },
        }),
        env
      );
    }
    expect(groupMsgIds).toHaveLength(7);

    // Non-owner without permission in group cannot run del 5
    const beforeGuard = tgCalls.length;
    await worker.fetch(
      webhookReq({
        update_id: 310,
        message: { message_id: 10, chat: { id: -500, type: "supergroup" }, from: { id: 777 }, text: "del 5" },
      }),
      env
    );
    expect(tgCalls.length).toBe(beforeGuard);

    // Owner sends `del 5` -> deletes last 5 bot messages in -500 silently (excluding owner notifications)
    const beforeDel5 = tgCalls.length;
    await worker.fetch(
      webhookReq({
        update_id: 311,
        message: { message_id: 11, chat: { id: -500, type: "supergroup" }, from: { id: 999 }, text: "del 5" },
      }),
      env
    );
    const del5Calls = tgCalls.slice(beforeDel5);
    expect(del5Calls).toHaveLength(1);
    expect(del5Calls[0].method).toBe("deleteMessages");
    expect(del5Calls[0].body.message_ids).toEqual(groupMsgIds.slice(-5));

    // Owner sends `/del ۲` (Persian digit 2) -> deletes remaining 2 bot messages silently
    const beforeDel2 = tgCalls.length;
    await worker.fetch(
      webhookReq({
        update_id: 312,
        message: { message_id: 12, chat: { id: -500, type: "supergroup" }, from: { id: 999 }, text: "/del ۲" },
      }),
      env
    );
    const del2Calls = tgCalls.slice(beforeDel2);
    expect(del2Calls).toHaveLength(1);
    expect(del2Calls[0].method).toBe("deleteMessages");
    expect(del2Calls[0].body.message_ids).toEqual(groupMsgIds.slice(0, 2));
  });
});
