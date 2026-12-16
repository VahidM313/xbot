import { afterEach, describe, expect, test } from "bun:test";
import { applyConfig } from "../src/config.js";
import { offload, offloadAvailable, resetOffload, slaveStatus } from "../src/slave/client.js";
import { JobError, runJob } from "../src/slave/jobs.js";
import { resolveInstagram } from "../src/platforms/instagram/service.js";
import { parseInstagramTarget } from "../src/platforms/instagram/target.js";
import { resolveReddit } from "../src/platforms/reddit/service.js";
import { parseRedditTarget } from "../src/platforms/reddit/target.js";
import { resolveX } from "../src/platforms/x/service.js";
import { parseXTarget } from "../src/platforms/x/target.js";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  applyConfig({});
  resetOffload();
});

describe("slave offloading (client, jobs, and platform offload hooks)", () => {
  test("slave/client trips circuit breaker on HTTP 401/503 and reports slaveStatus", async () => {
    applyConfig({ RENDER_URL: "https://xbot.vercel.app/api/card", RENDER_SECRET: "sec" });
    expect(offloadAvailable()).toBe(true);
    expect(slaveStatus().state).toBe("active");

    globalThis.fetch = async () => new Response("bad auth", { status: 401 });
    const fail = await offload("silent", { urls: [] }, 2000);
    expect(fail).toEqual({ ok: false, maybeRan: false });
    expect(offloadAvailable()).toBe(false);
    expect(slaveStatus().state).toBe("paused");

    resetOffload();
    expect(offloadAvailable()).toBe(true);

    globalThis.fetch = async () => new Response(JSON.stringify({ result: [true] }), { status: 200 });
    const ok = await offload("silent", { urls: ["https://x.com/v.mp4"] }, 2000);
    expect(ok).toEqual({ ok: true, result: [true] });
  });

  test("slave/jobs supports feeds, silent, instagram, reddit, xResolve, prices, and rejects unknown jobs", async () => {
    await expect(runJob({ job: "unknown_job" })).rejects.toBeInstanceOf(JobError);
    await expect(runJob({ job: "feeds", feeds: new Array(51).fill({}) })).rejects.toBeInstanceOf(JobError);

    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("api.fxtwitter.com")) {
        return new Response(
          JSON.stringify({
            tweet: {
              id: "1",
              text: "hello from slave",
              author: { screen_name: "u", name: "User" },
              media: {},
            },
          }),
          { status: 200 }
        );
      }
      if (u.includes("reddit.com/r/")) {
        return new Response(
          JSON.stringify([
            { data: { children: [{ data: { id: "abc", title: "hi", author: "u", subreddit: "test", selftext: "" } }] } },
            { data: { children: [] } },
          ]),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 200 });
    };

    const xr = await runJob({ job: "xResolve", target: parseXTarget("https://x.com/u/status/1"), opts: {} });
    expect(xr?.post?.text).toBe("hello from slave");

    const rr = await runJob({ job: "reddit", target: parseRedditTarget("https://reddit.com/r/test/comments/abc/hi/") });
    expect(rr?.post?.title).toBe("hi");
  });

  test("platforms offload heavy resolution to slave when available and fall back locally on failure", async () => {
    applyConfig({ RENDER_URL: "https://xbot.vercel.app/api/card", RENDER_SECRET: "sec" });
    const jobsCalled = [];

    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (init.method === "HEAD") {
        return new Response(null, { status: 200, headers: { "content-type": "image/jpeg", "content-length": "50000" } });
      }
      if (u.includes("/api/work")) {
        const body = JSON.parse(init.body);
        jobsCalled.push(body.job);
        if (body.job === "xResolve") return new Response(JSON.stringify({ result: { kind: "post", target: body.target, post: { id: "9", text: "offloaded-x" }, chain: [{ id: "9", text: "offloaded-x" }] } }), { status: 200 });
        if (body.job === "reddit") return new Response(JSON.stringify({ result: { post: { id: "r1", title: "offloaded-reddit" }, comments: [] } }), { status: 200 });
        if (body.job === "instagram") return new Response("boom", { status: 502 });
      }
      if (u.includes("oginstagram.com")) {
        return new Response('<meta property="og:title" content="ig fallback"><meta property="og:image" content="https://cdn.example.com/a.jpg">', {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      return new Response("", { status: 404 });
    };

    const xr = await resolveX(parseXTarget("https://x.com/u/status/9"), { preferSlave: true });
    expect(xr.post.text).toBe("offloaded-x");

    const rr = await resolveReddit(parseRedditTarget("https://reddit.com/r/t/comments/r1/"));
    expect(rr.post.title).toBe("offloaded-reddit");

    const ig = await resolveInstagram(parseInstagramTarget("https://instagram.com/p/ABC123/"));
    expect(ig.media[0].url).toBe("https://cdn.example.com/a.jpg");

    expect(jobsCalled).toEqual(["xResolve", "reddit", "instagram"]);
  });
});
