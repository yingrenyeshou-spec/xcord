// テトリスエンジンの基本ルール・堅牢性の回帰テスト。
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./helpers/loadTs.mjs";

const E = loadTs("src/lib/tetrisEngine.ts");
const { TetrisEngine, COLS, TOTAL_ROWS, SRS_SHAPES } = E;

function cellsOf(a) {
  return SRS_SHAPES[a.kind][a.rot].map(([x, y]) => [a.x + x, a.y + y]);
}
function checkInvariants(eng, label) {
  const s = eng.getSnapshot();
  assert.equal(s.board.length, TOTAL_ROWS, `${label}: 行数`);
  for (const row of s.board) assert.equal(row.length, COLS, `${label}: 列数`);
  assert.ok(s.score >= 0 && s.lines >= 0 && s.level >= 1, `${label}: 数値が不正`);
  if (s.active) {
    for (const [x, y] of cellsOf(s.active)) {
      assert.ok(x >= 0 && x < COLS && y < TOTAL_ROWS, `${label}: 操作中ミノが盤外 (${x},${y})`);
      if (y >= 0) assert.equal(s.board[y][x], null, `${label}: 操作中ミノが固定ブロックと重なった`);
    }
    assert.ok(s.ghostY >= s.active.y, `${label}: ゴーストが操作中ミノより上`);
  }
  // 完全に埋まった行が残っていてはいけない
  for (let r = 0; r < TOTAL_ROWS; r++) {
    assert.ok(!s.board[r].every((c) => c !== null), `${label}: 揃った行が残っている (row ${r})`);
  }
  return s;
}

test("同じ seed なら NEXT の出目が完全に同じ (対戦の公平性)", () => {
  const a = new TetrisEngine(12345), b = new TetrisEngine(12345);
  a.start(); b.start();
  for (let i = 0; i < 40; i++) {
    assert.deepEqual(a.getSnapshot().next, b.getSnapshot().next);
    assert.equal(a.getSnapshot().active.kind, b.getSnapshot().active.kind);
    a.hardDrop(); b.hardDrop();
    if (a.isGameOver()) break;
  }
});

test("7-bag: 7 個ごとに全 7 種が 1 回ずつ出る", () => {
  const eng = new TetrisEngine(777);
  eng.start();
  const seq = [eng.getSnapshot().active.kind, ...eng.getSnapshot().next];
  // 5 個のプレビュー + 操作中 = 6 個。さらに引き出して 21 個集める
  let n = 0;
  while (seq.length < 21) {
    // 同じ列に積み続けるとゲームオーバーになるので、左右にばらして置く
    const dx = ((n++ * 3) % 7) - 3;
    for (let k = 0; k < Math.abs(dx); k++) eng.move(dx < 0 ? -1 : 1);
    eng.hardDrop();
    if (eng.isGameOver()) break;
    const s = eng.getSnapshot();
    seq.push(s.next[s.next.length - 1]);
  }
  assert.ok(seq.length >= 21);
  for (let i = 0; i + 7 <= 21; i += 7) {
    assert.equal(new Set(seq.slice(i, i + 7)).size, 7, `bag ${i / 7}: ${seq.slice(i, i + 7).join("")}`);
  }
});

test("ホールドは 1 ピースにつき 1 回だけ。固定すると再び使える", () => {
  const eng = new TetrisEngine(1);
  eng.start();
  const first = eng.getSnapshot().active.kind;
  assert.equal(eng.hold(), true);
  assert.equal(eng.getSnapshot().hold, first);
  assert.equal(eng.hold(), false, "同じピースで 2 回ホールドできた");
  eng.hardDrop();
  assert.equal(eng.hold(), true, "固定後にホールドできない");
});

test("ハードドロップで固定され、次のミノが出る / 一時停止中は操作できない", () => {
  const eng = new TetrisEngine(2);
  eng.start();
  const before = eng.getSnapshot();
  eng.hardDrop();
  const after = eng.getSnapshot();
  assert.ok(after.board.some((r) => r.some((c) => c !== null)));
  assert.notEqual(JSON.stringify(before.board), JSON.stringify(after.board));
  eng.pause();
  assert.equal(eng.getSnapshot().phase, "paused");
  const pos = JSON.stringify(eng.getSnapshot().active);
  eng.move(1); eng.rotate(1); eng.softDrop();
  assert.equal(JSON.stringify(eng.getSnapshot().active), pos, "一時停止中にミノが動いた");
  eng.resume();
  assert.equal(eng.getSnapshot().phase, "playing");
});

test("壁際の回転・移動で盤外へ出ない (全種 × 全回転 × 左右端)", () => {
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
    const eng = new TetrisEngine(seed);
    eng.start();
    for (const dir of [-1, 1]) {
      for (let i = 0; i < 12; i++) eng.move(dir);
      for (let r = 0; r < 5; r++) { eng.rotate(1); checkInvariants(eng, `seed${seed} dir${dir} rot${r}`); }
      for (let r = 0; r < 5; r++) { eng.rotate(-1); checkInvariants(eng, `seed${seed} dir${dir} rot-${r}`); }
    }
  }
});

test("ランダム操作 3 万手でも例外・盤面破壊・不正状態が起きない", () => {
  let overs = 0, totalLines = 0;
  for (let game = 0; game < 30; game++) {
    const eng = new TetrisEngine(1000 + game);
    eng.start();
    let now = 0;
    let rs = 99 + game;
    const rnd = () => { rs = (rs * 1664525 + 1013904223) >>> 0; return rs / 4294967296; };
    for (let step = 0; step < 1000; step++) {
      const r = rnd();
      now += 16 + Math.floor(rnd() * 50);
      if (r < 0.18) eng.move(-1);
      else if (r < 0.36) eng.move(1);
      else if (r < 0.50) eng.rotate(1);
      else if (r < 0.58) eng.rotate(-1);
      else if (r < 0.70) eng.softDrop();
      else if (r < 0.75) eng.hold();
      else if (r < 0.80) eng.hardDrop();
      else if (r < 0.82) { eng.pause(); eng.resume(); }
      eng.tick(now);
      const s = checkInvariants(eng, `game${game} step${step}`);
      totalLines = Math.max(totalLines, s.lines);
      if (eng.isGameOver()) { overs++; break; }
    }
  }
  assert.ok(overs >= 1, "ランダム操作で一度もゲームオーバーにならない (積み上がり判定が働いていない)");
});

test("積み上げるとゲームオーバーになり、その後の操作で状態が壊れない", () => {
  const eng = new TetrisEngine(5);
  eng.start();
  let guard = 0;
  while (!eng.isGameOver() && guard++ < 200) eng.hardDrop();
  assert.equal(eng.isGameOver(), true);
  const snap = JSON.stringify(eng.getSnapshot().board);
  assert.doesNotThrow(() => { eng.move(1); eng.rotate(1); eng.hardDrop(); eng.hold(); eng.tick(99999); });
  assert.equal(eng.getSnapshot().phase, "over");
  assert.equal(JSON.stringify(eng.getSnapshot().board), snap, "ゲームオーバー後に盤面が変化した");
});

test("ライン消去: 4 ライン同時 (テトリス) = 800 点 × レベル、盤面から行が消える", () => {
  const eng = new TetrisEngine(3);
  eng.start();
  // 下 4 行を 1 列(最右列)だけ空けて埋め、I ミノを縦にして落とす
  const board = eng.getSnapshot().board;
  void board;
  // 盤面を直接作れないので、private の board に型チェックなしでアクセスする
  const b = eng.board;
  b[TOTAL_ROWS - 5][0] = "G"; // 盤面が空 (パーフェクトクリア) にならないよう目印を 1 つ残す
  for (let r = TOTAL_ROWS - 4; r < TOTAL_ROWS; r++) for (let c = 0; c < COLS - 1; c++) b[r][c] = "G";
  eng.active = { kind: "I", rot: 1, x: COLS - 3, y: 0 };
  eng.canHoldFlag = true;
  const ev = eng.hardDrop();
  assert.ok(ev, "ロックイベントが返らない");
  assert.equal(ev.linesCleared, 4);
  assert.equal(ev.points, 800 * ev.level);
  assert.equal(ev.perfectClear, false);
  // 消えた分だけ目印が下に降りてくる
  assert.equal(eng.getSnapshot().board[TOTAL_ROWS - 1][0], "G");
  assert.equal(eng.getSnapshot().lines, 4);
});

test("盤面が空になるテトリスはパーフェクトクリアとして加点される", () => {
  const eng = new TetrisEngine(3);
  eng.start();
  const b = eng.board;
  for (let r = TOTAL_ROWS - 4; r < TOTAL_ROWS; r++) for (let c = 0; c < COLS - 1; c++) b[r][c] = "G";
  eng.active = { kind: "I", rot: 1, x: COLS - 3, y: 0 };
  const ev = eng.hardDrop();
  assert.equal(ev.perfectClear, true);
  assert.ok(ev.points > 800 * ev.level);
});
