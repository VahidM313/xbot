// POST /api/card: a post card drawn as a picture (no browser: see src/slave/draw.js).
// The bot sends { card } with Authorization: Bearer <RENDER_SECRET>; the answer is the PNG
// (JPEG when over 4.5 MB), or JSON { error }.
import { drawCard, encodeCard } from "../src/slave/draw.js";
import { timingSafeEqualString } from "../src/util.js";

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export async function POST(request) {
  const secret = process.env.RENDER_SECRET;
  if (!secret) return json(500, { error: "RENDER_SECRET is not set on Vercel" });
  if (!timingSafeEqualString(request.headers.get("authorization") || "", `Bearer ${secret}`)) {
    return json(401, { error: "wrong RENDER_SECRET" });
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return json(400, { error: "the body must be JSON" });
  }
  const { card } = body || {};
  if (!Array.isArray(card?.posts) || card.posts.length === 0) return json(400, { error: "no posts" });
  try {
    const out = await encodeCard(await drawCard(card));
    if (!out) return json(413, { error: "the picture is too big" });
    return new Response(out.bytes, { headers: { "content-type": out.type, "cache-control": "no-store" } });
  } catch (err) {
    return json(500, { error: `drawing failed: ${err?.message || err}` });
  }
}
