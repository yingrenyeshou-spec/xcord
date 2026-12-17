// ジャケット画像を base64 テキストから復元する (prebuild 用)。
// push-files はバイナリを送れないため、public/<group>-audio/ には
// *.jpg.b64 (UTF-8 テキスト) を置き、ビルド時にここでバイナリに戻す。
// fonts / icons と同じ方式。失敗してもビルドを壊さない。
const fs = require("fs");
const path = require("path");

const pub = path.join(__dirname, "..", "public");
let ok = 0;
let total = 0;
try {
  for (const dir of fs.readdirSync(pub)) {
    if (!dir.endsWith("-audio")) continue;
    const full = path.join(pub, dir);
    if (!fs.statSync(full).isDirectory()) continue;
    for (const name of fs.readdirSync(full)) {
      if (!name.endsWith(".jpg.b64")) continue;
      total++;
      try {
        const srcPath = path.join(full, name);
        const outPath = path.join(full, name.replace(/\.b64$/, ""));
        // ビルド時間短縮: 復元済みで元より新しければ再変換しない。
        try {
          const outStat = fs.statSync(outPath);
          if (outStat.size > 0 && outStat.mtimeMs >= fs.statSync(srcPath).mtimeMs) { ok++; continue; }
        } catch {}
        const b64 = fs.readFileSync(srcPath, "utf8").replace(/\s+/g, "");
        fs.writeFileSync(outPath, Buffer.from(b64, "base64"));
        ok++;
      } catch (e) {
        console.warn(`[decodeCovers] ${dir}/${name}: ${e.message}`);
      }
    }
  }
} catch (e) {
  console.warn(`[decodeCovers] ${e.message}`);
}
console.log(`[decodeCovers] restored ${ok}/${total} covers`);
