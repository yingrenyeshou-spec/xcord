// PWA アイコンを base64 テキストから復元する (prebuild 用)。
// push-files はバイナリを送れないため、public/ 直下には *.png.b64 /
// *.ico.b64 (UTF-8 テキスト) だけを置き、ビルド時にここでバイナリに戻す。
// fonts と同じ方式 (scripts/decodeFonts.cjs)。icon.svg はテキストのため
// 復元の対象外。失敗してもビルドを壊さない: 欠けたアイコンは警告だけで
// 続行する (その場合は manifest のアイコンが 404 になるだけ)。
const fs = require("fs");
const path = require("path");

const dir = path.join(__dirname, "..", "public");
const targets = [
  "icon-192.png.b64",
  "icon-512.png.b64",
  "apple-touch-icon.png.b64",
  "favicon.ico.b64",
];

let ok = 0;
for (const b64Name of targets) {
  const b64Path = path.join(dir, b64Name);
  const outPath = path.join(dir, b64Name.replace(/\.b64$/, ""));
  try {
    // ビルド時間短縮: 復元済みで元より新しければ再変換しない。
    const srcStat = fs.statSync(b64Path);
    try {
      const outStat = fs.statSync(outPath);
      if (outStat.size > 0 && outStat.mtimeMs >= srcStat.mtimeMs) { ok++; continue; }
    } catch {}
    const b64 = fs.readFileSync(b64Path, "utf8").replace(/\s+/g, "");
    fs.writeFileSync(outPath, Buffer.from(b64, "base64"));
    ok++;
  } catch (e) {
    console.warn(`[decodeIcons] ${b64Name}: ${e.message}`);
  }
}
console.log(`[decodeIcons] restored ${ok}/${targets.length} icons`);
