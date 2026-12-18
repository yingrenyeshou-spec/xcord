// /api/health の監視カバレッジ回帰テスト。
// DB監視は x-internal-secret ヘッダーを付けずに叩くため、restoreMarker と
// postCount が detail 限定だと復旧完了・投稿件数の変化を検知できない。
// 通常応答にはこの2項目だけを含め、内部寄りの詳細は detail 限定のままにする。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync("src/app/api/health/route.ts", "utf8");

test("通常応答 (detail なし) に restoreMarker / postCount が含まれる", () => {
  // base に publicDiagnostics が展開され、detail なしでも base を返す
  assert.match(src, /const base = \{[\s\S]*?\.\.\.publicDiagnostics,[\s\S]*?\};/);
  assert.match(src, /if \(!showDetail\) return NextResponse\.json\(base\);/);
  // 公開診断は集計件数と復旧マーカー有無だけ
  assert.match(src, /type PublicDiagnostics = \{ restoreMarker: boolean \| null; postCount: number \| null \};/);
});

test("DB到達不可 (503) でも2項目のキーは存在する (値は null)", () => {
  assert.match(src, /db: "unreachable",[\s\S]*?restoreMarker: null,[\s\S]*?postCount: null,/);
});

test("内部寄りの詳細は detail 限定のまま", () => {
  // getDiagnostics の呼び出しは showDetail 判定より後にある
  const gateIdx = src.indexOf("if (!showDetail) return NextResponse.json(base);");
  const diagIdx = src.indexOf("const diagnostics = await getDiagnostics();");
  assert.ok(gateIdx >= 0 && diagIdx > gateIdx, "詳細診断が detail ゲートの後で取得されている");
  for (const field of ["postMinCreatedAt", "backupQueue", "restoreProgress"]) {
    // 公開診断の型・取得クエリに詳細項目が混ざっていない
    const publicFn = src.slice(src.indexOf("async function getPublicDiagnostics"), src.indexOf("async function getDiagnostics"));
    assert.ok(!publicFn.includes(field), `${field} が公開診断に含まれている`);
  }
});

test("公開診断は5分キャッシュで、通常ポーリングごとに COUNT(*) しない", () => {
  assert.match(src, /publicDiagCache && Date\.now\(\) - publicDiagCache\.at < DIAG_TTL_MS/);
});
