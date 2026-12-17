import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { kvDelete, kvGet, kvPut, pruneState, stateGetJson, statePutJson } from "../src/data/store.js";
import { chatRepo, forgetChat, globalRepo, priceRepo, trackRepo } from "../src/data/repos.js";
import {
  POST_KINDS,
  addFollows,
  describeTypes,
  followTable,
  modeFor,
  normalizeTrackConfig,
  parseTypes,
  postKinds,
  removeFollows,
  setFav,
  setMode,
} from "../src/data/follow-service.js";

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
  return { prepare: (sql) => statement(sql), db };
}

function createMemoryKV() {
  const store = new Map();
  let puts = 0;
  let gets = 0;
  return {
    store,
    get puts() {
      return puts;
    },
    get gets() {
      return gets;
    },
    async get(key) {
      gets++;
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, val) {
      puts++;
      store.set(key, String(val));
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

describe("data/store", () => {
  test("kvPut skips duplicate writes and kvGet caches per KV namespace", async () => {
    const kv = createMemoryKV();
    const env = { GROUP_SETTINGS: kv };
    expect(await kvGet(env, "k1")).toBeNull();
    expect(await kvGet(env, "k1")).toBeNull();
    expect(kv.gets).toBe(1);

    await kvPut(env, "k1", "v1");
    expect(kv.puts).toBe(1);
    await kvPut(env, "k1", "v1");
    expect(kv.puts).toBe(1);
    expect(await kvGet(env, "k1")).toBe("v1");

    await kvDelete(env, "k1");
    expect(await kvGet(env, "k1")).toBeNull();
  });

  test("stateGetJson/statePutJson uses D1 with KV fallback for track:seen and prunes expired", async () => {
    const kv = createMemoryKV();
    await kv.put("track:seen", JSON.stringify({ elon: "123" }));
    const db = createFakeD1();
    const env = { GROUP_SETTINGS: kv, DB: db };

    expect(await stateGetJson(env, "track:seen")).toEqual({ elon: "123" });
    await statePutJson(env, "rm:1", [10, 11], { ttl: -10 });
    await pruneState(env);
    expect(await stateGetJson(env, "rm:1")).toBeNull();
  });
});

describe("data/repos", () => {
  test("chatRepo handles platform flags (including legacy ig:<chat>) and forgetChat clears all chat state", async () => {
    const kv = createMemoryKV();
    const db = createFakeD1();
    const env = { GROUP_SETTINGS: kv, DB: db, OWNER_CHAT_ID: "99" };

    await kv.put("ig:100", "off");
    expect(await chatRepo.getPlatformFlags(env, 100)).toEqual({ x: true, ig: false, reddit: true });

    await chatRepo.setPlatformFlag(env, 100, "reddit", false, { id: 99 });
    expect(await chatRepo.getPlatformFlags(env, 100)).toEqual({ x: true, ig: false, reddit: false });

    await chatRepo.setPrivileges(env, 100, { all: new Set(["list", "insta"]), users: new Map() });
    await chatRepo.rememberRmIds(env, 100, [50, 51]);
    await trackRepo.saveTrackConfig(env, { lists: {}, chats: { 100: { title: "G", users: { a: ["msg"] } } }, review: null });
    await priceRepo.savePriceConfig(env, { chats: { 100: { lang: "en" } } });

    await forgetChat(env, 100);
    expect(await chatRepo.getPlatformFlags(env, 100)).toEqual({ x: true, ig: true, reddit: true });
    expect((await trackRepo.loadTrackConfig(env)).chats["100"]).toBeUndefined();
    expect((await priceRepo.loadPriceConfig(env)).chats["100"]).toBeUndefined();
    expect(await chatRepo.getLastRmIds(env, 100)).toEqual([]);
    expect((await chatRepo.getPrivileges(env, 100)).all.size).toBe(0);

    await globalRepo.setGuard(env, false);
    expect(await globalRepo.isGuardOn(env)).toBe(false);
  });

  test("chatRepo tracks multi-response rm history for /del <count> and /del last without cross-env leakage", async () => {
    const env1 = { GROUP_SETTINGS: createMemoryKV(), DB: createFakeD1() };
    const env2 = { GROUP_SETTINGS: createMemoryKV(), DB: createFakeD1() };

    await chatRepo.rememberRmIds(env1, -100, [10]);
    await chatRepo.rememberRmIds(env1, -100, [11, 12]);
    await chatRepo.rememberRmIds(env1, -100, [13]);
    await chatRepo.rememberRmIds(env1, -100, [14, 15]);

    expect(await chatRepo.getLastRmIds(env1, -100)).toEqual([14, 15]);
    expect(await chatRepo.getRecentRmIds(env1, -100, 5)).toEqual([11, 12, 13, 14, 15]);
    expect(await chatRepo.getRecentRmIds(env2, -100, 5)).toEqual([]);

    await chatRepo.removeRmIds(env1, -100, [14, 15]);
    expect(await chatRepo.getLastRmIds(env1, -100)).toEqual([]);
    expect(await chatRepo.getRecentRmIds(env1, -100, 3)).toEqual([11, 12, 13]);

    const bigBatch = Array.from({ length: 120 }, (_, i) => i + 1000);
    await chatRepo.rememberRmIds(env1, -100, bigBatch);
    expect(await chatRepo.getRecentRmIds(env1, -100, 100)).toHaveLength(100);
    expect((await chatRepo.getRecentRmIds(env1, -100, 2))).toEqual([1118, 1119]);
  });
});

describe("data/follow-service", () => {
  test("parseTypes folds gif into vid, supports art and qot, and postKinds prioritizes rep > trd > art > qot > media > txt", () => {
    expect(POST_KINDS).toEqual(["txt", "img", "vid", "trd", "art", "rep", "qot"]);
    expect(parseTypes("gif")).toEqual(["vid"]);
    expect(parseTypes("med")).toEqual(["img", "vid"]);
    expect(parseTypes("all")).toEqual(["txt", "img", "vid", "trd", "art", "qot"]);
    expect(describeTypes(parseTypes("all+rep"))).toBe("all+rep");

    expect(postKinds({ author: { screen_name: "a" }, replying_to: { screen_name: "b" }, replying_to_status: "1" }, false)).toEqual(["rep"]);
    expect(postKinds({ author: { screen_name: "a" } }, true)).toEqual(["trd"]);
    expect(postKinds({ author: { screen_name: "a" }, article: { title: "X" } }, false)).toEqual(["art"]);
    expect(postKinds({ author: { screen_name: "a" }, quote: { id: "2" }, media: { photos: [{ url: "u" }] } }, false)).toEqual(["qot"]);
    expect(postKinds({ author: { screen_name: "a" }, media: { videos: [{ url: "v", type: "gif" }] } }, false)).toEqual(["vid"]);
    expect(postKinds({ author: { screen_name: "a" }, text: "hi" }, false)).toEqual(["txt"]);
  });

  test("addFollows, setMode (msg/img), followTable (- / msg / img), and legacy DB migration", async () => {
    const entity = { users: {} };
    const checkAccounts = async (handles) => ({ found: handles, missing: [] });
    const res = await addFollows(entity, ["txt:msg", "vid:img", "rep:img", "dim", "@alice", "5k"], { checkAccounts });
    expect(res.changed).toBe(true);
    expect(entity.users.alice).toEqual(["txt", "vid", "rep"]);
    expect(modeFor(entity, "alice", ["vid"])).toEqual({ mode: "img", theme: "dim" });
    expect(modeFor(entity, "alice", ["txt"])).toEqual({ mode: "msg", theme: "dim" });

    setFav(entity, ["@alice", "rep", "1k"]);
    setMode(entity, ["msg", "@alice", "rep"]);
    expect(modeFor(entity, "alice", ["rep"])).toEqual({ mode: "msg", theme: "dim" });

    const table = followTable(entity);
    expect(table.head).toEqual(["Account", "txt", "img", "vid", "trd", "art", "rep", "qot", "Min likes"]);
    expect(table.rows[0]).toEqual(["@alice", "msg", "-", "img", "-", "-", "msg", "-", "rep <b>1000+</b> likes, everything else <b>5000+</b> likes"]);

    const legacy = normalizeTrackConfig({
      lists: {
        news: {
          users: { bob: ["msg", "gif"] },
          channels: ["@c"],
          signature: "@customsig",
          mode: { map: { msg: "txt", vid: "img" }, theme: "light" },
          pic: { kinds: ["rep"], theme: "light" },
        },
      },
    });
    expect(legacy.lists.news.users.bob).toEqual(["txt", "vid"]);
    expect(legacy.lists.news.signature).toBe("@customsig");
    expect(modeFor(legacy.lists.news, "bob", ["txt"])).toEqual({ mode: "msg", theme: "light" });
    expect(modeFor(legacy.lists.news, "bob", ["vid"])).toEqual({ mode: "img", theme: "light" });

    // Idempotent second normalization preserves txt/msg without swapping back
    const renormalized = normalizeTrackConfig(legacy);
    expect(renormalized.lists.news.users.bob).toEqual(["txt", "vid"]);
    expect(modeFor(renormalized.lists.news, "bob", ["txt"])).toEqual({ mode: "msg", theme: "light" });

    removeFollows(entity, ["@alice", "vid"]);
    expect(entity.users.alice).toEqual(["txt", "rep"]);
  });
});
