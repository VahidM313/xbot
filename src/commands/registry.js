export const COMMAND_LIST = [
  { name: "help", desc: "Show commands and shortcuts" },
  { name: "up", desc: "Fetch post and parent context" },
  { name: "top", desc: "Fetch post with top replies" },
  { name: "img", desc: "Render X post as an image card" },
  { name: "del", desc: "Delete bot messages (reply, last, count, or links)" },
  { name: "list", desc: "Manage chat auto-post X follows" },
  { name: "cfg", desc: "Configure platforms, words, language & routine" },
  { name: "price", desc: "Price tables, /price diff, /price src, single items" },
  { name: "exc", desc: "Convert currencies, crypto, gold & coins" },
  { name: "alert", desc: "Manage price threshold alerts" },
  { name: "date", desc: "Today's Jalali & Gregorian date and Tehran time" },
  { name: "cvd", desc: "Convert Jalali/Gregorian dates & time remaining" },
  { name: "time", desc: "World clocks & country timezones vs Tehran" },
  { name: "cvt", desc: "Convert zone/country time to Tehran time" },
  { name: "cvtt", desc: "Convert Tehran time to zone/country time" },
  { name: "cvdt", desc: "Convert foreign date & time to Jalali & Tehran" },
  { name: "cvdti", desc: "Convert Jalali date & Tehran time to target zone" },
  { name: "ch", desc: "Owner: manage channel auto-post lists" },
  { name: "perm", desc: "Owner: configure group command permissions" },
  { name: "status", desc: "Owner: CF & Vercel quotas and health bars" },
];

export const COMMAND_NAMES = new Set(COMMAND_LIST.map((c) => c.name));
