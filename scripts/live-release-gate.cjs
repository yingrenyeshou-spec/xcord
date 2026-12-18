#!/usr/bin/env node
/*
 * ライブ配信 出荷前チェック (2026-12-16)
 *
 * 使い方:
 *   node scripts/live-release-gate.cjs            # 高速チェック (push前必須)
 *   node scripts/live-release-gate.cjs --all      # hooks監査をサイト全体に広げる
 *   node scripts/live-release-gate.cjs --tsc      # tsc --noEmit も回す
 *   node scripts/live-release-gate.cjs src/foo.tsx ...  # 変更ファイルを追加で検査
 *
 * 目的: 2時間ごとのスイープで後から見つけるのではなく、実装時点で
 * 見つけられるバグ (hooks順序 #310 / import送り漏れ / 画質プリセットの
 * 退行 / 状態遷移の欠落) を push 前に潰す。失敗時は理由と場所を出す。
 */
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const args = process.argv.slice(2);
const ALL = args.includes("--all");
const WITH_TSC = args.includes("--tsc");
const extraFiles = args.filter((a) => !a.startsWith("--"));

let failures = 0;
let checks = 0;
function ok(name, cond, detail) {
  checks++;
  if (cond) { console.log(`  PASS ${name}`); }
  else { failures++; console.log(`  FAIL ${name}${detail ? ` -- ${detail}` : ""}`); }
}
function section(title) { console.log(`\n[${title}]`); }
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), "utf8"); }
function exists(rel) { return fs.existsSync(path.join(ROOT, rel)); }

const LIVE_FILES = [
  "src/components/live/LiveRoomClient.tsx",
  "src/components/live/LiveIndex.tsx",
  "src/components/live/LiveObsDockClient.tsx",
  "src/components/live/LiveObsDockPanel.tsx",
  "src/components/live/LiveSettingsForm.tsx",
  "src/lib/liveQuality.ts",
  "src/lib/liveKitServer.ts",
  "src/lib/liveDockToken.ts",
  "src/lib/liveFollowNotify.ts",
  "src/lib/liveStreamState.ts",
  "src/lib/liveCaptions.ts",
  "src/lib/liveSettings.ts",
];

/* ---------- 1. React hooks 順序 (早期return後のhooks = error #310) ---------- */
section("hooks順序 (#310)");
let ts = null;
try { ts = require(path.join(ROOT, "node_modules/typescript")); } catch { /* fallthrough */ }
ok("typescript が読める (AST監査用)", !!ts, "node_modules/typescript が無い。npm ci してから再実行");

const NON_HOOKS = new Set(["useStockItem"]); // ゲーム内部関数。React hooksではない
function isHookName(name) { return /^use[A-Z0-9]/.test(name) && !NON_HOOKS.has(name); }

function collectTsx(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".next") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) collectTsx(p, out);
    else if (/\.tsx?$/.test(e.name)) out.push(path.relative(ROOT, p));
  }
  return out;
}

// 関数本体のトップレベル文を走査し、条件returnの後・条件分岐内のhooksを検出する。
function auditHooks(rel) {
  const src = read(rel);
  const sf = ts.createSourceFile(rel, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const problems = [];
  const lineOf = (node) => sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;

  function hookCallsIn(node, out) {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee) ? callee.text
        : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
      if (isHookName(name)) out.push({ name, line: lineOf(node) });
    }
    // ネストした関数の中は別スコープなので降りない
    node.forEachChild((c) => {
      if (ts.isFunctionDeclaration(c) || ts.isFunctionExpression(c) || ts.isArrowFunction(c)) return;
      hookCallsIn(c, out);
    });
    return out;
  }
  function containsReturn(node) {
    let found = false;
    (function walk(n) {
      if (found) return;
      if (ts.isReturnStatement(n)) { found = true; return; }
      n.forEachChild((c) => {
        if (ts.isFunctionDeclaration(c) || ts.isFunctionExpression(c) || ts.isArrowFunction(c)) return;
        walk(c);
      });
    })(node);
    return found;
  }
  function auditFunctionBody(body) {
    if (!body || !ts.isBlock(body)) return;
    let conditionalReturnSeen = false;
    for (const stmt of body.statements) {
      const hooks = hookCallsIn(stmt, []);
      if (conditionalReturnSeen && hooks.length) {
        for (const h of hooks) problems.push(`${rel}:${h.line} 条件returnの後に ${h.name}() (#310の原因)`);
      }
      // if / for / while / switch の中でのhooks呼び出し
      if (ts.isIfStatement(stmt) || ts.isForStatement(stmt) || ts.isForOfStatement(stmt) ||
          ts.isForInStatement(stmt) || ts.isWhileStatement(stmt) || ts.isDoStatement(stmt) ||
          ts.isSwitchStatement(stmt) || ts.isTryStatement(stmt)) {
        for (const h of hooks) problems.push(`${rel}:${h.line} 条件分岐/ループ内の ${h.name}()`);
      }
      if (ts.isIfStatement(stmt) && containsReturn(stmt)) conditionalReturnSeen = true;
    }
  }
  (function walk(node) {
    if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) && node.body) {
      auditFunctionBody(node.body);
    }
    node.forEachChild(walk);
  })(sf);
  return problems;
}

if (ts) {
  const targets = ALL
    ? collectTsx(path.join(ROOT, "src"), []).filter((f) => f.endsWith(".tsx"))
    : [...new Set([...LIVE_FILES.filter((f) => f.endsWith(".tsx")), ...extraFiles.filter((f) => f.endsWith(".tsx"))])];
  const problems = targets.flatMap((f) => (exists(f) ? auditHooks(f) : [`${f} が無い`]));
  ok(`hooks順序違反なし (${targets.length}ファイル)`, problems.length === 0, problems.slice(0, 10).join("\n       "));
}

/* ---------- 2. import送り漏れ / 存在しないシンボル ---------- */
section("import解決 (全体警備)");
function resolveImport(fromRel, spec) {
  let base;
  if (spec.startsWith("@/")) base = path.join(ROOT, "src", spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(path.join(ROOT, fromRel)), spec);
  else return null; // 外部パッケージ
  const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.jsx`, `${base}.json`,
    `${base}.css`, path.join(base, "index.ts"), path.join(base, "index.tsx"), path.join(base, "index.js")];
  for (const c of candidates) if (fs.existsSync(c) && fs.statSync(c).isFile()) return path.relative(ROOT, c);
  return "";
}
// ASTでexport名を集める。再export (export {x} from / export * from) も辿る。
const exportCache = new Map();
function exportedNames(rel, depth = 0) {
  if (exportCache.has(rel)) return exportCache.get(rel);
  const names = new Set();
  exportCache.set(rel, names);
  if (depth > 5 || !/\.(ts|tsx|js|jsx)$/.test(rel)) return names;
  const sf = ts.createSourceFile(rel, read(rel), ts.ScriptTarget.Latest, true,
    rel.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  for (const stmt of sf.statements) {
    const mods = stmt.modifiers || [];
    const isExport = mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const isDefault = mods.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    if (isExport && isDefault) names.add("default");
    if (isExport && stmt.name && ts.isIdentifier(stmt.name)) names.add(stmt.name.text);
    if (ts.isVariableStatement(stmt) && isExport) {
      for (const d of stmt.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) names.add(d.name.text);
        else d.name.elements.forEach((e) => { if (ts.isBindingElement(e) && ts.isIdentifier(e.name)) names.add(e.name.text); });
      }
    }
    if (ts.isExportDeclaration(stmt)) {
      if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const e of stmt.exportClause.elements) names.add(e.name.text);
      } else if (!stmt.exportClause && stmt.moduleSpecifier) {
        // export * from "..." は相手のexportを全部引き継ぐ
        const target = resolveImport(rel, stmt.moduleSpecifier.text);
        if (target) exportedNames(target, depth + 1).forEach((n) => { if (n !== "default") names.add(n); });
      }
    }
    if (ts.isExportAssignment(stmt)) names.add("default");
  }
  // CommonJS形式
  const src = read(rel);
  for (const m of src.matchAll(/exports\.([A-Za-z_$][\w$]*)\s*=/g)) names.add(m[1]);
  if (/module\.exports\s*=/.test(src)) names.add("default");
  return names;
}
{
  const targets = ALL
    ? collectTsx(path.join(ROOT, "src"), [])
    : [...new Set([...LIVE_FILES, ...extraFiles])].filter(exists);
  const problems = [];
  for (const rel of targets) {
    if (!/\.(ts|tsx)$/.test(rel)) continue;
    const sf = ts.createSourceFile(rel, read(rel), ts.ScriptTarget.Latest, true,
      rel.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const lineOf = (node) => sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    for (const stmt of sf.statements) {
      let spec = null; const wanted = [];
      if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
        spec = stmt.moduleSpecifier.text;
        const clause = stmt.importClause;
        if (clause) {
          if (clause.name) wanted.push("default");
          const nb = clause.namedBindings;
          if (nb && ts.isNamedImports(nb)) for (const e of nb.elements) wanted.push((e.propertyName || e.name).text);
          // namespace import (import * as x) はシンボル検査不要
        }
      } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
        spec = stmt.moduleSpecifier.text;
        if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
          for (const e of stmt.exportClause.elements) wanted.push((e.propertyName || e.name).text);
        }
      } else continue;
      const resolved = resolveImport(rel, spec);
      if (resolved === null) continue; // 外部パッケージ
      if (resolved === "") { problems.push(`${rel}:${lineOf(stmt)} import先が無い "${spec}" (送り漏れ疑い)`); continue; }
      if (!/\.(ts|tsx|js|jsx)$/.test(resolved)) continue;
      const exports = exportedNames(resolved);
      for (const w of wanted) {
        if (!exports.has(w)) problems.push(`${rel}:${lineOf(stmt)} "${spec}" に ${w} が export されていない`);
      }
    }
  }
  ok(`import先・シンボルが実在する (${targets.length}ファイル)`, problems.length === 0,
    problems.slice(0, 15).join("\n       "));
}

/* ---------- 2b. Prisma / server.js 警備 ---------- */
section("Prisma・server.js");
{
  const schema = exists("prisma/schema.prisma") ? read("prisma/schema.prisma") : "";
  const models = new Set([...schema.matchAll(/^model\s+([A-Za-z][\w]*)\s*\{/gm)].map((m) => m[1]));
  const clientNames = new Set([...models].map((m) => m.charAt(0).toLowerCase() + m.slice(1)));
  ok(`Prisma schema にモデル定義あり (${models.size}モデル)`, models.size > 0);
  const migDir = path.join(ROOT, "prisma/migrations");
  const migs = fs.existsSync(migDir)
    ? fs.readdirSync(migDir).filter((d) => /^\d{14}_/.test(d)) : [];
  const migBad = migs.filter((d) => !fs.existsSync(path.join(migDir, d, "migration.sql")));
  ok(`migration全${migs.length}件にmigration.sqlあり`, migBad.length === 0, migBad.join(", "));
  if (ALL) {
    const files = [...collectTsx(path.join(ROOT, "src"), []), "server.js"].filter(exists);
    const bad = [];
    for (const rel of files) {
      const src = read(rel);
      for (const m of src.matchAll(/\bprisma\.([a-z][A-Za-z0-9]*)\./g)) {
        if (!clientNames.has(m[1]) && !["$transaction","$queryRaw","$executeRaw","$connect","$disconnect"].includes(m[1])) {
          bad.push(`${rel}: prisma.${m[1]} はschemaに無いモデル`);
        }
      }
    }
    ok("コードのprisma.<model>参照がschemaに実在", bad.length === 0, [...new Set(bad)].slice(0, 15).join("\n       "));
  }
  try {
    execFileSync(process.execPath, ["--check", path.join(ROOT, "server.js")], { stdio: "pipe" });
    ok("server.js 構文OK", true);
  } catch (e) { ok("server.js 構文OK", false, String(e.stderr || e.message).slice(0, 500)); }
}

/* ---------- 2c. $queryRaw で void 返却関数を呼んでいないか ---------- */
// pg_advisory_xact_lock 等は void を返す。$queryRaw で呼ぶと Prisma が
// "Failed to deserialize column of type 'void'" で落ちる (2026-12-16 本番
// [live.ingress] create/reuse failed)。ロック取得は $executeRaw が正解。
// boolean/text を返す pg_try_advisory_lock / pg_advisory_unlock / set_config は対象外。
section("$queryRaw void関数チェック");
{
  const VOID_FUNCS = ["pg_advisory_xact_lock", "pg_advisory_unlock_all", "pg_advisory_lock",
    "pg_notify", "pg_sleep", "setseed"];
  const files = [...collectTsx(path.join(ROOT, "src"), []), "server.js",
    ...fs.readdirSync(path.join(ROOT, "scripts"))
      .filter((f) => /\.(js|cjs|mjs)$/.test(f) && f !== "live-release-gate.cjs")
      .map((f) => `scripts/${f}`)].filter(exists);
  const bad = [];
  for (const rel of files) {
    const src = read(rel);
    for (const m of src.matchAll(/\$queryRaw(?:Unsafe)?\b/g)) {
      const snippet = src.slice(m.index, m.index + 500);
      const fn = VOID_FUNCS.find((f) => new RegExp(`\\b${f}\\s*\\(`).test(snippet));
      if (!fn) continue;
      if (/\)\s*::\s*(text|varchar|char|int|bigint|boolean)\b/.test(snippet)) continue; // キャスト済み
      const line = src.slice(0, m.index).split("\n").length;
      bad.push(`${rel}:${line} $queryRaw で void関数 ${fn}() を呼んでいる ($executeRaw にすること)`);
    }
  }
  ok(`$queryRawでvoid関数を呼んでいない (${files.length}ファイル)`, bad.length === 0,
    bad.slice(0, 15).join("\n       "));
}

/* ---------- 3. OBS / カメラ / 画面共有 画質プリセット ---------- */
section("画質プリセット (OBS高画質入力を落とさない)");
{
  const server = read("src/lib/liveKitServer.ts");
  const room = read("src/components/live/LiveRoomClient.tsx") + "\n" + read("src/components/live/LiveCaptionOverlay.tsx");
  const layers = [...server.matchAll(/quality:\s*(\d),\s*width:\s*(\d+),\s*height:\s*(\d+),\s*bitrate:\s*([\d_]+)/g)]
    .map((m) => ({ q: +m[1], w: +m[2], h: +m[3], br: +m[4].replace(/_/g, "") }));
  const top = layers.find((l) => l.q === 2);
  ok("OBS Ingress トップ層 1920x1080", !!top && top.w >= 1920 && top.h >= 1080, JSON.stringify(layers));
  ok("OBS Ingress トップ層 >= 8Mbps", !!top && top.br >= 8_000_000, top ? `${top.br / 1e6}Mbps` : "層が無い");
  ok("OBS Ingress 60fps", /frameRate:\s*60/.test(server));
  ok("OBS Ingress 3層simulcast (1080/720/360)",
    layers.length >= 3 && layers.some((l) => l.h === 720) && layers.some((l) => l.h === 360));
  ok("OBS Ingress トランスコード有効", /enableTranscoding:\s*true/.test(server));

  ok("カメラ取得 1920x1080@30", /CAMERA_CAPTURE = \{ resolution: \{ width: 1920, height: 1080, frameRate: 30 \} \}/.test(room));
  // 2026-12-18 軽量化: カメラ/画面共有は単一エンコードへ（多層同時エンコードの
  // CPU/GPU負荷を抑える）。1080p30カメラ3.5Mbps・1080p60画面共有6Mbpsを下限として守る。
  ok("カメラ publish >= 3.5Mbps・1080p30 単一エンコード",
    /videoEncoding: \{ maxBitrate: 3_500_000, maxFramerate: 30/.test(room) && /simulcast: false/.test(room));
  ok("画面共有取得 1920x1080@60", /SCREEN_CAPTURE = \{\s*\n?\s*resolution: \{ width: 1920, height: 1080, frameRate: 60 \}/.test(room));
  ok("画面共有 publish >= 6Mbps・1080p60 単一エンコード",
    /screenShareEncoding: \{ maxBitrate: 6_000_000, maxFramerate: 60/.test(room) && /degradationPreference: "maintain-resolution"/.test(room));
  ok("dynacast 有効 (見られてない層を止める)", /dynacast: true/.test(room));
  ok("adaptiveStream 有効", /adaptiveStream:/.test(room));
  // 視聴側で60fps入力を30fpsに潰していないこと (OBS 1080p60対応の要)
  ok("視聴側FPS上限が60 (30で潰していない)", /setVideoFPS\(60\)/.test(room) && /OBSモニター|共同配信者の映像を軽量/.test(room),
    "setVideoFPS(30) があるとOBSの60fpsが視聴者に届かない");
  ok("OBS案内文が1080p60・8000kbps以上", /1920×1080・60fps・映像ビットレート(8000|9000)kbps/.test(room),
    "案内文が古い30fps/6000kbpsのままだと配信者が低画質で送る");
  // 音質: Ingress音声未指定だと既定(DTX有効・低ビットレート)でノイズキャンセル風になる
  ok("OBS Ingress 音声 Opusステレオ256kbps・DTX無効",
    /OBS_AUDIO_BITRATE = 256_000/.test(server) && /disableDtx:\s*true/.test(server)
    && /channels: OBS_AUDIO_CHANNELS/.test(server) && /audio: obsIngressAudioOptions\(\)/.test(server),
    "audioオプションが無いと既定の低音質・DTX有効に戻る");
  ok("既存Ingressにも音質設定を反映 (再利用時更新)",
    /obsIngressAudioNeedsUpdate/.test(read("src/app/api/live/rooms/[id]/ingress/route.ts")));
  ok("ブラウザマイク ノイズ抑制OFF・DTX無効",
    /noiseSuppression: false/.test(room) && /dtx: false/.test(room) && !/dtx: true/.test(room));
  ok("OBS音質案内 320kbps・48kHz", /音声ビットレート320kbps/.test(room) && /48kHz/.test(room));
}


/* ---------- 4b. ライブアーカイブ・全画面・モバイル ---------- */
section("ライブアーカイブ / 全画面 / モバイル");
{
  const settings = read("src/lib/liveSettings.ts");
  const form = read("src/components/live/LiveSettingsForm.tsx");
  const create = read("src/app/api/live/rooms/route.ts");
  const update = read("src/app/api/live/rooms/[id]/route.ts");
  const archiveList = read("src/app/api/live/archives/route.ts");
  const playback = read("src/app/api/live/rooms/[id]/archive/route.ts");
  const access = read("src/lib/liveStreamAccess.ts");
  const room = read("src/components/live/LiveRoomClient.tsx");
  const mobile = read("src/app/globals.css");
  ok("アーカイブは既定ON・配信前にOFF可能",
    /archiveEnabled: body\?\.archiveEnabled !== false/.test(settings) && /アーカイブを残す/.test(form));
  ok("録画設定は配信前のみ変更可能",
    /archiveEditable=\{stream\.status === "starting"( \|\| stream\.status === "scheduled")?\}/.test(room) && /アーカイブ設定は配信開始前のみ変更できます/.test(update));
  ok("録画設定を新規配信で保存",
    /archiveEnabled: settings\.archiveEnabled/.test(create) && /archiveStatus: settings\.archiveEnabled \? "waiting" : "disabled"/.test(create));
  ok("配信中の詳細変更が録画状態をリセットしない",
    /stream\.status === "starting"[\s\S]{0,260}archiveStatus/.test(update));
  ok("保存待ちの配信もアーカイブ一覧に表示",
    /"waiting"/.test(archiveList) && /archiveStatus === "waiting"/.test(read("src/components/live/LiveArchives.tsx")));
  ok("録画映像は公開範囲・ブロック状態で認証",
    /canViewLiveArchive/.test(playback) && /canViewLiveArchive/.test(access) && /Range: range/.test(playback));
  ok("終了済み配信画面からアーカイブを再生",
    /stream\.status === "ended" && stream\.archiveStatus === "ready"/.test(room) && /api\/live\/rooms\/\$\{encodeURIComponent\(streamId\)\}\/archive/.test(room));
  ok("全画面 API と iOS向けフォールバック",
    /requestFullscreen/.test(room) && /webkitRequestFullscreen/.test(room) && /setVideoFullscreen\(true\)/.test(room));
  ok("Escape / fullscreenchange で全画面状態を同期",
    /fullscreenchange/.test(room) && /event\.key === "Escape"/.test(room));
  ok("配信画面・音楽・AI・通知に統一モバイルCSS",
    /xcord-live-room/.test(mobile) && /music-main-page/.test(mobile) && /notification-center/.test(mobile) && /ai-studio-shell/.test(mobile) && /safe-area-inset-bottom/.test(mobile));
}

/* ---------- 4c. Grok API 利用量・管理可視化 ---------- */
section("Grok API 可視化");
{
  const ai = read("src/lib/ai.ts");
  const usage = read("src/lib/xaiUsage.ts");
  const ui = read("src/components/AiStudioChat.tsx");
  const route = read("src/app/api/ai/chat/route.ts");
  const models = read("src/app/api/ai/models/route.ts");
  const admin = read("src/app/api/admin/ai/xai-test/route.ts");
  const adminUi = read("src/components/admin/AiUsagePanel.tsx");
  ok("Grokモデルは設定済みキーがある場合だけ表示",
    /id: "grok"/.test(ai) && /apiKeyEnv: \["XAI_API_KEYS", "XAI_API_KEY"\]/.test(ai) &&
    /listAvailableChatModelIds/.test(ai) && /listAvailableChatModelIds/.test(models));
  ok("Grokは公式Responses APIのWeb検索だけを有効化",
    /api\.x\.ai\/v1\/responses/.test(ai) && /type: "web_search"/.test(ai) && /grokTools\.webSearch/.test(route));
  ok("xAI API利用量に推論・キャッシュ・検索回数",
    /reasoningTokens/.test(usage) && /cachedInputTokens/.test(usage) && /webSearchCalls/.test(usage) && /codeExecutionCalls/.test(usage));
  ok("回答UIにトークン・Response ID・Web出典を表示",
    /Response ID/.test(ui) && /m\.usage\.totalTokens/.test(ui) && /m\.sources\.map/.test(ui));
  ok("APIキーを返さない管理者向け接続テスト",
    /requireAdminSession/.test(admin) && /admin-xai-test/.test(admin) && !/apiKey:/.test(admin));
  // 2026-12-17 日次 #20: 課金が発生する接続テストはUIから外し、APIは
  // 管理者専用・1時間5回上限のまま残す（誤タップでの課金を避ける）。
  ok("xAI接続テストは管理者専用APIのみ（管理画面UIからは実行しない）",
    /requireAdminSession/.test(admin) && /5, 60 \* 60_000/.test(admin) && !/xai-test/.test(adminUi));
}

/* ---------- 4. 視聴者画質選択ロジック ---------- */
section("視聴者画質選択");
{
  let logicOk = false, detail = "";
  try {
    const src = read("src/lib/liveQuality.ts");
    const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
    const mod = { exports: {} };
    new Function("module", "exports", js)(mod, mod.exports);
    const q = mod.exports;
    const cases = [
      ["選択肢6種", q.LIVE_QUALITY_OPTIONS.map((o) => o.id).join(",") === "auto,1080,720,480,360,audio"],
      ["480p→360層へ寄せる", q.nearestLayerHeight(480, [1080, 720, 360]) === 360],
      ["720p→720層", q.nearestLayerHeight(720, [1080, 720, 360]) === 720],
      ["自動506px→720層", q.autoQualityDimensions(900, 506, 1).height === 720],
      ["自動506px@DPR2→720層(軽量化)", q.autoQualityDimensions(900, 506, 2).height === 720],
      ["自動300px→360層", q.autoQualityDimensions(533, 300, 1).height === 360],
      ["最大720p配信で1080p無効", q.isLiveQualityDisabled("1080", 720) === true],
      ["音声のみは無効化されない", q.isLiveQualityDisabled("audio", 720) === false],
      ["実効画質ラベル 1080p・60fps", q.formatEffectiveQuality(1920, 1080, 59.6) === "1080p・60fps"],
    ];
    const bad = cases.filter(([, v]) => !v).map(([n]) => n);
    logicOk = bad.length === 0;
    detail = bad.join(", ");
    for (const [name, v] of cases) ok(name, v);
  } catch (e) { ok("liveQuality ロジック実行", false, String(e && e.message || e)); }
  const room = read("src/components/live/LiveRoomClient.tsx");
  ok("音声のみで映像track受信停止", /selected === "audio"[\s\S]{0,120}setEnabled\(false\)/.test(room));
  ok("画質選択を保存", /xcord-live-quality/.test(room));
  ok("受信音声・映像の低遅延再生ヒントあり",
    /LIVE_PLAYOUT_DELAY_SECONDS = 0\.15/.test(room) && /setLivePlayoutDelay\(track\)/.test(room));
  const shared = read("src/components/live/LiveRoomShared.tsx");
  ok("実効画質表示あり（小コンポーネントへ分離）", /LiveEffectiveQuality/.test(room) && /formatEffectiveQuality/.test(shared) && /LiveEffectiveQuality/.test(shared));
}


/* ---------- 4b. 字幕ロジック ---------- */
section("字幕ロジック");
{
  let c;
  try {
    const src = read("src/lib/liveCaptions.ts");
    const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
    const mod = { exports: {} };
    new Function("module", "exports", js)(mod, mod.exports);
    c = mod.exports;
    const cases = [
      ["辞書補正 テトリス", c.cleanCaptionText("てとりすで全消しした", { final: true }) === "テトリスで全消しした。"],
      ["辞書補正 xcord/OBS", c.cleanCaptionText("えっくすこーどでおーびーえす配信", { final: true }).includes("xcord")],
      ["候補選択は既知用語を優先", c.chooseBestCaptionAlternative([
        { transcript: "てとりす", confidence: 0.62 },
        { transcript: "テトリス", confidence: 0.58 },
      ]).transcript === "テトリス"],
      ["ノイズ断片を落とす", c.cleanCaptionText("あ", { final: true }) === ""],
      ["句読点 質問", c.cleanCaptionText("これどうすればいいかな", { final: true }).endsWith("？")],
      ["重複overlap除去", c.dedupeCaptionOverlap("今日はテトリスをやります", "テトリスをやります次はスマブラ") === "次はスマブラ"],
      ["interimチラつき抑制", c.stabilizeInterim("今日はテトリスをやります", "今日") === "今日はテトリスをやります"],
      ["2行分割", c.splitCaptionLines("今日はテトリスをやってからスマブラもやります", 12).length === 2],
      ["表示時間 短文<長文", c.captionDisplayMs("はい") < c.captionDisplayMs("今日はテトリスをやってからスマブラもやります")],
    ];
    for (const [name, v] of cases) ok(name, v);
  } catch (e) { ok("liveCaptions ロジック実行", false, String(e && e.message || e)); }
  const room = read("src/components/live/LiveRoomClient.tsx") + "\n" + read("src/components/live/LiveCaptionOverlay.tsx");
  ok("字幕候補2件・候補選択あり", /maxAlternatives = 2/.test(room) && /chooseBestCaptionAlternative/.test(room));
  ok("字幕表示は外部ストアで再描画を閉じる", /useSyncExternalStore/.test(room) && /CaptionOverlay/.test(room));
  // 2026-12-16 字幕は話者ごとの純粋ロジック (liveCaptionSpeakers) へ移行。
  // 途中字幕は CAPTION_INTERIM_MS 後に pruneCaptionSpeakers が独立して消す。
  ok("途中字幕に独立した自動消去タイマーあり",
    room.includes("scheduleCaptionPrune") && room.includes("pruneCaptionSpeakers") &&
    /CAPTION_INTERIM_MS\s*=\s*\d+/.test(read("src/lib/liveCaptionSpeakers.ts")));
  ok("字幕停止時に視聴者へクリア通知",
    room.includes('publishCaption("", "", true)') && room.includes("function stopCaptions"));
  ok("画面遷移時に字幕ストアとタイマーをリセット",
    room.includes("clearCaptionSnapshot();") && room.includes("captionPruneTimer = null;"));
  ok("複数の確定結果で最後の信頼度を文全体に適用しない",
    room.includes("let finalCount = 0;") && room.includes("finalCount === 1 ? confidence : undefined"));
  ok("スマブラのファイター・必殺ワザ・対戦用語を大量登録",
    c.getCaptionVocabularyStats().fighters >= 85 &&
    c.getCaptionVocabularyStats().specialMoves >= 150 &&
    c.getCaptionVocabularyStats().techTerms >= 100);
  ok("動的なユーザー名を候補先頭へ・かな読みを登録",
    c.buildCaptionRecognitionHints(["配信者Yusei"], 260)[0].phrase === "配信者Yusei" &&
    c.buildCaptionRecognitionHints(["Yusei"], 260).some((hint) => hint.phrase === "そら"));
  ok("配信者・視聴者・コメント投稿者を辞書へ反映",
    /normalizeCaptionNameHints/.test(room) && /participantNames/.test(room) &&
    /captionPreferredTermsRef/.test(room));
  ok("Web Speech context phrasesは対応ブラウザのみで利用",
    /SpeechRecognitionPhrase/.test(room) && /phrases/.test(room) && /非対応ブラウザ/.test(room));
  // 2026-12-17「字幕: 再開中…で一生出ない」対策: 認識ライフサイクルは
  // CaptionRecognitionController に集約し、エラー原因表示・無限再試行・
  // ウォッチドッグ・手動再開ボタンがあること。
  ok("字幕認識コントローラ＋手動再開ボタンあり",
    room.includes("CaptionRecognitionController") && room.includes("字幕を再開") &&
    room.includes("マイクを許可して"));
  try {
    const rsrc = read("src/lib/liveCaptionRecognition.ts");
    const rjs = ts.transpileModule(rsrc, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
    const rmod = { exports: {} };
    new Function("module", "exports", rjs)(rmod, rmod.exports);
    let now = 0, seq = 0; const timers = new Map(); const recs = []; const statuses = []; const giveUps = [];
    const ctl = new rmod.exports.CaptionRecognitionController({
      createRecognition: () => { const r = { start() {}, stop() {}, abort() {} }; recs.push(r); return r; },
      onResult: () => {},
      onStatus: (st) => statuses.push(st),
      onGiveUp: (st) => giveUps.push(st),
      now: () => now,
      setTimer: (fn, ms) => { const id = ++seq; timers.set(id, { fn, at: now + ms }); return id; },
      clearTimer: (id) => timers.delete(id),
    });
    ctl.start();
    // 一時的エラー（network）では諦めず、バックオフ上限付きで再試行し続ける。
    // 2026-12-17「字幕が安定しない」: 6回で諦めると回線瞬断で字幕が永久に消えた。
    const advance = (ms) => {
      const target = now + ms;
      for (;;) { let best = null; for (const [id, t] of timers) if (t.at <= target && (!best || t.at < best.t.at)) best = { id, t }; if (!best) break; timers.delete(best.id); now = best.t.at; best.t.fn(); }
      now = target;
    };
    for (let i = 0; i < 12; i++) {
      const r = recs[recs.length - 1];
      r.onerror({ error: "network" }); r.onend();
      advance(11000);
    }
    ok("字幕network即死でも諦めず自動再試行し原因表示",
      giveUps.length === 0 && recs.length >= 12 && statuses[statuses.length - 1] === "network" && ctl.active);
    // 無音終了（no-speech）は失敗として数えず短い間隔で再開する
    const beforeNoSpeech = recs.length;
    recs[recs.length - 1].onerror({ error: "no-speech" }); recs[recs.length - 1].onend();
    advance(3000);
    ok("字幕no-speechは失敗にせず再開", giveUps.length === 0 && recs.length > beforeNoSpeech && ctl.active);
    // マイク許可なしだけは即座に諦めて手動再開へ誘導する
    recs[recs.length - 1].onerror({ error: "not-allowed" });
    ok("字幕マイク許可なしはblockedで停止", giveUps[0] === "blocked" && !ctl.active);
  } catch (e) { ok("liveCaptionRecognition ロジック実行", false, String(e && e.message || e)); }
}

/* ---------- 5. 状態遷移の存在確認 ---------- */
section("状態遷移");
{
  const room = read("src/components/live/LiveRoomClient.tsx");
  const dock = read("src/components/live/LiveObsDockClient.tsx");
  const token = read("src/lib/liveDockToken.ts");
  const cases = [
    ["読み込みスケルトン (16:9)", /aspect-video/.test(room) && /読み込み/.test(room)],
    ["読み込み遅延で再試行", /loadSlow/.test(room) && /再試行/.test(room)],
    ["エラー時に一覧へ戻れる", /配信一覧へ|配信一覧/.test(room)],
    ["カメラOFFでOBSへ戻る (mute映像を隠す)", /OBS映像に戻す/.test(room)],
    ["画面共有ON/OFF", /screenShareOn/.test(room) && /setScreenShareEnabled|createScreenTracks/.test(room)],
    ["フォロー通知バナー", /フォローしました/.test(room) && /followAlertQueue/.test(room)],
    ["コメント送信", /\/chat/.test(room) && /sendChat/.test(room)],
    ["字幕", /caption/i.test(room) && /SpeechRecognition|webkitSpeechRecognition/.test(room)],
    ["OBSドック導線", /LiveObsDockPanel/.test(room)],
    ["ドック画面にチャット・視聴者数", /messages/.test(dock) && /viewerCount/.test(dock)],
    ["ドックトークン期限あり", /exp|expires/i.test(token)],
  ];
  for (const [name, v] of cases) ok(name, v);
}


/* ---------- 5b. 外部・上位モデル (xcordAI) ---------- */
section("外部・上位モデル");
{
  const ai = read("src/lib/ai.ts");
  const ui = read("src/components/AiStudioChat.tsx");
  const route = read("src/app/api/ai/chat/route.ts");
  const modelsRoute = read("src/app/api/ai/models/route.ts");
  const ids = [...ai.matchAll(/id: "(ext-[^"]+)"/g)].map((m) => m[1]);
  ok("外部モデルは上位だけ少数", ids.length >= 2 && ids.length <= 6, ids.join(","));
  ok("外部モデルidがUIと一致", ids.every((id) => ui.includes(`id: "${id}"`)), ids.join(","));
  ok("弱い/未検証モデルを含めない", !/Stheno|free-ai|uncensored-llm-70b/.test(ids.join(",")));
  ok("検閲なし表記あり", (ai.match(/検閲なし/g) || []).length >= ids.length && (ui.match(/検閲なし/g) || []).length >= ids.length);
  // 2026-12-18: 外部モデルは提供元名（AI Horde）を表示する方針に変更。
  // 表示するのは external エントリのラベルだけで、内部IDやキーは出さない。
  ok("外部モデルの提供元名はラベルのみ表示", /Qwen3\.8 Flash Next（AI Horde）/.test(ui) && !/aihorde\.net/.test(ui));
  ok("UIにキー未設定表示なし", !/キー必要|キー未設定の場合は使えません/.test(ui));
  ok("キー未設定モデルは非表示", /listAvailableChatModelIds/.test(ai) && /isChatModelAvailable/.test(ai) && /listAvailableChatModelIds/.test(modelsRoute) && /visibleModelOptions/.test(ui) && /requiresKey/.test(ui));
  ok("選択済み不可モデルは既定へ戻す", /availableModelIds/.test(ui) && /model: "auto"/.test(ui));
  ok("キー未設定エラーあり", /キー未設定のため使えません/.test(ai) && /INFERWAY_API_KEY/.test(ai) && /KITANI_API_KEY/.test(ai));
  ok("混雑/空応答エラーあり", /混雑中/.test(ai) && /空の応答/.test(ai));
  // 実装は external と xAI を sendsPromptToThirdParty に集約するため、
  // 旧来の `!modelOption.external` 直書きだけを探すと正しい実装でも誤検知する。
  ok("外部へ本人コンテキストを送らない",
    /sendsPromptToThirdParty\s*=\s*modelOption\.external\s*\|\|\s*modelOption\.provider\s*===\s*"xai"/.test(route) &&
    /needsSelfContext\s*&&\s*!sendsPromptToThirdParty/.test(route));
  ok("UIに外部送信の注意あり", /個人情報や秘密は送らない/.test(ui) && /検閲なし・上位モデル/.test(ui));
}

/* ---------- 6. tsc (任意) ---------- */
if (WITH_TSC) {
  section("tsc --noEmit");
  try {
    execFileSync("npx", ["tsc", "--noEmit"], { cwd: ROOT, stdio: "pipe", timeout: 600_000 });
    ok("tsc エラー0", true);
  } catch (e) {
    ok("tsc エラー0", false, String(e.stdout || e.message).slice(0, 2000));
  }
}

console.log(`\n=== ライブ出荷前チェック: ${checks - failures}/${checks} PASS ===`);
if (failures) {
  console.log("FAILがある状態でpushしないこと。上の理由を直して再実行。");
  process.exit(1);
}
console.log("pushしてよい。手順: このチェック → push → デプロイ → health確認。");
