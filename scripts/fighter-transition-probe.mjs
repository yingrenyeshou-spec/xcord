#!/usr/bin/env node
// fighter-transition-probe.mjs — 遷移のつなぎ計測 (2本目: 開発用・ゲームには含めない)。
//
// src/lib/fighterEngine.ts を node 上で読み込み、決定的な入力列で試合を回して
//   - フレームレートごとの「1 描画フレームあたりのティック数」(補間がないと
//     二重・段・カクつきが出る根拠)
//   - 状態遷移の境界ごとの位置の跳び (px) と速度の不連続 (px/s)
//   - 技の位相 (attack.t) が 0 に戻るか (絵が最初に戻って途切れて見えるか)
//   - 王冠投げの上下入力による初速と到達点
// を数値で出す。シミュレーションの値は読むだけで書き換えない。
//
// 使い方:
//   node scripts/fighter-transition-probe.mjs          Markdown の表を出す
//   node scripts/fighter-transition-probe.mjs --json   生データを JSON で出す
//
// 指標の意味:
//   jumpPx … 遷移ティックの移動距離が「前の速度でも次の速度でも説明できない分」(px)。
//            大きいほど瞬間移動に近く、絵が跳ぶ原因になる。
//   dvPxS  … 速度の不連続 (px/s)。そのまま差を取る (engine の vx/vy は px/s)。
//   phase  … 遷移先が攻撃で、attack.t が 3 ティック未満から始まる (=位相リセット)。
"use strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");

const modules = new Map();
function loadTs(file) {
  if (modules.has(file)) return modules.get(file).exports;
  const mod = { exports: {} };
  modules.set(file, mod);
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: file,
  });
  const load = (name) => (name.startsWith(".") ? loadTs(resolve(dirname(file), name + ".ts")) : require(name));
  new Function("exports", "require", "module", outputText)(mod.exports, load, mod);
  return mod.exports;
}

const E = loadTs(resolve(ROOT, "src/lib/fighterEngine.ts"));
const STEP = 1 / 120;
const EMPTY = E.EMPTY_INPUT;
const I = (o = {}) => ({ ...EMPTY, ...o });

// ---------------------------------------------------------------- 状態の分類
function stateOf(f) {
  if (f.respawn > 0) return "respawn";
  if (f.stocks <= 0 || f.eliminated) return "ko";
  if (f.ledge) return "ledgeGrab";
  if (f.grabbedBy != null) return "grabbed";
  if (f.grabbing != null) return "grab";
  if (f.throwAnim) return "throw";
  if (f.hitstun > 0 || f.tumble) return "hitstun";
  if (f.shieldBreak > 0) return "shieldBreak";
  if (f.attack) return `atk:${f.attack.kind}`;
  if (f.dodge) return `dodge:${f.dodge.kind}`;
  if (f.shielding) return "shield";
  if (!f.grounded) return f.vy < 0 ? "jump" : "fall";
  if (Math.abs(f.vx) > 400) return "dash";
  if (Math.abs(f.vx) > 20) return "walk";
  return "idle";
}

// ------------------------------------------------------- フレームレート実験
function frameDistribution(fps) {
  const m = E.createMatch({ stageId: "battlefield", p1Char: "krool", p2Char: "mario", stocks: 3, timeLimit: 999 });
  if (m.fighters[1]) m.fighters[1].isCpu = false;
  const dt = 1000 / fps;
  const hist = new Map();
  const frames = Math.round(fps * 5);
  for (let i = 0; i < frames; i++) {
    const n = E.stepMatch(m, dt, [EMPTY, EMPTY]);
    hist.set(n, (hist.get(n) ?? 0) + 1);
  }
  return { fps, frames, rows: [...hist.entries()].sort((a, b) => a[0] - b[0]) };
}

// --------------------------------------------------------------- シナリオ
function seq(...parts) {
  const out = [];
  for (const [n, inp] of parts) for (let i = 0; i < n; i++) out.push(I(typeof inp === "function" ? inp(i) : inp));
  return out;
}

const SCENARIOS = {
  // 待機 → 歩き → ダッシュ → 振り向き
  groundMovement: { inputs: seq([10, {}], [24, { right: true }], [40, { right: true }], [10, { left: true }], [20, {}]) },
  // 走り → ジャンプ (フル) → 二段 → 落下 → 着地
  dashJump: { inputs: seq([30, { right: true }], [4, { right: true, jump: true }], [36, { right: true }], [4, { right: true, jump: true }], [70, { right: true }], [40, {}]) },
  // 空中攻撃 → 着地 (着地隙)
  aerial: { inputs: seq([6, {}], [4, { jump: true }], [26, {}], [4, { jump: true }], [14, { attack: true, down: true }], [80, {}]) },
  // 弱 → 横強 → 上強 (攻撃の開始と終了)
  attacks: { inputs: seq([10, {}], [8, { attack: true }], [60, {}], [8, { attack: true, right: true }], [60, {}], [8, { attack: true, up: true }], [60, {}]) },
  // シールド → 前回避 → シールド → その場回避
  defense: { inputs: seq([10, {}], [14, { shield: true }], [12, { shield: true, left: true }], [14, { shield: true }], [12, { down: true, shield: true }], [30, {}]) },
  // つかみ → 投げ (密着させる)
  grabThrow: { inputs: seq([10, {}], [8, { grab: true }], [40, {}], [8, { grab: true, right: true }], [50, {}]), place: (m) => { m.fighters[1].x = m.fighters[0].x + 70; } },
  // スマッシュで相手をふっとばす (ヒットストップ → ふっとび → KO → 復活)
  hitAndKo: {
    inputs: seq([10, {}], [10, { attack: true, right: true }], [40, {}], [10, { attack: true, right: true }], [60, {}], [10, { attack: true, right: true }], [180, {}]),
    place: (m) => { m.fighters[1].x = m.fighters[0].x + 80; m.fighters[1].damage = 180; },
  },
  // 王冠投げ: 真っ直ぐ / 上方向 / 下方向 (技を出してから発射フレームで上下を押す)
  crownFlat: { inputs: seq([10, {}], [2, { special: true, right: true }], [26, {}], [170, {}]) },
  // 発射は技開始から 27F (54 ティック) 後。上下はその前後で押しておく。
  crownUp: { inputs: seq([10, {}], [2, { special: true, right: true }], [46, {}], [12, { up: true }], [170, {}]) },
  crownDown: { inputs: seq([10, {}], [2, { special: true, right: true }], [46, {}], [12, { down: true }], [170, {}]) },
  // ブランダーバス
  blunderbuss: { inputs: seq([10, {}], [8, { special: true }], [150, {}]) },
};

/** 1 シナリオを回して、両ファイターのティック記録と遷移の指標を出す。 */
function runScenario(name, sc) {
  const m = E.createMatch({ stageId: "battlefield", p1Char: "krool", p2Char: "mario", stocks: 3, timeLimit: 999 });
  if (m.fighters[1]) m.fighters[1].isCpu = false;
  for (let i = 0; i < 480; i++) E.stepMatch(m, STEP * 1000, [EMPTY, EMPTY]); // カウントダウン消化
  if (sc.place) sc.place(m);
  const inputs = sc.inputs;
  const tracks = [[], []];
  for (let i = 0; i < inputs.length; i++) {
    E.stepMatch(m, STEP * 1000, [inputs[i], EMPTY]);
    for (let k = 0; k < 2; k++) {
      const f = m.fighters[k];
      if (!f) continue;
      tracks[k].push({
        t: i, x: f.x, y: f.y, vx: f.vx, vy: f.vy,
        state: stateOf(f), atkKind: f.attack?.kind ?? null, atkT: f.attack?.t ?? null,
      });
    }
  }
  const transitions = [];
  let maxStepPx = 0;
  for (let k = 0; k < 2; k++) {
    const tk = tracks[k];
    for (let i = 1; i < tk.length; i++) {
      const a = tk[i - 1];
      const b = tk[i];
      const stepPx = Math.hypot(b.x - a.x, b.y - a.y);
      if (k === 0) maxStepPx = Math.max(maxStepPx, stepPx);
      if (a.state === b.state && a.atkKind === b.atkKind) continue;
      // 前の速度でも次の速度でも説明できない移動量 = 位置の跳び
      const exX = Math.max(Math.abs(a.vx), Math.abs(b.vx)) * STEP;
      const exY = Math.max(Math.abs(a.vy), Math.abs(b.vy)) * STEP;
      const jumpPx = Math.hypot(
        Math.max(0, Math.abs(b.x - a.x) - exX),
        Math.max(0, Math.abs(b.y - a.y) - exY),
      );
      transitions.push({
        slot: k + 1,
        tick: i,
        from: a.state,
        to: b.state,
        jumpPx,
        dvPxS: Math.hypot(b.vx - a.vx, b.vy - a.vy),
        phaseReset: b.atkKind != null && b.atkT != null && b.atkT < 3 * STEP,
      });
    }
  }
  return { name, transitions, maxStepPx };
}

// 王冠は飛び道具の状態が要るので、別関数で同じ入力列を回して測る。
function measureCrown(name, sc) {
  const m = E.createMatch({ stageId: "battlefield", p1Char: "krool", p2Char: "mario", stocks: 3, timeLimit: 999 });
  if (m.fighters[1]) m.fighters[1].isCpu = false;
  for (let i = 0; i < 480; i++) E.stepMatch(m, STEP * 1000, [EMPTY, EMPTY]);
  const inputs = sc.inputs;
  let first = null;
  let topY = Infinity;
  let returnTick = null;
  let catchTick = null;
  for (let i = 0; i < inputs.length; i++) {
    E.stepMatch(m, STEP * 1000, [inputs[i], EMPTY]);
    const c = m.projectiles.find((p) => p.kind === "crown");
    if (c) {
      if (!first) first = { vx: c.vx, vy: c.vy, x: c.x, y: c.y, tick: i };
      topY = Math.min(topY, c.y);
      if (!returnTick && first && Math.sign(c.vx) !== Math.sign(first.vx) && Math.abs(c.vx) > 0) returnTick = i;
    } else if (first && catchTick == null) {
      catchTick = i; // 王冠が消えた = 受け取った or 落ちた
    }
  }
  return { name, first, topY, returnTick, catchTick };
}

// ------------------------------------------------------------------- 出力
const json = process.argv.includes("--json");
const logIdx = process.argv.indexOf("--log");
if (logIdx >= 0) {
  const name = process.argv[logIdx + 1];
  const sc = SCENARIOS[name];
  if (!sc) {
    console.error(`no scenario: ${name}`);
    process.exit(2);
  }
  const m = E.createMatch({ stageId: "battlefield", p1Char: "krool", p2Char: "mario", stocks: 3, timeLimit: 999 });
  if (m.fighters[1]) m.fighters[1].isCpu = false;
  for (let i = 0; i < 480; i++) E.stepMatch(m, STEP * 1000, [EMPTY, EMPTY]);
  if (sc.place) sc.place(m);
  const tk = [];
  for (let i = 0; i < sc.inputs.length; i++) {
    E.stepMatch(m, STEP * 1000, [sc.inputs[i], EMPTY]);
    const f = m.fighters[0];
    const c = m.projectiles.find((p) => p.kind === "crown");
    tk.push({ i, state: stateOf(f), x: f.x, y: f.y, vx: f.vx, vy: f.vy, atkT: f.attack?.t ?? null, crown: c ? `${c.vx.toFixed(0)},${c.vy.toFixed(0)}` : "" });
  }
  console.log("| tick | state | atk.t | x | y | vx | vy | 王冠 vx,vy | 移動 px |");
  console.log("|---|---|---|---|---|---|---|---|---|");
  for (let i = 1; i < tk.length; i++) {
    const a = tk[i - 1], b = tk[i];
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    if (d > 2 || a.state !== b.state || b.crown) console.log(`| ${b.i} | ${b.state} | ${b.atkT != null ? (b.atkT * 60).toFixed(0) : "-"} | ${b.x.toFixed(1)} | ${b.y.toFixed(1)} | ${b.vx.toFixed(0)} | ${b.vy.toFixed(0)} | ${b.crown} | ${d.toFixed(2)} |`);
  }
  process.exit(0);
}
const entries = Object.entries(SCENARIOS);
const results = entries.map(([name, sc]) => runScenario(name, sc));
const crowns = entries.filter(([n]) => n.startsWith("crown")).map(([name, sc]) => measureCrown(name, sc));
const frameRows = [60, 120, 144, 240].map(frameDistribution);

if (json) {
  console.log(JSON.stringify({ frameRows, results, crowns }, null, 1));
  process.exit(0);
}

const agg = new Map();
for (const r of results) {
  for (const tr of r.transitions) {
    const key = `${tr.from} → ${tr.to}`;
    const cur = agg.get(key) ?? { key, count: 0, maxJump: 0, maxDv: 0, resets: 0, scen: new Set() };
    cur.count += 1;
    cur.maxJump = Math.max(cur.maxJump, tr.jumpPx);
    cur.maxDv = Math.max(cur.maxDv, tr.dvPxS);
    if (tr.phaseReset) cur.resets += 1;
    cur.scen.add(r.name);
    agg.set(key, cur);
  }
}
const rows = [...agg.values()].sort((a, b) => b.maxJump - a.maxJump || b.maxDv - a.maxDv);

console.log("## 1 描画フレームあたりのティック数 (補間なしで何が起きるか)\n");
console.log("| 画面 Hz | フレーム数 | 0 ティック | 1 ティック | 2 ティック | 3 以上 |");
console.log("|---|---|---|---|---|---|");
for (const fr of frameRows) {
  const pick = (n) => fr.rows.find(([k]) => k === n)?.[1] ?? 0;
  const ge3 = fr.rows.filter(([k]) => k >= 3).reduce((s, [, v]) => s + v, 0);
  console.log(`| ${fr.fps} | ${fr.frames} | ${pick(0)} | ${pick(1)} | ${pick(2)} | ${ge3} |`);
}

console.log("\n## 遷移ごとの位置の跳び・速度の不連続 (K. Rool / Mario)\n");
console.log("| 遷移 | 回数 | 最大位置跳び px | 最大速度不連続 px/s | 位相リセット | シナリオ |");
console.log("|---|---|---|---|---|---|");
for (const r of rows) {
  console.log(
    `| ${r.key} | ${r.count} | ${r.maxJump.toFixed(2)} | ${r.maxDv.toFixed(0)} | ${r.resets > 0 ? `${r.resets}回` : "—"} | ${[...r.scen].join(", ")} |`,
  );
}

console.log("\n## シナリオごとの 1 ティック最大移動 (px)\n");
console.log("| シナリオ | 最大移動 px/ティック | 60Hz 画面の 1 フレーム (2 ティック) |");
console.log("|---|---|---|");
for (const r of results) console.log(`| ${r.name} | ${r.maxStepPx.toFixed(2)} | ${(r.maxStepPx * 2).toFixed(2)} |`);

console.log("\n## 王冠投げの軌道 (発射フレームの上下入力)\n");
console.log("| シナリオ | 初速 vx px/s | 初速 vy px/s | 発射角 | 最高到達 y | 戻り開始 | 消滅/受け取り |");
console.log("|---|---|---|---|---|---|---|");
for (const c of crowns) {
  if (!c.first) {
    console.log(`| ${c.name} | 王冠が出ていない | | | | | |`);
    continue;
  }
  const deg = (Math.atan2(-c.first.vy, Math.abs(c.first.vx)) * 180) / Math.PI;
  console.log(
    `| ${c.name} | ${c.first.vx.toFixed(0)} | ${c.first.vy.toFixed(0)} | ${deg.toFixed(1)}° | ${Number.isFinite(c.topY) ? c.topY.toFixed(1) : "—"} | ${c.returnTick ?? "—"} | ${c.catchTick ?? "—"} |`,
  );
}
