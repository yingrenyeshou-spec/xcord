// C-2906-NEW569〜577 ヨッシー/カービィ通常技の回帰テスト (2026-12-18)。
// 569 カービィ地上5技角度 / 570 弱連段角度 / 571 横強角度付き同値配線 /
// 572 下強転倒率 / 573・574 減衰hits group / 575 ヨッシー空後・空下段別KB /
// 576 ヨッシー空下着地KB / 577 判定サイズは出典未確認のため保留 (対象外)。
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./helpers/loadTs.mjs";

const chars = loadTs("src/lib/fighterCharacters.ts");
const K = chars.CHARACTERS.kirby;
const Y = chars.CHARACTERS.yoshi;

test("NEW569 カービィ地上5技に本家角度 (上強100→88/下強361/横スマ361→60/上スマ75/88/50/下スマ29)", () => {
  assert.equal(K.moves.utilt.angleDeg, 100);
  assert.deepEqual(K.moves.utilt.angleFalloff, [{ angleDeg: 88, fromF: 5 }]);
  assert.equal(K.moves.utilt.baseKb, 285);
  assert.equal(K.moves.dtilt.angleDeg, 361);
  assert.equal(K.moves.fsmash.angleDeg, 361);
  assert.deepEqual(K.moves.fsmash.angleFalloff, [{ angleDeg: 60, fromF: 15 }]);
  assert.equal(K.moves.fsmash.baseKb, 181);
  assert.deepEqual(K.moves.usmash.hits.map((h) => h.angleDeg), [75, 88, 50]);
  assert.equal(K.moves.usmash.hits[0].baseKb, 204);
  assert.ok(K.moves.dsmash.hits.every((h) => h.angleDeg === 29));
});

test("NEW570 カービィ・ヨッシー弱連段は全段361°", () => {
  assert.ok(K.jabChain.stages.every((s) => s.angleDeg === 361));
  assert.ok(Y.jabChain.stages.every((s) => s.angleDeg === 361));
});

test("NEW571 カービィ横強は角度付きでも根元8%/先端7%を明示", () => {
  assert.equal(K.moves.ftilt.angleUpDamage, 8);
  assert.equal(K.moves.ftilt.angleDownDamage, 8);
  assert.equal(K.moves.ftilt.angleTip, 7);
});

test("NEW572 カービィ下強の転倒率は37% (基礎7+追加30)", () => {
  assert.equal(K.moves.dtilt.tripChance, 0.37);
});

test("NEW573 カービィ減衰hitsは技ごとに同一group", () => {
  for (const kind of ["dash", "usmash", "dsmash", "nair", "bair"]) {
    const groups = new Set(K.moves[kind].hits.map((h) => h.group));
    assert.equal(groups.size, 1, kind);
    assert.ok([...groups][0], kind);
  }
});

test("NEW574 ヨッシーDA前半/後半は同一group", () => {
  const hits = Y.moves.dash.hits;
  assert.ok(hits[0].group);
  assert.equal(hits[0].group, hits[1].group);
});

test("NEW575 ヨッシー空後運び段207/2.08・空下〆483/3.25", () => {
  assert.deepEqual(Y.moves.bair.hits.slice(0, 2).map((h) => [h.baseKb, h.growthKb]), [[207, 2.08], [207, 2.08]]);
  const last = Y.moves.dair.hits.at(-1);
  assert.deepEqual([last.baseKb, last.growthKb], [483, 3.25]);
});

test("NEW576 ヨッシー空下着地1%は468/1.13を明示", () => {
  assert.equal(Y.moves.dair.landingHit.baseKb, 468);
  assert.equal(Y.moves.dair.landingHit.growthKb, 1.13);
});
