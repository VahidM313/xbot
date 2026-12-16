import { handleExcCommand } from "../../features/prices/bot.js";
export async function handleExcCmd(ctx) {
  return handleExcCommand(ctx.env, ctx.message, ctx.args);
}
