import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { applyConfig } from "../src/config.js";
import { chatRepo, priceRepo, trackRepo } from "../src/data/repos.js";
import { claimStateKey, isDuplicateUpdate, pruneState } from "../src/data/store.js";
import { clearPriceCaches, runCryptoPricesTick, runPrices } from "../src/features/prices/bot.js";
import { handleTrackCallback, runTrackingCycle } from "../src/features/tracking.js";
import { resetOffload } from "../src/slave/client.js";
import { JobError, assertSafeMediaUrl, runJob } from "../src/slave/jobs.js";
import { deepEqualJson, timingSafeEqualString } from "../src/util.js";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  applyConfig({});
  clearPriceCaches();
  resetOffload();
});

function createFakeD1() {
  const db = new Database(":memory:");
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.query(sql).get(...args) ?? null,
    all: async () => ({ results: db.query(sql).all(...args) }),
    run: async () => {
      const info = db.query(sql).run(...args);
      return { success: true, meta: { changes: info?.changes ?? 0 } };
    },
  });
  return {
    prepare: (sql) => stmt(sql),
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
    db,
  };
}

function createMemoryKV() {
  const store = new Map();
  return {
    store,
    async get(k) { return store.has(k) ? store.get(k) : null; },
    async put(k, v) { store.set(k, String(v)); },
    async delete(k) { store.delete(k); },
  };
}

function makeEnv(extra = {}) {
  return {
    BOT_TOKEN: "123:tok",
    OWNER_CHAT_ID: "42",
    GROUP_SETTINGS: createMemoryKV(),
    DB: createFakeD1(),
    ...extra,
  };
}

describe("reliability & security fixes", () => {
  test("timingSafeEqualString and deepEqualJson work deterministically", () => {
    expect(timingSafeEqualString("secret", "secret")).toBe(true);
    expect(timingSafeEqualString("secret", "secreX")).toBe(false);
    expect(timingSafeEqualString("secret", "secret2")).toBe(false);
    expect(deepEqualJson({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 })).toBe(true);
    expect(deepEqualJson({ a: 1, b: 2 }, { a: 1, b: 3 })).toBe(false);
    expect(deepEqualJson({ a: 1, b: undefined }, { a: 1 })).toBe(true);
  });

  test("claimStateKey and D1 update_dedupe persist & prune expired entries", async () => {
    const env = makeEnv();
    expect(await claimStateKey(env, "lock:1", { ttl: 60 })).toBe(true);
    expect(await claimStateKey(env, "lock:1", { ttl: 60 })).toBe(false);
    expect(await claimStateKey(env, "lock:exp", { ttl: -10 })).toBe(true);
    expect(await claimStateKey(env, "lock:exp", { ttl: 60 })).toBe(true);

    expect(await isDuplicateUpdate(env, 9001)).toBe(false);
    expect(await isDuplicateUpdate(env, 9001)).toBe(true);
    const row = await env.DB.prepare("SELECT id, exp FROM update_dedupe WHERE id = ?").bind(9001).first();
    expect(row?.id).toBe(9001);

    await env.DB.prepare("INSERT INTO update_dedupe (id, exp, tok) VALUES (?, ?, ?)").bind(9002, 1, "old").run();
    await pruneState(env);
    expect(await env.DB.prepare("SELECT id FROM update_dedupe WHERE id = ?").bind(9002).first()).toBeNull();
    expect(await env.DB.prepare("SELECT id FROM update_dedupe WHERE id = ?").bind(9001).first()).not.toBeNull();
  });

  test("assertSafeMediaUrl blocks SSRF targets and unsafe redirects in uploadJob", async () => {
    expect(() => assertSafeMediaUrl("http://cdn.example.com/v.mp4")).toThrow(JobError);
    expect(() => assertSafeMediaUrl("https://localhost/v.mp4")).toThrow(JobError);
    expect(() => assertSafeMediaUrl("https://127.0.0.1/v.mp4")).toThrow(JobError);
    expect(() => assertSafeMediaUrl("https://169.254.169.254/latest/meta-data/")).toThrow(JobError);
    expect(() => assertSafeMediaUrl("https://10.0.0.5/v.mp4")).toThrow(JobError);
    expect(() => assertSafeMediaUrl("https://172.16.0.1/v.mp4")).toThrow(JobError);
    expect(() => assertSafeMediaUrl("https://192.168.1.1/v.mp4")).toThrow(JobError);
    expect(() => assertSafeMediaUrl("https://[::1]/v.mp4")).toThrow(JobError);
    expect(() => assertSafeMediaUrl("https://[::ffff:127.0.0.1]/v.mp4")).toThrow(JobError);
    expect(() => assertSafeMediaUrl("https://user:pass@cdn.example.com/v.mp4")).toThrow(JobError);
    expect(assertSafeMediaUrl("https://video.twimg.com/ext_tw_video/1/pu/vid/a.mp4")).toBe(
      "https://video.twimg.com/ext_tw_video/1/pu/vid/a.mp4"
    );

    globalThis.fetch = async () =>
      new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } });
    await expect(
      runJob({
        job: "upload",
        botToken: "123:tok",
        endpoint: "sendVideo",
        field: "video",
        fields: { chat_id: "1" },
        item: { url: "https://video.twimg.com/v.mp4", type: "video" },
      })
    ).rejects.toBeInstanceOf(JobError);
  });

  test("handleTrackCallback is idempotent, respects img mode, and releases lock on failure", async () => {
    const env = makeEnv({ RENDER_URL: "https://xbot.vercel.app/api/card", RENDER_SECRET: "sec" });
    await trackRepo.saveTrackConfig(env, {
      lists: {
        news: {
          users: { alice: ["txt"] },
          channels: ["@mychan"],
          prev: true,
          stats: true,
          mode: { map: { txt: "img" }, theme: "dim" },
        },
      },
      chats: {},
      review: { chat_id: "42" },
    });

    let postsSent = 0;
    let renderCalls = 0;
    const answers = [];
    let failPost = true;
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("xbot.vercel.app/api/card")) {
        renderCalls++;
        const card = JSON.parse(init.body).card;
        expect(card.theme).toBe("dim");
        // Tiny 1x1 PNG header
        return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), {
          status: 200,
          headers: { "content-type": "image/png" },
        });
      }
      if (u.includes("fxtwitter.com")) {
        return new Response(JSON.stringify({
          thread: [{ id: "777", text: "Hello card", author: { screen_name: "alice", name: "Alice" }, media: {} }],
        }), { status: 200 });
      }
      if (u.includes("api.telegram.org")) {
        if (u.endsWith("/answerCallbackQuery")) {
          answers.push(JSON.parse(init.body).text);
          return new Response(JSON.stringify({ ok: true, result: true }));
        }
        if (u.endsWith("/editMessageReplyMarkup")) {
          return new Response(JSON.stringify({ ok: true, result: true }));
        }
        if (failPost) return new Response(JSON.stringify({ ok: false, description: "temp error" }), { status: 500 });
        postsSent++;
        return new Response(JSON.stringify({ ok: true, result: { message_id: postsSent } }));
      }
      return new Response("{}", { status: 200 });
    };

    const cq = { id: "cq1", from: { id: 42 }, data: "tr:ok:news:alice:777:@mychan", message: { chat: { id: 42 }, message_id: 5 } };
    await handleTrackCallback(env, cq);
    expect(answers.at(-1)).toBe("Failed to post");
    expect(postsSent).toBe(0);

    // Retry after transient failure succeeds (lock was released) and uses img mode with dim theme
    failPost = false;
    await handleTrackCallback(env, cq);
    expect(answers.at(-1)).toBe("Posted to channel");
    expect(postsSent).toBe(1);
    expect(renderCalls).toBeGreaterThanOrEqual(1);

    // Double-tap Approve does NOT post a second time
    await handleTrackCallback(env, cq);
    expect(answers.at(-1)).toBe("Already approved or posting.");
    expect(postsSent).toBe(1);
  });

  test("runTrackingCycle keeps seen cursor on delivery failure and skips fetchThread when below minFav", async () => {
    const env = makeEnv();
    await trackRepo.saveTrackConfig(env, {
      lists: {},
      chats: {
        "10": { title: "G", users: { bob: ["txt", "trd"] }, fav: { bob: { "*": 100 } } },
      },
      review: null,
    });
    const nowMs = Date.UTC(2026, 11, 18, 12, 0);
    const nowS = Math.floor(nowMs / 1000);
    await trackRepo.loadTrackSeen(env);
    await trackRepo.saveTrackSeen(env, { "chat:10:bob": "100", "chat:10:bob#since": "100" });

    const threadIds = [];
    let telegramFail = true;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("/profile/bob/statuses")) {
        return new Response(JSON.stringify({
          code: 200,
          results: [
            { id: "105", author: { screen_name: "bob", id: "5" }, text: "low likes", likes: 10, created_timestamp: nowS - 300 },
            { id: "110", author: { screen_name: "bob", id: "5" }, text: "viral", likes: 500, created_timestamp: nowS - 300 },
          ],
        }), { status: 200 });
      }
      if (u.includes("/2/thread/")) {
        const id = u.split("/").pop();
        threadIds.push(id);
        return new Response(JSON.stringify({
          thread: [{ id, author: { screen_name: "bob", id: "5" }, text: "post " + id, likes: id === "110" ? 500 : 10 }],
        }), { status: 200 });
      }
      if (u.includes("api.telegram.org")) {
        if (telegramFail) return new Response(JSON.stringify({ ok: false, description: "down" }), { status: 500 });
        return new Response(JSON.stringify({ ok: true, result: { message_id: 55 } }));
      }
      return new Response("{}", { status: 200 });
    };

    // First cycle: low-like post 105 must NOT call fetchThread; post 110 fails delivery so seen stays 100
    await runTrackingCycle(env, { nowMs, force: true });
    expect(threadIds).not.toContain("105");
    expect(threadIds).toContain("110");
    expect((await trackRepo.loadTrackSeen(env))["chat:10:bob"]).toBe("100");

    // Second cycle: Telegram recovers -> post 110 is retried, succeeds, and seen advances to 110
    telegramFail = false;
    await runTrackingCycle(env, { nowMs, force: true });
    expect((await trackRepo.loadTrackSeen(env))["chat:10:bob"]).toBe("110");
  });

  test("normalized price_alerts avoid lost updates and runCryptoPricesTick respects non-isig source override", async () => {
    const env = makeEnv();
    await priceRepo.addPriceAlert(env, { id: "a1", chatId: "10", itemId: "btc", dir: "above", target: 90000, createdAt: 1000, lastFiredAt: 0 });
    await priceRepo.addPriceAlert(env, { id: "a2", chatId: "10", itemId: "usd", dir: "above", target: 100000, createdAt: 1000, lastFiredAt: 0 });
    // Simulate concurrent delete of a2 before updatePriceAlerts runs
    await priceRepo.deletePriceAlert(env, "10", "a2");
    await priceRepo.updatePriceAlerts(env, [
      { id: "a1", chatId: "10", itemId: "btc", dir: "above", target: 90000, createdAt: 1000, lastFiredAt: 5000 },
      { id: "a2", chatId: "10", itemId: "usd", dir: "above", target: 100000, createdAt: 1000, lastFiredAt: 5000 },
    ]);
    const loaded = await priceRepo.loadPriceAlerts(env);
    expect(loaded.map((a) => a.id)).toEqual(["a1"]);
    expect(loaded[0].lastFiredAt).toBe(5000);

    // Non-isig override on btc skips 1-minute isig tick
    await chatRepo.setPriceSource(env, "10", "tgju", { scope: "item", key: "btc" });
    let isigCalls = 0;
    globalThis.fetch = async (url) => {
      if (String(url).includes("signalpardazgroup.com")) isigCalls++;
      return new Response("{}", { status: 200 });
    };
    const tick = await runCryptoPricesTick(env, Date.now());
    expect(tick).toEqual({ checked: false, sentAlerts: 0 });
    expect(isigCalls).toBe(0);

    // Concurrent add during runPrices is preserved
    await chatRepo.setPriceSource(env, "10", null, { scope: "item", key: "btc" });
    await priceRepo.addPriceAlert(env, { id: "concurrent", chatId: "10", itemId: "eth", dir: "above", target: 99999, createdAt: 1000, lastFiredAt: 0 });
    globalThis.fetch = async (url) => {
      if (String(url).includes("api.tgju.org")) {
        return new Response(JSON.stringify({ response: { indicators: [{ name: "crypto-bitcoin", p: "95000", t: "12:00:00" }] } }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
    };
    await runPrices(env, 10_000);
    const after = await priceRepo.loadPriceAlerts(env);
    expect(after.some((a) => a.id === "concurrent")).toBe(true);
  });
});
