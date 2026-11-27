// gg sans フォントを base64 テキストから復元する（prebuild 用）。
// push-files はバイナリを送れないため、public/fonts/ には
// ggsans-normal-*.woff2.b64（UTF-8 テキスト）だけを置き、
// ビルド時にここで .woff2 に戻す。ローカルにも .woff2 が無い場合に備える。
// 失敗してもビルドを壊さない：欠けたフォントは警告だけで続行する
// （その場合はシステムフォントにフォールバックする）。
const fs = require("fs");
const path = require("path");

const FONTS = [400, 500, 600, 700, 800];
const dir = path.join(__dirname, "..", "public", "fonts");

let ok = 0;
for (const weight of FONTS) {
  const b64Path = path.join(dir, `ggsans-normal-${weight}.woff2.b64`);
  const outPath = path.join(dir, `ggsans-normal-${weight}.woff2`);
  try {
    if (!fs.existsSync(b64Path)) {
      if (fs.existsSync(outPath)) continue;
      console.warn(`[decodeFonts] missing ${b64Path} (and no .woff2)`);
      continue;
    }
    const b64 = fs.readFileSync(b64Path, "utf8").replace(/\s+/g, "");
    fs.writeFileSync(outPath, Buffer.from(b64, "base64"));
    ok++;
  } catch (e) {
    console.warn(`[decodeFonts] ${weight}: ${e.message}`);
  }
}
console.log(`[decodeFonts] restored ${ok}/${FONTS.length} fonts`);
