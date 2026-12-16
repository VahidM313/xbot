// Registers the worker as the bot's webhook, with the secret token Telegram will send in the
// X-Telegram-Bot-Api-Secret-Token header (the worker rejects updates without it).
//
// Usage:  bun run webhook:set          (reads BOT_TOKEN, WEBHOOK_SECRET, WEBHOOK_URL from .dev.vars)
//         bun run webhook:info         (shows Telegram's view of the webhook, incl. last error)
//
// The same WEBHOOK_SECRET must be set on the deployed worker:
//         bunx wrangler secret put WEBHOOK_SECRET

const { BOT_TOKEN, WEBHOOK_SECRET, WEBHOOK_URL } = process.env;
const mode = process.argv[2] === "info" ? "info" : "set";

function fail(msg) {
  console.error(`error: ${msg}`);
  process.exit(1);
}

if (!BOT_TOKEN) fail("BOT_TOKEN is not set");

const api = (method) => `https://api.telegram.org/bot${BOT_TOKEN}/${method}`;

if (mode === "info") {
  const res = await fetch(api("getWebhookInfo"));
  const data = await res.json();
  if (data?.result?.url) {
    // Never print the token-bearing API URL; the webhook URL itself is fine.
    console.log(JSON.stringify(data.result, null, 2));
  } else {
    console.log(JSON.stringify(data, null, 2));
  }
  process.exit(data?.ok ? 0 : 1);
}

if (!WEBHOOK_URL || !/^https:\/\//.test(WEBHOOK_URL)) fail("WEBHOOK_URL must be the https:// URL of the deployed worker");
if (!WEBHOOK_SECRET || !/^[A-Za-z0-9_-]{16,256}$/.test(WEBHOOK_SECRET)) {
  fail("WEBHOOK_SECRET must be 16-256 chars of A-Z, a-z, 0-9, _ or - (generate one with `bun run secret:new`)");
}

const res = await fetch(api("setWebhook"), {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    url: WEBHOOK_URL,
    secret_token: WEBHOOK_SECRET,
    // Only the update types the worker handles, so it isn't woken for anything else.
    allowed_updates: ["message", "my_chat_member", "callback_query"],
  }),
});
const data = await res.json();
console.log(data?.ok ? `Webhook set to ${WEBHOOK_URL}` : `Telegram refused: ${data?.description}`);
process.exit(data?.ok ? 0 : 1);
