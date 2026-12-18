// デフォルトの動きは変えない (2026-12-19 ユーザー指示)。
// DAS/ARR/ソフトドロップ既定は 150/33/33ms 固定。設定で選ぶのは可。
import { readFileSync } from "node:fs";
import assert from "node:assert";

const keys = readFileSync(new URL("../src/lib/tetrisKeys.ts", import.meta.url), "utf8");
const m = keys.match(/DEFAULT_TETRIS_HANDLING[^=]*=\s*\{([^}]*)\}/);
assert.ok(m, "DEFAULT_TETRIS_HANDLING が見つからない");
assert.match(m[1], /dasMs:\s*150/);
assert.match(m[1], /arrMs:\s*33/);
assert.match(m[1], /softDropMs:\s*33/);

const engine = readFileSync(new URL("../src/lib/tetrisEngine.ts", import.meta.url), "utf8");
assert.match(engine, /LOCK_DELAY_MS = 500/);

console.log("tetris default handling: ok (DAS150/ARR33/soft33, lock500)");
