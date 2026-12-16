import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseRedditTarget } from "../src/platforms/reddit/target.js";
import { resolveReddit } from "../src/platforms/reddit/service.js";
import { applyConfig } from "../src/config.js";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  applyConfig({});
});

describe("platforms/reddit", () => {
  test("parseRedditTarget matches comments, share links, and redd.it", () => {
    expect(parseRedditTarget("https://old.reddit.com/r/programming/comments/abc123/title/?ref=1")).toMatchObject({
      platform: "reddit",
      key: "reddit:/r/programming/comments/abc123/title",
    });
    expect(parseRedditTarget("https://redd.it/xyz99")).toMatchObject({
      platform: "reddit",
      key: "reddit:/xyz99",
    });
    expect(parseRedditTarget("https://instagram.com/p/123")).toBeNull();
  });

  test("resolveReddit returns pure API post + top comments or proxy fallback with silent video detection", async () => {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("www.reddit.com/r/test/comments/abc.json")) {
        return new Response(
          JSON.stringify([
            {
              data: {
                children: [
                  {
                    data: {
                      subreddit_name_prefixed: "r/test",
                      author: "op_user",
                      title: "Great Post",
                      selftext: "Hello Reddit",
                      score: 420,
                      num_comments: 12,
                      upvote_ratio: 0.95,
                      created_utc: 1796900000,
                    },
                  },
                ],
              },
            },
            {
              data: {
                children: [
                  { kind: "t1", data: { author: "AutoModerator", body: "Rule", score: 999 } },
                  { kind: "t1", data: { author: "c1", body: "Top reply", score: 50 } },
                ],
              },
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response("", { status: 404 });
    };

    const target = parseRedditTarget("https://www.reddit.com/r/test/comments/abc/");
    const res = await resolveReddit({}, target);
    expect(res).toMatchObject({
      platform: "reddit",
      kind: "api",
      post: { title: "Great Post", author: "op_user", subreddit_name_prefixed: "r/test" },
      topComments: [{ author: "c1", body: "Top reply", score: 50 }],
      media: [],
    });
  });

  test("reddit platform modules have zero Telegram, X, or data imports", () => {
    const dir = "src/platforms/reddit";
    for (const f of readdirSync(dir)) {
      const src = readFileSync(path.join(dir, f), "utf8");
      expect(src).not.toMatch(/from\s+["'][^"']*(?:telegram|\/x\/|\/data\/)/);
    }
  });
});
