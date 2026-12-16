// Drives the worker running on this computer (`bun run dev:test`) with a TEST bot, without
// deploying anything and without a public URL: it asks Telegram for the test bot's new
// messages (getUpdates) and hands each one to the local worker, as the webhook would.
//
// Usage:  bun run bot:local      (reads BOT_TOKEN and WEBHOOK_SECRET from .dev.vars.test)
//
// Use a second bot made with @BotFather, never the live one: Telegram gives a bot's messages
// either to a webhook or to getUpdates, so polling the live bot would mean deleting its webhook.
// The script refuses to start when the bot has a webhook, unless you pass --force.

const { BOT_TOKEN, WEBHOOK_SECRET } = process.env;
const LOCAL_URL = process.env.LOCAL_URL || "http://127.0.0.1:8787/";
const force = process.argv.includes("--force");

function fail(msg) {
  console.error(`error: ${msg}`);
  process.exit(1);
}

if (!BOT_TOKEN) fail("BOT_TOKEN is not set (put the test bot's token in .dev.vars.test)");
if (!WEBHOOK_SECRET) fail("WEBHOOK_SECRET is not set in .dev.vars.test");

const api = async (method, body = {}) => {
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json();
};

const me = await api("getMe");
if (!me.ok) fail(`Telegram refused the token: ${me.description}`);
const info = await api("getWebhookInfo");
if (info.result?.url) {
  if (!force) {
    fail(
      `@${me.result.username} has a webhook (${info.result.url}), so it is probably your live bot.\n` +
        "Use a separate test bot. To remove this bot's webhook anyway and poll it, add --force."
    );
  }
  await api("deleteWebhook");
  console.log(`Removed the webhook of @${me.result.username}. Run \`bun run webhook:set\` to put it back.`);
}

console.log(`Polling @${me.result.username}; sending updates to ${LOCAL_URL}. Ctrl+C to stop.`);

let offset = 0;
for (;;) {
  let data;
  try {
    data = await api("getUpdates", {
      offset,
      timeout: 25,
      allowed_updates: ["message", "my_chat_member", "callback_query"],
    });
  } catch (err) {
    console.error(`getUpdates failed: ${err.message}; retrying in 3 s`);
    await new Promise((r) => setTimeout(r, 3000));
    continue;
  }
  if (!data.ok) fail(`getUpdates: ${data.description}`);

  for (const update of data.result) {
    offset = update.update_id + 1;
    const what =
      update.message?.text?.slice(0, 60) ||
      (update.callback_query && `button ${update.callback_query.data}`) ||
      (update.my_chat_member && `membership: ${update.my_chat_member.new_chat_member?.status}`) ||
      "update";
    try {
      const res = await fetch(LOCAL_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET },
        body: JSON.stringify(update),
      });
      console.log(`${res.status}  ${what}`);
    } catch (err) {
      console.error(`The local worker isn't answering at ${LOCAL_URL} (is \`bun run dev:test\` running?): ${err.message}`);
    }
  }
}
