import { escapeHtml } from "../util.js";

export const POST_KINDS = ["txt", "img", "vid", "trd", "art", "rep", "qot"];
const ALL_KINDS = ["txt", "img", "vid", "trd", "art", "qot"];
const MEDIA_KINDS = ["img", "vid"];
export const MODE_THEMES = ["dark", "light", "dim"];
export const TRACK_MAX_USERS_PER_LIST = 300;
export const TRACK_MAX_USERS_PER_CHAT = 50;
export const TRACK_LIST_NAME_RE = /^[a-z0-9_]{1,20}$/;

export function normalizeXHandle(raw) {
  let s = String(raw || "").trim();
  const fromUrl = s.match(/(?:x|twitter)\.com\/(?:#!\/)?([A-Za-z0-9_]{1,15})(?:[/?#]|$)/i);
  if (fromUrl) s = fromUrl[1];
  s = s.replace(/^@/, "");
  return /^[A-Za-z0-9_]{1,15}$/.test(s) ? s.toLowerCase() : null;
}

export function normalizeChannelRef(raw) {
  const s = String(raw || "").trim();
  if (/^-100\d{5,}$/.test(s)) return s;
  const name = s.replace(/^https?:\/\/t\.me\//i, "").replace(/^@/, "").replace(/\/+$/, "");
  return /^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(name) ? `@${name}` : null;
}

export function parseTypes(raw) {
  const parts = String(raw || "").toLowerCase().split("+").filter(Boolean);
  if (parts.length === 0) return null;
  const kinds = new Set();
  for (const p of parts) {
    if (p === "all") ALL_KINDS.forEach((k) => kinds.add(k));
    else if (p === "med") MEDIA_KINDS.forEach((k) => kinds.add(k));
    else if (p === "gif") kinds.add("vid");
    else if (POST_KINDS.includes(p)) kinds.add(p);
    else return null;
  }
  return POST_KINDS.filter((k) => kinds.has(k));
}

export function describeTypes(kinds) {
  const set = new Set(kinds);
  const rep = set.has("rep") ? ["rep"] : [];
  if (ALL_KINDS.every((k) => set.has(k))) return ["all", ...rep].join("+");
  const out = [];
  if (set.has("txt")) out.push("txt");
  if (MEDIA_KINDS.every((k) => set.has(k))) out.push("med");
  else out.push(...MEDIA_KINDS.filter((k) => set.has(k)));
  for (const k of ["trd", "art", "qot"]) if (set.has(k)) out.push(k);
  return [...out, ...rep].join("+");
}

function isReplyToOther(post) {
  const to = post?.replying_to?.screen_name;
  const repliedId = post?.replying_to?.status ?? post?.replying_to?.post ?? post?.replying_to_status ?? null;
  return Boolean(repliedId) && Boolean(to) && to.toLowerCase() !== String(post?.author?.screen_name || "").toLowerCase();
}

export function postKinds(post, isThread) {
  if (isReplyToOther(post)) return ["rep"];
  if (isThread) return ["trd"];
  if (post?.article) return ["art"];
  if (post?.quote) return ["qot"];
  const kinds = new Set();
  const photos = post?.media?.photos || post?.photos || [];
  const videos = post?.media?.videos || post?.videos || [];
  if (photos.length > 0) kinds.add("img");
  if (videos.length > 0) kinds.add("vid");
  return kinds.size ? POST_KINDS.filter((k) => kinds.has(k)) : ["txt"];
}

function normalizeLegacyKind(k) {
  if (k === "gif") return "vid";
  if (k === "msg") return "txt";
  return k;
}

function normalizeLegacyMode(val) {
  return val === "txt" ? "msg" : val;
}

export function parseLikes(raw) {
  const s = String(raw ?? "").trim().toLowerCase();
  if (s === "off" || s === "0") return 0;
  const m = s.match(/^(\d+(?:\.\d+)?)(k?)$/);
  if (!m) return null;
  const n = Math.round(Number(m[1]) * (m[2] ? 1000 : 1));
  return n > 0 ? n : null;
}

export function typesMatch(followed, kinds) {
  const set = new Set(followed);
  return kinds.every((k) => set.has(k));
}

function normalizeFavRule(raw) {
  if (typeof raw === "number" || typeof raw === "string") return Number(raw) >= 0 ? { "*": Number(raw) } : null;
  if (!raw || typeof raw !== "object") return null;
  const out = {};
  for (const [k, n] of Object.entries(raw)) {
    const key = normalizeLegacyKind(k);
    if ((key === "*" || POST_KINDS.includes(key)) && Number(n) >= 0) out[key] = Number(n);
  }
  return Object.keys(out).length ? out : null;
}

function favSettings(entity, users) {
  const out = {};
  const likes = normalizeFavRule(entity.likes);
  if (likes) out.likes = likes;
  const fav = Object.entries(entity.fav || {})
    .filter(([h]) => users[h])
    .map(([h, rule]) => [h, normalizeFavRule(rule)])
    .filter(([, rule]) => rule);
  if (fav.length) out.fav = Object.fromEntries(fav);
  return out;
}

function normalizeModeEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  const map = {};
  if (Array.isArray(raw.kinds)) {
    for (const rawKind of raw.kinds) {
      const k = normalizeLegacyKind(rawKind);
      if (POST_KINDS.includes(k)) map[k] = "img";
    }
  }
  if (raw.map && typeof raw.map === "object") {
    for (const [rawKind, val] of Object.entries(raw.map)) {
      const k = normalizeLegacyKind(rawKind);
      const modeVal = normalizeLegacyMode(val);
      if (POST_KINDS.includes(k) && (modeVal === "img" || modeVal === "msg")) map[k] = modeVal;
    }
  }
  const theme = MODE_THEMES.includes(raw.theme) ? raw.theme : "dark";
  return Object.keys(map).length || theme !== "dark" ? { map, theme } : null;
}

function modeSettings(entity, users) {
  const out = {};
  const def = normalizeModeEntry(entity.mode || entity.pic);
  if (def) out.mode = def;
  const own = Object.entries(entity.modeFor || entity.picFor || {})
    .filter(([h]) => users[h])
    .map(([h, rule]) => [h, normalizeModeEntry(rule)])
    .filter(([, rule]) => rule);
  if (own.length) out.modeFor = Object.fromEntries(own);
  return out;
}

export function normalizeTrackConfig(raw) {
  const cfg = { lists: {}, chats: {}, review: null };
  if (!raw || typeof raw !== "object") return cfg;
  cfg.review = raw.review?.chat_id ? raw.review : null;
  const normalizeUsers = (uMap) =>
    Object.fromEntries(
      Object.entries(uMap || {}).map(([h, list]) => [
        h,
        POST_KINDS.filter((k) => (Array.isArray(list) ? list.map(normalizeLegacyKind) : []).includes(k)),
      ])
    );

  for (const [name, list] of Object.entries(raw.lists || {})) {
    if (!list || typeof list !== "object") continue;
    const users = Array.isArray(list.users)
      ? Object.fromEntries(list.users.map((u) => [u, [...ALL_KINDS]]))
      : normalizeUsers(list.users);
    const channels = Array.isArray(list.channels) ? list.channels : list.channel ? [list.channel] : [];
    cfg.lists[name] = {
      users,
      channels: [...new Set(channels)],
      prev: list.prev ?? list.approval !== false,
      stats: list.stats !== false,
      ...(list.signature !== undefined ? { signature: String(list.signature) } : {}),
      ...favSettings(list, users),
      ...modeSettings(list, users),
    };
    if (!cfg.review && list.review?.chat_id) cfg.review = list.review;
  }

  for (const [chatId, chat] of Object.entries(raw.chats || {})) {
    if (!chat || typeof chat !== "object") continue;
    const users = chat.users && typeof chat.users === "object" ? normalizeUsers(chat.users) : {};
    if (Object.keys(users).length === 0) continue;
    cfg.chats[chatId] = {
      title: chat.title || "",
      thread: chat.thread || null,
      users,
      ...favSettings(chat, users),
      ...modeSettings(chat, users),
    };
  }
  return cfg;
}

export function channelSignature(list, dest = null) {
  if (list?.signature === "off" || list?.signature === false) return "";
  if (list?.signature) return String(list.signature).trim();
  const d = String(dest || "");
  if (/^@[A-Za-z][A-Za-z0-9_]{3,31}$/.test(d)) return d;
  const first = (list?.channels || []).find((c) => /^@[A-Za-z][A-Za-z0-9_]{3,31}$/.test(String(c || "")));
  return first || "";
}

export function modeFor(entity, handle, kinds = []) {
  const own = entity?.modeFor?.[handle];
  const def = entity?.mode;
  const theme = own?.theme || def?.theme || "dark";
  const pick = (k) => own?.map?.[k] || def?.map?.[k] || "msg";
  const isImg = kinds.some((k) => pick(k) === "img");
  return { mode: isImg ? "img" : "msg", theme };
}

function favForKind(entity, handle, kind) {
  const own = entity?.fav?.[handle];
  const all = entity?.likes;
  return own?.[kind] ?? own?.["*"] ?? all?.[kind] ?? all?.["*"] ?? 0;
}

export function favOf(entity, handle) {
  const threshold = (kinds) => Math.max(0, ...kinds.map((k) => favForKind(entity, handle, k)));
  const positive = POST_KINDS.map((k) => favForKind(entity, handle, k)).filter((n) => n > 0);
  return { threshold, minFav: positive.length ? Math.min(...positive) : 0 };
}

const FAV_KINDS = parseTypes("all+rep");

export function describeFavRule(rule) {
  const kinds = FAV_KINDS.filter((k) => rule[k] !== undefined);
  const amount = (n) => (n ? `<b>${n}+</b> likes` : "every post");
  const parts = kinds.map((k) => `${k} ${amount(rule[k])}`);
  if (rule["*"] !== undefined) parts.push(kinds.length ? `everything else ${amount(rule["*"])}` : amount(rule["*"]));
  return parts.join(", ");
}

export function describeFollow(entity, handle) {
  const rule = entity.fav?.[handle];
  return `@${escapeHtml(handle)}: ${describeTypes(entity.users[handle])}${rule ? ` · ${describeFavRule(rule)}` : ""}`;
}

export function describeFav(entity) {
  return entity?.likes ? [`Every account: ${describeFavRule(entity.likes)} (set with fav)`] : [];
}

export function describeMode(entity) {
  const map = entity?.mode?.map || {};
  const imgKinds = POST_KINDS.filter((k) => map[k] === "img");
  if (!imgKinds.length) return [];
  return [`Default image types: <b>${describeTypes(imgKinds)}</b> (${entity.mode.theme || "dark"} theme)`];
}

const isLikesWord = (w) => w === "off" || /^\d+(?:\.\d+)?k?$/.test(w);
const typesOf = (w) => (w.startsWith("@") ? null : parseTypes(w.replaceAll("/", "+")));

function parseTypeWithMode(word) {
  const m = String(word).toLowerCase().match(/^([a-z+/]+):(msg|img)$/);
  if (!m) return null;
  const types = parseTypes(m[1].replaceAll("/", "+"));
  return types ? { types, mode: m[2] } : null;
}

function parseFollowWords(args) {
  const words = args.map((a) => String(a).toLowerCase());
  const groups = [{ handle: null, types: [], rules: [], modes: [], theme: null }];
  const bad = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const group = groups.at(-1);
    const likesAfter = i + 1 < words.length && isLikesWord(words[i + 1]) ? parseLikes(words[i + 1]) : null;
    const typedMode = parseTypeWithMode(w);
    if (typedMode) {
      group.types.push(...typedMode.types);
      group.modes.push({ kinds: typedMode.types, mode: typedMode.mode });
    } else if (MODE_THEMES.includes(w)) {
      group.theme = w;
    } else if (isLikesWord(w)) {
      const likes = parseLikes(w);
      if (likes === null) bad.push(args[i]);
      else group.rules.push({ kinds: ["*"], whole: true, likes });
    } else if (w === "rest" && likesAfter !== null) {
      group.rules.push({ kinds: ["*"], whole: false, likes: likesAfter });
      i++;
    } else if (typesOf(w)) {
      const all = w.replaceAll("/", "+").split("+").includes("all");
      if (likesAfter === null) group.types.push(...typesOf(w));
      else {
        group.rules.push(all ? { kinds: ["*"], whole: true, likes: likesAfter } : { kinds: typesOf(w), whole: false, likes: likesAfter });
        i++;
      }
    } else if (normalizeXHandle(w)) {
      const handle = normalizeXHandle(w);
      if (!groups.some((g) => g.handle === handle)) groups.push({ handle, types: [], rules: [], modes: [], theme: null });
    } else {
      bad.push(args[i]);
    }
  }
  return { common: groups[0], accounts: groups.slice(1), bad };
}

function widerRuleAsks(entity, own, handle, kind) {
  if (!handle) return kind !== "*" && own?.["*"] > 0;
  if (kind !== "*" && own?.["*"] > 0) return true;
  return Object.entries(entity.likes || {}).some(([k, n]) => n > 0 && (kind === "*" || k === kind || k === "*"));
}

function applyRules(entity, handle, current, rules) {
  let rule = current ? { ...current } : null;
  for (const r of rules) {
    if (r.whole) {
      rule = r.likes > 0 ? { "*": r.likes } : handle && widerRuleAsks(entity, null, handle, "*") ? { "*": 0 } : null;
      continue;
    }
    rule ||= {};
    for (const k of r.kinds) {
      if (r.likes > 0) rule[k] = r.likes;
      else if (widerRuleAsks(entity, rule, handle, k)) rule[k] = 0;
      else delete rule[k];
    }
  }
  return rule && Object.keys(rule).length ? rule : null;
}

function setAccountRule(entity, handle, rules) {
  const rule = applyRules(entity, handle, entity.fav?.[handle], rules);
  entity.fav ||= {};
  if (rule) entity.fav[handle] = rule;
  else delete entity.fav[handle];
  if (Object.keys(entity.fav).length === 0) delete entity.fav;
}

function setAccountModes(entity, handle, modes, theme) {
  if (!modes.length && !theme) return;
  entity.modeFor ||= {};
  const entry = entity.modeFor[handle] || { map: {}, theme: entity.mode?.theme || "dark" };
  for (const m of modes) {
    for (const k of m.kinds) entry.map[k] = m.mode;
  }
  if (theme) entry.theme = theme;
  entity.modeFor[handle] = entry;
}

function forgetAccount(entity, handle) {
  delete entity.users[handle];
  if (entity.fav) delete entity.fav[handle];
  if (entity.fav && Object.keys(entity.fav).length === 0) delete entity.fav;
  if (entity.modeFor) delete entity.modeFor[handle];
  if (entity.modeFor && Object.keys(entity.modeFor).length === 0) delete entity.modeFor;
}

export async function addFollows(entity, args, { maxUsers = Infinity, where = "here", checkAccounts = null } = {}) {
  const { common, accounts, bad } = parseFollowWords(args);
  if (accounts.length === 0) {
    return { lines: bad.length ? [`Not understood: ${bad.map(escapeHtml).join(", ")}`] : [], usage: true, changed: false };
  }
  const handles = accounts.map((a) => a.handle);
  const { found, missing } = checkAccounts ? await checkAccounts(handles) : { found: handles, missing: [] };

  for (const a of accounts.filter((x) => found.includes(x.handle))) {
    const rules = [...common.rules, ...a.rules];
    const given = a.types.length ? a.types : common.types;
    const known = entity.users[a.handle];
    const ruled = rules.filter((r) => r.likes > 0 && r.kinds[0] !== "*").flatMap((r) => r.kinds);
    const base = given.length ? given : known ? [] : ALL_KINDS;
    entity.users[a.handle] = parseTypes([...(known || []), ...base, ...ruled].join("+"));
    if (rules.length) setAccountRule(entity, a.handle, rules);
    setAccountModes(entity, a.handle, [...common.modes, ...a.modes], a.theme || common.theme);
  }

  if (Object.keys(entity.users).length > maxUsers) {
    return { lines: [`Up to ${maxUsers} accounts can be followed ${where}.`], changed: false, tooMany: true };
  }

  const lines = [];
  if (found.length) {
    lines.push(`Following ${where}:`, ...found.map((h) => describeFollow(entity, h)), "Only posts made from now on are sent.");
  }
  if (missing.length) {
    lines.push(`Couldn't find on X: ${missing.map((h) => "@" + escapeHtml(h)).join(", ")}. X sometimes doesn't answer; if the name is right, send the command again.`);
  }
  if (bad.length) lines.push(`Not understood: ${bad.map(escapeHtml).join(", ")}`);
  return { lines, changed: found.length > 0 };
}

export function removeFollows(entity, args) {
  const { common, accounts, bad } = parseFollowWords(args);
  if (accounts.length === 0) return { lines: [], usage: true, changed: false };
  const removed = [];
  for (const a of accounts) {
    if (!entity.users[a.handle]) continue;
    const types = a.types.length ? a.types : common.types;
    const left = types.length ? entity.users[a.handle].filter((k) => !types.includes(k)) : [];
    if (left.length) {
      entity.users[a.handle] = left;
      removed.push(`@${escapeHtml(a.handle)} (now ${describeTypes(left)})`);
    } else {
      forgetAccount(entity, a.handle);
      removed.push(`@${escapeHtml(a.handle)}`);
    }
  }
  const lines = [removed.length ? `Removed: ${removed.join(", ")}` : "None of those accounts are followed here."];
  if (bad.length) lines.push(`Not understood: ${bad.map(escapeHtml).join(", ")}`);
  return { lines, changed: removed.length > 0 };
}

export function setFav(entity, args) {
  const { common, accounts, bad } = parseFollowWords(args);
  if (args.length === 0) {
    const handles = Object.keys(entity.fav || {}).sort();
    const lines = [...describeFav(entity), ...handles.map((h) => describeFollow(entity, h))];
    return { lines: lines.length ? lines : ["No minimums: every post is sent."], usage: true, changed: false };
  }
  const typesAlone = [common, ...accounts].some((g) => g.types.length);
  const noRules = [common, ...accounts].every((g) => g.rules.length === 0);
  if (bad.length || typesAlone || noRules) {
    return { lines: bad.length ? [`Not understood: ${bad.map(escapeHtml).join(", ")}`] : [], usage: true, changed: false };
  }
  if (accounts.length === 0) {
    if (common.rules.length === 1 && common.rules[0].whole && !common.rules[0].likes) {
      delete entity.likes;
      delete entity.fav;
      return { lines: ["No minimums any more: every post is sent."], changed: true };
    }
    const rule = applyRules(entity, null, entity.likes, common.rules);
    if (rule) entity.likes = rule;
    else delete entity.likes;
    return {
      lines: [rule ? `Every account: ${describeFavRule(rule)}. An account's own minimum comes first.` : "No minimum for every account.", "Posts made from now on count."],
      changed: true,
    };
  }
  const followed = accounts.filter((a) => entity.users?.[a.handle]);
  const notFollowed = accounts.filter((a) => !entity.users?.[a.handle]);
  for (const a of followed) setAccountRule(entity, a.handle, [...common.rules, ...a.rules]);
  const lines = followed.map((a) => describeFollow(entity, a.handle));
  if (followed.length) lines.push("Posts made from now on count.");
  if (notFollowed.length) {
    lines.push(`Not followed here: ${notFollowed.map((a) => "@" + escapeHtml(a.handle)).join(", ")}. Add them with add first.`);
  }
  return { lines, changed: followed.length > 0 };
}

function parseModeWords(args) {
  const group = (handle) => ({ handle, kinds: null, mode: null, theme: null, reset: false });
  const groups = [group(null)];
  const bad = [];
  for (const raw of args) {
    const w = String(raw).toLowerCase();
    const g = groups.at(-1);
    const kinds = w.startsWith("@") ? null : parseTypes(w.replaceAll("/", "+"));
    if (w === "msg" || w === "img") g.mode = w;
    else if (w === "off") g.mode = "msg";
    else if (w === "default" && g.handle) g.reset = true;
    else if (MODE_THEMES.includes(w)) g.theme = w;
    else if (kinds) g.kinds = parseTypes([...(g.kinds || []), ...kinds].join("+"));
    else if (normalizeXHandle(w)) {
      const handle = normalizeXHandle(w);
      if (!groups.some((x) => x.handle === handle)) groups.push(group(handle));
    } else bad.push(raw);
  }
  return { common: groups[0], accounts: groups.slice(1), bad };
}

export function setMode(entity, args, defaultMode = "img") {
  if (args.length === 0) {
    const lines = [...describeMode(entity)];
    return { lines: lines.length ? lines : ["All posts go as text messages."], usage: true, changed: false };
  }
  const { common, accounts, bad } = parseModeWords(args, defaultMode);
  if (bad.length) return { lines: [`Not understood: ${bad.map(escapeHtml).join(", ")}`], usage: true, changed: false };

  if (accounts.length === 0) {
    const mode = common.mode || defaultMode;
    if (mode === "msg" && !common.kinds && !common.theme) {
      delete entity.mode;
      delete entity.modeFor;
      return { lines: ["All posts go as text messages."], changed: true };
    }
    const targetKinds = common.kinds || POST_KINDS;
    const entry = entity.mode ? { map: { ...entity.mode.map }, theme: entity.mode.theme || "dark" } : { map: {}, theme: "dark" };
    for (const k of targetKinds) {
      if (mode === "msg") delete entry.map[k];
      else entry.map[k] = "img";
    }
    if (common.theme) entry.theme = common.theme;
    if (Object.keys(entry.map).length || entry.theme !== "dark") entity.mode = entry;
    else delete entity.mode;
    return {
      lines: [
        describeMode(entity)[0] || `Theme set to ${entry.theme}; all types currently use msg.`,
      ],
      changed: true,
    };
  }

  const lines = [];
  const notFollowed = [];
  let changed = false;
  for (const a of accounts) {
    if (!entity.users?.[a.handle]) {
      notFollowed.push(a.handle);
      continue;
    }
    entity.modeFor ||= {};
    if (a.reset) {
      delete entity.modeFor[a.handle];
      changed = true;
      lines.push(`@${escapeHtml(a.handle)}: reset to list defaults.`);
      continue;
    }
    const mode = a.mode || common.mode || defaultMode;
    const targetKinds = a.kinds || common.kinds || entity.users[a.handle];
    const entry = entity.modeFor[a.handle]
      ? { map: { ...entity.modeFor[a.handle].map }, theme: entity.modeFor[a.handle].theme || "dark" }
      : { map: {}, theme: entity.mode?.theme || "dark" };
    for (const k of targetKinds) entry.map[k] = mode;
    if (a.theme || common.theme) entry.theme = a.theme || common.theme;
    entity.modeFor[a.handle] = entry;
    changed = true;
    lines.push(`@${escapeHtml(a.handle)}: ${describeTypes(targetKinds)} → ${mode}${mode === "img" ? ` (${entry.theme})` : ""}`);
  }
  if (entity.modeFor && Object.keys(entity.modeFor).length === 0) delete entity.modeFor;
  if (notFollowed.length) {
    lines.push(`Not followed here: ${notFollowed.map((h) => "@" + escapeHtml(h)).join(", ")}. Add them with add first.`);
  }
  return { lines, changed };
}

export function followTable(entity) {
  const handles = Object.keys(entity?.users || {}).sort();
  const hasFav = handles.some((h) => Boolean(entity.fav?.[h]));
  const head = ["Account", ...POST_KINDS, ...(hasFav ? ["Min likes"] : [])];
  const rows = handles.map((h) => {
    const followed = new Set(entity.users[h] || []);
    const cells = POST_KINDS.map((k) => (followed.has(k) ? modeFor(entity, h, [k]).mode : "-"));
    return [`@${escapeHtml(h)}`, ...cells, ...(hasFav ? [entity.fav?.[h] ? describeFavRule(entity.fav[h]) : ""] : [])];
  });
  return { head, rows };
}

export function followsView(entity) {
  return {
    table: followTable(entity),
    notes: [...describeFav(entity), ...describeMode(entity)],
  };
}
