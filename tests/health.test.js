import { afterEach, describe, expect, test } from "bun:test";
import { applyConfig } from "../src/config.js";
import { COMMAND_LIST } from "../src/commands/registry.js";
import { dispatchCommand } from "../src/commands/router.js";
import { clearUserIdCache } from "../src/platforms/x/feed.js";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  applyConfig({});
  clearUserIdCache();
});

function makeEnv(extra = {}) {
  return {
    BOT_TOKEN: "123:tok",
    BOT_USERNAME: "xbot_test",
    OWNER_CHAT_ID: "999",
    ...extra,
  };
}

function captureTelegramFetch(handler) {
  const tgCalls = [];
  const requestedUrls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes("api.telegram.org")) {
      const body = typeof init.body === "string" ? JSON.parse(init.body) : {};
      tgCalls.push(body);
      return new Response(JSON.stringify({ ok: true, result: { message_id: tgCalls.length } }));
    }
    requestedUrls.push(u);
    return handler(u, init);
  };
  return { tgCalls, requestedUrls };
}

function lastReplyHtml(tgCalls) {
  const last = tgCalls.at(-1);
  return last?.rich_message?.html || last?.text || "";
}

describe("/health command", () => {
  test("is registered in COMMAND_LIST and restricted to owner", async () => {
    expect(COMMAND_LIST.some((c) => c.name === "health")).toBe(true);

    const { tgCalls, requestedUrls } = captureTelegramFetch(() => new Response("ok", { status: 200 }));
    await dispatchCommand(makeEnv(), {
      chat: { id: 10, type: "private" },
      from: { id: 123 },
      text: "/health",
      message_id: 1,
    });
    expect(lastReplyHtml(tgCalls)).toContain("Owner only.");
    expect(requestedUrls).toEqual([]);
  });

  test("checks X, Instagram, Reddit, and Vercel slave status with accurate pass/fail/partial reporting", async () => {
    const env = makeEnv({
      IG_PROXIES: "oginstagram.com,zzinstagram.com,cfblocked.example",
      RENDER_URL: "https://xbot.vercel.app/api/card",
      RENDER_SECRET: "sec",
    });
    applyConfig(env);

    const { tgCalls } = captureTelegramFetch(async (u) => {
      if (u.includes("/2/status/")) {
        return new Response(JSON.stringify({ status: { id: "20", text: "just setting up my twttr" } }), { status: 200 });
      }
      if (u.includes("/2/profile/") && u.includes("/statuses")) {
        if (u.includes("/centcom/")) {
          return new Response(
            JSON.stringify({
              code: 200,
              results: [{ id: "100", author: { screen_name: "CENTCOM" }, text: "ok" }],
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ code: 500, results: [] }), { status: 500 });
      }
      if (u.includes("api.fxtwitter.com/2/profile/")) {
        return new Response(JSON.stringify({ code: 200, user: { screen_name: "elonmusk" } }), { status: 200 });
      }
      if (u.includes("api.vxtwitter.com/")) {
        return new Response(JSON.stringify({ screen_name: "elonmusk" }), { status: 200 });
      }
      if (u.includes("syndication.twitter.com/")) {
        return new Response("Rate limit exceeded", { status: 429 });
      }
      if (u.startsWith("https://oginstagram.com/")) {
        return new Response("<html><head><title>OGInstagram</title></head><body>ok</body></html>", { status: 200 });
      }
      if (u.startsWith("https://zzinstagram.com/")) {
        throw new Error("getaddrinfo ENOTFOUND zzinstagram.com");
      }
      if (u.startsWith("https://cfblocked.example/")) {
        return new Response("<html><head><title>Just a moment...</title></head></html>", { status: 200 });
      }
      if (u.includes("www.reddit.com/")) {
        return new Response("Blocked", { status: 403 });
      }
      if (u.includes("vxreddit.com/")) {
        return new Response(
          '<html><head><meta property="og:title" content="vxReddit"/><meta property="og:description" content="test post"/></head></html>',
          { status: 200 }
        );
      }
      if (u.includes("rxddit.com/")) {
        return new Response("err", { status: 502 });
      }
      if (u.includes("redditez.com/")) {
        return new Response("<html><head><title>Empty</title></head></html>", { status: 200 });
      }
      if (u.includes("xbot.vercel.app/api/work")) {
        return new Response(
          JSON.stringify({
            result: {
              feeds: [null, { posts: [{ id: "100" }] }],
              silent: {},
            },
          }),
          { status: 200 }
        );
      }
      return new Response("unexpected", { status: 500 });
    });

    await dispatchCommand(env, {
      chat: { id: 10, type: "private" },
      from: { id: 999 },
      text: "/health",
      message_id: 2,
    });

    const html = lastReplyHtml(tgCalls);
    expect(html).toContain("X / Twitter");
    expect(html).toContain("FxTwitter Status");
    expect(html).toContain("FxTwitter Feed");
    expect(html).toContain("1/2 ok (sentdefender: HTTP 500)");
    expect(html).toContain("429");
    expect(html).toContain("Instagram");
    expect(html).toContain("oginstagram.com");
    expect(html).toContain("zzinstagram.com");
    expect(html).toContain("cfblocked.example");
    expect(html).toContain("Reddit");
    expect(html).toContain("403");
    expect(html).toContain("vxreddit.com");
    expect(html).toContain("rxddit.com");
    expect(html).toContain("Vercel");
  });

  test("filters to a single platform (/health ig, /health reddit, /health x)", async () => {
    const env = makeEnv({ IG_PROXIES: "oginstagram.com" });
    const { tgCalls, requestedUrls } = captureTelegramFetch(async () => {
      return new Response('<html><head><meta property="og:title" content="ok"/></head></html>', { status: 200 });
    });

    await dispatchCommand(env, {
      chat: { id: 10, type: "private" },
      from: { id: 999 },
      text: "/health ig",
      message_id: 3,
    });

    const html = lastReplyHtml(tgCalls);
    expect(html).toContain("Instagram");
    expect(html).not.toContain("Reddit");
    expect(html).not.toContain("FxTwitter");
    expect(requestedUrls.every((u) => u.includes("oginstagram.com"))).toBe(true);
  });

  test("supports probing a specific @handle or Instagram/Reddit/X URL across mirrors", async () => {
    const env = makeEnv({ IG_PROXIES: "oginstagram.com,eeinstagram.com" });
    const { tgCalls, requestedUrls } = captureTelegramFetch(async (u) => {
      if (u.includes("oginstagram.com/p/TestPost123")) {
        return new Response('<html><head><meta property="og:image" content="https://cdn.example/p.jpg"/></head></html>', { status: 200 });
      }
      if (u.includes("eeinstagram.com/p/TestPost123")) {
        return new Response('<html><head><meta property="og:title" content="Post unavailable"/></head></html>', { status: 200 });
      }
      if (u.includes("/sentdefender")) {
        return new Response(JSON.stringify({ code: 500, results: [] }), { status: 500 });
      }
      return new Response("ok", { status: 200 });
    });

    await dispatchCommand(env, {
      chat: { id: 10, type: "private" },
      from: { id: 999 },
      text: "/health https://www.instagram.com/p/TestPost123/",
      message_id: 4,
    });
    const igHtml = lastReplyHtml(tgCalls);
    expect(igHtml).toContain("oginstagram.com");
    expect(igHtml).toContain("eeinstagram.com");
    expect(igHtml).toContain("Post unavailable");
    expect(requestedUrls.some((u) => u.includes("oginstagram.com/p/TestPost123/"))).toBe(true);

    await dispatchCommand(env, {
      chat: { id: 10, type: "private" },
      from: { id: 999 },
      text: "/health @sentdefender",
      message_id: 5,
    });
    const xHtml = lastReplyHtml(tgCalls);
    expect(xHtml).toContain("@sentdefender");
    expect(xHtml).toContain("500");
  });

  test("checks Reddit OAuth when credentials are configured", async () => {
    const env = makeEnv({ REDDIT_CLIENT_ID: "cid", REDDIT_CLIENT_SECRET: "csec" });
    const { tgCalls } = captureTelegramFetch(async (u) => {
      if (u.includes("reddit.com/api/v1/access_token")) {
        return new Response(JSON.stringify({ access_token: "tok123", expires_in: 3600 }), { status: 200 });
      }
      if (u.includes("oauth.reddit.com/")) {
        return new Response(
          JSON.stringify([{ data: { children: [{ data: { id: "92dd8", title: "test" } }] } }]),
          { status: 200 }
        );
      }
      if (u.includes("www.reddit.com/")) {
        return new Response("Blocked", { status: 403 });
      }
      return new Response('<html><head><meta property="og:title" content="ok"/></head></html>', { status: 200 });
    });

    await dispatchCommand(env, {
      chat: { id: 10, type: "private" },
      from: { id: 999 },
      text: "/health reddit",
      message_id: 6,
    });

    const html = lastReplyHtml(tgCalls);
    expect(html).toContain("Reddit OAuth");
    expect(html).toContain("200");
  });
});
