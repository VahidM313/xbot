import { applyConfig } from "../config.js";
import { pruneState, runsThisMinute } from "../data/store.js";
import { PRICE_CRON, runCryptoPricesTick, runPrices } from "../features/prices/bot.js";
import { runTrackingCycle } from "../features/tracking.js";
import { processTelegramUpdate, verifyWebhookSecret } from "../platforms/telegram/webhook.js";
import { logError } from "../util.js";

export default {
  async fetch(request, env, ctx) {
    if (request.method !== "POST") return new Response("OK");

    const auth = verifyWebhookSecret(request, env);
    if (!auth.ok) {
      if (auth.status === 503) console.error("[xbot] WEBHOOK_SECRET is not set; refusing updates.");
      return new Response(auth.message, { status: auth.status });
    }

    let update;
    try {
      update = await request.json();
    } catch {
      return new Response("OK");
    }

    applyConfig(env);

    const work = processTelegramUpdate(env, update, ctx).catch((err) => logError("update processing failed", err));
    if (typeof ctx?.waitUntil === "function" && String(env?.WEBHOOK_AWAIT || "").toLowerCase() !== "true") {
      ctx.waitUntil(work);
      return new Response("OK");
    }
    ctx?.waitUntil?.(work);
    await work;
    return new Response("OK");
  },

  async scheduled(controller, env, ctx) {
    applyConfig(env);
    const nowMs = controller?.scheduledTime || Date.now();

    if (controller?.cron === PRICE_CRON) {
      const prices = runPrices(env, nowMs, { enforceMarketHours: true }).catch((err) => logError("price run failed", err));
      ctx?.waitUntil?.(prices);
      await prices;
      return;
    }

    if (!runsThisMinute(env, nowMs)) return;

    const work = (async () => {
      const tasks = [runTrackingCycle(env, { nowMs })];
      // Run near-live 1-minute crypto alert tick on off-5-minute slots.
      if (Math.floor(nowMs / 60_000) % 5 !== 0) {
        tasks.push(runCryptoPricesTick(env, nowMs).catch((err) => logError("crypto tick failed", err)));
      }
      await Promise.all(tasks);
      if (new Date(nowMs).getUTCMinutes() === 30) await pruneState(env);
    })().catch((err) => logError("tracking run failed", err));
    ctx?.waitUntil?.(work);
    await work;
  },
};
