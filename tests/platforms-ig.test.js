import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { applyConfig } from "../src/config.js";
import { globalRepo } from "../src/data/repos.js";
import { formatHealthReport, runHealthChecks } from "../src/features/health.js";
import {
  cleanInstagramCaption,
  extractInstagramDate,
  extractInstagramHandle,
  extractInstagramSensitive,
  mergeInstagramCandidates,
  mergeInstagramStats,
  resolveInstagram,
  resolveInstagramShareTarget,
  splitTrailingHashtags,
} from "../src/platforms/instagram/service.js";
import { parseInstagramTarget } from "../src/platforms/instagram/target.js";
import { buildInstagramSpec, linkifyInstagramText, presentInstagram } from "../src/platforms/telegram/presenters/instagram.js";
import { renderClassic, renderRich } from "../src/platforms/telegram/render.js";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  applyConfig({});
});

function makeKv() {
  const map = new Map();
  return {
    async get(k) {
      return map.has(k) ? map.get(k) : null;
    },
    async put(k, v) {
      map.set(k, String(v));
    },
    async delete(k) {
      map.delete(k);
    },
  };
}

describe("platforms/instagram", () => {
  test("parseInstagramTarget matches posts, reels, stories, share links, preserves img_index, and rejects non-IG", () => {
    expect(parseInstagramTarget("https://www.instagram.com/p/ABC123/?utm_source=ig")).toMatchObject({
      platform: "instagram",
      key: "ig:/p/ABC123",
      isReel: false,
      isShare: false,
      isStory: false,
      originalUrl: "https://www.instagram.com/p/ABC123/",
    });
    expect(parseInstagramTarget("https://www.instagram.com/p/ABC123/?utm_source=ig&img_index=3")).toMatchObject({
      platform: "instagram",
      key: "ig:/p/ABC123?img_index=3",
      imgIndex: 3,
      originalUrl: "https://www.instagram.com/p/ABC123/?img_index=3",
      proxyUrl: expect.stringContaining("img_index=3"),
    });
    expect(parseInstagramTarget("https://www.instagram.com/share/reel/SH123/")).toMatchObject({
      platform: "instagram",
      isReel: true,
      isShare: true,
    });
    expect(parseInstagramTarget("https://www.instagram.com/stories/alice/123456/")).toMatchObject({
      platform: "instagram",
      isStory: true,
      isReel: false,
    });
    expect(parseInstagramTarget("instagr.am/reel/XYZ_9/")).toMatchObject({
      platform: "instagram",
      isReel: true,
    });
    expect(parseInstagramTarget("https://x.com/user/status/1")).toBeNull();
  });

  test("resolveInstagram races mirrors, merges metadata across mirrors, cleans caption, and returns pure domain object", async () => {
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("translate.googleapis.com")) {
        return new Response(JSON.stringify([[["Sunset view", "Sunset view"]], null, "en"]), { status: 200 });
      }
      if (init.method === "HEAD") {
        return new Response(null, { status: 200, headers: { "content-type": "image/jpeg", "content-length": "50000" } });
      }
      if (u.includes("img_index=")) {
        return new Response("", { status: 404 });
      }
      if (u.includes("oginstagram.com")) {
        return new Response(
          `<html><head>
            <meta property="og:title" content="Alice (@alice_ig) on Instagram: &quot;Hello&quot;" />
            <meta property="og:description" content="120 likes, 4 comments - Alice: &quot;Sunset view&quot;" />
            <meta property="og:image" content="https://cdn.example/1.jpg" />
          </head></html>`,
          { status: 200, headers: { "content-type": "text/html" } }
        );
      }
      if (u.includes("fxig.seria.moe")) {
        return new Response(
          `<html><head>
            <meta property="og:title" content="Instagram" />
            <meta property="og:description" content="9K views" />
            <meta property="article:published_time" content="2026-12-10T12:00:00Z" />
            <meta property="og:audio" content="https://cdn.example/song.mp3" />
            <meta property="og:image" content="https://cdn.example/1.jpg" />
          </head></html>`,
          { status: 200, headers: { "content-type": "text/html" } }
        );
      }
      return new Response("err", { status: 502 });
    };

    const target = parseInstagramTarget("https://www.instagram.com/p/ABC123/");
    const res = await resolveInstagram({}, target, { translate: false });
    expect(res).toMatchObject({
      platform: "instagram",
      author: "Alice",
      authorHandle: "alice_ig",
      caption: "Sunset view",
      stats: "120 Likes · 4 Comments · 9K Views",
      audioUrl: "https://cdn.example/song.mp3",
      created_at: "2026-12-10T12:00:00.000Z",
      media: [{ type: "photo", url: "https://cdn.example/1.jpg" }],
      originalUrl: "https://www.instagram.com/p/ABC123/",
    });
    expect(cleanInstagramCaption('10 likes, 2 comments - bob: "Hi"')).toBe("Hi");
    expect(mergeInstagramStats(["10 Likes · 2 Comments", "5K Views"])).toBe("10 Likes · 2 Comments · 5K Views");
    expect(extractInstagramHandle("Alice (@alice.ig) on Instagram", "")).toBe("alice.ig");
    expect(extractInstagramHandle("", "", "https://www.instagram.com/stories/bob/999/")).toBe("bob");
  });

  test("mergeInstagramCandidates keeps best media while filling missing author, longer caption, date, audio, and sensitive flag", () => {
    const merged = mergeInstagramCandidates([
      {
        score: 140,
        author: "",
        authorHandle: "",
        caption: "Short",
        stats: "10 Likes",
        audioUrl: "",
        createdAt: "",
        sensitive: false,
        expectedSlideCount: 2,
        proxyHost: "m1.example",
        proxyUrl: "https://m1.example/p/1/",
      },
      {
        score: 90,
        author: "Bob",
        authorHandle: "bob",
        caption: "A much fuller caption from another mirror",
        stats: "3 Comments · 500 Views",
        audioUrl: "https://cdn.example/a.mp3",
        createdAt: "2026-11-01T08:00:00.000Z",
        sensitive: true,
        expectedSlideCount: 4,
        proxyHost: "m2.example",
        proxyUrl: "https://m2.example/p/1/",
      },
    ]);
    expect(merged.proxyHost).toBe("m1.example");
    expect(merged.author).toBe("Bob");
    expect(merged.authorHandle).toBe("bob");
    expect(merged.caption).toBe("A much fuller caption from another mirror");
    expect(merged.stats).toBe("10 Likes · 3 Comments · 500 Views");
    expect(merged.audioUrl).toBe("https://cdn.example/a.mp3");
    expect(merged.createdAt).toBe("2026-11-01T08:00:00.000Z");
    expect(merged.sensitive).toBe(true);
    expect(merged.expectedSlideCount).toBe(4);
  });

  test("mixed photo+video carousel probes slides after video slide 1 and skips duplicate video poster", async () => {
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (init.method === "HEAD") {
        const isVid = u.includes("slide1.mp4");
        return new Response(null, {
          status: 200,
          headers: { "content-type": isVid ? "video/mp4" : "image/jpeg", "content-length": "50000" },
        });
      }
      if (u.includes("oginstagram.com/p/MIX1/")) {
        if (u.includes("img_index=2")) {
          return new Response(
            '<meta property="og:image" content="https://cdn.example/slide1_poster.jpg" />',
            { status: 200, headers: { "content-type": "text/html" } }
          );
        }
        if (u.includes("img_index=3")) {
          return new Response(
            '<meta property="og:image" content="https://cdn.example/slide3.jpg" />',
            { status: 200, headers: { "content-type": "text/html" } }
          );
        }
        if (u.includes("img_index=")) {
          return new Response("", { status: 404 });
        }
        return new Response(
          `<html><head>
            <meta property="og:title" content="MixUser on Instagram" />
            <meta property="og:description" content="🖼️ 3" />
            <meta property="og:video" content="https://cdn.example/slide1.mp4" />
            <meta property="og:image" content="https://cdn.example/slide1_poster.jpg" />
          </head></html>`,
          { status: 200, headers: { "content-type": "text/html" } }
        );
      }
      return new Response("err", { status: 502 });
    };

    const target = parseInstagramTarget("https://www.instagram.com/p/MIX1/");
    const res = await resolveInstagram({ IG_PROXIES: "oginstagram.com" }, target, {
      translate: false,
      silentProber: async (u) => u.includes("slide1.mp4"),
    });
    expect(res.media).toEqual([
      { type: "animation", url: "https://cdn.example/slide1.mp4" },
      { type: "photo", url: "https://cdn.example/slide3.jpg" },
    ]);
  });

  test("resolveInstagramShareTarget follows redirect to canonical /reel/ URL", async () => {
    globalThis.fetch = async (url, init = {}) => {
      if (String(url).includes("/share/abc")) {
        expect(init.redirect).toBe("manual");
        return new Response(null, {
          status: 302,
          headers: { location: "https://www.instagram.com/reel/CANON99/?igsh=xyz" },
        });
      }
      return new Response("", { status: 404 });
    };

    const resolved = await resolveInstagramShareTarget(parseInstagramTarget("https://www.instagram.com/share/abc/"));
    expect(resolved).toMatchObject({
      platform: "instagram",
      isShare: false,
      isReel: true,
      originalUrl: "https://www.instagram.com/reel/CANON99/",
    });
  });

  test("translates non-skipped IG caption and skips translation when detected source matches skip list", async () => {
    applyConfig({ TRANSLATE_TO: "en", TRANSLATE_SKIP_LANGS: "fa" });
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("translate.googleapis.com")) {
        const body = String(init.body || "");
        if (body.includes("Hola")) {
          return new Response(JSON.stringify([[["Hello friends from Madrid", "Hola amigos desde Madrid"]], null, "es"]), { status: 200 });
        }
        return new Response(JSON.stringify([[["Hello", "سلام"]], null, "fa"]), { status: 200 });
      }
      if (init.method === "HEAD") {
        return new Response(null, { status: 200, headers: { "content-type": "image/jpeg", "content-length": "50000" } });
      }
      if (u.includes("img_index=")) return new Response("", { status: 404 });
      if (u.includes("m1.example/p/ES1/")) {
        return new Response(
          '<meta property="og:title" content="Carlos" /><meta property="og:description" content="Hola amigos desde Madrid #spain #travel #food #art #sun" /><meta property="og:image" content="https://cdn.example/es.jpg" />',
          { status: 200, headers: { "content-type": "text/html" } }
        );
      }
      if (u.includes("m1.example/p/FA1/")) {
        return new Response(
          '<meta property="og:title" content="Ali" /><meta property="og:description" content="سلام دوستان عزیز من" /><meta property="og:image" content="https://cdn.example/fa.jpg" />',
          { status: 200, headers: { "content-type": "text/html" } }
        );
      }
      return new Response("", { status: 404 });
    };

    const es = await resolveInstagram({ IG_PROXIES: "m1.example" }, parseInstagramTarget("https://www.instagram.com/p/ES1/"));
    expect(es.translation).toEqual({ text: "Hello friends from Madrid", sourceLang: "es", sourceName: "Spanish" });

    const fa = await resolveInstagram({ IG_PROXIES: "m1.example" }, parseInstagramTarget("https://www.instagram.com/p/FA1/"));
    expect(fa.translation).toBeUndefined();
  });

  test("extractInstagramDate and extractInstagramSensitive parse JSON-LD/meta safely", () => {
    expect(
      extractInstagramDate('<script type="application/ld+json">{"datePublished":"2026-10-05T10:30:00Z"}</script>')
    ).toBe("2026-10-05T10:30:00.000Z");
    expect(extractInstagramDate("", "20 likes, 1 comment - user on May 3, 2026: Hi")).toBe("2026-05-03T12:00:00.000Z");
    expect(extractInstagramSensitive('<meta name="rating" content="adult" />', "")).toBe(true);
    expect(extractInstagramSensitive("", "Normal travel photo")).toBe(false);
  });

  test("presenter linkifies mentions/hashtags, collapses trailing hashtag dumps, links handle, shows translation/date/slide, and wires noblur spoiler", async () => {
    const caption = "Great trip with @alice_ig and #tehran!\n\n#one #two #three #four #five";
    expect(splitTrailingHashtags(caption)).toEqual({
      main: "Great trip with @alice_ig and #tehran!",
      hashtags: "#one #two #three #four #five",
    });
    expect(linkifyInstagramText("Hi @alice_ig! #ایران & email@test.com")).toBe(
      'Hi <a href="https://www.instagram.com/alice_ig/">@alice_ig</a>! <a href="https://www.instagram.com/explore/tags/%D8%A7%DB%8C%D8%B1%D8%A7%D9%86/">#ایران</a> &amp; email@test.com'
    );

    const best = {
      platform: "instagram",
      author: "Alice",
      authorHandle: "alice_ig",
      caption,
      translation: { text: "Translated caption with @alice_ig", sourceLang: "es", sourceName: "Spanish" },
      stats: "100 Likes",
      created_at: "2026-12-10T12:00:00.000Z",
      sensitive: true,
      imgIndex: 2,
      media: [
        { type: "photo", url: "https://cdn.example/1.jpg" },
        { type: "photo", url: "https://cdn.example/2.jpg" },
      ],
      originalUrl: "https://www.instagram.com/p/1/?img_index=2",
      proxyUrl: "https://oginstagram.com/p/1/?img_index=2",
      proxyHost: "oginstagram.com",
    };

    const classic = renderClassic(buildInstagramSpec(best));
    expect(classic).toContain('📷 <b>Alice</b> · <a href="https://www.instagram.com/alice_ig/">@alice_ig</a>');
    expect(classic).toContain("<i>Translated from Spanish:</i>");
    expect(classic).toContain('<blockquote expandable><a href="https://www.instagram.com/explore/tags/one/">#one</a>');
    expect(classic).toContain("Slide 2/2");
    expect(classic).toContain("10 Dec, 2026");

    const rich = renderRich(buildInstagramSpec(best));
    expect(rich).toContain("<blockquote expandable>");
    expect(rich).toContain("Translated from Spanish:");

    const tgCalls = [];
    globalThis.fetch = async (url, init = {}) => {
      if (String(url).includes("api.telegram.org")) {
        tgCalls.push({ method: String(url).split("/").pop(), body: JSON.parse(init.body) });
        return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }));
      }
      return new Response("", { status: 404 });
    };

    const singleSensitive = { ...best, media: [{ type: "photo", url: "https://cdn.example/1.jpg" }], imgIndex: undefined };
    await presentInstagram({ BOT_TOKEN: "1:t" }, 10, { message_id: 5 }, singleSensitive, { noblur: false });
    expect(tgCalls[0].method).toBe("sendPhoto");
    expect(tgCalls[0].body.has_spoiler).toBe(true);

    tgCalls.length = 0;
    await presentInstagram({ BOT_TOKEN: "1:t" }, 10, { message_id: 5 }, singleSensitive, { noblur: true });
    expect(tgCalls[0].body.has_spoiler).toBeUndefined();
  });

  test("globalRepo persists IG mirror order and /health ig reports sample probes and saved order", async () => {
    const kv = makeKv();
    const env = {
      GROUP_SETTINGS: kv,
      IG_PROXIES: "m1.example,m2.example",
      HEALTH_IG_REEL_URL: "https://www.instagram.com/reel/R1/",
      HEALTH_IG_CAROUSEL_URL: "https://www.instagram.com/p/C1/",
      HEALTH_IG_STORY_URL: "https://www.instagram.com/stories/u/1/",
    };
    await globalRepo.setIgMirrorOrder(env, ["m2.example", "m1.example"]);
    expect(await globalRepo.getIgMirrorOrder(env)).toEqual(["m2.example", "m1.example"]);

    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("/reel/R1/")) {
        return new Response('<meta property="og:video" content="https://cdn.example/r.mp4" /><meta property="og:description" content="5 likes" />', { status: 200 });
      }
      if (u.includes("/p/C1/")) {
        return new Response('<meta property="og:image" content="https://cdn.example/c.jpg" />', { status: 200 });
      }
      if (u.includes("/stories/u/1/")) {
        return new Response('<meta property="og:title" content="unavailable" />', { status: 200 });
      }
      return new Response("<html>ok</html>", { status: 200 });
    };

    const report = await runHealthChecks(env, { platforms: ["ig"] });
    const text = formatHealthReport(report).join("\n");
    expect(text).toContain("Sample Reel");
    expect(text).toContain("Sample Carousel");
    expect(text).toContain("Sample Story");
    expect(text).toContain("Saved order: m2.example → m1.example");
  });

  test("instagram platform modules have zero Telegram or data imports", () => {
    const dir = "src/platforms/instagram";
    for (const f of readdirSync(dir)) {
      const src = readFileSync(path.join(dir, f), "utf8");
      expect(src).not.toMatch(/from\s+["'][^"']*(?:telegram|\/data\/)/);
    }
  });
});
