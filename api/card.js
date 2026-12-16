// POST /api/card: a post card or price dashboard drawn as a picture (no browser: see
// src/slave/draw.js). The bot sends { card } or { type: "price", dashboard } with
// Authorization: Bearer <RENDER_SECRET>; the answer is the PNG (JPEG when over 4.5 MB),
// or JSON { error }.
import { drawCard, drawPriceDashboard, encodeCard } from "../src/slave/draw.js";

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function sameSecret(a, b) {
  const x = new TextEncoder().encode(String(a));
  const y = new TextEncoder().encode(String(b));
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export async function POST(request) {
  const secret = process.env.RENDER_SECRET;
  if (!secret) return json(500, { error: "RENDER_SECRET is not set on Vercel" });
  if (!sameSecret(request.headers.get("authorization") || "", `Bearer ${secret}`)) {
    return json(401, { error: "wrong RENDER_SECRET" });
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return json(400, { error: "the body must be JSON" });
  }
  const { card, type, dashboard } = body || {};
  if (type === "price" && dashboard) {
    try {
      const out = await encodeCard(await drawPriceDashboard(dashboard));
      if (!out) return json(413, { error: "the picture is too big" });
      return new Response(out.bytes, { headers: { "content-type": out.type, "cache-control": "no-store" } });
    } catch (err) {
      return json(500, { error: `drawing failed: ${err?.message || err}` });
    }
  }
  if (!Array.isArray(card?.posts) || card.posts.length === 0) return json(400, { error: "no posts" });
  try {
    const out = await encodeCard(await drawCard(card));
    if (!out) return json(413, { error: "the picture is too big" });
    return new Response(out.bytes, { headers: { "content-type": out.type, "cache-control": "no-store" } });
  } catch (err) {
    return json(500, { error: `drawing failed: ${err?.message || err}` });
  }
}
