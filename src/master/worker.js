import { applyConfig } from "../config.js";
import { pruneState, runsThisMinute } from "../data/store.js";
import { PRICE_CRON, runPrices } from "../features/prices/bot.js";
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
    ctx?.waitUntil?.(work);
    await work;
    return new Response("OK");
  },

  async scheduled(controller, env, ctx) {
    applyConfig(env);
    const nowMs = controller?.scheduledTime || Date.now();

    if (controller?.cron === PRICE_CRON) {
      const prices = runPrices(env, nowMs).catch((err) => logError("price run failed", err));
      ctx?.waitUntil?.(prices);
      await prices;
      return;
    }

    if (!runsThisMinute(env, nowMs)) return;

    const work = (async () => {
      await runTrackingCycle(env);
      if (new Date(nowMs).getUTCMinutes() === 30) await pruneState(env);
    })().catch((err) => logError("tracking run failed", err));
    ctx?.waitUntil?.(work);
    await work;
  },
};
