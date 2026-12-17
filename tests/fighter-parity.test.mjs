// TS版エンジン (src/lib/fighterEngine.ts) とサーバー版
// (server/fighterEngine.generated.cjs) のずれ検出。
// 同じシード・同じ決定的入力列で数千ティック回し、状態ハッシュを比べる。
// 生成物が古い / 変換が壊れた場合はここで落ちる。
// 生成し直し: node scripts/gen-fighter-server.cjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const modules = new Map();
function loadTs(file) {
  if (modules.has(file)) return modules.get(file).exports;
  const mod = { exports: {} };
  modules.set(file, mod);
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: file,
  });
  const load = (name) => name.startsWith(".") ? loadTs(resolve(dirname(file), name + ".ts")) : require(name);
  new Function("exports", "require", "module", outputText)(mod.exports, load, mod);
  return mod.exports;
}
const tsEngine = loadTs(fileURLToPath(new URL("../src/lib/fighterEngine.ts", import.meta.url)));
const serverEngine = require("../server/fighterEngine.generated.cjs");

test("生成物が TS ソースと一致している (--check)", () => {
  execFileSync(process.execPath, ["scripts/gen-fighter-server.cjs", "--check"], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    stdio: "pipe",
  });
});

// 状態の決定的ハッシュ。関数・循環参照を除き、数値はそのまま文字列化する。
function stateHash(state) {
  const seen = new WeakSet();
  const json = JSON.stringify(state, (key, value) => {
    if (typeof value === "function") return undefined;
    if (value && typeof value === "object") {
      if (seen.has(value)) return "[circular]";
      seen.add(value);
    }
    return value;
  });
  return createHash("sha256").update(json).digest("hex");
}

// 決定的な疑似乱数入力列。CPU 入力は Math.random を使うため使わない。
// エンジン内部の Math.random もシード固定して両版で揃える。
function scriptedInputs(seed, t, count) {
  const inputs = [];
  for (let i = 0; i < count; i++) {
    let x = (seed ^ (t * 2654435761) ^ (i * 40503)) >>> 0;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
    const phase = Math.floor(t / 37) + i * 3;
    inputs.push({
      left: phase % 4 === 0, right: phase % 4 === 2,
      up: x % 29 === 0, down: x % 31 === 0,
      jump: x % 23 === 0, attack: x % 7 === 0,
      special: x % 41 === 0, shield: x % 53 === 0,
      grab: x % 67 === 0, taunt: false,
    });
  }
  return inputs;
}

function runMatch(create, step, opts, ticks) {
  const origRandom = Math.random;
  let s = opts.matchSeed >>> 0;
  Math.random = () => {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
  try {
    const m = create(opts);
    m.countdown = 0;
    const hashes = [];
    for (let t = 0; t < ticks; t++) {
      step(m, 1000 / 120, scriptedInputs(opts.matchSeed, t, m.fighters.length), 1);
      if ((t + 1) % 600 === 0) hashes.push(stateHash(m));
      if (m.phase === "finished" || m.finished) break;
    }
    hashes.push(stateHash(m));
    return hashes;
  } finally {
    Math.random = origRandom;
  }
}

for (const opts of [
  { stageId: "battlefield", p1Char: "mario", p2Char: "link", stocks: 3, matchSeed: 12345 },
  { stageId: "battlefield", p1Char: "kirby", p2Char: "pikachu", stocks: 3, matchSeed: 987 },
]) {
  test(`決定的入力列 ${opts.p1Char} vs ${opts.p2Char}: TS版とサーバー版の状態が一致`, () => {
    const a = runMatch(tsEngine.createMatch, tsEngine.stepMatch, opts, 3600);
    const b = runMatch(serverEngine.fighterCreateMatchState, serverEngine.fighterStepMatch, opts, 3600);
    assert.deepEqual(b, a);
  });
}
