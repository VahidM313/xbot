import { isSilentVideo } from "../common/media.js";

export function extractXMediaItems(node) {
  if (!node) return [];
  const items = [];

  for (const photo of node.media?.photos || node.photos || []) {
    const url = typeof photo === "string" ? photo : photo?.url;
    if (url && !items.some((i) => i.url === url)) items.push({ type: "photo", url });
  }

  for (const video of node.media?.videos || node.videos || []) {
    const url = typeof video === "string" ? video : (video?.url || video?.variants?.[0]?.url);
    if (url && !items.some((i) => i.url === url)) {
      const silent = Array.isArray(node._silentVideoUrls)
        ? node._silentVideoUrls.includes(url)
        : Boolean(node._silentVideoUrls?.has?.(url));
      const linkUrl = typeof video === "object" ? linkSizedVideoUrl(video, url) : null;
      items.push({ type: isXGif(video, url) || silent ? "animation" : "video", url, ...(linkUrl ? { linkUrl } : {}) });
    }
  }

  return items.slice(0, 10);
}

const TG_LINK_FETCH_BYTES = 20 * 1024 * 1024;
const SILENT_VIDEO_MAX_DURATION_S = 60;

function linkSizedVideoUrl(video, url) {
  const duration = Number(video?.duration);
  const variants = (video?.formats || video?.variants || []).filter(
    (f) => f?.url && Number(f.bitrate) > 0 && (f.container === "mp4" || /\.mp4(?:\?|$)/i.test(f.url))
  );
  if (!(duration > 0) || variants.length === 0) return null;
  const estimate = (f) => (Number(f.bitrate) * duration) / 8;
  const own = variants.find((f) => f.url === url);
  if (own && estimate(own) <= TG_LINK_FETCH_BYTES) return null;
  const bySize = [...variants].sort((a, b) => Number(b.bitrate) - Number(a.bitrate));
  const fit = bySize.find((f) => estimate(f) <= TG_LINK_FETCH_BYTES) || bySize[bySize.length - 1];
  return fit.url !== url ? fit.url : null;
}

const silentVideoChecks = new Map();

function rememberCheck(url, check) {
  silentVideoChecks.set(url, check);
  if (silentVideoChecks.size > 300) silentVideoChecks.delete(silentVideoChecks.keys().next().value);
}

export function seedSilentChecks(results) {
  if (!results || typeof results !== "object") return;
  for (const [url, silent] of Object.entries(results)) {
    if (typeof silent === "boolean") rememberCheck(url, Promise.resolve(silent));
  }
}

export function checkSilentVideo(url, prober = isSilentVideo) {
  let check = silentVideoChecks.get(url);
  if (!check) {
    check = prober(url);
    rememberCheck(url, check);
  }
  return check;
}

export async function markSilentVideos(node, prober = isSilentVideo) {
  const videos = (node?.media?.videos || []).filter(
    (v) => v?.url && !isXGif(v, v.url) && (!Number.isFinite(v.duration) || v.duration <= SILENT_VIDEO_MAX_DURATION_S)
  );
  if (videos.length === 0) return;
  const results = await Promise.all(videos.slice(0, 4).map((v) => checkSilentVideo(v.url, prober)));
  const silent = videos.slice(0, 4).filter((_, i) => results[i]).map((v) => v.url);
  if (silent.length > 0) node._silentVideoUrls = silent;
}

export function isXGif(video, url) {
  if (typeof video === "object" && String(video?.type || "").toLowerCase() === "gif") return true;
  return /\/tweet_video\//i.test(String(url || ""));
}
