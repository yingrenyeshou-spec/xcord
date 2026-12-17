#!/usr/bin/env node
// gen-fighter-server.cjs — src/lib/fighterEngine.ts + fighterCharacters.ts から
// サーバー用エンジン server/fighterEngine.generated.cjs を自動生成する。
//
// 背景: 以前は tsc で型を落として識別子に fighter / FIGHTER_ 接頭辞を付けた
// 移植版を server.js の中に手作業で貼っていた (ルール変更のたびに 3 か所修正)。
// このスクリプトが同じ変換を自動で行い、server.js は生成物を require するだけ。
// エンジンを直したら生成し直すこと (prebuild でも自動生成される)。
//
// 使い方:
//   node scripts/gen-fighter-server.cjs           生成して書き込む
//   node scripts/gen-fighter-server.cjs --check   生成結果と現行ファイルの一致確認
//
// 変換 (旧 assemble.py と同一。関数名リストは手書きせず自動導出する):
//   - CommonJS プロローグ / 再 export 行を落とす
//   - fighterCharacters_1.X -> FIGHTER_X / fighterX
//   - exports.X -> FIGHTER_X / fighterX (定義箇所は const 付きに)
//   - chars の const fr 定義を落とし、fr( -> fighterFr(
//   - トップレベル関数に fighter 接頭辞 (createMatch だけ fighterCreateMatchState)
//   - UPPER_SNAKE 定数に FIGHTER_ 接頭辞 (例外は下記 NO_PREFIX)
"use strict";
const fs = require("fs");
const crypto = require("crypto");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, "server", "fighterEngine.generated.cjs");
const CHECK = process.argv.includes("--check");

// 旧移植版でも無接頭辞のままだった定数 (定義と使用が一致している)。
const NO_PREFIX = new Set([
  "CROWN_RESPAWN_TIME", "CROWN_THROW_DAMAGE", "GRAB_STARTUP_F", "CARGO_THROW_DEFS",
]);

let ts;
try {
  ts = require("typescript");
} catch {
  // Render のビルドで devDependencies が無い場合でも、コミット済み生成物で
  // 起動できるよう警告だけ出して成功扱いにする (生成物が無ければ失敗)。
  if (fs.existsSync(OUT)) {
    console.warn("[gen-fighter-server] typescript が無いため生成をスキップ (既存の生成物を使用)");
    process.exit(0);
  }
  console.error("[gen-fighter-server] typescript が無く、生成物も無い");
  process.exit(1);
}

function transpile(name) {
  const srcPath = path.join(ROOT, "src", "lib", `${name}.ts`);
  const src = fs.readFileSync(srcPath, "utf8");
  const result = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName: `${name}.ts`,
  });
  const diags = (result.diagnostics || []).filter((d) => d.category === ts.DiagnosticCategory.Error);
  if (diags.length > 0) {
    for (const d of diags) console.error(`[${name}]`, ts.flattenDiagnosticMessageText(d.messageText, " "));
    process.exit(1);
  }
  return result.outputText;
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const prefixedFunc = (name) =>
  name === "createMatch" ? "fighterCreateMatchState" : "fighter" + name[0].toUpperCase() + name.slice(1);
const isUpperSnake = (name) => /^[A-Z][A-Z0-9_]*$/.test(name);
const prefixedConst = (name) => (name.startsWith("FIGHTER_") || NO_PREFIX.has(name) ? name : "FIGHTER_" + name);

function dropPrologue(lines) {
  return lines.filter((line) => {
    const s = line.trim();
    if (s === '"use strict";') return false;
    if (s.startsWith("Object.defineProperty(exports,")) return false;
    if (/^exports\.\w+( = exports\.\w+)+ = void 0;$/.test(s)) return false;
    if (/^exports\.(\w+) = \1;$/.test(s)) return false;
    if (s === 'const fighterCharacters_1 = require("./fighterCharacters");') return false;
    return true;
  });
}

function dropFrDef(lines) {
  lines = [...lines];
  const i = lines.findIndex((l) => l.trim() === "const fr = (frames) => frames / 60;");
  if (i < 0) throw new Error("const fr の定義が見つからない");
  let j = i - 1;
  if (j >= 0 && lines[j].trim().endsWith("*/")) {
    while (j >= 0 && !lines[j].trim().startsWith("/**")) j--;
    if (j >= 0) { lines.splice(j, i - j + 1); return lines; }
  }
  lines.splice(i, 1);
  return lines;
}

function topLevelFunctions(text) {
  return [...text.matchAll(/^function (\w+)\(/gm)].map((m) => m[1]);
}
function topLevelConsts(text) {
  return [...text.matchAll(/^(?:const|let|var) ([A-Za-z_$][\w$]*)\s*=/gm)].map((m) => m[1]);
}

function sourceHash() {
  const h = crypto.createHash("sha256");
  for (const name of ["fighterCharacters", "fighterEngine"]) {
    h.update(fs.readFileSync(path.join(ROOT, "src", "lib", `${name}.ts`)));
  }
  return h.digest("hex");
}

function generate() {
  const charsText = transpile("fighterCharacters");
  const engineText = transpile("fighterEngine");
  const funcs = [...topLevelFunctions(charsText), ...topLevelFunctions(engineText)];
  const consts = [...topLevelConsts(charsText), ...topLevelConsts(engineText)];

  function transform(text, isChars) {
    let lines = dropPrologue(text.split("\n"));
    if (isChars) lines = dropFrDef(lines);
    let body = lines.join("\n");

    // fighterCharacters_1.X / exports.X -> 接頭辞付き名
    const mapRef = (name) =>
      funcs.includes(name) ? prefixedFunc(name)
      : isUpperSnake(name) ? prefixedConst(name)
      : "fighter" + name[0].toUpperCase() + name.slice(1);
    body = body.replace(/\bfighterCharacters_1\.(\w+)\b/g, (_, n) => mapRef(n));
    body = body.replace(/\bexports\.(\w+)\b/g, (_, n) => mapRef(n));

    // 行頭の `NAME =` は export const の定義箇所。const を付ける。
    body = body.replace(/^((?:FIGHTER_|fighter)[\w$]*) =/gm, "const $1 =");

    body = body.replace(/\bfr\(/g, "fighterFr(");

    // 関数に fighter 接頭辞 (長い名前から先に。コメント・文字列中も置換する
    // 旧パイプラインと同じ単純な単語置換)。
    for (const name of [...funcs].sort((a, b) => b.length - a.length)) {
      body = body.replace(new RegExp(`\\b${esc(name)}\\b`, "g"), prefixedFunc(name));
    }
    // UPPER_SNAKE 定数に FIGHTER_ 接頭辞 (例外を除く)。
    const upper = consts.filter((n) => isUpperSnake(n) && prefixedConst(n) !== n);
    for (const name of [...new Set(upper)].sort((a, b) => b.length - a.length)) {
      body = body.replace(new RegExp(`\\b${esc(name)}\\b`, "g"), prefixedConst(name));
    }
    return body;
  }

  const charsBody = transform(charsText, true);
  const engineBody = transform(engineText, false);
  const body = charsBody.replace(/\n+$/, "") + "\n" + engineBody.replace(/^\n+|\n+$/g, "");

  // アサート: 残骸が無いこと、関数定義数が入力と一致すること。
  const errors = [];
  for (const [re, msg] of [
    [/fighterCharacters_1/, "fighterCharacters_1 が残っている"],
    [/\bexports\./, "exports. が残っている"],
    [/\brequire\(/, "require( が残っている"],
    [/\bfr\(/, "素の fr( が残っている"],
    [/\bcreateMatch\b/, "素の createMatch が残っている"],
  ]) if (re.test(body)) errors.push(msg);
  const defCount = (body.match(/^function fighter\w+\(/gm) || []).length;
  if (defCount !== funcs.length) errors.push(`関数定義数が不一致: 生成 ${defCount} vs 入力 ${funcs.length}`);
  for (const name of funcs) {
    if (new RegExp(`\\b${esc(name)}\\b`).test(body)) errors.push(`素の関数名が残っている: ${name}`);
  }
  if (errors.length) throw new Error(errors.join("\n"));

  // 公開名: トップレベル定義のうち接頭辞付き + 例外定数 + fighterFr。
  const exportNames = new Set(["fighterFr"]);
  for (const m of body.matchAll(/^(?:function|const|let|var) ((?:fighter|FIGHTER_)[\w$]*)/gm)) exportNames.add(m[1]);
  for (const n of NO_PREFIX) if (new RegExp(`^(?:const|let|var) ${n}\\b`, "m").test(body)) exportNames.add(n);
  const names = [...exportNames].sort();

  const header = [
    "// 自動生成ファイル — 手で編集しないこと。",
    "// 生成元: src/lib/fighterEngine.ts + src/lib/fighterCharacters.ts",
    "// 生成: node scripts/gen-fighter-server.cjs (prebuild でも自動生成)",
    `// source-sha256: ${sourceHash()}`,
    '"use strict";',
    "/** フレーム数 (60fps) を秒に変換する。エンジンは 120Hz で回るが、",
    "// フレームデータは本家と同じ 60fps 換算で持つ (1f = 2 ティック)。",
    "// エンジン側は秒数からフレーム数を再計算するため、ここは秒数が正本。 */",
    "const fighterFr = (frames) => frames / 60;",
    "",
  ].join("\n");
  const footer = `\nmodule.exports = {\n${names.map((n) => `  ${n},`).join("\n")}\n};\n`;
  return { text: header + body + "\n" + footer, funcCount: funcs.length, exportCount: names.length };
}

// ソース未変更ならトランスパイルを省略する (prebuild 高速化)。
if (!process.argv.includes("--force") && fs.existsSync(OUT)) {
  const head = fs.readFileSync(OUT, "utf8").slice(0, 1024);
  if (head.includes(`// source-sha256: ${sourceHash()}`)) {
    console.log("[gen-fighter-server] ソース未変更のためスキップ");
    process.exit(0);
  }
}

const { text, funcCount, exportCount } = generate();
if (CHECK) {
  const cur = fs.existsSync(OUT) ? fs.readFileSync(OUT, "utf8") : "";
  if (cur !== text) {
    console.error("[gen-fighter-server] 生成物が古い。node scripts/gen-fighter-server.cjs を実行すること");
    process.exit(1);
  }
  console.log(`[gen-fighter-server] check OK (関数 ${funcCount} 件、公開 ${exportCount} 件)`);
} else {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, text);
  console.log(`[gen-fighter-server] wrote ${path.relative(ROOT, OUT)} (${text.length} chars、関数 ${funcCount} 件、公開 ${exportCount} 件)`);
}
