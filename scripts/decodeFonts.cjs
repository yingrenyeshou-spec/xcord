// フォントを base64 テキストから復元する（prebuild 用）。
// push-files はバイナリを送れないため、public/fonts/ には
// *.woff2.b64（UTF-8 テキスト）だけを置き、ビルド時にここで .woff2 に戻す。
// 対象は gg sans（ggsans-normal-*.woff2.b64）と、2026-12-07 のフォント
// セルフホスト化で追加した Inter / Noto Sans JP（inter-*.woff2.b64 /
// noto-jp-*.woff2.b64）。ローカルにも .woff2 が無い場合に備える。
// 失敗してもビルドを壊さない：欠けたフォントは警告だけで続行する
// （その場合はシステムフォントにフォールバックする）。
const fs = require("fs");
const path = require("path");

const dir = path.join(__dirname, "..", "public", "fonts");

let ok = 0;
let total = 0;
let files = [];
try {
  files = fs.readdirSync(dir).filter((f) => f.endsWith(".woff2.b64")).sort();
} catch (e) {
  console.warn(`[decodeFonts] cannot list ${dir}: ${e.message}`);
}
for (const b64Name of files) {
  total++;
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
    console.warn(`[decodeFonts] ${b64Name}: ${e.message}`);
  }
}
console.log(`[decodeFonts] restored ${ok}/${total} fonts`);
