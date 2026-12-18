// キングクルール仕様検証 (2026-12-18): 空上KB換算 / 王冠ダメージ3状態 / 大砲弾速。
// - 空上: 早14% BKB84/KBG60・遅10% BKB85/KBG52 (6.0.0後。KHの85/56は旧値)。
//   比率法 growthKb=7.555*(0.1+d/20)*KBG/100,
//   baseKb=5.65*(18*KBG/100+BKB)-1.05*d*growthKb が実装値と一致すること。
// - 王冠: 往路9% / 復路7% / アイテム基礎6.0% (投げ実ダメージは本家式
//   6.0-0.4+速度*1.5。前投げ660px/sで約7.37%)。
// - 大砲: 弾速700px/sは設計値 (出典は「終点の3/4を減速しながら約2秒」のみ)。
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./helpers/loadTs.mjs";

const E = loadTs("src/lib/fighterEngine.ts");
const C = loadTs("src/lib/fighterCharacters.ts");
const K = C.CHARACTERS.krool;
const STEP = 1000 / 120;
const I = (o = {}) => ({ ...E.EMPTY_INPUT, ...o });

function newMatch() {
  const m = E.createMatch({ stageId: "battlefield", p1Char: "krool", p2Char: "mario", stocks: 3, timeLimit: 999 });
  m.fighters[1].isCpu = false;
  for (let i = 0; i < 480; i++) E.stepMatch(m, STEP, [E.EMPTY_INPUT, E.EMPTY_INPUT]);
  return m;
}

test("空上KB換算: 比率法が実装482/3.63・508/2.36と一致", () => {
  const conv = (d, bkb, kbg) => {
    const g = 7.555 * (0.1 + d / 20) * (kbg / 100);
    const b = 5.65 * (18 * (kbg / 100) + bkb) - 1.05 * d * g;
    return [Math.round(b), Math.round(g * 100) / 100];
  };
  assert.deepEqual(conv(14, 84, 60), [482, 3.63]);
  assert.deepEqual(conv(10, 85, 52), [508, 2.36]);
  assert.deepEqual(
    K.moves.uair.hits.map((h) => [h.damage, h.baseKb, h.growthKb, h.angleDeg]),
    [[14, 482, 3.63, 85], [10, 508, 2.36, 85]],
  );
});

test("王冠: 往路9%・復路7%で受け取ると頭に戻る", () => {
  const m = newMatch();
  const seen = new Map();
  for (let i = 0; i < 400; i++) {
    E.stepMatch(m, STEP, [i < 2 ? I({ special: true, right: true }) : E.EMPTY_INPUT, E.EMPTY_INPUT]);
    const p = m.projectiles.find((p) => p.kind === "crown");
    if (p) seen.set(p.returning ? "return" : "out", p.damage);
  }
  assert.equal(seen.get("out"), 9);
  assert.equal(seen.get("return"), 7);
  assert.equal(m.fighters[0].crown, "head");
});

test("王冠アイテム: 基礎6.0%・前投げ実ダメージは本家式で約7.37%", () => {
  const m = newMatch();
  m.fighters[1].heldCrownOf = m.fighters[0].id;
  let thrown = null;
  for (let i = 0; i < 200 && !thrown; i++) {
    E.stepMatch(m, STEP, [E.EMPTY_INPUT, i < 2 ? I({ attack: true, right: true }) : E.EMPTY_INPUT]);
    thrown = m.projectiles.find((p) => p.kind === "crown") ?? null;
  }
  assert.ok(thrown);
  // 6.0 - 0.4 + (660/60/(112/12)) * 1.5 = 7.367857...
  assert.ok(Math.abs(thrown.damage - 7.367857142857143) < 0.001, `dmg=${thrown.damage}`);
});

test("大砲: 発生25F・全体65F・弾速700は設計値として固定", () => {
  const n = K.specials.neutral;
  assert.equal(Math.round(n.startup * 60), 25);
  assert.equal(Math.round((n.startup + n.active + n.recovery) * 60), 65);
  assert.equal(n.projSpeed, 700);
  assert.equal(n.damage, 13);
});
