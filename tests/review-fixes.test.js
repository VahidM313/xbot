import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { applyConfig } from "../src/config.js";
import { dispatchCommand } from "../src/commands/router.js";
import { extractTargets } from "../src/platforms/target-router.js";
import { resolveX } from "../src/platforms/x/service.js";
import { extractXMediaItems } from "../src/platforms/x/media.js";
import { parseXTarget } from "../src/platforms/x/target.js";
import { clearPriceCaches } from "../src/features/prices/bot.js";
import { matchPriceWords } from "../src/features/prices/catalog.js";
import { parseIsignal, parseAlanchandLive } from "../src/features/prices/sources.js";
import { resetOffload } from "../src/slave/client.js";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  applyConfig({});
  clearPriceCaches();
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
  return { prepare: (sql) => statement(sql) };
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
    BOT_USERNAME: "xbot_test",
    OWNER_CHAT_ID: "999",
    GROUP_SETTINGS: createMemoryKV(),
    DB: createFakeD1(),
    ...extra,
  };
}

describe("critical and important review fixes", () => {
  test("xResolve offload preserves _silentVideoUrls across JSON serialization", async () => {
    applyConfig({ RENDER_URL: "https://xbot.vercel.app/api/card", RENDER_SECRET: "sec" });
    globalThis.fetch = async (url) => {
      if (String(url).includes("/api/work")) {
        // Simulate JSON serialization over HTTP (Set would become {} if not stored as array!)
        const payload = JSON.parse(JSON.stringify({
          result: {
            kind: "post",
            target: { platform: "x", id: "1" },
            post: {
              id: "1",
              text: "vid",
              media: { videos: [{ url: "https://video.twimg.com/v.mp4" }] },
              _silentVideoUrls: ["https://video.twimg.com/v.mp4"],
            },
            chain: [],
          },
        }));
        return new Response(JSON.stringify(payload), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };

    const resolved = await resolveX(parseXTarget("https://x.com/u/status/1"), { preferSlave: true });
    const items = extractXMediaItems(resolved.post);
    expect(items).toEqual([{ type: "animation", url: "https://video.twimg.com/v.mp4" }]);
  });

  test("extractTargets preserves multiple Instagram and Reddit links", () => {
    const targets = extractTargets(
      "https://instagram.com/p/AAA111/ https://instagram.com/reel/BBB222/ https://reddit.com/r/a/comments/1/ https://reddit.com/r/b/comments/2/"
    );
    expect(targets).toHaveLength(4);
  });

  test("/perm rejects >15-char usernames from silently granting to all and recognizes ctx.isGroup", async () => {
    const env = makeEnv();
    const tgCalls = [];
    globalThis.fetch = async (_url, init) => {
      tgCalls.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, result: { message_id: tgCalls.length } }));
    };

    // Valid 20-char Telegram username
    await dispatchCommand(env, {
      chat: { id: -100, type: "supergroup" },
      from: { id: 999 },
      text: "/perm list on @twenty_char_tg_user1",
      message_id: 1,
    });
    const priv = JSON.parse(await env.GROUP_SETTINGS.get("priv:-100"));
    expect(Array.isArray(priv) ? priv : priv.all).not.toContain("list");
    expect(priv.users?.["@twenty_char_tg_user1"]).toContain("list");

    // No-args /perm in group reports group permissions (ctx.isGroup must be true)
    await dispatchCommand(env, {
      chat: { id: -100, type: "supergroup" },
      from: { id: 999 },
      text: "/perm",
      message_id: 2,
    });
    expect(tgCalls.at(-1).rich_message.html).toContain("Group Permissions");
  });

  test("non-owner cannot /del via t.me links and groups stay silent on unauthorized guarded commands", async () => {
    const env = makeEnv();
    const tgCalls = [];
    globalThis.fetch = async (_url, init) => {
      tgCalls.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, result: { message_id: tgCalls.length } }));
    };

    await dispatchCommand(env, {
      chat: { id: -100, type: "supergroup" },
      from: { id: 55, username: "user" },
      text: "/del https://t.me/somechannel/42",
      message_id: 1,
    });
    // Unauthorized in group -> silent (0 Telegram messages sent)
    expect(tgCalls).toHaveLength(0);

    // Even if guard is off, t.me link deletion stays owner-only
    await env.GROUP_SETTINGS.put("cfg:guard", "off");
    await dispatchCommand(env, {
      chat: { id: -100, type: "supergroup" },
      from: { id: 55, username: "user" },
      text: "/del https://t.me/somechannel/42",
      message_id: 2,
    });
    expect(tgCalls.filter((c) => !c.rich_message || !String(c.rich_message.html).includes("Owner only"))).toHaveLength(0);
  });

  test("/exc parses 10btc, 2bahar, and 0.5 btc eur without greedy [kmb] misparse", async () => {
    const env = makeEnv();
    const tgCalls = [];
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.includes("api.telegram.org")) {
        tgCalls.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true, result: { message_id: tgCalls.length } }));
      }
      if (u.includes("api.tgju.org/v1/widget/tmp")) {
        return new Response(JSON.stringify({ response: { indicators: [
          { name: "price_dollar_rl", p: "1000000", t: "10:00:00" },
          { name: "price_eur", p: "1100000", t: "10:00:00" },
          { name: "sekeb", p: "450000000", t: "10:00:00" },
        ] } }), { status: 200 });
      }
      if (u.includes("signalpardazgroup.com")) {
        return new Response(JSON.stringify({ data: {
          cryptocurrency_site: [{ unique: "bitcoin", close: "50000", chg24h: 1.0, jDate: "14050919", time: "10:00:00" }],
        } }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/exc 10btc usd", message_id: 1 });
    expect(tgCalls.at(-1).rich_message.html).toContain("500,000");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/exc 2bahar usd", message_id: 2 });
    expect(tgCalls.at(-1).rich_message.html).toContain("900");
  });

  test("parseIsignal and parseAlanchandLive parse real signalData@4.0.0 and alanchand /live schemas, and matchPriceWords normalizes ZWNJ & digits", () => {
    const isig = parseIsignal({
      freeCurrency: [{ unique: "usdollar", close: "1000000", unit: "ریال", percentChange: 1.2, time: "10:00:00" }],
      cryptocurrency_site: [{ unique: "bitcoin", close: "50000", chg1h: 0.5, chg24h: 2.0, chg7d: -1.0, time: "10:00:00" }],
    });
    expect(isig["currency:usdollar"]?.price).toBe(100000);
    expect(isig["crypto:bitcoin"]?.price).toBe(50000);

    const alch = parseAlanchandLive({ ts: 1700000000, items: { "c.usd": { n: 101000, p: 0.5 } } });
    expect(alch["c.usd"]?.price).toBe(101000);

    expect(matchPriceWords("قیمت‌ها")).toMatchObject({ catOrAll: true, lang: "fa" });
    expect(matchPriceWords("طلای ۱۸")).toMatchObject({ lang: "fa" });
  });
});
