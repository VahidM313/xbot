import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { applyConfig } from "../src/config.js";
import { badgeOf, normalizeXHandle, parseXTarget } from "../src/platforms/x/target.js";
import { buildCard } from "../src/platforms/x/card.js";
import { clearStatusCache, selfReplyChain } from "../src/platforms/x/fetch.js";
import { clearUserIdCache, fetchOwnPosts } from "../src/platforms/x/feed.js";
import { resolveX, resolveXCards } from "../src/platforms/x/service.js";
import { attachTranslations, getTranslation } from "../src/platforms/x/translate.js";

const originalFetch = globalThis.fetch;
beforeEach(() => {
  clearStatusCache();
  clearUserIdCache();
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  applyConfig({});
  clearUserIdCache();
});

describe("platforms/x", () => {
  test("parseXTarget, normalizeXHandle, and badgeOf handle X URLs and verification badges", () => {
    expect(parseXTarget("https://twitter.com/elonmusk/status/123?s=20")).toMatchObject({
      platform: "x",
      kind: "status",
      id: "123",
      username: "elonmusk",
      xUrl: "https://x.com/elonmusk/status/123",
    });
    expect(parseXTarget("https://x.com/i/article/999")).toMatchObject({ kind: "article", id: "999" });
    expect(normalizeXHandle("https://x.com/Alice_99/status/1")).toBe("alice_99");
    expect(badgeOf({ verification: { verified: true, type: "blue" } })).toBe("blue");
    expect(badgeOf({ verification: { verified: true, type: "Business" } })).toBe("gold");
    expect(badgeOf({ verification: { verified: true, type: "Government" } })).toBe("grey");
    expect(badgeOf({ verification: { verified: false } })).toBeNull();
  });

  test("selfReplyChain captures full author reply chain without time cutoff and rejects @self mention or reply root", () => {
    const t0 = 1796900000;
    const mk = (id, replyTo, dt, text = "part", extra = {}) => ({
      id: String(id),
      author: { screen_name: "alice" },
      replying_to_status: replyTo ? String(replyTo) : null,
      created_timestamp: t0 + dt,
      text,
      ...extra,
    });

    // Multi-tweet and long-gap self-reply chains are preserved (time rule removed)
    expect(selfReplyChain([mk(1, null, 0), mk(2, 1, 120), mk(3, 2, 2400)]).map((p) => p.id)).toEqual(["1", "2", "3"]);
    expect(selfReplyChain([mk(1, null, 0), mk(2, 1, 120), mk(3, 2, 120 + 7201)]).map((p) => p.id)).toEqual(["1", "2", "3"]);
    expect(selfReplyChain([mk(1, null, 0, "hello"), mk(2, 1, 1800, "update")]).map((p) => p.id)).toEqual(["1", "2"]);

    // Rejects self-reply starting with @alice in visible text
    expect(selfReplyChain([mk(1, null, 0), mk(2, 1, 60, "@alice PS note")]).map((p) => p.id)).toEqual(["1"]);

    // Rejects chain whose root is itself a reply
    expect(selfReplyChain([mk(1, 99, 0), mk(2, 1, 60)]).map((p) => p.id)).toEqual(["1"]);
  });

  test("resolveX and resolveXCards produce pure domain bundles", async () => {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("/2/thread/10")) {
        return new Response(
          JSON.stringify({
            thread: [
              { id: "10", text: "Post 10", lang: "en", author: { name: "Bob", screen_name: "bob" }, replying_to_status: "9", replying_to: { status: "9", screen_name: "other" } },
            ],
          }),
          { status: 200 }
        );
      }
      if (u.includes("/2/status/9")) {
        return new Response(JSON.stringify({ status: { id: "9", text: "Parent 9", lang: "en", author: { name: "Other", screen_name: "other" } } }), { status: 200 });
      }
      if (u.includes("/2/conversation/10")) {
        return new Response(
          JSON.stringify({
            replies: [
              { id: "11", text: "Low", likes: 2, replying_to_status: "10", author: { screen_name: "c1" } },
              { id: "12", text: "High", likes: 99, replying_to_status: "10", author: { screen_name: "c2" } },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    };

    const target = parseXTarget("https://x.com/bob/status/10");
    const res = await resolveX(target, { withParent: true, topReplies: 1 });
    expect(res.kind).toBe("post");
    expect(res.parent.id).toBe("9");
    expect(res.topReplies.map((r) => r.id)).toEqual(["12"]);

    const cards = await resolveXCards(target, { theme: "dim", up: true, top: 1 });
    expect(cards.cards[0].above[0].handle).toBe("other");
    expect(cards.cards[0].replies[0].handle).toBe("c2");
  });

  test("fetchOwnPosts uses with_replies=true, resolves exact 64-bit user ID when handle 404s, and paginates reply-only first page", async () => {
    const requested = [];
    globalThis.fetch = async (url) => {
      const u = String(url);
      requested.push(u);
      if (u === "https://api.vxtwitter.com/sentdefender") {
        return new Response('{"id":1457867047334031360,"screen_name":"sentdefender","name":"OSINT"}', { status: 200 });
      }
      if (u === "https://api.fxtwitter.com/2/profile/id:1457867047334031360/statuses?with_replies=true") {
        return new Response(
          JSON.stringify({
            code: 200,
            cursor: { bottom: "CUR2" },
            results: [
              { id: "200", text: "@someone reply", author: { screen_name: "sentdefender" }, replying_to: { status: "199", screen_name: "someone" } },
            ],
          }),
          { status: 200 }
        );
      }
      if (u === "https://api.fxtwitter.com/2/profile/id:1457867047334031360/statuses?with_replies=true&cursor=CUR2") {
        return new Response(
          JSON.stringify({
            code: 200,
            results: [
              { id: "198", text: "Original breaking news", author: { screen_name: "sentdefender" } },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    };

    const feed = await fetchOwnPosts("sentdefender", false);
    expect(feed?.posts?.map((p) => p.id)).toEqual(["198"]);
    expect(requested).toContain("https://api.fxtwitter.com/2/profile/id:1457867047334031360/statuses?with_replies=true");

    // Subsequent call uses cached userId directly without re-probing vxtwitter
    requested.length = 0;
    const feedWithReplies = await fetchOwnPosts("sentdefender", true);
    expect(feedWithReplies?.posts?.map((p) => p.id)).toEqual(["200"]);
    expect(requested).toEqual(["https://api.fxtwitter.com/2/profile/id:1457867047334031360/statuses?with_replies=true"]);
  });

  test("X platform modules have zero Telegram, telegra.ph, or data imports", () => {
    const dir = "src/platforms/x";
    for (const f of readdirSync(dir)) {
      const src = readFileSync(path.join(dir, f), "utf8");
      expect(src).not.toMatch(/from\s+["'][^"']*(?:telegram|\/data\/)/);
      expect(src).not.toContain("telegra.ph");
    }
  });

  test("translateToFa translates any non-Persian tweet to Persian via Grok only (skips Persian, no Google fallback)", async () => {
    applyConfig({ TRANSLATE_TO: "en", TRANSLATE_SKIP_LANGS: "fa" });
    const called = [];
    globalThis.fetch = async (url) => {
      const u = String(url);
      called.push(u);
      if (u.includes("googleapis.com")) {
        throw new Error("should not call Google Translate for translateToFa");
      }
      if (u.includes("/2/status/10?lang=fa")) {
        return new Response(
          JSON.stringify({
            status: {
              id: "10",
              lang: "en",
              text: "hello",
              translation: { text: "سلام", source_lang: "en", target_lang: "fa", provider: "grok" },
            },
          }),
          { status: 200 }
        );
      }
      if (u.includes("/2/status/20?lang=fa")) {
        return new Response(
          JSON.stringify({
            status: {
              id: "20",
              lang: "ja",
              text: "こんにちは",
              translation: { text: "درود", source_lang: "ja", target_lang: "fa", provider: "grok" },
            },
          }),
          { status: 200 }
        );
      }
      if (u.includes("/2/status/30?lang=fa")) {
        return new Response(JSON.stringify({ status: { id: "30", lang: "fr", text: "bonjour" } }), { status: 200 });
      }
      if (u.includes("/2/status/40?lang=fa")) {
        return new Response(
          JSON.stringify({
            status: {
              id: "40",
              lang: "de",
              text: "hallo",
              translation: { text: "سلام گوگل", source_lang: "de", target_lang: "fa", provider: "google" },
            },
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    };

    const enPost = { id: "10", lang: "en", text: "hello" };
    const jaPost = { id: "20", lang: "ja", text: "こんにちは" };
    const frPost = { id: "30", lang: "fr", text: "bonjour" };
    const dePost = { id: "40", lang: "de", text: "hallo" };
    const faPost = { id: "50", lang: "fa", text: "سلام دنیا" };
    const undPost = { id: "60", lang: "und", text: "123" };

    // Default (translateToFa: false) does not touch English
    await attachTranslations([enPost], { translateToFa: false });
    expect(getTranslation(enPost)).toBeNull();
    expect(called).toEqual([]);

    // translateToFa: true translates en, ja, fr, de via ?lang=fa; skips fa and und
    await attachTranslations([enPost, jaPost, frPost, dePost, faPost, undPost], { translateToFa: true });
    expect(called).toContain("https://api.fxtwitter.com/2/status/10?lang=fa");
    expect(called).toContain("https://api.fxtwitter.com/2/status/20?lang=fa");
    expect(called).toContain("https://api.fxtwitter.com/2/status/30?lang=fa");
    expect(called).toContain("https://api.fxtwitter.com/2/status/40?lang=fa");
    expect(called.some((u) => u.includes("/50") || u.includes("/60"))).toBe(false);

    expect(getTranslation(enPost)).toEqual({ text: "سلام", sourceName: "English" });
    expect(getTranslation(jaPost)).toEqual({ text: "درود", sourceName: "Japanese" });
    expect(getTranslation(frPost)).toBeNull(); // no Google fallback
    expect(getTranslation(dePost)).toBeNull(); // ignores provider: "google"
    expect(getTranslation(faPost)).toBeNull();

    // Card lang switches to "fa" when translated to Persian
    const card = buildCard([enPost]);
    expect(card.lang).toBe("fa");
    expect(card.posts[0].translatedFrom).toBe("English");

    // Still works even when global TRANSLATE_TO is "off"
    applyConfig({ TRANSLATE_TO: "off" });
    expect(getTranslation(enPost)).toEqual({ text: "سلام", sourceName: "English" });
  });

  test("translateToFa populates quoted-thread head (_thread[0]) and deduplicates fetches by id", async () => {
    applyConfig({ TRANSLATE_TO: "en", TRANSLATE_SKIP_LANGS: "fa" });
    const trCalls = [];
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("?lang=fa")) {
        trCalls.push(u);
        if (u.includes("/status/100?")) {
          return new Response(JSON.stringify({ status: { id: "100", lang: "zh", text: "main", translation: { text: "اصلی", source_lang: "zh", target_lang: "fa", provider: "grok" } } }));
        }
        if (u.includes("/status/200?")) {
          return new Response(JSON.stringify({ status: { id: "200", lang: "zh", text: "quote head", translation: { text: "سر کوت", source_lang: "zh", target_lang: "fa", provider: "grok" } } }));
        }
        if (u.includes("/status/201?")) {
          return new Response(JSON.stringify({ status: { id: "201", lang: "zh", text: "quote follow", translation: { text: "ادامه کوت", source_lang: "zh", target_lang: "fa", provider: "grok" } } }));
        }
      }
      if (u.includes("/2/thread/100")) {
        return new Response(
          JSON.stringify({
            thread: [
              {
                id: "100",
                lang: "zh",
                text: "main",
                author: { screen_name: "a" },
                quote: { id: "200", lang: "zh", text: "quote head", author: { screen_name: "b" } },
              },
            ],
          })
        );
      }
      if (u.includes("/2/thread/200")) {
        return new Response(
          JSON.stringify({
            thread: [
              { id: "200", lang: "zh", text: "quote head", author: { screen_name: "b" } },
              { id: "201", lang: "zh", text: "quote follow", author: { screen_name: "b" }, replying_to: { status: "200" } },
            ],
          })
        );
      }
      return new Response("{}", { status: 404 });
    };

    const res = await resolveX(parseXTarget("https://x.com/a/status/100"), { translateToFa: true });
    const quoteNode = res.chain[1];
    expect(getTranslation(res.post)).toEqual({ text: "اصلی", sourceName: "Chinese" });
    expect(getTranslation(quoteNode)).toEqual({ text: "سر کوت", sourceName: "Chinese" });
    expect(getTranslation(quoteNode._thread[0])).toEqual({ text: "سر کوت", sourceName: "Chinese" });
    expect(getTranslation(quoteNode._thread[1])).toEqual({ text: "ادامه کوت", sourceName: "Chinese" });
    expect(trCalls.filter((u) => u.includes("/status/200?")).length).toBe(1);
  });

  test("translateToFa falls back to Gemini only when GEMINI_API_KEY is set and Grok returns nothing or Google", async () => {
    applyConfig({ TRANSLATE_TO: "en", TRANSLATE_SKIP_LANGS: "fa", GEMINI_API_KEY: "test-gemini-key", GEMINI_MODEL: "gemini-3.1-flash-lite" });
    const geminiCalls = [];
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("translate.googleapis.com")) {
        throw new Error("must not call Google Translate NMT");
      }
      if (u.includes("generativelanguage.googleapis.com")) {
        geminiCalls.push({ url: u, headers: init.headers, body: JSON.parse(init.body) });
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: "Gemini 4 Helium توسط @GoogleDeepMind منتشر شد" }] } }],
          }),
          { status: 200 }
        );
      }
      if (u.includes("/2/status/500?lang=fa")) {
        return new Response(
          JSON.stringify({
            status: { id: "500", lang: "en", text: "ok", translation: { text: "خوب", source_lang: "en", target_lang: "fa", provider: "grok" } },
          }),
          { status: 200 }
        );
      }
      if (u.includes("/2/status/501?lang=fa")) {
        return new Response(JSON.stringify({ status: { id: "501", lang: "en", text: "Gemini 4 Helium by @GoogleDeepMind launched" } }), { status: 200 });
      }
      if (u.includes("/2/status/502?lang=fa")) {
        return new Response(
          JSON.stringify({
            status: { id: "502", lang: "en", text: "Gemini 4 Helium by @GoogleDeepMind launched", translation: { text: "گوگل بد", source_lang: "en", target_lang: "fa", provider: "google" } },
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    };

    const grokOk = { id: "500", lang: "en", text: "ok" };
    const grokEmpty = { id: "501", lang: "en", text: "Gemini 4 Helium by @GoogleDeepMind launched" };
    const grokGoogle = { id: "502", lang: "en", text: "Gemini 4 Helium by @GoogleDeepMind launched" };

    await attachTranslations([grokOk, grokEmpty, grokGoogle], { translateToFa: true });

    expect(getTranslation(grokOk)).toEqual({ text: "خوب", sourceName: "English" });
    expect(getTranslation(grokEmpty)).toEqual({ text: "Gemini 4 Helium توسط @GoogleDeepMind منتشر شد", sourceName: "English" });
    expect(getTranslation(grokEmpty, { xOnly: true })).toEqual({ text: "Gemini 4 Helium توسط @GoogleDeepMind منتشر شد", sourceName: "English" });
    expect(getTranslation(grokGoogle)?.text).toBe("Gemini 4 Helium توسط @GoogleDeepMind منتشر شد");
    expect(geminiCalls.length).toBe(2); // NOT called for grokOk
    expect(geminiCalls[0].url).not.toContain("test-gemini-key");
    expect(geminiCalls[0].headers["x-goog-api-key"]).toBe("test-gemini-key");
  });
});
