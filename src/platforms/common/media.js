import { GENERIC_USER_AGENT } from "../../config.js";
import { discardBody, fetchWithTimeout } from "../../util.js";

export async function readBodyWithLimit(res, maxBytes) {
  if (!res.body) return null;
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

const SILENT_VIDEO_PROBE_BYTES = 131072;
const MP4_MAX_SAMPLES = 20000;

export async function isSilentVideo(url) {
  const soundy = (reason) => {
    console.log(`[xbot] silent check ${url.split("?")[0]}: treated as sound (${reason})`);
    return false;
  };
  try {
    const res = await fetchWithTimeout(
      url,
      { headers: { Range: `bytes=0-${SILENT_VIDEO_PROBE_BYTES - 1}`, "User-Agent": GENERIC_USER_AGENT } },
      2500
    );
    if (!res.ok) {
      discardBody(res);
      return soundy(`HTTP ${res.status}`);
    }
    const buf = await readBodyWithLimit(res, SILENT_VIDEO_PROBE_BYTES * 2);
    if (!buf) return soundy(`no body or over ${SILENT_VIDEO_PROBE_BYTES * 2} bytes (HTTP ${res.status})`);
    const text = new TextDecoder("latin1").decode(buf);

    const moovAt = text.indexOf("moov");
    if (moovAt < 4) return soundy(`no moov box in ${buf.length} bytes`);
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const moovEnd = moovAt - 4 + view.getUint32(moovAt - 4);
    if (moovEnd > buf.length) return soundy(`moov box ends at ${moovEnd}, past ${buf.length} bytes`);

    const moov = text.slice(moovAt, moovEnd);
    const handlers = [...moov.matchAll(/hdlr[\s\S]{8}(vide|soun)/g)].map((m) => m[1]);
    if (!handlers.includes("vide")) return soundy("no video track");
    if (!handlers.includes("soun")) return true;

    const soundTracks = readMp4Tracks(buf, view, moovAt + 4, moovEnd).filter((t) => t.handler === "soun");
    if (soundTracks.length === 0) return soundy("sound track not readable");
    const results = soundTracks.map((t) => soundTrackFrames(text, t));
    if (results.every((r) => r.checked >= 10 && r.distinct <= 3)) return true;
    return soundy(results.map((r) => `${r.distinct} different of ${r.checked} sound frames`).join(", "));
  } catch (err) {
    return soundy(`error: ${err?.message || err}`);
  }
}

function forEachMp4Box(buf, view, start, end, visit) {
  for (let o = start; o + 8 <= end; ) {
    let size = view.getUint32(o);
    let header = 8;
    if (size === 1) {
      if (o + 16 > end) return;
      size = Number(view.getBigUint64(o + 8));
      header = 16;
    } else if (size === 0) {
      size = end - o;
    }
    if (size < header || o + size > end) return;
    visit(String.fromCharCode(buf[o + 4], buf[o + 5], buf[o + 6], buf[o + 7]), o + header, o + size);
    o += size;
  }
}

function readMp4Tracks(buf, view, start, end) {
  const tracks = [];
  forEachMp4Box(buf, view, start, end, (type, trakStart, trakEnd) => {
    if (type !== "trak") return;
    const track = { handler: "", sizes: [], chunkOffsets: [], samplesPerChunk: [] };
    const walk = (a, b) =>
      forEachMp4Box(buf, view, a, b, (t, s, e) => {
        if (t === "mdia" || t === "minf" || t === "stbl") {
          walk(s, e);
        } else if (t === "hdlr" && s + 12 <= e) {
          track.handler = String.fromCharCode(...buf.subarray(s + 8, s + 12));
        } else if (t === "stsz" && s + 12 <= e) {
          const fixed = view.getUint32(s + 4);
          const count = Math.min(view.getUint32(s + 8), MP4_MAX_SAMPLES);
          for (let i = 0; i < count; i++) {
            if (!fixed && s + 16 + i * 4 > e) break;
            track.sizes.push(fixed || view.getUint32(s + 12 + i * 4));
          }
        } else if ((t === "stco" || t === "co64") && s + 8 <= e) {
          const width = t === "co64" ? 8 : 4;
          const count = Math.min(view.getUint32(s + 4), MP4_MAX_SAMPLES);
          for (let i = 0; i < count && s + 8 + (i + 1) * width <= e; i++) {
            const at = s + 8 + i * width;
            track.chunkOffsets.push(width === 8 ? Number(view.getBigUint64(at)) : view.getUint32(at));
          }
        } else if (t === "stsc" && s + 8 <= e) {
          const count = Math.min(view.getUint32(s + 4), MP4_MAX_SAMPLES);
          for (let i = 0; i < count && s + 8 + (i + 1) * 12 <= e; i++) {
            track.samplesPerChunk.push([view.getUint32(s + 8 + i * 12), view.getUint32(s + 12 + i * 12)]);
          }
        }
      });
    walk(trakStart, trakEnd);
    tracks.push(track);
  });
  return tracks;
}

function soundTrackFrames(text, track) {
  const distinct = new Set();
  let checked = 0;
  let sample = 0;
  for (let chunk = 0; chunk < track.chunkOffsets.length && sample < track.sizes.length; chunk++) {
    let perChunk = 0;
    for (const [firstChunk, samples] of track.samplesPerChunk) {
      if (firstChunk <= chunk + 1) perChunk = samples;
    }
    let at = track.chunkOffsets[chunk];
    for (let k = 0; k < perChunk && sample < track.sizes.length; k++, sample++) {
      const size = track.sizes[sample];
      if (at + size <= text.length) {
        distinct.add(text.slice(at, at + size));
        checked++;
        if (distinct.size > 3) return { checked, distinct: distinct.size };
      }
      at += size;
    }
  }
  return { checked, distinct: distinct.size };
}
