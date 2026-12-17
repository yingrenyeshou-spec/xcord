// テスト用 TS ローダー (Q-01, 2026-12-15)。
//
// 新規依存を増やさず Node 標準の node:test で既存の TypeScript 純関数を
// テストするための最小ヘルパー。既に devDependency にある typescript で
// 対象ファイルを CommonJS にトランスパイルしてその場で評価するだけ
// (型チェックは CI の `tsc --noEmit` が別途行う。ここでは型は見ない)。
// Node 20 (Render / CI) には型ストリップが無いためこの方式にする。
//
// 使い方:
//   const { loadTs } = await import("./helpers/loadTs.mjs");
//   const { canViewPost } = loadTs("src/lib/visibility.ts", {
//     "./prisma": { prisma: {} },   // DB 等の副作用のある import は stub する
//   });
//
// 相対 import は実ファイルを再帰的に読み込む (stub 指定が優先)。
// bare specifier (node_modules / 組み込み) は通常の require に委ねる。
// 対象は純関数に限ること。副作用のあるモジュールを読み込むと
// そのまま実行されるため、stub で切り離せないものはテスト対象にしない。

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const nodeRequire = createRequire(import.meta.url);
const cache = new Map();

function resolveRelative(fromFile, specifier) {
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.mjs`,
    path.join(base, "index.ts"),
    path.join(base, "index.js"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  throw new Error(`loadTs: cannot resolve "${specifier}" from ${fromFile}`);
}

function loadFile(absPath, stubs) {
  const cacheKey = `${absPath}::${Object.keys(stubs).sort().join(",")}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey);

  if (absPath.endsWith(".js") || absPath.endsWith(".cjs")) {
    const mod = nodeRequire(absPath);
    cache.set(cacheKey, mod);
    return mod;
  }

  const source = fs.readFileSync(absPath, "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      jsx: ts.JsxEmit.ReactJSX,
    },
    fileName: absPath,
  });

  const module = { exports: {} };
  // 循環 import でも落ちないよう、評価前にキャッシュへ入れる。
  cache.set(cacheKey, module.exports);

  const localRequire = (specifier) => {
    if (Object.prototype.hasOwnProperty.call(stubs, specifier)) {
      return stubs[specifier];
    }
    if (specifier.startsWith("./") || specifier.startsWith("../")) {
      return loadFile(resolveRelative(absPath, specifier), stubs);
    }
    if (specifier.startsWith("@/")) {
      return loadFile(resolveRelative(path.join(repoRoot, "src", "index.ts"), `./${specifier.slice(2)}`), stubs);
    }
    return nodeRequire(specifier);
  };

  const evaluate = new Function(
    "module",
    "exports",
    "require",
    "__filename",
    "__dirname",
    outputText,
  );
  evaluate(module, module.exports, localRequire, absPath, path.dirname(absPath));
  cache.set(cacheKey, module.exports);
  return module.exports;
}

/**
 * repo 相対パスの TS モジュールを読み込む。
 * @param {string} relPath 例 "src/lib/visibility.ts"
 * @param {Record<string, unknown>} [stubs] import specifier -> 代替モジュール
 */
export function loadTs(relPath, stubs = {}) {
  return loadFile(path.join(repoRoot, relPath), stubs);
}
