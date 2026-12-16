import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseInstagramTarget } from "../src/platforms/instagram/target.js";
import { cleanInstagramCaption, resolveInstagram } from "../src/platforms/instagram/service.js";
import { applyConfig } from "../src/config.js";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  applyConfig({});
});

describe("platforms/instagram", () => {
  test("parseInstagramTarget matches posts, reels, stories, share links and rejects non-IG", () => {
    expect(parseInstagramTarget("https://www.instagram.com/p/ABC123/?utm_source=ig")).toMatchObject({
      platform: "instagram",
      key: "ig:/p/ABC123",
      isReel: false,
      originalUrl: "https://www.instagram.com/p/ABC123/",
    });
    expect(parseInstagramTarget("instagr.am/reel/XYZ_9/")).toMatchObject({
      platform: "instagram",
      isReel: true,
    });
    expect(parseInstagramTarget("https://x.com/user/status/1")).toBeNull();
  });

  test("resolveInstagram races mirrors, cleans caption, and returns pure domain object", async () => {
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (init.method === "HEAD") {
        return new Response(null, { status: 200, headers: { "content-type": "image/jpeg", "content-length": "50000" } });
      }
      if (u.includes("oginstagram.com")) {
        return new Response(
          `<html><head>
            <meta property="og:title" content="Alice on Instagram: &quot;Hello&quot;" />
            <meta property="og:description" content="120 likes, 4 comments - Alice: &quot;Sunset view&quot;" />
            <meta property="og:image" content="https://cdn.example/1.jpg" />
          </head></html>`,
          { status: 200, headers: { "content-type": "text/html" } }
        );
      }
      return new Response("err", { status: 502 });
    };

    const target = parseInstagramTarget("https://www.instagram.com/p/ABC123/");
    const res = await resolveInstagram({}, target);
    expect(res).toMatchObject({
      platform: "instagram",
      author: "Alice",
      caption: "Sunset view",
      stats: "120 Likes · 4 Comments",
      media: [{ type: "photo", url: "https://cdn.example/1.jpg" }],
      originalUrl: "https://www.instagram.com/p/ABC123/",
    });
    expect(cleanInstagramCaption('10 likes, 2 comments - bob: "Hi"')).toBe("Hi");
  });

  test("instagram platform modules have zero Telegram or data imports", () => {
    const dir = "src/platforms/instagram";
    for (const f of readdirSync(dir)) {
      const src = readFileSync(path.join(dir, f), "utf8");
      expect(src).not.toMatch(/from\s+["'][^"']*(?:telegram|\/data\/)/);
    }
  });
});
