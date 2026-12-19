import { TRACK_MAX_USERS_PER_CHAT, TRACK_MAX_USERS_PER_LIST } from "../data/follow-service.js";
import { GUARDED_COMMANDS } from "../data/repos.js";
import { DATE_HELP_LINES, TIME_HELP_LINES } from "../features/datetime.js";

export const OWNER_ONLY_COMMANDS = new Set(["ch", "perm", "status", "health"]);
const SUBCOMMAND_HELP_COMMANDS = new Set(["ch", "list", "cfg", "alert", "price", "perm"]);

const HELP_OPTION_WORDS = new Set(["help", "h", "?", "-h", "--help", "راهنما"]);
const EXPLICIT_HELP_FLAGS = new Set(["-h", "--help"]);

export function isHelpOption(raw) {
  const s = String(raw || "").trim().toLowerCase();
  return HELP_OPTION_WORDS.has(s);
}

export function shouldShowCommandHelp(cmdName, args = []) {
  if (!cmdName || !Array.isArray(args) || args.length === 0) return false;
  if (args.some((a) => EXPLICIT_HELP_FLAGS.has(String(a || "").trim().toLowerCase()))) return true;
  if (args.length === 1 && isHelpOption(args[0])) return true;
  if (args.length === 2 && SUBCOMMAND_HELP_COMMANDS.has(cmdName) && isHelpOption(args[1])) return true;
  return false;
}

export const COMMAND_HELP = {
  help: [
    "<b>/help — Command Guide &amp; Per-Command Help</b>",
    "• <code>/help</code> · Show the categorized command overview (owner commands appear only for the owner).",
    "• <code>/help &lt;command&gt;</code> · Show detailed options, limits, and examples for one command (e.g. <code>/help list</code>, <code>/help ch</code>).",
    "• <code>/&lt;command&gt; help</code> · Trigger the same detailed help directly on any command.",
    "",
    "<b>Accepted Help Options</b>",
    "• Any of: <code>help</code> · <code>h</code> · <code>?</code> · <code>-h</code> · <code>--help</code> · <code>راهنما</code>",
    "• Works both as the first argument (<code>/list ?</code>, <code>/price -h</code>) and after a subcommand (<code>/ch news help</code>, <code>/cfg src ?</code>).",
  ],

  up: [
    "<b>/up — Fetch Post with Parent Context</b>",
    "• <code>/up &lt;link...&gt;</code> · Fetch X/Twitter, Instagram, or Reddit post(s) together with parent/replied-to context.",
    "• Reply to any message containing links with <code>/up</code> to process those links.",
    "",
    "<b>Options &amp; Behavior</b>",
    "• <code>noblur</code> · Disable spoiler/NSFW blurring on Instagram or Reddit media (e.g. <code>/up noblur &lt;link&gt;</code>).",
    "• Processes up to <b>5</b> unique links per message; long X threads (&gt;1200 chars, &gt;4 media items, or &gt;25 paragraphs) and X Articles automatically open via Telegraph Instant View.",
    "",
    "<b>Examples</b>",
    "• <code>/up https://x.com/user/status/123</code>",
    "• <code>/up noblur https://reddit.com/r/sub/comments/abc</code>",
  ],

  top: [
    "<b>/top — Fetch Post with Top Replies / Comments</b>",
    "• <code>/top [n] [up] &lt;link...&gt;</code> · Fetch an X/Twitter or Reddit post with its top replies embedded inside collapsed expandable blockquotes.",
    "• Reply to a message containing an X/Reddit link with <code>/top [n] [up]</code>.",
    "",
    "<b>Options &amp; Limits</b>",
    "• <code>n</code> · Number of top replies/comments to include (default <b>5</b>, range <b>1–10</b>).",
    "• <code>up</code> · Also include the parent post that an X post is replying to.",
    "",
    "<b>Examples</b>",
    "• <code>/top https://x.com/user/status/123</code> (top 5 replies)",
    "• <code>/top 10 up https://x.com/user/status/123</code>",
    "• <code>/top 3 https://reddit.com/r/sub/comments/abc</code>",
  ],

  img: [
    "<b>/img — Render X Post as Hi-DPI PNG Card</b>",
    "• <code>/img [dark|dim|light] [up] [top|topc [n]] &lt;x_link&gt;</code> · Render an X/Twitter post (and optional context) as PNG image card(s).",
    "• Can also be sent as a reply to a message containing an X link.",
    "",
    "<b>Options</b>",
    "• <b>Theme:</b> <code>dark</code> (default) · <code>dim</code> · <code>light</code>",
    "• <code>up</code> · Include the replied-to parent post above the target post.",
    "• <code>top [n]</code> / <code>topc [n]</code> · Include top <code>n</code> replies below the post (default <b>5</b>, range <b>1–10</b>).",
    "",
    "<b>Examples</b>",
    "• <code>/img https://x.com/user/status/123</code>",
    "• <code>/img dim up https://x.com/user/status/123</code>",
    "• <code>/img light top 3 https://x.com/user/status/123</code>",
  ],

  gif: [
    "<b>/gif — Send Raw GIF from X Post</b>",
    "• <code>/gif &lt;x_link&gt;</code> · Extract GIF(s) from an X/Twitter post and send them as bare Telegram animations without text or captions.",
    "• Reply to a message containing an X link with <code>/gif</code>.",
    "",
    "<b>Examples</b>",
    "• <code>/gif https://x.com/user/status/123</code>",
  ],

  del: [
    "<b>/del — Delete Bot Messages</b>",
    "<i>Guarded command in groups (configurable via /perm).</i>",
    "• <code>/del</code> (replying to a bot message) · Delete that bot message silently.",
    "• <code>/del last</code> · Delete all messages sent in the bot's last response in this chat (tracked for 48h).",
    "• <code>/del &lt;count&gt;</code> (or <code>del &lt;count&gt;</code>) · Delete the last <code>N</code> bot messages in this chat (1–100, tracked for 48h).",
    "• <code>/del &lt;t.me link...&gt;</code> · Delete specific message(s) by Telegram message link (<b>owner only</b>).",
    "",
    "<b>Notes</b>",
    "• Successful deletions happen silently with no confirmation reply.",
    "• Accepts multiple <code>t.me/channel/id</code> or <code>t.me/c/chat/id</code> links in one command (batch up to 100).",
  ],

  list: [
    `<b>/list — Group &amp; DM X Auto-Post Follow List</b> (max ${TRACK_MAX_USERS_PER_CHAT} accounts)`,
    "<i>Guarded command in groups (configurable via /perm).</i>",
    "",
    "<b>Inspect &amp; Manage</b>",
    "• <code>/list</code> · Show the matrix table (<code>-</code> / <code>msg</code> / <code>img</code>) of followed accounts, filters, and like thresholds.",
    "• <code>/list add [filters] [likes] [mode] [theme] @user ...</code> · Verify X handle(s) and follow new posts from now on.",
    "• <code>/list del|rm [types] @user ...</code> · Remove specific post types or unfollow the account completely.",
    "• <code>/list here</code> · Route auto-posts for this chat to the current forum topic/thread.",
    "• <code>/list off</code> · Stop following all X accounts in this chat.",
    "",
    "<b>Post Types &amp; Delivery Modes</b>",
    "• Types: <code>txt</code> (text) · <code>img</code> (photos) · <code>vid</code> (video/GIF) · <code>med</code> (<code>img+vid</code>) · <code>trd</code> (threads) · <code>art</code> (articles) · <code>qot</code> (quotes) · <code>rep</code> (replies to others) · <code>all</code> (all except <code>rep</code>; default).",
    "• Combine with <code>+</code> (e.g. <code>txt+img+trd</code>, <code>all+rep</code>) or inline mode (<code>txt:msg</code>, <code>vid:img</code>).",
    "• <code>/list mode|msg|img [types] [img|msg|off|default] [dark|dim|light] [@user]</code> · Set card image vs. text message delivery and theme.",
    "• <code>/list fav [@user] &lt;likes|off&gt;</code> · Require minimum likes (e.g. <code>500</code>, <code>2k</code>, <code>img 500</code>, <code>rest 1k</code>, or <code>off</code>).",
    "",
    "<b>Examples</b>",
    "• <code>/list add txt:msg vid:img @elonmusk</code>",
    "• <code>/list add all+rep 500 @nasa</code>",
    "• <code>/list mode img dim @nasa</code> · <code>/list fav @nasa off</code>",
  ],

  cfg: [
    "<b>/cfg — Chat Platform, Language &amp; Price Settings</b>",
    "<i>Guarded command in groups (configurable via /perm).</i>",
    "• <code>/cfg</code> · View current X/IG/Reddit flags, price words, language, price sources, and 6h routine status.",
    "",
    "<b>Subcommands</b>",
    "• <code>/cfg x|ig|reddit on|off</code> · Enable or disable automatic link handling per platform (aliases: <code>twitter</code>, <code>instagram</code>, <code>rd</code>).",
    "• <code>/cfg words|kw on|off</code> · Enable or disable inline Persian/English price keyword triggers in chat.",
    "• <code>/cfg lang fa|en</code> · Set chat output language (<code>fa</code> or <code>en</code>).",
    "• <code>/cfg tr|translate|fa on|off</code> · Toggle Grok translation to Persian for all non-Persian X posts in this chat (default <code>off</code>; skips Persian, no Google fallback).",
    "• <code>/cfg tr @channel|-100... on|off</code> · Owner-only: set Grok translation to Persian for a tracked channel.",
    "• <code>/cfg src &lt;source|off&gt;</code> · Set default price source (<code>tgju</code>, <code>isig</code>, <code>alch</code>, <code>yh</code>, or <code>off</code>/<code>reset</code>).",
    "• <code>/cfg src &lt;cat|item&gt; &lt;source|off&gt;</code> · Override source for one category or item (e.g. <code>/cfg src usdt alch</code>, <code>/cfg src crypto isig</code>).",
    "• <code>/cfg routine on|off</code> · Toggle 6-hourly price table delivery (00:00, 06:00, 12:00, 18:00 Tehran; uses current forum topic if enabled inside one).",
  ],

  price: [
    "<b>/price — Market Tables, Quotes &amp; Comparisons</b>",
    "<i>Allowed in private chats; guarded in groups via /perm.</i>",
    "",
    "<b>Views &amp; Flags (combinable)</b>",
    "• <code>/price</code> · Main categories (<code>us</code>, <code>crypto</code>, <code>gold</code>, <code>stock</code>) as compact tables.",
    "• <code>/price all</code> (<code>همه</code>) · Include all categories (adds <code>ir</code> official/Nima/Sana and <code>oil</code>/energy).",
    "• <code>/price &lt;category&gt;</code> · Filter to one category: <code>us</code> (<code>fx</code>), <code>ir</code> (<code>nima</code>), <code>crypto</code>, <code>gold</code> (<code>coins</code>), <code>oil</code> (<code>energy</code>), <code>stock</code> (<code>bourse</code>).",
    "• <code>/price &lt;item&gt;</code> · Single-line quote (e.g. <code>usd</code>, <code>eur</code>, <code>usdt</code>, <code>btc</code>, <code>gold18</code>, <code>emami</code>, <code>oz</code>, <code>silver1g</code>, <code>spx</code>, <code>tedpix</code>).",
    "• <code>diff</code> (<code>diffs</code>, <code>chg</code>, <code>تغییر</code>) · Add <code>1h</code>, <code>24h</code>, <code>7d</code>, <code>1M</code>, <code>1Y</code> % deltas (and stock market-cap changes).",
    "• <code>tab</code> (<code>table</code>, <code>جدول</code>) · Render single item in table layout.",
    "",
    "<b>Compare &amp; Sources</b>",
    "• <code>/price cmp &lt;item&gt;</code> · Compare an item across all available sources (<code>tgju</code>, <code>isig</code>, <code>alch</code>, <code>yh</code>).",
    "• <code>/price src &lt;source&gt; [filters]</code> · Persist default source or query with a specific source; <code>/price src &lt;cat|item&gt; &lt;source|off&gt;</code> overrides one item/category.",
    "",
    "<b>Examples</b>",
    "• <code>/price diff</code> · <code>/price stock diff</code> · <code>/price all diff</code>",
    "• <code>/price btc diff</code> · <code>/price cmp usd</code> · <code>/price src alch us</code>",
  ],

  exc: [
    "<b>/exc — Currency, Crypto, Gold &amp; Coin Converter</b>",
    "• <code>/exc &lt;amount&gt;&lt;unit&gt;</code> · Quick shortcuts &amp; full tables.",
    "• <code>/exc &lt;unit&gt; &lt;amount&gt;</code> or <code>/exc &lt;amount&gt; &lt;unit&gt;</code> · Full conversion table across Toman, fiat, crypto, gold, silver &amp; coins.",
    "• <code>/exc &lt;amount&gt;&lt;from&gt; &lt;to&gt;</code> / <code>/exc &lt;from&gt; &lt;amount&gt; &lt;to&gt;</code> / <code>/exc &lt;amount&gt; &lt;from&gt; &lt;to&gt;</code> · Direct pair conversion.",
    "",
    "<b>Shortcuts &amp; Multipliers</b>",
    "• <code>1000t</code> → converts Toman to USDT · <code>100$</code> or <code>100d</code> → converts USDT/USD to Toman.",
    "• Numeric suffixes: <code>k</code> (×1,000) · <code>m</code> (×1,000,000) · <code>b</code> (×1,000,000,000), e.g. <code>10mt</code>, <code>500k</code>, <code>2.5m$</code>.",
    "",
    "<b>Supported Units</b>",
    "• Fiat: <code>t</code>/<code>toman</code> · <code>usd</code>/<code>d</code> · <code>$</code> · <code>eur</code> · <code>gbp</code> · <code>cny</code>",
    "• Crypto: <code>usdt</code> · <code>usdc</code> · <code>btc</code> · <code>eth</code> · <code>bnb</code> · <code>sol</code> · <code>xrp</code> · <code>trx</code> · <code>pol</code> · <code>doge</code>",
    "• Gold/Silver/Coins: <code>18g</code> · <code>24g</code> · <code>oz</code> · <code>silver</code> (1g) · <code>xag</code> (oz) · <code>emami</code> · <code>bahar</code> · <code>nim</code> · <code>rob</code> · <code>gerami</code>",
    "",
    "<b>Examples</b>",
    "• <code>/exc 1000t</code> · <code>/exc 100$</code> · <code>/exc toman 10M</code>",
    "• <code>/exc 10mt 18g</code> · <code>/exc 0.5 btc eur</code> · <code>/exc usd 100 eur</code>",
  ],

  alert: [
    "<b>/alert — Target, Step &amp; Market-Cap Price Alerts</b>",
    "<i>Guarded command in groups (configurable via /perm).</i>",
    "• <code>/alert</code> · List active price alerts in this chat with their IDs.",
    "",
    "<b>Add, Remove &amp; Schedule</b>",
    "• <code>/alert add &lt;item&gt; &gt;|&lt; &lt;target&gt;</code> (also <code>above</code>/<code>below</code>) · Trigger when price crosses a target.",
    "• <code>/alert add &lt;item&gt; &lt;step&gt;</code> · Trigger whenever price moves ±step from its anchor:",
    "  – Percentage: <code>2%</code>, <code>5p</code>",
    "  – Absolute amount: <code>5000</code>, <code>10k</code>, <code>1m</code>",
    "  – Stock market-cap delta (<code>tedpix</code>, <code>spx</code>, <code>ndx</code>, <code>dji</code>): <code>500B</code>, <code>100m$</code>, <code>50mt</code>, <code>1T</code>",
    "• Shorthand: <code>add</code> can be omitted (e.g. <code>/alert usd &gt; 105000</code>, <code>/alert btc 3%</code>).",
    "• <code>/alert del &lt;id&gt;</code> · Delete one alert by ID · <code>/alert off</code> · Clear all alerts in this chat.",
    "• <code>/alert every &lt;minutes&gt;</code> · Set custom price table routine interval (<b>5–1440</b> minutes) for this chat.",
  ],

  date: DATE_HELP_LINES,
  cvd: DATE_HELP_LINES,
  time: TIME_HELP_LINES,
  cvt: TIME_HELP_LINES,
  cvtt: TIME_HELP_LINES,
  cvdt: TIME_HELP_LINES,
  cvdti: TIME_HELP_LINES,

  ch: [
    `<b>/ch — Owner Channel Auto-Post Lists</b> (owner only, max ${TRACK_MAX_USERS_PER_LIST} accounts/list)`,
    "• <code>/ch</code> · List all configured channel lists, destinations, and account counts.",
    "• <code>/ch &lt;list&gt;</code> · View followed accounts table, modes (<code>-</code>/<code>msg</code>/<code>img</code>), review, and stats flags.",
    "• List names: <code>1–20</code> lowercase letters, digits, or <code>_</code>.",
    "",
    "<b>Destinations &amp; Lifecycle</b>",
    "• <code>/ch &lt;list&gt; dest|to|channel &lt;@channel|-100...&gt;</code> · Add a target channel (supports multiple).",
    "• <code>/ch &lt;list&gt; dest del &lt;ref&gt;</code> · Remove a destination channel · <code>/ch &lt;list&gt; drop|delete</code> · Delete the entire list.",
    "",
    "<b>Accounts, Filters, Likes &amp; Modes</b>",
    "• <code>/ch &lt;list&gt; add [types] [likes] [mode] [theme] @user ...</code> · Follow accounts (types: <code>txt</code>, <code>img</code>, <code>vid</code>, <code>med</code>, <code>trd</code>, <code>art</code>, <code>qot</code>, <code>rep</code>, <code>all</code>).",
    "• <code>/ch &lt;list&gt; del|rm [types] @user ...</code> · Remove post types or unfollow completely.",
    "• <code>/ch &lt;list&gt; fav [@user] &lt;likes|off&gt;</code> · Set minimum likes threshold (defers until met within 24h).",
    "• <code>/ch &lt;list&gt; mode|msg|img [types] [img|msg|off|default] [dark|dim|light] [@user]</code> · Card image vs. text message mode.",
    "",
    "<b>Review, Footer &amp; Manual Runs</b>",
    "• <code>/ch &lt;list&gt; review on|off|here</code> · <code>here</code> sets the review chat/topic (Approve/Skip buttons); <code>on|off</code> toggles approval (default <code>on</code>).",
    "• <code>/ch &lt;list&gt; stats on|off</code> · Toggle timestamp &amp; <code>Original</code> link in footer (default <code>on</code>).",
    "• <code>/ch &lt;list&gt; sig &lt;text|off&gt;</code> · Set or clear channel signature.",
    "• <code>/ch &lt;list&gt; check [@user ...]</code> · Run tracking immediately (bypasses tier &amp; 120s settle wait).",
    "• <code>/ch &lt;list&gt; latest [1-5]</code> · Preview latest matching posts here · <code>/ch &lt;list&gt; post [link|1-5]</code> · Publish directly to list channels.",
  ],

  perm: [
    "<b>/perm — Group Permission Guard</b> (owner only)",
    `• Guarded commands: ${GUARDED_COMMANDS.map((c) => `<code>/${c}</code>`).join(", ")}.`,
    "• <code>/perm</code> · In a group, show current global guard state and per-command permissions.",
    "",
    "<b>Subcommands</b>",
    "• <code>/perm guard on|off</code> · Toggle global guard (when <code>off</code>, non-owners can run guarded commands in private chats).",
    "• <code>/perm &lt;cmd|all&gt; on|off</code> · Allow or revoke a guarded command (or <code>all</code>) for everyone in this group.",
    "• <code>/perm &lt;cmd|all&gt; on|off [@user|userId ...]</code> · Grant or revoke for specific user(s), or reply to a user's message without specifying <code>@user</code>.",
    "",
    "<b>Examples</b>",
    "• <code>/perm guard on</code> · <code>/perm price on</code> · <code>/perm list on @ali</code> · <code>/perm all off @ali</code>",
  ],

  status: [
    "<b>/status — System Health &amp; Quota Bars</b> (owner only)",
    "• <code>/status</code> · Display live Cloudflare Worker &amp; Vercel Slave diagnostics:",
    "  – Cron mode (<code>1m D1 active</code> vs. <code>5m KV fallback</code>) and whether the current minute is due.",
    "  – Cloudflare daily Requests, CPU P99, KV writes/reads, and D1 rows written/read + ASCII progress bars.",
    "  – D1 row count, KV connection status, Vercel Slave circuit-breaker state, card renderer readiness, and Vercel usage metrics.",
    "  – Configured timezone and translation target language.",
  ],

  health: [
    "<b>/health — X, Instagram &amp; Reddit Service Check</b> (owner only)",
    "• <code>/health</code> · Probe all X/Twitter endpoints (FxTwitter status/profile/feed, VxTwitter, Syndication), all Instagram mirrors, Reddit (OAuth, JSON, mirrors), and Vercel Slave.",
    "• <code>/health x|ig|reddit</code> · Check only one platform (aliases: <code>twitter</code>, <code>insta</code>, <code>instagram</code>, <code>rd</code>).",
    "• <code>/health @handle</code> · Test FxTwitter profile/feed, VxTwitter, and Syndication for a specific X handle.",
    "• <code>/health &lt;post_url&gt;</code> · Test media/post extraction for an X, Instagram, or Reddit link across all mirrors.",
  ],
};

export function getCommandHelpLines(cmdName) {
  const key = String(cmdName || "").replace(/^\//, "").trim().toLowerCase();
  return COMMAND_HELP[key] || null;
}
