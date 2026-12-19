import { afterEach, describe, expect, test } from "bun:test";
import { applyConfig } from "../src/config.js";
import { deliverTrackedPost, runLatestFromChannelList } from "../src/features/tracking.js";
import { makeMessageSpec, noticeSpec } from "../src/platforms/telegram/message.js";
import { ensureRtlText, renderRich, sendMessageSpec } from "../src/platforms/telegram/render.js";
import { presentInstagram } from "../src/platforms/telegram/presenters/instagram.js";
import { parseCommand } from "../src/commands/router.js";
import { parseXTarget } from "../src/platforms/x/target.js";
import { resolveX } from "../src/platforms/x/service.js";
import { processTelegramUpdate } from "../src/platforms/telegram/webhook.js";
import { presentReddit } from "../src/platforms/telegram/presenters/reddit.js";
import { presentX } from "../src/platforms/telegram/presenters/x.js";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  applyConfig({});
});

function captureTelegram({ richOk = true } = {}) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes("api.telegra.ph/createAccount")) {
      return new Response(JSON.stringify({ ok: true, result: { access_token: "t-tok" } }));
    }
    if (u.includes("api.telegra.ph/createPage")) {
      return new Response(JSON.stringify({ ok: true, result: { url: "https://telegra.ph/Test-Page-01" } }));
    }
    if (u.includes("api.telegram.org")) {
      const method = u.split("/").pop();
      const body = typeof init.body === "string" ? JSON.parse(init.body) : {};
      calls.push({ method, body });
      if (method === "sendRichMessage" && !richOk) {
        return new Response(JSON.stringify({ ok: false, description: "Bad Request: rejected" }), { status: 400 });
      }
      return new Response(JSON.stringify({ ok: true, result: { message_id: calls.length } }));
    }
    return new Response("not found", { status: 404 });
  };
  return calls;
}

describe("telegram unified MessageSpec format", () => {
  test("renderRich places header on top and prefixes X verification badges", async () => {
    const calls = captureTelegram();
    await presentX(
      { BOT_TOKEN: "1:t" },
      100,
      { message_id: 5 },
      {
        platform: "x",
        kind: "post",
        post: {
          id: "1",
          text: "Hello world",
          author: { name: "Alice", screen_name: "alice", verification: { verified: true, type: "blue" } },
          quote: {
            id: "2",
            text: "Org post",
            author: { name: "Corp", screen_name: "corp", verification: { verified: true, type: "Business" } },
          },
        },
        chain: [
          {
            id: "1",
            text: "Hello world",
            author: { name: "Alice", screen_name: "alice", verification: { verified: true, type: "blue" } },
          },
          {
            id: "2",
            text: "Org post",
            author: { name: "Corp", screen_name: "corp", verification: { verified: true, type: "Business" } },
          },
        ],
        target: { xUrl: "https://x.com/alice/status/1" },
      }
    );

    expect(calls[0].method).toBe("sendRichMessage");
    const html = calls[0].body.rich_message.html;
    expect(html.startsWith("<p>𝕏 <b>Alice</b> 🔹")).toBe(true);
    expect(html).toContain("<b>Corp</b> 🔸");
  });

  test("all posts always send as Rich messages with media below text", async () => {
    const singleMediaSpec = makeMessageSpec({
      header: { icon: "𝕏", author: { name: "Bob", handle: "bob" } },
      sections: [
        { type: "text", text: "Look at this" },
        { type: "media", items: [{ type: "photo", url: "https://img/1.jpg" }] },
        { type: "quote", headerHtml: "<b>Quoted</b>", text: "Text quote", expandable: false },
      ],
    });

    const calls = captureTelegram();
    await sendMessageSpec({ BOT_TOKEN: "1:t" }, 100, singleMediaSpec);
    expect(calls[0].method).toBe("sendRichMessage");
    const html = calls[0].body.rich_message.html;
    expect(html.indexOf("Look at this")).toBeLessThan(html.indexOf("https://img/1.jpg"));

    const igCalls = captureTelegram();
    await presentInstagram(
      { BOT_TOKEN: "1:t" },
      100,
      { message_id: 7 },
      {
        platform: "instagram",
        author: "insta_user",
        caption: "A".repeat(1200),
        stats: "10 Likes",
        media: [{ type: "photo", url: "https://cdn/1.jpg" }],
        originalUrl: "https://www.instagram.com/p/1/",
        proxyUrl: "https://oginstagram.com/p/1/",
        proxyHost: "oginstagram.com",
      }
    );
    expect(igCalls).toHaveLength(1);
    expect(igCalls[0].method).toBe("sendRichMessage");
    const igHtml = igCalls[0].body.rich_message.html;
    expect(igHtml.startsWith("<p>📷 <b>insta_user</b>")).toBe(true);
    expect(igHtml.indexOf("AAAA")).toBeLessThan(igHtml.indexOf("https://cdn/1.jpg"));
  });

  test("Rich thread merges tweets into unified stream with media quotes inside <blockquote>", async () => {
    const calls = captureTelegram();
    await presentX(
      { BOT_TOKEN: "1:t" },
      100,
      { message_id: 9 },
      {
        platform: "x",
        kind: "thread",
        thread: [
          { id: "1", text: "Tweet one", author: { name: "Gov", screen_name: "gov", verification: { verified: true, type: "Government" } } },
          { id: "2", text: "Tweet two", author: { name: "Gov", screen_name: "gov" }, quote: { id: "9" } },
          { id: "3", text: "Tweet three", author: { name: "Gov", screen_name: "gov" } },
        ],
        chains: [
          [{ id: "1", text: "Tweet one", author: { name: "Gov", screen_name: "gov", verification: { verified: true, type: "Government" } } }],
          [
            { id: "2", text: "Tweet two", author: { name: "Gov", screen_name: "gov" } },
            { id: "9", text: "Quoted pic", author: { name: "Q", screen_name: "q" }, media: { photos: [{ url: "https://img/q.jpg" }] } },
          ],
          [{ id: "3", text: "Tweet three", author: { name: "Gov", screen_name: "gov" } }],
        ],
        target: { xUrl: "https://x.com/gov/status/1" },
      }
    );

    expect(calls[0].method).toBe("sendRichMessage");
    const html = calls[0].body.rich_message.html;
    expect(html).toContain("<b>Gov</b> 🏛️");
    expect(html).toContain("<p>Tweet one</p>\n<p> </p>\n<p>Tweet two</p>");
    expect(html).toContain("<blockquote>\n<p>𝕏 <b>Q</b> · <a href=\"https://x.com/q\">@q</a></p>\n<p> </p>\n<p>Quoted pic</p>\n<tg-slideshow><img src=\"https://img/q.jpg\"/></tg-slideshow>\n<cite>Quote</cite>\n</blockquote>");
    expect(html).not.toContain("<hr/>");
    expect(html).not.toContain("Original");
  });

  test("Articles send Rich preview with Instant View button, medium-long threads fold into Show more, and oversized threads use Telegraph", async () => {
    const artCalls = captureTelegram();
    await presentX(
      { BOT_TOKEN: "1:t", TELEGRAPH_TOKEN: "t-tok" },
      100,
      { message_id: 11 },
      {
        platform: "x",
        kind: "article",
        article: {
          id: "a1",
          title: "Deep Dive",
          preview_text: "Summary",
          text: "Full article body",
          cover: { url: "https://img/cover.jpg" },
        },
        target: { xUrl: "https://x.com/a/article/a1" },
      }
    );
    expect(artCalls[0].method).toBe("sendRichMessage");
    const artHtml = artCalls[0].body.rich_message.html;
    expect(artHtml).toContain("</p>\n<h3>Deep Dive</h3>");
    expect(artHtml).toContain("<tg-slideshow><img src=\"https://img/cover.jpg\"/></tg-slideshow>");
    expect(artHtml).toContain("<details><summary>Read preview</summary>");
    expect(artHtml).not.toContain("Original");
    expect(artCalls[0].body.reply_markup?.inline_keyboard?.[0]?.[0]?.url).toBe("https://telegra.ph/Test-Page-01");

    // 4-tweet medium-long thread (~1500 chars, fits in 1 Rich message) -> single Rich message with Show more
    const medCalls = captureTelegram();
    const fourLongPosts = Array.from({ length: 4 }, (_, i) => ({
      id: String(i + 1),
      text: `Paragraph ${i + 1}: ` + "x".repeat(380),
      author: { name: "AI at Meta", screen_name: "AIatMeta" },
    }));
    await presentX(
      { BOT_TOKEN: "1:t", TELEGRAPH_TOKEN: "t-tok" },
      100,
      { message_id: 12 },
      {
        platform: "x",
        kind: "thread",
        thread: fourLongPosts,
        chains: fourLongPosts.map((p) => [p]),
        target: { xUrl: "https://x.com/AIatMeta/status/1" },
      }
    );
    expect(medCalls[0].method).toBe("sendRichMessage");
    const medHtml = medCalls[0].body.rich_message.html;
    expect(medHtml).toContain("𝕏 Thread:");
    expect(medHtml).not.toContain("Thread (4 posts)");
    expect(medHtml).toContain("<details><summary>Show more</summary>");
    expect(medHtml).not.toContain("Original");

    // Oversized thread (>30,000 chars, cannot fit in 1 Rich message) -> Telegraph
    const hugeCalls = captureTelegram();
    const hugePosts = Array.from({ length: 12 }, (_, i) => ({
      id: String(i + 1),
      text: `Section ${i + 1}: ` + "y".repeat(2800),
      author: { name: "AI at Meta", screen_name: "AIatMeta" },
    }));
    await presentX(
      { BOT_TOKEN: "1:t", TELEGRAPH_TOKEN: "t-tok" },
      100,
      { message_id: 13 },
      {
        platform: "x",
        kind: "thread",
        thread: hugePosts,
        chains: hugePosts.map((p) => [p]),
        target: { xUrl: "https://x.com/AIatMeta/status/1" },
      }
    );
    expect(hugeCalls[0].method).toBe("sendRichMessage");
    expect(hugeCalls[0].body.rich_message.html).toContain("https://telegra.ph/Test-Page-01");
    expect(hugeCalls[0].body.rich_message.html).not.toContain("Original");
    expect(hugeCalls[0].body.reply_markup?.inline_keyboard?.[0]?.[0]?.url).toBe("https://telegra.ph/Test-Page-01");
  });

  test("multiple GIFs send as Rich format with collage and animation media", async () => {
    const calls = captureTelegram();
    await presentX(
      { BOT_TOKEN: "1:t" },
      100,
      { message_id: 14 },
      {
        platform: "x",
        kind: "post",
        post: {
          id: "10",
          text: "Two GIFs",
          author: { name: "GifUser", screen_name: "gifuser" },
          media: {
            videos: [
              { url: "https://video.twimg.com/tweet_video/g1.mp4", type: "gif" },
              { url: "https://video.twimg.com/tweet_video/g2.mp4", type: "gif" },
            ],
          },
        },
        chain: [
          {
            id: "10",
            text: "Two GIFs",
            author: { name: "GifUser", screen_name: "gifuser" },
            media: {
              videos: [
                { url: "https://video.twimg.com/tweet_video/g1.mp4", type: "gif" },
                { url: "https://video.twimg.com/tweet_video/g2.mp4", type: "gif" },
              ],
            },
          },
        ],
        target: { xUrl: "https://x.com/gifuser/status/10" },
      }
    );
    expect(calls[0].method).toBe("sendRichMessage");
    expect(calls[0].body.rich_message.html).toContain("<tg-collage>");
    expect(calls[0].body.rich_message.media).toHaveLength(2);
    expect(calls[0].body.rich_message.media[0].media.type).toBe("animation");
  });

  test("single photo/video/GIF tweet (short or long) sends as Rich format with media below text", async () => {
    const longText = "Long caption ".repeat(110).trim();
    const cases = [
      { label: "photo", media: { photos: [{ url: "https://pbs.twimg.com/media/p1.jpg" }] }, tag: "<tg-slideshow><img " },
      { label: "video", media: { videos: [{ url: "https://video.twimg.com/ext_tw_video/v1.mp4", type: "video" }] }, tag: "<tg-collage><video " },
      { label: "gif", media: { videos: [{ url: "https://video.twimg.com/tweet_video/g1.mp4", type: "gif" }] }, tag: "<tg-collage><video src=\"tg://video?id=anim_" },
    ];
    for (const c of cases) {
      const calls = captureTelegram();
      const post = { id: "20", text: longText, author: { name: "Author", screen_name: "author" }, media: c.media };
      await presentX(
        { BOT_TOKEN: "1:t" },
        100,
        { message_id: 20 },
        { platform: "x", kind: "post", post, chain: [post], target: { xUrl: "https://x.com/author/status/20" } }
      );
      expect(calls[0].method).toBe("sendRichMessage");
      const html = calls[0].body.rich_message.html;
      expect(html.startsWith("<p>𝕏 <b>Author</b>")).toBe(true);
      expect(html.indexOf("Author")).toBeLessThan(html.indexOf("Long caption"));
      expect(html.indexOf("Long caption")).toBeLessThan(html.indexOf(c.tag));
    }

    // Short single GIF also uses Rich format with media below text
    const shortCalls = captureTelegram();
    const shortGif = {
      id: "21",
      text: "Short",
      author: { name: "Author", screen_name: "author" },
      media: { videos: [{ url: "https://video.twimg.com/tweet_video/g1.mp4", type: "gif" }] },
    };
    await presentX(
      { BOT_TOKEN: "1:t" },
      100,
      { message_id: 21 },
      { platform: "x", kind: "post", post: shortGif, chain: [shortGif], target: { xUrl: "https://x.com/author/status/21" } }
    );
    expect(shortCalls[0].method).toBe("sendRichMessage");
    const shortHtml = shortCalls[0].body.rich_message.html;
    expect(shortHtml.indexOf("Short")).toBeLessThan(shortHtml.indexOf("tg://video?id=anim_"));
  });

  test("channel lists default signature to @channel username and list replies use /up parent format", async () => {
    const tgCalls = [];
    const kvStore = new Map([
      [
        "track:config",
        JSON.stringify({
          lists: {
            news: {
              users: { bob: ["txt", "rep"] },
              channels: ["@MyNewsChannel"],
              prev: false,
              stats: true,
            },
          },
          chats: {},
          review: null,
        }),
      ],
    ]);
    const env = {
      BOT_TOKEN: "1:t",
      GROUP_SETTINGS: {
        get: async (k) => (kvStore.has(k) ? kvStore.get(k) : null),
        put: async (k, v) => kvStore.set(k, String(v)),
        delete: async (k) => kvStore.delete(k),
      },
    };

    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("api.telegram.org")) {
        tgCalls.push({ method: u.split("/").pop(), body: JSON.parse(init.body) });
        return new Response(JSON.stringify({ ok: true, result: { message_id: tgCalls.length } }));
      }
      if (u.includes("api.fxtwitter.com/2/profile/bob/statuses")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: "50",
                text: "Reply text",
                author: { name: "Bob", screen_name: "bob" },
                replying_to_status: "49",
                replying_to: { status: "49", screen_name: "alice" },
              },
            ],
          })
        );
      }
      if (u.includes("api.fxtwitter.com/2/thread/50")) {
        return new Response(
          JSON.stringify({
            thread: [
              {
                id: "50",
                text: "Reply text",
                author: { name: "Bob", screen_name: "bob" },
                replying_to_status: "49",
                replying_to: { status: "49", screen_name: "alice" },
              },
            ],
          })
        );
      }
      if (u.includes("api.fxtwitter.com/2/status/49")) {
        return new Response(
          JSON.stringify({
            status: { id: "49", text: "Parent post context", author: { name: "Alice", screen_name: "alice" } },
          })
        );
      }
      return new Response("{}", { status: 404 });
    };

    await runLatestFromChannelList(env, "news", "@MyNewsChannel", { count: 1 });
    expect(tgCalls[0].method).toBe("sendRichMessage");
    const html = tgCalls[0].body.rich_message.html;
    expect(html).toContain("@MyNewsChannel");
    expect(html).toContain("https://t.me/MyNewsChannel");
    expect(html).toContain("Parent post context");
    expect(html).toContain("Reply text");

    // Also verify deliverTrackedPost includes parent in /up format
    tgCalls.length = 0;
    await deliverTrackedPost(env, 100, { postId: "50", handle: "bob" });
    expect(tgCalls[0].body.rich_message.html).toContain("Parent post context");
  });

  test("/top embeds top replies inside the SAME Rich message as collapsed expandable blockquotes", async () => {
    const calls = captureTelegram();
    await presentX(
      { BOT_TOKEN: "1:t" },
      100,
      { message_id: 15 },
      {
        platform: "x",
        kind: "post",
        post: { id: "1", text: "Main post", author: { name: "Op", screen_name: "op" } },
        chain: [{ id: "1", text: "Main post", author: { name: "Op", screen_name: "op" } }],
        topReplies: [{ id: "2", text: "Great point!", author: { name: "Replier", screen_name: "rep" } }],
        topReplyChains: [[{ id: "2", text: "Great point!", author: { name: "Replier", screen_name: "rep" } }]],
        target: { xUrl: "https://x.com/op/status/1" },
      }
    );

    expect(calls.length).toBe(1);
    expect(calls[0].method).toBe("sendRichMessage");
    const html = calls[0].body.rich_message.html;
    expect(html).toContain("<blockquote expandable>");
    expect(html).toContain("Top Reply [1/1]");
    expect(html).toContain("Great point!");
  });

  test("Reddit presenter puts 🤖 header on top and renders top comments in collapsed expandable quotes", async () => {
    const calls = captureTelegram();
    await presentReddit(
      { BOT_TOKEN: "1:t" },
      100,
      { message_id: 16 },
      {
        platform: "reddit",
        kind: "api",
        post: { subreddit_name_prefixed: "r/js", author: "dev", title: "News", selftext: "Body text", score: 10, num_comments: 2 },
        topComments: [{ author: "u1", body: "Nice", score: 5 }],
        media: [],
        target: { originalUrl: "https://www.reddit.com/r/js/comments/1/", proxyUrl: "https://vxreddit.com/r/js/comments/1/" },
      }
    );
    expect(calls[0].method).toBe("sendRichMessage");
    const html = calls[0].body.rich_message.html;
    expect(html.startsWith("<p>🤖 <b>r/js</b>")).toBe(true);
    expect(html).toContain("<blockquote expandable>");
  });

  test("noticeSpec formats clean error notice", () => {
    const spec = noticeSpec("X", "nothing fetched");
    expect(renderRich(spec)).toContain("<b>Could not fetch X</b>");
    expect(renderRich(spec)).toContain("<i>nothing fetched</i>");
  });

  test("quoted thread collapses tweet 2+ inside Show more when fitting, falls back to /t_<id> on overflow, expands in Telegraph, and resolves /t_<id>", async () => {
    // 1. Short quoted thread (<=650 chars, <=1 media) renders inline; long/multi-media quoted thread applies unified Show more & media-first priority
    const fitCalls = captureTelegram();
    const qAuthor = { name: "QAuthor", screen_name: "qa" };
    const qThread = [
      { id: "7001", text: "Quoted tweet 1", author: qAuthor },
      { id: "7002", text: "Quoted tweet 2", author: qAuthor },
      { id: "7003", text: "Quoted tweet 3", author: qAuthor },
    ];
    await presentX(
      { BOT_TOKEN: "1:t" },
      100,
      { message_id: 30 },
      {
        platform: "x",
        kind: "post",
        post: { id: "8000", text: "Check this short thread", author: { name: "Main", screen_name: "main" } },
        chain: [
          { id: "8000", text: "Check this short thread", author: { name: "Main", screen_name: "main" } },
          { ...qThread[0], _thread: qThread },
        ],
        target: { xUrl: "https://x.com/main/status/8000" },
      }
    );
    expect(fitCalls[0].method).toBe("sendRichMessage");
    const shortFitHtml = fitCalls[0].body.rich_message.html;
    expect(shortFitHtml).toContain("Quoted tweet 1");
    expect(shortFitHtml).toContain("Quoted tweet 3");
    expect(shortFitHtml).not.toContain("<details>");
    expect(shortFitHtml).toContain("<cite>Quoted Thread</cite>");

    const mediaLongCalls = captureTelegram();
    const mediaQThread = [
      { id: "7101", text: "First part ".repeat(35).trim(), author: qAuthor, media: { photos: [{ url: "https://img/q1.jpg" }] } },
      { id: "7102", text: "Second part ".repeat(35).trim(), author: qAuthor },
    ];
    await presentX(
      { BOT_TOKEN: "1:t" },
      100,
      { message_id: 301 },
      {
        platform: "x",
        kind: "post",
        post: { id: "8010", text: "Check long media quote thread", author: { name: "Main", screen_name: "main" } },
        chain: [
          { id: "8010", text: "Check long media quote thread", author: { name: "Main", screen_name: "main" } },
          { ...mediaQThread[0], _thread: mediaQThread },
        ],
        target: { xUrl: "https://x.com/main/status/8010" },
      }
    );
    const fitHtml = mediaLongCalls[0].body.rich_message.html;
    expect(fitHtml).toContain("<tg-slideshow><img src=\"https://img/q1.jpg\"/></tg-slideshow>");
    expect(fitHtml.indexOf("First part")).toBeLessThan(fitHtml.indexOf("https://img/q1.jpg"));
    expect(fitHtml.indexOf("https://img/q1.jpg")).toBeLessThan(fitHtml.indexOf("<details><summary>Show more</summary>"));
    expect(fitHtml).toContain("Second part");
    expect(fitHtml).toContain("<cite>Quoted Thread</cite>");
    expect(fitHtml).not.toContain("/t_7101");

    // Cap nested quotes strictly to 2 quote levels (main -> quote1 -> quote2, never depth 3)
    const capCalls = captureTelegram();
    await presentX(
      { BOT_TOKEN: "1:t" },
      100,
      { message_id: 302 },
      {
        platform: "x",
        kind: "post",
        post: { id: "8020", text: "Root post", author: { name: "Main", screen_name: "main" } },
        chain: [
          { id: "8020", text: "Root post", author: { name: "Main", screen_name: "main" } },
          { id: "8021", text: "Level 1", author: qAuthor },
          { id: "8022", text: "Level 2", author: qAuthor },
          { id: "8023", text: "Level 3 forbidden", author: qAuthor },
        ],
        target: { xUrl: "https://x.com/main/status/8020" },
      }
    );
    expect(capCalls[0].body.rich_message.html).toContain("Level 2");
    expect(capCalls[0].body.rich_message.html).not.toContain("Level 3 forbidden");

    // 2. Quoted thread pushes message past 30k limit -> tweet 1 + /t_<id> command link (no Telegraph / no split)
    const overflowCalls = captureTelegram();
    const hugeQThread = [
      { id: "7001", text: "Quoted head", author: qAuthor },
      ...Array.from({ length: 12 }, (_, i) => ({ id: String(7002 + i), text: `Part ${i + 2}: ` + "z".repeat(2800), author: qAuthor })),
    ];
    await presentX(
      { BOT_TOKEN: "1:t", BOT_USERNAME: "myxbot" },
      100,
      { message_id: 31 },
      {
        platform: "x",
        kind: "post",
        post: { id: "8001", text: "Main commentary", author: { name: "Main", screen_name: "main" } },
        chain: [
          { id: "8001", text: "Main commentary", author: { name: "Main", screen_name: "main" } },
          { ...hugeQThread[0], _thread: hugeQThread },
        ],
        target: { xUrl: "https://x.com/main/status/8001" },
      }
    );
    expect(overflowCalls[0].method).toBe("sendRichMessage");
    const overHtml = overflowCalls[0].body.rich_message.html;
    expect(overHtml).toContain("Quoted head");
    expect(overHtml).not.toContain("Part 2:");
    expect(overHtml).toContain("Send full thread: /t_7001");

    // Channel posts use t.me start deep link instead of /t_ command
    const chCalls = captureTelegram();
    await presentX(
      { BOT_TOKEN: "1:t", BOT_USERNAME: "myxbot" },
      "@mychan",
      null,
      {
        platform: "x",
        kind: "post",
        post: { id: "8001", text: "Main commentary", author: { name: "Main", screen_name: "main" } },
        chain: [
          { id: "8001", text: "Main commentary", author: { name: "Main", screen_name: "main" } },
          { ...hugeQThread[0], _thread: hugeQThread },
        ],
        target: { xUrl: "https://x.com/main/status/8001" },
      },
      { channel: { signature: "@mychan", stats: true } }
    );
    expect(chCalls[0].body.rich_message.html).toContain('href="https://t.me/myxbot?start=t_7001"');

    // 3. Oversized main thread going to Telegraph includes the full quoted thread in Telegraph content
    const tgCalls = [];
    let telegraphPayload = null;
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("api.telegra.ph/createPage")) {
        telegraphPayload = JSON.parse(init.body);
        return new Response(JSON.stringify({ ok: true, result: { url: "https://telegra.ph/Full-Thread-01" } }));
      }
      if (u.includes("api.telegram.org")) {
        tgCalls.push({ method: u.split("/").pop(), body: JSON.parse(init.body) });
        return new Response(JSON.stringify({ ok: true, result: { message_id: tgCalls.length } }));
      }
      return new Response("{}", { status: 404 });
    };
    const bigMainThread = Array.from({ length: 12 }, (_, i) => ({
      id: String(9000 + i),
      text: `Main ${i + 1}: ` + "m".repeat(2800),
      author: { name: "Main", screen_name: "main" },
    }));
    await presentX(
      { BOT_TOKEN: "1:t", TELEGRAPH_TOKEN: "t-tok" },
      100,
      { message_id: 32 },
      {
        platform: "x",
        kind: "thread",
        thread: bigMainThread,
        chains: bigMainThread.map((p, idx) => (idx === 0 ? [p, { ...qThread[0], _thread: qThread }] : [p])),
        target: { xUrl: "https://x.com/main/status/9000" },
      }
    );
    expect(tgCalls[0].method).toBe("sendRichMessage");
    const serialized = JSON.stringify(telegraphPayload.content);
    expect(serialized).toContain("Quoted tweet 1");
    expect(serialized).toContain("Quoted tweet 2");
    expect(serialized).toContain("Quoted tweet 3");

    // 4. parseCommand + webhook handle /t_<id> and /start t_<id> and resolveX attaches _thread on quoted threads
    expect(parseCommand("/t_7001")).toEqual({ name: "t", args: ["7001"] });
    expect(parseCommand("/start t_7001")).toEqual({ name: "t", args: ["7001"] });

    const cmdCalls = [];
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("/2/thread/7001")) {
        return new Response(JSON.stringify({ thread: qThread.map((p, i) => ({ ...p, replying_to_status: i ? qThread[i - 1].id : null })) }));
      }
      if (u.includes("api.telegram.org")) {
        cmdCalls.push({ method: u.split("/").pop(), body: JSON.parse(init.body) });
        return new Response(JSON.stringify({ ok: true, result: { message_id: cmdCalls.length } }));
      }
      return new Response("{}", { status: 404 });
    };
    await processTelegramUpdate(
      { BOT_TOKEN: "1:t" },
      { update_id: 501, message: { message_id: 40, chat: { id: 100, type: "private" }, from: { id: 5 }, text: "/t_7001" } }
    );
    expect(cmdCalls[0].method).toBe("sendRichMessage");
    expect(cmdCalls[0].body.rich_message.html).toContain("Quoted tweet 1");
    expect(cmdCalls[0].body.rich_message.html).toContain("Quoted tweet 3");

    // resolveX attaches _thread when quoted post is a thread, including quotes on later thread tweets
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("/2/thread/8888")) {
        return new Response(JSON.stringify({ thread: [{ id: "8888", text: "Root", author: { screen_name: "m" }, quote: { id: "7001" } }] }));
      }
      if (u.includes("/2/thread/7001")) {
        return new Response(
          JSON.stringify({
            thread: [
              { ...qThread[0], replying_to_status: null },
              { ...qThread[1], replying_to_status: "7001", quote: { id: "6500" } },
              { ...qThread[2], replying_to_status: "7002" },
            ],
          })
        );
      }
      if (u.includes("/2/status/6500")) {
        return new Response(JSON.stringify({ status: { id: "6500", text: "Inner quote inside thread", author: { name: "Inner", screen_name: "inner" } } }));
      }
      return new Response("{}", { status: 404 });
    };
    const resolved = await resolveX(parseXTarget("https://x.com/m/status/8888"));
    expect(resolved.chain[1]._thread?.map((p) => p.id)).toEqual(["7001", "7002", "7003"]);
    expect(resolved.chain[1]._thread[1]._quoteChain?.map((p) => p.id)).toEqual(["7002", "6500"]);

    const nestedThreadCalls = captureTelegram();
    await presentX({ BOT_TOKEN: "1:t" }, 100, { message_id: 35 }, resolved);
    const nestedHtml = nestedThreadCalls[0].body.rich_message.html;
    expect(nestedHtml).toContain("Inner quote inside thread");
  });

  test("ensureRtlText prepends U+200F to lines starting with English words followed by Persian", () => {
    expect(ensureRtlText("Gemini 4 Helium از گوگل معرفی شد")).toBe("\u200FGemini 4 Helium از گوگل معرفی شد");
    expect(ensureRtlText("• @GoogleDeepMind خبر جدید داد")).toBe("\u200F• @GoogleDeepMind خبر جدید داد");
    expect(ensureRtlText("خبر جدید: Gemini 4 Helium")).toBe("خبر جدید: Gemini 4 Helium");
    expect(ensureRtlText("Gemini 4 Helium launched")).toBe("Gemini 4 Helium launched");
    expect(ensureRtlText("\u200FGemini از گوگل")).toBe("\u200FGemini از گوگل");

    const multi = "Gemini 4 Helium از گوگل\nhttps://arena.ai\nخبر: خوب است";
    expect(ensureRtlText(multi)).toBe("\u200FGemini 4 Helium از گوگل\nhttps://arena.ai\nخبر: خوب است");

    const spec = makeMessageSpec({ sections: [{ type: "text", text: multi }] });
    expect(renderRich(spec)).toContain("<p>\u200FGemini 4 Helium از گوگل</p>");
  });

  test("inline channel footer renders signature before date on a single line", () => {
    const spec = makeMessageSpec({
      sections: [{ type: "text", text: "Hello" }],
      footer: { date: "19 Dec, 2026 · 01:45", signature: "@XSlaveDev", inlineDateWithLinks: true },
    });
    expect(renderRich(spec)).toContain(
      '<p><a href="https://t.me/XSlaveDev">@XSlaveDev</a> · <i>19 Dec, 2026 · 01:45</i></p>'
    );

    const dateOnly = makeMessageSpec({
      sections: [{ type: "text", text: "Hello" }],
      footer: { date: "19 Dec, 2026 · 01:45", signature: "off", inlineDateWithLinks: true },
    });
    expect(renderRich(dateOnly)).toContain("<p><i>19 Dec, 2026 · 01:45</i></p>");

    const sigOnly = makeMessageSpec({
      sections: [{ type: "text", text: "Hello" }],
      footer: { signature: "@XSlaveDev", inlineDateWithLinks: true },
    });
    expect(renderRich(sigOnly)).toContain('<p><a href="https://t.me/XSlaveDev">@XSlaveDev</a></p>');
  });

  test("/gif sends bare sendAnimation for direct link, reply, quoted GIF, and notices when missing", async () => {
    expect(parseCommand("/gif https://x.com/u/status/1")).toEqual({ name: "gif", args: ["https://x.com/u/status/1"] });

    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("/2/thread/101")) {
        return new Response(JSON.stringify({
          thread: [{
            id: "101",
            text: "Look at this GIF",
            author: { name: "G", screen_name: "g" },
            media: { videos: [{ url: "https://video.twimg.com/tweet_video/abc.mp4", type: "gif" }] },
          }],
        }));
      }
      if (u.includes("/2/thread/102")) {
        return new Response(JSON.stringify({
          thread: [{
            id: "102",
            text: "Quoting a GIF",
            author: { name: "Q", screen_name: "q" },
            quote: { id: "101" },
          }],
        }));
      }
      if (u.includes("/2/status/101")) {
        return new Response(JSON.stringify({
          status: {
            id: "101",
            text: "Inner GIF",
            author: { name: "G", screen_name: "g" },
            media: { videos: [{ url: "https://video.twimg.com/tweet_video/abc.mp4", type: "gif" }] },
          },
        }));
      }
      if (u.includes("/2/thread/103")) {
        return new Response(JSON.stringify({
          thread: [{ id: "103", text: "Text only", author: { name: "T", screen_name: "t" } }],
        }));
      }
      if (u.includes("api.telegram.org")) {
        calls.push({ method: u.split("/").pop(), body: JSON.parse(init.body) });
        return new Response(JSON.stringify({ ok: true, result: { message_id: calls.length } }));
      }
      return new Response("{}", { status: 404 });
    };

    // 1. Direct link
    await processTelegramUpdate(
      { BOT_TOKEN: "1:t" },
      { update_id: 601, message: { message_id: 10, chat: { id: 100, type: "private" }, from: { id: 901 }, text: "/gif https://x.com/g/status/101" } }
    );
    expect(calls.at(-1).method).toBe("sendAnimation");
    expect(calls.at(-1).body.animation).toBe("https://video.twimg.com/tweet_video/abc.mp4");
    expect(calls.at(-1).body.caption).toBeUndefined();

    // 2. Reply to message containing X link
    calls.length = 0;
    await processTelegramUpdate(
      { BOT_TOKEN: "1:t" },
      {
        update_id: 602,
        message: {
          message_id: 11,
          chat: { id: 100, type: "private" },
          from: { id: 902 },
          text: "/gif",
          reply_to_message: { message_id: 9, text: "https://x.com/g/status/101" },
        },
      }
    );
    expect(calls.at(-1).method).toBe("sendAnimation");
    expect(calls.at(-1).body.caption).toBeUndefined();

    // 3. Falls back to quoted tweet's GIF
    calls.length = 0;
    await processTelegramUpdate(
      { BOT_TOKEN: "1:t" },
      { update_id: 603, message: { message_id: 12, chat: { id: 100, type: "private" }, from: { id: 903 }, text: "/gif https://x.com/q/status/102" } }
    );
    expect(calls.at(-1).method).toBe("sendAnimation");
    expect(calls.at(-1).body.animation).toBe("https://video.twimg.com/tweet_video/abc.mp4");

    // 4. Notice when no GIF found
    calls.length = 0;
    await processTelegramUpdate(
      { BOT_TOKEN: "1:t" },
      { update_id: 604, message: { message_id: 13, chat: { id: 100, type: "private" }, from: { id: 904 }, text: "/gif https://x.com/t/status/103" } }
    );
    expect(calls.at(-1).method).toBe("sendRichMessage");
    expect(calls.at(-1).body.rich_message.html).toContain("no GIF found");

    // 5. Notice when no link given
    calls.length = 0;
    await processTelegramUpdate(
      { BOT_TOKEN: "1:t" },
      { update_id: 605, message: { message_id: 14, chat: { id: 100, type: "private" }, from: { id: 905 }, text: "/gif" } }
    );
    expect(calls.at(-1).method).toBe("sendRichMessage");
    expect(calls.at(-1).body.rich_message.html).toContain("provide or reply");
  });
});
