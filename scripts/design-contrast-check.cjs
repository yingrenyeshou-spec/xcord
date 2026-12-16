#!/usr/bin/env node
// デザイン基準の検査: globals.css の全テーマで文字色×背景色の
// WCAGコントラスト比を実測する（chroma.js / Leonardo の考え方を依存なしで）。
// 使い方: npm run design:check  （4.5:1未満があれば終了コード1）
const fs = require("fs");
const path = require("path");

const css = fs.readFileSync(path.join(__dirname, "..", "src/app/globals.css"), "utf8");

// :root と html.<theme> ブロックから --変数: #hex を集める
function parseBlock(selectorRe) {
  const m = css.match(selectorRe);
  if (!m) return {};
  const vars = {};
  for (const v of m[1].matchAll(/(--[\w-]+)\s*:\s*(#[0-9a-fA-F]{3,8})\s*;/g)) {
    vars[v[1]] = v[2];
  }
  return vars;
}

const base = parseBlock(/:root\s*\{([\s\S]*?)\n\}/);
const themes = { dark: base };
for (const t of css.matchAll(/html\.([\w-]+)\s*\{([\s\S]*?)\n\}/g)) {
  const vars = {};
  for (const v of t[2].matchAll(/(--[\w-]+)\s*:\s*(#[0-9a-fA-F]{3,8})\s*;/g)) vars[v[1]] = v[2];
  if (vars["--bg-primary"]) themes[t[1]] = { ...base, ...vars };
}

function luminance(hex) {
  let h = hex.slice(1);
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(fg, bg) {
  const [l1, l2] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
  return (l1 + 0.05) / (l2 + 0.05);
}

const TEXT = ["--text-primary", "--text-muted", "--accent", "--text-error", "--text-ok", "--text-warn"];
const BG = ["--bg-primary", "--bg-secondary"];
let failures = 0;
for (const [name, vars] of Object.entries(themes)) {
  for (const fg of TEXT) {
    for (const bg of BG) {
      if (!vars[fg] || !vars[bg]) continue;
      const r = ratio(vars[fg], vars[bg]);
      const ok = r >= 4.5;
      if (!ok) failures++;
      console.log(`${ok ? "OK  " : "FAIL"} ${name.padEnd(10)} ${fg} on ${bg}: ${r.toFixed(2)}:1`);
    }
  }
  // 主ボタン: 白文字 × --accent-btn
  if (vars["--accent-btn"]) {
    const r = ratio("#ffffff", vars["--accent-btn"]);
    const ok = r >= 4.5;
    if (!ok) failures++;
    console.log(`${ok ? "OK  " : "FAIL"} ${name.padEnd(10)} #ffffff on --accent-btn: ${r.toFixed(2)}:1`);
  }
}
console.log(failures ? `\n${failures}件が4.5:1未満` : "\n全テーマ 4.5:1以上");
process.exit(failures ? 1 : 0);
