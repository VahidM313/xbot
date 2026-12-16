// Downloads the card-rendering fonts into assets/fonts/ from upstream repositories.
// Skips files already present on disk; pass --force to re-download everything.
// Usage: bun run fonts:fetch [--force]
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

const FONT_DIR = path.resolve("assets/fonts");
const force = process.argv.includes("--force");
const CONCURRENCY = 8;

const NOTO_TTF = [
  "NotoSans", "NotoSansHebrew", "NotoSansDevanagari", "NotoSansBengali",
  "NotoSansTamil", "NotoSansTelugu", "NotoSansGujarati", "NotoSansGurmukhi",
  "NotoSansKannada", "NotoSansMalayalam", "NotoSansSinhala", "NotoSansThai",
  "NotoSansLao", "NotoSansKhmer", "NotoSansMyanmar", "NotoSansGeorgian",
  "NotoSansArmenian", "NotoSansEthiopic",
];

const FONTS = [
  ["Inter-Regular.ttf", "https://cdn.jsdelivr.net/fontsource/fonts/inter@latest/latin-400-normal.ttf"],
  ["Inter-Bold.ttf", "https://cdn.jsdelivr.net/fontsource/fonts/inter@latest/latin-700-normal.ttf"],
  ["Vazirmatn-Regular.ttf", "https://raw.githubusercontent.com/rastikerdar/vazirmatn/master/fonts/ttf/Vazirmatn-Regular.ttf"],
  ["Vazirmatn-Bold.ttf", "https://raw.githubusercontent.com/rastikerdar/vazirmatn/master/fonts/ttf/Vazirmatn-Bold.ttf"],
  ["NotoColorEmoji.ttf", "https://raw.githubusercontent.com/google/fonts/main/ofl/notocoloremoji/NotoColorEmoji-Regular.ttf"],
  ["NotoSansSymbols2-Regular.ttf", "https://raw.githubusercontent.com/notofonts/notofonts.github.io/main/fonts/NotoSansSymbols2/hinted/ttf/NotoSansSymbols2-Regular.ttf"],
  ["NotoSansMath-Regular.ttf", "https://raw.githubusercontent.com/notofonts/notofonts.github.io/main/fonts/NotoSansMath/hinted/ttf/NotoSansMath-Regular.ttf"],
  ...["JP", "KR", "SC", "TC"].flatMap((c) =>
    ["Regular", "Bold"].map((w) => [
      `NotoSans${c}-${w}.otf`,
      `https://raw.githubusercontent.com/notofonts/noto-cjk/main/Sans/SubsetOTF/${c}/NotoSans${c}-${w}.otf`,
    ])
  ),
  ...NOTO_TTF.flatMap((f) =>
    ["Regular", "Bold"].map((w) => [
      `${f}-${w}.ttf`,
      `https://raw.githubusercontent.com/notofonts/notofonts.github.io/main/fonts/${f}/hinted/ttf/${f}-${w}.ttf`,
    ])
  ),
];

function isValidFontBytes(bytes) {
  if (bytes.length < 12) return false;
  const sig = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  const isTtf = bytes[0] === 0x00 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00;
  return isTtf || sig === "OTTO" || sig === "ttcf" || sig === "true";
}

async function downloadOne([name, url]) {
  const dest = path.join(FONT_DIR, name);
  if (!force && existsSync(dest) && statSync(dest).size > 0) return "skipped";
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (!isValidFontBytes(bytes)) throw new Error("invalid font header");
      writeFileSync(dest, bytes);
      return "downloaded";
    } catch (err) {
      if (attempt === 2) throw new Error(`${name}: ${err.message} (${url})`);
    }
  }
}

mkdirSync(FONT_DIR, { recursive: true });
const queue = [...FONTS];
let downloaded = 0;
let skipped = 0;

await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (queue.length > 0) {
      const item = queue.shift();
      const status = await downloadOne(item);
      if (status === "downloaded") downloaded++;
      else skipped++;
    }
  })
);

console.log(`Fonts ready in assets/fonts/ (${downloaded} downloaded, ${skipped} cached, ${FONTS.length} total).`);
