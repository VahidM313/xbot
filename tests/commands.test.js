import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { applyConfig } from "../src/config.js";
import { COMMAND_LIST } from "../src/commands/registry.js";
import { dispatchCommand, parseCommand } from "../src/commands/router.js";
import { clearPriceCaches } from "../src/features/prices/bot.js";
import { formatCompactNumber } from "../src/features/prices/view.js";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  applyConfig({});
  clearPriceCaches();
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
    BOT_USERNAME: "xbot_test",
    OWNER_CHAT_ID: "999",
    GROUP_SETTINGS: createMemoryKV(),
    DB: createFakeD1(),
    ...extra,
  };
}

function fakeWorld({ cardOk = true } = {}) {
  const tgCalls = [];
  const cardCalls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes("api.telegram.org")) {
      const method = u.split("/").pop();
      const body = typeof init.body === "string" ? JSON.parse(init.body) : { multipart: true };
      tgCalls.push({ method, body });
      return new Response(JSON.stringify({ ok: true, result: { message_id: tgCalls.length } }));
    }
    if (u.includes("/api/card")) {
      cardCalls.push(JSON.parse(init.body));
      if (!cardOk) return new Response("down", { status: 503 });
      // Minimal valid 100x100 PNG header (8B signature + 4B len + 4B 'IHDR' + 4B W + 4B H)
      const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 100, 0, 0, 0, 100]);
      return new Response(png, { status: 200, headers: { "content-type": "image/png" } });
    }
    if (u.includes("api.vxtwitter.com/")) {
      const handle = u.split("/").pop();
      return new Response(JSON.stringify({ screen_name: handle, name: handle }), { status: 200 });
    }
    if (u.includes("api.tgju.org/v1/widget/tmp")) {
      return new Response(
        JSON.stringify({
          response: {
            indicators: [
              { name: "price_dollar_rl", p: "1000000", dp: 1.0, dt: "high", t: "10:00:00" },
              { name: "crypto-tether-irr", p: "1020000", dp: 0.5, dt: "high", t: "10:00:00" },
              { name: "price_eur", p: "1100000", dp: 0, dt: "", t: "10:00:00" },
              { name: "price_gbp", p: "1300000", dp: 0, dt: "", t: "10:00:00" },
              { name: "price_cny", p: "140000", dp: 0, dt: "", t: "10:00:00" },
              { name: "crypto-usd-coin-irr", p: "1020000", dp: 0, dt: "", t: "10:00:00" },
              { name: "geram18", p: "50000000", dp: 0, dt: "", t: "10:00:00" },
              { name: "geram24", p: "66666660", dp: 0, dt: "", t: "10:00:00" },
              { name: "sekee", p: "500000000", dp: 0, dt: "", t: "10:00:00" },
              { name: "ons", p: "2500", dp: 0, dt: "", t: "10:00:00" },
              { name: "bourse", p: "8000000", dp: 1.0, dt: "low", t: "10:00:00" },
              { name: "oil_brent", p: "80", dp: 0, dt: "", t: "10:00:00" },
            ],
          },
        }),
        { status: 200 }
      );
    }
    if (u.includes("api.tgju.org/v1/market/indicator/summary-table-data")) {
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }
    if (u.includes("signalpardazgroup.com")) {
      return new Response(
        JSON.stringify({
          data: {
            cryptocurrency_site: [
              { unique: "bitcoin", close: "50000", chg1h: 0.5, chg24h: 2.0, chg7d: -5.0, jDate: "14050919", time: "10:00:00" },
              { unique: "ethereum", close: "2500", chg1h: 0.1, chg24h: 1.0, chg7d: 2.0, jDate: "14050919", time: "10:00:00" },
            ],
            globalMarketWatch: [],
          },
        }),
        { status: 200 }
      );
    }
    if (u.includes("finance.yahoo.com/v8/finance/chart/")) {
      return new Response(
        JSON.stringify({
          chart: {
            result: [
              {
                meta: { regularMarketPrice: 6930, chartPreviousClose: 7000, regularMarketTime: Math.floor(Date.now() / 1000) },
                timestamp: [Math.floor(Date.now() / 1000) - 365 * 86400, Math.floor(Date.now() / 1000) - 30 * 86400, Math.floor(Date.now() / 1000) - 7 * 86400],
                indicators: { quote: [{ close: [6000, 6800, 7000] }] },
              },
            ],
          },
        }),
        { status: 200 }
      );
    }
    if (u.includes("alanchand.com")) {
      return new Response(JSON.stringify({ ts: Math.floor(Date.now() / 1000), items: {} }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  };
  return { tgCalls, cardCalls };
}

describe("consolidated commands, prices, /exc, and dashboard", () => {
  test("formatCompactNumber formats K, M, and B keeping trillions in B (1,000B)", () => {
    expect(formatCompactNumber(500)).toBe("500");
    expect(formatCompactNumber(2_500)).toBe("2.5K");
    expect(formatCompactNumber(500_000)).toBe("500K");
    expect(formatCompactNumber(2_500_000)).toBe("2.5M");
    expect(formatCompactNumber(500_000_000_000)).toBe("500B");
    expect(formatCompactNumber(1_250_000_000_000)).toBe("1,250B");
  });

  test("parseCommand recognizes consolidated commands and ignores others", () => {
    expect(parseCommand("/price tab diff", "xbot_test")).toEqual({ name: "price", args: ["tab", "diff"] });
    expect(parseCommand("/exc 1000t", "xbot_test")).toEqual({ name: "exc", args: ["1000t"] });
    expect(parseCommand("/cfg ig off", "xbot_test")).toEqual({ name: "cfg", args: ["ig", "off"] });
    expect(parseCommand("/ch news add @elon", "xbot_test")).toEqual({ name: "ch", args: ["news", "add", "@elon"] });
    expect(parseCommand("del 5", "xbot_test")).toEqual({ name: "del", args: ["5"] });
    expect(parseCommand("DEL ۵", "xbot_test")).toEqual({ name: "del", args: ["5"] });
    expect(parseCommand("/del 5", "xbot_test")).toEqual({ name: "del", args: ["5"] });
    expect(parseCommand("del", "xbot_test")).toBeNull();
    expect(parseCommand("del 5 files", "xbot_test")).toBeNull();
    expect(parseCommand("/price@OtherBot", "xbot_test")).toBeNull();
  });

  test("/help, /perm, /cfg, /del, /list matrix, and /status work cleanly without Excel tables in help/status", async () => {
    const env = makeEnv();
    const { tgCalls } = fakeWorld();

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 999 }, text: "/help", message_id: 1 });
    expect(tgCalls.at(-1).body.rich_message.html).not.toContain("<table");
    expect(tgCalls.at(-1).body.rich_message.html).toContain("/exc");

    await dispatchCommand(env, { chat: { id: -100, type: "supergroup" }, from: { id: 999 }, text: "/cfg ig off", message_id: 2 });
    await dispatchCommand(env, { chat: { id: -100, type: "supergroup" }, from: { id: 999 }, text: "/perm list on @ali", message_id: 3 });

    await dispatchCommand(env, { chat: { id: -100, type: "supergroup" }, from: { id: 50, username: "ali" }, text: "/list add txt:msg vid:img @elonmusk", message_id: 4 });
    await dispatchCommand(env, { chat: { id: -100, type: "supergroup" }, from: { id: 50, username: "ali" }, text: "/list", message_id: 5 });
    const listHtml = tgCalls.at(-1).body.rich_message.html;
    expect(listHtml).toContain("<table");
    expect(listHtml).toContain("@elonmusk");
    expect(listHtml).toContain("<td>msg</td>");
    expect(listHtml).toContain("<td>img</td>");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 999 }, text: "/status", message_id: 6 });
    const statusHtml = tgCalls.at(-1).body.rich_message.html;
    expect(statusHtml).not.toContain("<table");
    expect(statusHtml).toContain("Slave");
  });

  test("/price sends table by default (no dashboard PNG), diff adds 1M/1Y + stock mcap delta, uses T in tables and تومان in single-item fa", async () => {
    const env = makeEnv({ RENDER_URL: "https://xbot.vercel.app/api/card", RENDER_SECRET: "sec" });
    const { tgCalls, cardCalls } = fakeWorld();

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/price", message_id: 1 });
    expect(cardCalls.length).toBe(0);
    const defaultHtml = tgCalls.map((c) => c.body.rich_message.html).join("\n");
    expect(defaultHtml).toContain("<table");
    expect(defaultHtml).not.toContain("1M");
    expect(defaultHtml).toContain("tgju");
    expect(defaultHtml).toContain("yh");
    expect(defaultHtml).toContain("T");
    expect(defaultHtml).not.toContain("TMN");
    expect(defaultHtml).not.toContain("(تومان)");
    expect(defaultHtml).toContain("یواس‌دی کوین");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/price usd", message_id: 2 });
    const oneLineHtml = tgCalls.at(-1).body.rich_message.html;
    expect(oneLineHtml.split("</p>").filter((x) => x.trim())).toHaveLength(1);
    expect(oneLineHtml).toContain("دلار");
    expect(oneLineHtml).toContain("100,000 تومان");
    expect(oneLineHtml).not.toContain("(<code>tgju");
    expect(oneLineHtml).toContain("\u200F· <code>\u200E10:00\u200E \u200F· \u200Etgju\u200E</code>");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/price stock diff", message_id: 3 });
    const stockDiffHtml = tgCalls.at(-1).body.rich_message.html;
    expect(stockDiffHtml).toContain("1M");
    expect(stockDiffHtml).toContain("1Y");
    expect(stockDiffHtml).toContain("B");
  });

  test("/exc handles 1000t->usdt, 100$->toman via usdt, 100d->toman via usd, 10mt->18g, and headerless table /exc toman 10M", async () => {
    const env = makeEnv();
    const { tgCalls } = fakeWorld();

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/exc 102000t", message_id: 1 });
    expect(tgCalls.at(-1).body.rich_message.html).toContain("1.00 USDT");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/exc 100$", message_id: 2 });
    expect(tgCalls.at(-1).body.rich_message.html).toContain("10,200,000 تومان");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/exc 100d", message_id: 3 });
    expect(tgCalls.at(-1).body.rich_message.html).toContain("10,000,000 تومان");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/exc 10mt 18g", message_id: 4 });
    expect(tgCalls.at(-1).body.rich_message.html).toContain("2.00 g");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 1 }, text: "/exc toman 10M", message_id: 5 });
    const allHtml = tgCalls.at(-1).body.rich_message.html;
    expect(allHtml).toContain("<table");
    expect(allHtml).not.toContain("<th>");
    expect(allHtml).toContain("€");
    expect(allHtml).toContain("BTC");
    expect(allHtml).toContain("طلای ۱۸ عیار");
  });

  test("every command in COMMAND_LIST supports detailed help via /<cmd> help (and ?, -h, --help, راهنما) and /help <cmd>", async () => {
    const env = makeEnv();
    const { tgCalls } = fakeWorld();
    const out = () => tgCalls.at(-1).body.rich_message?.html || tgCalls.at(-1).body.text || "";

    for (const { name } of COMMAND_LIST) {
      await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 999 }, text: `/${name} help`, message_id: 1 });
      const directHtml = out();
      expect(directHtml).not.toContain("<table");
      expect(directHtml.length).toBeGreaterThan(120);

      await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 999 }, text: `/help ${name}`, message_id: 2 });
      expect(out()).toBe(directHtml);
    }

    for (const flag of ["?", "-h", "--help", "راهنما"]) {
      await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 999 }, text: `/list ${flag}`, message_id: 3 });
      expect(out()).toContain("txt:msg");
    }

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 999 }, text: "/ch news help", message_id: 4 });
    expect(out()).toContain("/ch &lt;list&gt; review");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 999 }, text: "/help unknowncmd", message_id: 5 });
    expect(out()).toContain("Unknown command");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 50 }, text: "/ch help", message_id: 6 });
    expect(out()).toContain("Owner only.");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 999 }, text: "/ch h", message_id: 7 });
    expect(out()).toContain("Owner Channel Auto-Post Lists");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 999 }, text: "/ch h dest @mychannel", message_id: 8 });
    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 999 }, text: "/ch h", message_id: 9 });
    expect(out()).toContain("Channel List: h");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 999 }, text: "/del 0", message_id: 10 });
    expect(out()).toContain("between 1 and 100");

    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 999 }, text: "/del 5", message_id: 11 });
    expect(out()).toContain("No recent bot messages");
  });

  test("/cfg tr toggles per-group and per-channel Grok translation to Persian (default off)", async () => {
    const env = makeEnv();
    const { tgCalls } = fakeWorld();
    const out = () => tgCalls.at(-1).body.rich_message?.html || tgCalls.at(-1).body.text || "";

    // Default is off
    await dispatchCommand(env, { chat: { id: -1001, type: "supergroup" }, from: { id: 999 }, text: "/cfg", message_id: 1 });
    expect(out()).toContain("ترجمه به فارسی (Grok): <code>off</code>");

    // Toggle on/off for current group
    await dispatchCommand(env, { chat: { id: -1001, type: "supergroup" }, from: { id: 999 }, text: "/cfg tr on", message_id: 2 });
    expect(out()).toContain("on");
    await dispatchCommand(env, { chat: { id: -1001, type: "supergroup" }, from: { id: 999 }, text: "/cfg tr", message_id: 3 });
    expect(out()).toContain("<code>on</code>");

    // Invalid value is NOT mistaken for a @channel handle
    await dispatchCommand(env, { chat: { id: -1001, type: "supergroup" }, from: { id: 999 }, text: "/cfg tr bogus", message_id: 4 });
    expect(out()).toContain("Usage:");

    // Channel config is owner-only (even in private chat where /cfg is allowed) and case-insensitive on @handle
    await dispatchCommand(env, { chat: { id: 10, type: "private" }, from: { id: 50 }, text: "/cfg tr @MyNews on", message_id: 5 });
    expect(out()).toMatch(/owner/i);

    await dispatchCommand(env, { chat: { id: -1001, type: "supergroup" }, from: { id: 999 }, text: "/cfg tr @MyNews on", message_id: 6 });
    expect(out()).toContain("@MyNews");
    expect(out()).toContain("<code>on</code>");

    await dispatchCommand(env, { chat: { id: -1001, type: "supergroup" }, from: { id: 999 }, text: "/cfg tr @mynews", message_id: 7 });
    expect(out()).toContain("<code>on</code>");
    expect(out()).not.toContain("off");
  });
});
