import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./helpers/loadTs.mjs";

// 2026-12-18 武器・建築スペック是正（Fortnite Wiki裏取り）の数値固定。
const c = loadTs("src/lib/fortniteCombat.ts");
const b = loadTs("src/lib/fortniteBuild.ts");
const w = (id) => c.getWeapon(id);

test("SCAR = AR high tier: damage 35/36, reload 2.38/2.25", () => {
  assert.equal(w("ar-scar-epic").damage, 35);
  assert.equal(w("ar-scar-legendary").damage, 36);
  assert.equal(w("ar-scar-epic").damage, w("ar-epic").damage);
  assert.equal(w("ar-scar-legendary").damage, w("ar-legendary").damage);
  assert.equal(w("ar-scar-epic").reloadTime, 2.38);
  assert.equal(w("ar-scar-legendary").reloadTime, 2.25);
});

test("pump shotgun headshot multiplier 2.0 all rarities", () => {
  for (const r of ["common", "uncommon", "rare", "epic", "legendary"]) {
    assert.equal(w(`shotgun-${r}`).headshotMult, 2.0, r);
  }
});

test("tactical shotgun: fireRate 1.5, mag 8, full-auto", () => {
  for (const r of ["uncommon", "rare", "epic"]) {
    const d = w(`shotgun-tactical-${r}`);
    assert.equal(d.fireRate, 1.5, r);
    assert.equal(d.magSize, 8, r);
    assert.equal(d.auto, true, r);
  }
});

test("bolt sniper fireRate 0.75", () => {
  for (const r of ["rare", "epic", "legendary"]) {
    assert.equal(w(`sniper-${r}`).fireRate, 0.75, r);
  }
});

test("semi-auto sniper: 101/100/105, fireRate 1.2, HS 2.5, mag 10", () => {
  assert.equal(w("sniper-semi-rare").damage, 101);
  assert.equal(w("sniper-semi-epic").damage, 100);
  assert.equal(w("sniper-semi-legendary").damage, 105);
  for (const r of ["rare", "epic", "legendary"]) {
    const d = w(`sniper-semi-${r}`);
    assert.equal(d.fireRate, 1.2, r);
    assert.equal(d.headshotMult, 2.5, r);
    assert.equal(d.magSize, 10, r);
  }
});

test("heavy AR magazine 25", () => {
  for (const r of ["rare", "epic", "legendary"]) {
    assert.equal(w(`ar-heavy-${r}`).magSize, 25, r);
  }
});

test("building pieces start below max HP and ramp up", () => {
  assert.deepEqual(b.pieceHpFor("wall", "wood"), { initial: 90, max: 150 });
  assert.deepEqual(b.pieceHpFor("wall", "brick"), { initial: 99, max: 300 });
  assert.deepEqual(b.pieceHpFor("wall", "metal"), { initial: 110, max: 500 });
  for (const t of ["stair", "floor", "roof"]) {
    assert.deepEqual(b.pieceHpFor(t, "wood"), { initial: 84, max: 140 }, t);
    assert.deepEqual(b.pieceHpFor(t, "brick"), { initial: 93, max: 280 }, t);
    assert.deepEqual(b.pieceHpFor(t, "metal"), { initial: 101, max: 460 }, t);
  }
  assert.equal(b.PIECE_HP_RAMP_PER_SEC, 16);
  // 形成期間内だけ回復し、最大HPで止まる
  const state = {
    time: 10,
    pieces: [
      { type: "wall", material: "wood", hp: 90, maxHp: 150, placedAt: 10, pending: false },
      { type: "wall", material: "wood", hp: 100, maxHp: 150, placedAt: 0, pending: false },
    ],
  };
  b.stepPieceHpRamp(state, 1);
  assert.equal(state.pieces[0].hp, 106);
  assert.equal(state.pieces[1].hp, 100); // 形成期間（3.75秒）経過後は回復しない
});
