import { handleAlertCommand } from "../../features/prices/bot.js";
export async function handleAlertCmd(ctx) {
  return handleAlertCommand(ctx.env, ctx.message, ctx.args);
}
