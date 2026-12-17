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
        const b64 = fs.readFileSync(path.join(full, name), "utf8").replace(/\s+/g, "");
        fs.writeFileSync(path.join(full, name.replace(/\.b64$/, "")), Buffer.from(b64, "base64"));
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
