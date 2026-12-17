import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { applyConfig } from "../src/config.js";
import { badgeOf, normalizeXHandle, parseXTarget } from "../src/platforms/x/target.js";
import { clearStatusCache, selfReplyChain } from "../src/platforms/x/fetch.js";
import { clearUserIdCache, fetchOwnPosts } from "../src/platforms/x/feed.js";
import { resolveX, resolveXCards } from "../src/platforms/x/service.js";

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
});
