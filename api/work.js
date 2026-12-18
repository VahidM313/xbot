// POST /api/work: stateless heavy-work slave endpoint on Vercel (project "xbot").
// Imports directly from shared ../src/ — zero copying needed.
import { JobError, runJob } from "../src/slave/jobs.js";

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}

const textEncoder = new TextEncoder();

function sameSecret(a, b) {
  const x = textEncoder.encode(String(a));
  const y = textEncoder.encode(String(b));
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
  try {
    return json(200, { result: (await runJob(body)) ?? null });
  } catch (err) {
    if (err instanceof JobError) return json(400, { error: err.message });
    console.error(`[xbot-slave] ${body?.job} failed:`, err);
    return json(500, { error: `${body?.job} failed: ${err?.message || err}` });
  }
}
