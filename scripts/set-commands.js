import { COMMAND_LIST } from "../src/commands/registry.js";

const { BOT_TOKEN } = process.env;
if (!BOT_TOKEN) {
  console.error("error: BOT_TOKEN is not set (run via `bun run commands:set`)");
  process.exit(1);
}

const commands = COMMAND_LIST.map((c) => ({ command: c.name, description: c.desc }));

const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/setMyCommands`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ commands }),
});
const data = await res.json();
if (!data.ok) {
  console.error(`Telegram setMyCommands failed: ${data.description}`);
  process.exit(1);
}
console.log(`Registered ${commands.length} commands for XBot: ${commands.map((c) => `/${c.command}`).join(", ")}`);
