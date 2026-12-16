import { handlePriceCommand } from "../../features/prices/bot.js";
export async function handlePriceCmd(ctx) {
  return handlePriceCommand(ctx.env, ctx.message, ctx.args);
}
