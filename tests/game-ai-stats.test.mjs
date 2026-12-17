// ミニゲームの CPU 思考 (gameAi) と戦績ロジック (gameStats) の回帰テスト。
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./helpers/loadTs.mjs";

const ai = loadTs("src/lib/gameAi.ts");

// ---------- 三目並べ ----------
const TTT_LINES = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
const tttWin = (b, m) => TTT_LINES.some((l) => l.every((i) => b[i] === m));

test("三目並べ: つよいCPUは、ランダムな相手に先手でも後手でも負けない", () => {
  for (let game = 0; game < 200; game++) {
    const cpuFirst = game % 2 === 0;
    const cpu = cpuFirst ? "○" : "×";
    const human = cpuFirst ? "×" : "○";
    const board = Array(9).fill(null);
    let turn = "○";
    for (let step = 0; step < 9; step++) {
      let move;
      if (turn === cpu) {
        move = ai.pickTicTacToeMove(board, cpu, human, "hard");
      } else {
        const empty = board.map((c, i) => (c === null ? i : -1)).filter((i) => i >= 0);
        move = empty[Math.floor(Math.random() * empty.length)];
      }
      assert.equal(board[move], null, "埋まっているマスを選んだ");
      board[move] = turn;
      assert.equal(tttWin(board, human), false, "CPU が負けた");
      if (tttWin(board, turn)) break;
      turn = turn === "○" ? "×" : "○";
    }
  }
});

test("三目並べ: 全レベルで盤面を壊さず、空きマスだけを返す", () => {
  for (const level of ["easy", "normal", "hard"]) {
    const board = ["○", null, "×", null, "○", null, null, "×", null];
    const snapshot = [...board];
    const m = ai.pickTicTacToeMove(board, "×", "○", level);
    assert.deepEqual(board, snapshot, `${level}: 入力盤面を変更した`);
    assert.equal(board[m], null);
  }
  assert.equal(ai.pickTicTacToeMove(Array(9).fill("○"), "×", "○", "hard"), -1);
});

test("三目並べ: ふつうは即勝ち→即ブロックの順で選ぶ", () => {
  const win = ai.pickTicTacToeMove(["×", "×", null, "○", "○", null, null, null, null], "×", "○", "normal");
  assert.equal(win, 2);
  const block = ai.pickTicTacToeMove(["○", "○", null, null, "×", null, null, null, null], "×", "○", "normal");
  assert.equal(block, 2);
});

// ---------- 四目並べ ----------
const C4_COLS = ai.C4_COLS, C4_ROWS = ai.C4_ROWS;
const idx = (r, c) => r * C4_COLS + c;
function drop(board, col, p) {
  for (let r = C4_ROWS - 1; r >= 0; r--) if (board[idx(r, col)] === 0) { board[idx(r, col)] = p; return r; }
  return -1;
}

test("四目並べ: つよいCPUは目の前の勝ちを逃さず、相手の即勝ちを必ず防ぐ", () => {
  // 横に 3 つ並べて右が空いている (CPU=2 が勝てる)
  const b = Array(C4_COLS * C4_ROWS).fill(0);
  for (const c of [0, 1, 2]) drop(b, c, 2);
  drop(b, 0, 1); drop(b, 1, 1); drop(b, 6, 1);
  assert.equal(ai.pickConnectFourColumn(b, 2, "hard"), 3);
  // 相手(1)の縦 3 連を止める
  const b2 = Array(C4_COLS * C4_ROWS).fill(0);
  for (let i = 0; i < 3; i++) drop(b2, 4, 1);
  drop(b2, 0, 2); drop(b2, 0, 2); drop(b2, 6, 2);
  for (const level of ["normal", "hard"]) assert.equal(ai.pickConnectFourColumn(b2, 2, level), 4, level);
});

test("四目並べ: 満杯の列は選ばず、全列埋まったら -1", () => {
  const b = Array(C4_COLS * C4_ROWS).fill(0);
  for (let i = 0; i < C4_ROWS; i++) drop(b, 3, i % 2 === 0 ? 1 : 2);
  for (const level of ["easy", "normal", "hard"]) {
    for (let k = 0; k < 20; k++) assert.notEqual(ai.pickConnectFourColumn(b, 1, level), 3);
  }
  const full = Array(C4_COLS * C4_ROWS).fill(1);
  assert.equal(ai.pickConnectFourColumn(full, 2, "hard"), -1);
});

test("四目並べ: つよい は よわい に負けない (対戦シミュレーション)", () => {
  let hardWins = 0, easyWins = 0;
  for (let g = 0; g < 12; g++) {
    const b = Array(C4_COLS * C4_ROWS).fill(0);
    const hardIs = g % 2 === 0 ? 1 : 2;
    let turn = 1, result = 0;
    for (let n = 0; n < C4_COLS * C4_ROWS; n++) {
      const level = turn === hardIs ? "hard" : "easy";
      const col = ai.pickConnectFourColumn(b, turn, level);
      if (col < 0) break;
      const r = drop(b, col, turn);
      // 勝敗判定 (4方向)
      const win = [[0,1],[1,0],[1,1],[1,-1]].some(([dr, dc]) => {
        let cnt = 1;
        for (const s of [1, -1]) for (let k = 1; k < 4; k++) {
          const rr = r + dr * k * s, cc = col + dc * k * s;
          if (rr < 0 || rr >= C4_ROWS || cc < 0 || cc >= C4_COLS || b[idx(rr, cc)] !== turn) break;
          cnt++;
        }
        return cnt >= 4;
      });
      if (win) { result = turn; break; }
      turn = turn === 1 ? 2 : 1;
    }
    if (result === hardIs) hardWins++; else if (result !== 0) easyWins++;
  }
  assert.equal(easyWins, 0, `よわい が つよい に勝った (${easyWins}回)`);
  assert.ok(hardWins >= 10, `つよい の勝ち数が少ない: ${hardWins}/12`);
});

// ---------- リバーシ ----------
function rvInit() {
  const b = Array.from({ length: 8 }, () => Array(8).fill(0));
  b[3][3] = 2; b[3][4] = 1; b[4][3] = 1; b[4][4] = 2;
  return b;
}
const DIRS = [[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]];
function flips(b, r, c, p) {
  if (b[r][c] !== 0) return [];
  const o = p === 1 ? 2 : 1, out = [];
  for (const [dr, dc] of DIRS) {
    const line = []; let y = r + dr, x = c + dc;
    while (y >= 0 && y < 8 && x >= 0 && x < 8 && b[y][x] === o) { line.push([y, x]); y += dr; x += dc; }
    if (line.length && y >= 0 && y < 8 && x >= 0 && x < 8 && b[y][x] === p) out.push(...line);
  }
  return out;
}
const legal = (b, p) => { const m = []; for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) if (flips(b, r, c, p).length) m.push([r, c]); return m; };

test("リバーシ: 全レベルが必ず合法手を返し、置けないときは null", () => {
  for (const level of ["easy", "normal", "hard"]) {
    const b = rvInit();
    const m = ai.pickReversiMove(b, 1, level);
    assert.ok(legal(b, 1).some(([r, c]) => r === m[0] && c === m[1]), `${level}: 非合法手`);
  }
  const lone = Array.from({ length: 8 }, () => Array(8).fill(0));
  lone[0][0] = 1;
  assert.equal(ai.pickReversiMove(lone, 2, "hard"), null);
});

test("リバーシ: CPU 同士で最後まで打ち切れ、パスや終局でも例外が出ない", () => {
  for (const [lb, lw] of [["hard", "easy"], ["normal", "hard"], ["easy", "easy"]]) {
    const b = rvInit(); let turn = 1, passes = 0, plies = 0;
    while (passes < 2 && plies < 200) {
      const m = ai.pickReversiMove(b, turn, turn === 1 ? lb : lw);
      if (!m) { passes++; turn = turn === 1 ? 2 : 1; plies++; continue; }
      passes = 0;
      const f = flips(b, m[0], m[1], turn);
      assert.ok(f.length > 0, "非合法手");
      b[m[0]][m[1]] = turn; for (const [y, x] of f) b[y][x] = turn;
      turn = turn === 1 ? 2 : 1; plies++;
    }
    assert.ok(passes >= 2, `${lb} vs ${lw}: 終局しなかった`);
  }
});

test("リバーシ: つよい は よわい に 10 戦で 8 勝以上する", () => {
  let wins = 0;
  for (let g = 0; g < 10; g++) {
    const hardIs = g % 2 === 0 ? 1 : 2;
    const b = rvInit(); let turn = 1, passes = 0, plies = 0;
    while (passes < 2 && plies < 200) {
      const m = ai.pickReversiMove(b, turn, turn === hardIs ? "hard" : "easy");
      if (!m) { passes++; turn = turn === 1 ? 2 : 1; plies++; continue; }
      passes = 0;
      const f = flips(b, m[0], m[1], turn);
      b[m[0]][m[1]] = turn; for (const [y, x] of f) b[y][x] = turn;
      turn = turn === 1 ? 2 : 1; plies++;
    }
    const mine = b.flat().filter((v) => v === hardIs).length;
    const theirs = b.flat().filter((v) => v === (hardIs === 1 ? 2 : 1)).length;
    if (mine > theirs) wins++;
  }
  assert.ok(wins >= 8, `勝ち数 ${wins}/10`);
});

// ---------- 戦績 ----------
test("戦績: レベル計算は境界で正しく、負の XP でも壊れない", () => {
  const s = loadTs("src/lib/gameStats.ts");
  assert.equal(s.levelFromXp(0).level, 1);
  assert.equal(s.levelFromXp(49).level, 1);
  assert.equal(s.levelFromXp(50).level, 2);
  assert.equal(s.levelFromXp(199).level, 2);
  assert.equal(s.levelFromXp(200).level, 3);
  assert.equal(s.levelFromXp(-100).level, 1);
  const p = s.levelFromXp(125);
  assert.ok(p.progress >= 0 && p.progress <= 1);
});

test("戦績: 今日のゲームは同じ日なら常に同じで、候補外のゲームにならない", () => {
  const s = loadTs("src/lib/gameStats.ts");
  for (const d of ["2026-12-17", "2027-01-01", "2026-02-28"]) {
    assert.equal(s.dailyGame(d), s.dailyGame(d));
    assert.ok(s.DAILY_GAMES.includes(s.dailyGame(d)));
  }
  assert.equal(s.todayKey(new Date(2026, 0, 5)), "2026-01-05");
});

test("戦績: 勝敗・XP・連勝・記録が localStorage に正しく保存される", () => {
  const store = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
  };
  const s = loadTs("src/lib/gameStats.ts");
  const o1 = s.recordGameResult("tictactoe", "win");
  assert.ok(o1.xpGained >= 30);
  s.recordGameResult("tictactoe", "win");
  s.recordGameResult("tictactoe", "lose");
  const st = s.loadStats();
  assert.equal(st.games.tictactoe.played, 3);
  assert.equal(st.games.tictactoe.wins, 2);
  assert.equal(st.games.tictactoe.losses, 1);
  assert.equal(st.games.tictactoe.bestStreak, 2);
  assert.equal(st.games.tictactoe.streak, 0);
  // 記録: 初回は新記録演出なし、より良い値のみ更新
  const a = s.recordGameResult("memory", "win", { record: { key: "memory:easy:time", value: 30, lowerIsBetter: true } });
  assert.equal(a.newRecord, false);
  const b = s.recordGameResult("memory", "win", { record: { key: "memory:easy:time", value: 25, lowerIsBetter: true } });
  assert.equal(b.newRecord, true);
  s.recordGameResult("memory", "win", { record: { key: "memory:easy:time", value: 40, lowerIsBetter: true } });
  assert.equal(s.loadStats().records["memory:easy:time"], 25);
  // 壊れたデータでも落ちない
  store.set("xcord.gamestats.v1", "{not json");
  for (const k of [...store.keys()]) store.set(k, "{not json");
  assert.doesNotThrow(() => s.loadStats());
  delete globalThis.window;
});
