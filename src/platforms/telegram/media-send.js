import { TG_UPLOAD_TIMEOUT_MS } from "../../config.js";
import { logError } from "../../util.js";
import { tgCall } from "./client.js";

const TELEGRAM_PHOTO_MAX_SIDE = 2560;
const UPLOAD = { timeoutMs: TG_UPLOAD_TIMEOUT_MS };

function imageFile(image, i) {
  const ext = image.type === "image/png" ? "png" : "jpg";
  return new File([image.bytes], `post-${i + 1}.${ext}`, { type: image.type });
}

export function imageSize(bytes) {
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = bytes[i + 1];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: (bytes[i + 5] << 8) | bytes[i + 6], width: (bytes[i + 7] << 8) | bytes[i + 8] };
    }
    i += 2 + ((bytes[i + 2] << 8) | bytes[i + 3]);
  }
  return null;
}

function isTall(image) {
  const size = imageSize(image.bytes);
  return Boolean(size) && Math.max(size.width, size.height) > TELEGRAM_PHOTO_MAX_SIDE;
}

async function sendOneImage(env, dest, replyParams, image, caption = "") {
  const extra = {
    ...(replyParams ? { reply_parameters: replyParams } : {}),
    ...(caption ? { caption, parse_mode: "HTML" } : {}),
  };
  let photoError = "too tall for a photo";
  if (!isTall(image)) {
    const photo = await tgCall(env.BOT_TOKEN, "sendPhoto", { chat_id: dest, photo: imageFile(image, 0), ...extra }, UPLOAD);
    if (photo.ok) return photo.result?.message_id || null;
    photoError = photo.error;
  }
  const doc = await tgCall(env.BOT_TOKEN, "sendDocument", { chat_id: dest, document: imageFile(image, 0), ...extra }, UPLOAD);
  if (!doc.ok) logError("sending a picture failed", `${photoError}; as a file: ${doc.error}`);
  return doc.ok ? doc.result?.message_id || null : null;
}

export async function sendImages(env, dest, replyParams, images, caption = "") {
  if (images.length === 1) return sendOneImage(env, dest, replyParams, images[0], caption);
  const type = images.some(isTall) ? "document" : "photo";
  const files = Object.fromEntries(images.map((image, i) => [`p${i}`, imageFile(image, i)]));
  const album = await tgCall(
    env.BOT_TOKEN,
    "sendMediaGroup",
    {
      chat_id: dest,
      media: images.map((_, i) => ({ type, media: `attach://p${i}`, ...(i === 0 && caption ? { caption, parse_mode: "HTML" } : {}) })),
      ...files,
      ...(replyParams ? { reply_parameters: replyParams } : {}),
    },
    UPLOAD
  );
  if (album.ok) return album.result?.[0]?.message_id || null;
  let firstId = null;
  for (const image of images) {
    const id = await sendOneImage(env, dest, firstId ? null : replyParams, image, firstId ? "" : caption);
    if (id && !firstId) firstId = id;
  }
  return firstId;
}
