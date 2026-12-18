// テトリスCPU対戦AI (適応型) の回帰テスト (2026-12-18)。
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./helpers/loadTs.mjs";

const cpu = loadTs("src/lib/tetrisCpu.ts");
const engine = loadTs("src/lib/tetrisEngine.ts");

function emptyBoard() {
  return Array.from({ length: engine.TOTAL_ROWS }, () =>
    Array(engine.COLS).fill(null),
  );
}

test("strength maps monotonically to speed, accuracy and lookahead", () => {
  let prev = null;
  for (const s of [0, 10, 25, 40, 55, 70, 85, 100]) {
    const cfg = cpu.strengthToConfig(s);
    if (prev) {
      assert.ok(cfg.thinkMs <= prev.thinkMs, `thinkMs at ${s}`);
      assert.ok(cfg.stepMs <= prev.stepMs, `stepMs at ${s}`);
      assert.ok(cfg.mistakeRate <= prev.mistakeRate, `mistakeRate at ${s}`);
      assert.ok(cfg.lookahead >= prev.lookahead, `lookahead at ${s}`);
      assert.ok(cpu.configPps(cfg) >= cpu.configPps(prev), `pps at ${s}`);
    }
    prev = cfg;
  }
  assert.ok(cpu.configPps(cpu.strengthToConfig(0)) < 0.8);
  assert.ok(cpu.configPps(cpu.strengthToConfig(50)) > 1.3);
  assert.ok(cpu.configPps(cpu.strengthToConfig(100)) > 3.5);
});

test("rating and strength convert consistently", () => {
  assert.ok(cpu.strengthFromRating(1000) < cpu.strengthFromRating(1500));
  assert.ok(cpu.strengthFromRating(1500) < cpu.strengthFromRating(2200));
  for (const r of [1100, 1500, 1900, 2300]) {
    assert.ok(Math.abs(cpu.ratingFromStrength(cpu.strengthFromRating(r)) - r) <= 60);
  }
});

test("skill estimate rises with PPS and attack", () => {
  const weak = cpu.skillFromSample({ pieces: 30, attack: 2, durationSec: 60 });
  const mid = cpu.skillFromSample({ pieces: 72, attack: 18, durationSec: 60 });
  const strong = cpu.skillFromSample({ pieces: 130, attack: 45, durationSec: 60 });
  assert.ok(weak < mid && mid < strong, `${weak} ${mid} ${strong}`);
  assert.ok(weak < 35 && strong > 70);
});

test("auto strength moves toward the player after matches", () => {
  const base = { strength: 40, matches: 0, win: 0, lose: 0 };
  const sample = { pieces: 70, attack: 15, durationSec: 60 };
  const afterWin = cpu.updateAutoAfterMatch(base, true, sample, sample);
  const afterLose = cpu.updateAutoAfterMatch(base, false, sample, sample);
  assert.ok(afterWin.strength > base.strength, "player win -> CPU stronger");
  assert.ok(afterLose.strength < base.strength, "player lose -> CPU weaker");
  // 短時間決着は大きく動く。
  const quick = cpu.updateAutoAfterMatch(base, true, { ...sample, durationSec: 25 }, sample);
  assert.ok(quick.strength > afterWin.strength);
  // 繰り返し勝てば単調に強くなる。
  let st = base;
  let last = st.strength;
  for (let i = 0; i < 6; i++) {
    st = cpu.updateAutoAfterMatch(st, true, sample, sample);
    assert.ok(st.strength >= last);
    last = st.strength;
  }
  assert.ok(st.strength > 65);
});

test("in-match target follows pressure but stays bounded", () => {
  const dominated = cpu.inMatchTargetStrength(50, {
    playerApm: 40, cpuApm: 5, playerHeight: 4, cpuHeight: 14,
  });
  const dominating = cpu.inMatchTargetStrength(50, {
    playerApm: 2, cpuApm: 40, playerHeight: 15, cpuHeight: 4,
  });
  const even = cpu.inMatchTargetStrength(50, {
    playerApm: 15, cpuApm: 15, playerHeight: 8, cpuHeight: 8,
  });
  assert.ok(dominated > 55 && dominated <= 62);
  assert.ok(dominating < 45 && dominating >= 38);
  assert.equal(even, 50);
});

test("evaluation prefers flat boards, no holes, and tetris clears", () => {
  const flat = emptyBoard();
  for (let x = 0; x < 10; x++) flat[engine.TOTAL_ROWS - 1][x] = "T";
  const holey = emptyBoard();
  for (let x = 0; x < 10; x++) {
    if (x !== 5) holey[engine.TOTAL_ROWS - 1][x] = "T";
    holey[engine.TOTAL_ROWS - 2][x] = "T";
  }
  assert.ok(cpu.evaluateBoard(flat, 0) > cpu.evaluateBoard(holey, 0));
  assert.ok(cpu.evaluateBoard(flat, 4, 0.9) > cpu.evaluateBoard(flat, 1, 0.9));
  // 攻撃的だとテトリス消しの価値が上がる。
  assert.ok(
    cpu.evaluateBoard(flat, 4, 1) - cpu.evaluateBoard(flat, 0, 1) >
      cpu.evaluateBoard(flat, 4, 0) - cpu.evaluateBoard(flat, 0, 0),
  );
});

test("strong config plays better than weak config in self-play simulation", () => {
  // 同じミノ列を弱い/強い設定で置き続け、生存ミノ数と盤面の綺麗さを比べる。
  function simulate(strength, seed, maxPieces) {
    const cfg = cpu.strengthToConfig(strength);
    const rng = engine.createSeededRng(seed);
    const kinds = ["I", "O", "T", "S", "Z", "J", "L"];
    const queue = [];
    const refill = () => {
      const bag = [...kinds];
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
      queue.push(...bag);
    };
    refill(); refill();
    let board = emptyBoard();
    let hold = null;
    let placed = 0;
    let attack = 0;
    for (let i = 0; i < maxPieces; i++) {
      if (queue.length < 8) refill();
      const active = { kind: queue[0], rot: 0, x: 3, y: 0 };
      const { plan, useHold } = cpu.choosePlan(
        board, active, hold, queue.slice(1, 6), cfg, rng,
      );
      if (!plan) break;
      if (useHold) {
        const held = hold;
        hold = queue[0];
        queue.shift();
        if (!held) queue.shift(); // ホールド空なら次を消費
      } else {
        queue.shift();
      }
      board = plan.boardAfter;
      attack += [0, 0, 1, 2, 4][plan.cleared] ?? 0;
      placed++;
      if (cpu.boardHeight(board) >= engine.TOTAL_ROWS - 1) break;
    }
    return { placed, attack, height: cpu.boardHeight(board) };
  }
  let weakPlaced = 0, strongPlaced = 0, weakAttack = 0, strongAttack = 0;
  for (const seed of [11, 222, 3333, 44444]) {
    const weak = simulate(8, seed, 160);
    const strong = simulate(92, seed, 160);
    weakPlaced += weak.placed;
    strongPlaced += strong.placed;
    weakAttack += weak.attack;
    strongAttack += strong.attack;
  }
  assert.ok(strongPlaced > weakPlaced, `placed weak=${weakPlaced} strong=${strongPlaced}`);
  assert.ok(strongAttack > weakAttack, `attack weak=${weakAttack} strong=${strongAttack}`);
});
