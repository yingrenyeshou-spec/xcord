// S-2911-NEW326〜331 の回帰テスト (2026-12-18)。
// 326 シェアストック復活リセット / 327 セーブステート設置物・ステージ状態 /
// 328 崖つかみで ledge 残留 / 329 作業台はスティーブごとに1個 /
// 330 SDI/ASDI アナログ比例 / 331 防いだ攻撃でアイテム落下抽選しない。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/loadTs.mjs";

const engine = loadTs("src/lib/fighterEngine.ts");
const engineSrc = readFileSync(new URL("../src/lib/fighterEngine.ts", import.meta.url), "utf8");
const EMPTY = engine.EMPTY_INPUT;

function teamMatch() {
  return engine.createMatch({
    stageId: "battlefield",
    stocks: 3,
    teamMode: true,
    players: [
      { name: "A", charId: "mario", team: 0 },
      { name: "B", charId: "mario", team: 0 },
      { name: "C", charId: "mario", team: 1 },
      { name: "D", charId: "mario", team: 1 },
    ],
  });
}

test("NEW326 シェアストック復活は通常復活と同じリセットを通り中央上空に出る", () => {
  const s = teamMatch();
  const borrower = s.fighters[1];
  borrower.stocks = 0;
  borrower.eliminated = true;
  borrower.staleQueue = [{ kind: "jab", frame: 1, shield: false }];
  borrower.shield = 20;
  borrower.ledgeGrabs = 5;
  borrower.ledgeRegrabs = 3;
  borrower.koGauge = 50;
  borrower.rebelGauge = 40;
  borrower.arsene = true;
  borrower.rage = true;
  borrower.samusCharge = 1;
  borrower.platformT = 2;
  borrower.sleepT = 1;
  borrower.jumpsLeft = 0;
  borrower.upBUsed = true;
  const ok = engine.shareStock(s, borrower.id);
  assert.equal(ok, true);
  assert.equal(borrower.stocks, 1);
  assert.deepEqual(borrower.staleQueue, []);
  assert.equal(borrower.shield, 100);
  assert.equal(borrower.ledgeGrabs, 0);
  assert.equal(borrower.ledgeRegrabs, 0);
  assert.equal(borrower.koGauge, 0);
  assert.equal(borrower.rebelGauge, 0);
  assert.equal(borrower.arsene, false);
  assert.equal(borrower.rage, false);
  assert.equal(borrower.samusCharge, 0);
  assert.equal(borrower.platformT, 0);
  assert.equal(borrower.sleepT, 0);
  assert.ok(borrower.jumpsLeft > 0);
  assert.equal(borrower.upBUsed, false);
  assert.equal(borrower.respawn, 1.0);
  // 主足場中央付近 (スポーンxではない)。
  const stage = engine.getStage(s.stageId);
  const main = stage.platforms.find((p) => !p.oneWay);
  const cx = borrower.x + borrower.w / 2;
  assert.ok(Math.abs(cx - (main.x + main.w / 2)) < 200, `cx=${cx}`);
});

test("NEW327 セーブステートは設置物・アイテム・ステージ状態も戻す", () => {
  const s = engine.createMatch({ stageId: "battlefield", p1Char: "steve", p2Char: "mario", training: true });
  s.steveBlocks.push({ x: 100, y: 100, w: 40, h: 40, hp: 8, material: "dirt", owner: 0, seq: 1 });
  s.crownItems.push({ x: 200, y: 200, vx: 0, vy: 0, ownerId: 1, t: 0 });
  s.windDir = 1;
  const snap = engine.createTrainingSnapshot(s);
  // 保存後に状況を変える。
  s.steveBlocks = [];
  s.crownItems = [];
  s.steveTnts.push({ x: 1, y: 1, fuseT: 1, owner: 0, vy: 0, grounded: true, plate: true, armed: false, dmgTaken: 0, byPlate: false, stepper: null });
  s.windDir = -1;
  s.explosions.push({ x: 0, y: 0, t: 0, blastRadius: 50, ownerId: 1 });
  engine.applyTrainingSnapshot(s, snap);
  assert.equal(s.steveBlocks.length, 1);
  assert.equal(s.crownItems.length, 1);
  assert.equal(s.steveTnts.length, 0);
  assert.equal(s.explosions.length, 0);
  assert.equal(s.windDir, 1);
  assert.equal(s.steveBenches.length, 1);
  // 旧スナップショット (extra なし) も読める。
  const old = { fightTime: s.fightTime, frame: s.frame, fighters: snap.fighters, projectiles: [] };
  engine.applyTrainingSnapshot(s, old);
});

test("NEW328 崖ぶら下がりの相手をつかむと ledge が解除される", () => {
  assert.ok(engineSrc.includes("clearLedgeOnGrab(victim);"));
  // 通常つかみ・コマンドつかみの両経路で呼ぶ。
  assert.equal(engineSrc.split("clearLedgeOnGrab(victim);").length - 1, 2);
  assert.ok(engineSrc.includes("victim.ledge = null;"));
});

test("NEW329 作業台はスティーブごとに1個で相手の召喚に消されない", () => {
  const s = engine.createMatch({ stageId: "battlefield", stocks: 3, p1Char: "steve", p2Char: "steve" });
  assert.equal(s.steveBenches.length, 2);
  assert.deepEqual(s.steveBenches.map((b) => b.owner).sort(), [0, 1]);
  // クラフト判定は自分の作業台だけを見る。
  assert.ok(engineSrc.includes("state.steveBenches.find((x) => x.owner === state.fighters.indexOf(f))"));
  // 旧単一フィールドは残っていない。
  assert.ok(!/state\.steveBench[^eR]/.test(engineSrc));
  assert.ok(!engineSrc.includes("state.steveBench ="));
  assert.ok(!/state\.steveBenchRespawn[^s]/.test(engineSrc));
});

test("NEW330 SDI/ASDI はアナログ倒し量に比例する", () => {
  assert.ok(engineSrc.includes("function sdiAnalogMag(input: FighterInput): number"));
  assert.ok(engineSrc.includes("* sdiAnalogMag(input)"));
  assert.ok(engineSrc.includes("* analogMag"));
  // シャッフル some=軸0.5 / lots=軸1.0 の差が量に出る前提。
  assert.ok(engineSrc.includes('const axis = shuffle === "lots" ? 1 : 0.5;'));
});

test("NEW331 アイテム落下抽選はダメージが入る経路でのみ行う", () => {
  // applyHit 入口の無条件抽選は消えている。
  assert.ok(!engineSrc.includes("const itemDropChance"));
  const calls = engineSrc.split("rollHeldItemDrop(state, victim, o.damage)").length - 1;
  // 反逆の守り・ひるみなし・アーマー3経路・埋め・クランプル・主経路・腹アーマー。
  assert.ok(calls >= 8, `calls=${calls}`);
  // シールド・パリィ分岐内では呼ばない (分岐の前後に抽選がないことは
  // 入口抽選の削除で担保。ここでは分岐内に文字列が無いことを確認)。
  const shieldBlock = engineSrc.slice(engineSrc.indexOf("if (victimShielding) {"), engineSrc.indexOf("if (victim.parryWindow > 0"));
  assert.ok(!shieldBlock.includes("rollHeldItemDrop"));
  const parryBlock = engineSrc.slice(engineSrc.indexOf("if (victim.parryWindow > 0"), engineSrc.indexOf("if (o.bubbleOnly) return;"));
  assert.ok(!parryBlock.includes("rollHeldItemDrop"));
});
