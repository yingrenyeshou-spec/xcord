// C-2906-NEW561〜568 サムス通常技の回帰テスト (2026-12-18)。
// 561 横強角度+1%全ゾーン / 562 横スマ先端KB / 563 下スマ前tip誤り /
// 564 空N前判定窓 / 565 空上窓 / 566 ダッシュ攻撃group /
// 567 Zエア空振り総59F / 568 Zエア角度45° (KB・リーチは未確認で保留)。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/loadTs.mjs";

const chars = loadTs("src/lib/fighterCharacters.ts");
const engine = readFileSync(new URL("../src/lib/fighterEngine.ts", import.meta.url), "utf8");
const moves = chars.CHARACTERS.samus.moves;

test("NEW561 横強は角度付きで全ゾーン+1% (根元9/中間10/先端11)", () => {
  const d = moves.ftilt;
  assert.equal(d.rootDamage, 8);
  assert.equal(d.damage, 9);
  assert.equal(d.tip, 10);
  assert.equal(d.angleRootDamage, 9);
  assert.equal(d.angleUpDamage, 10);
  assert.equal(d.angleDownDamage, 10);
  assert.equal(d.angleTip, 11);
  // エンジン側で根元ゾーンも解決する。
  assert.ok(engine.includes("d.angleRootDamage ?? d.rootDamage"));
});

test("NEW562 横スマ先端は遠判定KB 239/6.04", () => {
  const d = moves.fsmash;
  assert.equal(d.damage, 12);
  assert.equal(d.tip, 14);
  assert.equal(d.tipBaseKb, 239);
  assert.equal(d.tipGrowthKb, 6.04);
});

test("NEW563 下スマ前判定にtipはなく前10%/後ろ12%", () => {
  const d = moves.dsmash;
  assert.equal(d.damage, 10);
  assert.equal(d.tip, undefined);
  assert.equal(d.backDamage, 12);
});

test("NEW564 空N前判定はF8-11のみ (hitWindow)、後ろはF14-22", () => {
  const d = moves.nair;
  assert.deepEqual(d.hitWindow, [8 / 60, 12 / 60]);
  assert.deepEqual(d.backFrames, [13, 21]); // zoneFrame = 実F14-22
});

test("NEW565 空上は初段F5のみ・多段F7/10/13各1F・〆F16-17、合計10.9%", () => {
  const hits = moves.uair.hits;
  assert.deepEqual(
    hits.map((h) => [h.startupF, h.activeF]),
    [[5, 1], [7, 1], [10, 1], [13, 1], [16, 2]],
  );
  assert.equal(moves.uair.damage, 10.9);
});

test("NEW566 ダッシュ攻撃クリーン/後半は同一group", () => {
  const hits = moves.dash.hits;
  assert.equal(hits.length, 2);
  assert.ok(hits[0].group);
  assert.equal(hits[0].group, hits[1].group);
});

test("NEW567 Zエア空振りは30F+29F=総59Fで行動可能", () => {
  assert.ok(engine.includes("C-2906-NEW567"));
  assert.ok(engine.includes("const whiffF = 29;"));
});

test("NEW568 Zエア両段の角度は45°", () => {
  assert.ok(engine.includes(
    "d.hits = [{ damage: 2.5, startupF: 8, activeF: 8, shieldBonus: 1, angleDeg: 45 }, { damage: 4.0, startupF: 16, activeF: 4, shieldBonus: 1, angleDeg: 45 }];",
  ));
});
