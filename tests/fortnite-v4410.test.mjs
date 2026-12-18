import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/loadTs.mjs";

const v = loadTs("src/lib/fortniteV4410.ts");

test("C-60 weapon balance: 6 weapons, post-balance values confirmed", () => {
  assert.equal(v.WEAPON_BALANCE_V4410.length, 6);
  assert.ok(v.WEAPON_BALANCE_V4410.every((w) => w.changes.length > 0));
  const byName = Object.fromEntries(v.WEAPON_BALANCE_V4410.map((w) => [w.name, w]));
  assert.deepEqual(byName["Striker AR"].values.damageByRarity, [19, 20, 21, 22, 23]);
  assert.equal(byName["Striker AR"].values.infiniteDamage, 25);
  assert.equal(byName["Stampede SMG"].values.fireRatePerSec, 14);
  assert.deepEqual(byName["Crown Holder AR"].values.damageByRarity, [32, 33, 35, 37, 39]);
  assert.deepEqual(byName["Wall Warden DMR"].values.damageByRarity, [52, 55, 58, 61]);
  assert.equal(byName["Knock Tally Shotgun"].values.infiniteDamage, 37.8);
  // Shatterpoint は精度向上のみで数値未確認
  assert.equal(byName["Shatterpoint Shotgun"].values, null);
});

test("C-63 Heisted Breacher + K-102 Festive Firepower values", () => {
  assert.equal(v.HEISTED_BREACHER_SHOTGUN_V4410.damage, 110);
  assert.equal(v.HEISTED_BREACHER_SHOTGUN_V4410.structureDamage, 600);
  assert.equal(v.FESTIVE_FIREPOWER_V4410.hailstorm.damage, 21);
  assert.equal(v.FESTIVE_FIREPOWER_V4410.hailstorm.magazine, 40);
  assert.equal(v.FESTIVE_FIREPOWER_V4410.chompingTreelights.structureDamage, 420);
  // K-102補遺：レア度・投入モード判明、数値は未確認のまま
  assert.equal(v.FESTIVE_FIREPOWER_V4410.blizzardGrenade.rarity, "rare");
  assert.deepEqual(v.FESTIVE_FIREPOWER_V4410.blizzardGrenade.modes, ["BR", "Blitz"]);
  assert.equal(v.FESTIVE_FIREPOWER_V4410.blizzardGrenade.values, null);
  assert.deepEqual(v.FESTIVE_FIREPOWER_V4410.toyCar.rarities, ["rare", "infinite"]);
  assert.deepEqual(v.FESTIVE_FIREPOWER_V4410.toyCar.modes, ["BR", "Zero Build"]);
  assert.equal(v.FESTIVE_FIREPOWER_V4410.toyCar.values, null);
  assert.deepEqual(v.FESTIVE_FIREPOWER_V4410.hailstorm.modesByRarity.common, ["BR"]);
  assert.deepEqual(v.FESTIVE_FIREPOWER_V4410.hailstorm.modesByRarity.infinite, ["BR", "Zero Build"]);
  assert.equal(v.FESTIVE_FIREPOWER_V4410.chompingTreelights.rarity, "epic");
  assert.equal(v.FESTIVE_FIREPOWER_V4410.holidayPresents.rarity, "legendary");
  assert.equal(v.FESTIVE_FIREPOWER_V4410.infiniteAnchor.rarity, "legendary");
});

test("C-61 bosses: 4 incl Post Malone with unconfirmed poi/hp/drop", () => {
  assert.equal(v.BOSSES_V4410.length, 4);
  const pm = v.BOSSES_V4410.find((b) => b.name === "Post Malone");
  assert.ok(pm);
  assert.equal(pm.poi, null);
  assert.equal(pm.hp, null);
  assert.equal(pm.drop, null);
});

test("C-62 infinite royale: shield cap +25, boost levels 1/3/5/7/9", () => {
  assert.equal(v.INFINITE_ROYALE_V4410.shieldCapBonus, 25);
  assert.equal(v.INFINITE_ROYALE_V4410.showdownMaxInfinite, 30);
  for (const lv of [1, 3, 5, 7, 9]) assert.equal(v.shieldBoostAtRunLevel(lv), true);
  for (const lv of [2, 4, 6, 8, 10]) assert.equal(v.shieldBoostAtRunLevel(lv), false);
});

test("D-66 sprites: 4 kinds, rarity/values unconfirmed, frozen from Dec 24 JST", () => {
  assert.deepEqual(v.SPRITES_V4410.map((s) => s.name), ["Pepp", "Chiri", "Snowbud", "Glitch"]);
  assert.ok(v.SPRITES_V4410.every((s) => s.rarity === null && s.values === null));
  // JST 2026-12-24 00:00 = UTC 2026-12-23 15:00
  assert.equal(v.isFrozenSpriteAvailable(new Date("2026-12-23T15:00:00Z")), true);
  assert.equal(v.isFrozenSpriteAvailable(new Date("2026-12-23T14:59:00Z")), false);
});

test("D-67 throwable present is wired into engine loot + splash", () => {
  const engine = readFileSync(new URL("../src/lib/fortniteEngine.ts", import.meta.url), "utf8");
  assert.ok(engine.includes('"present"'));
  assert.ok(engine.includes('kind === "present"'));
  const combat = readFileSync(new URL("../src/lib/fortniteCombat.ts", import.meta.url), "utf8");
  assert.ok(combat.includes('id: "present"'));
  assert.equal(v.THROWABLE_PRESENT.contentsConfirmed, false);
});

test("C-64 loot rarity redistribution: normal chest legendary suppressed, rare chest shifted", () => {
  const n = v.CHEST_WEAPON_RARITY_WEIGHTS_V4410.normal;
  const r = v.CHEST_WEAPON_RARITY_WEIGHTS_V4410.rare;
  const f = v.FLOOR_RARITY_WEIGHTS_V4410;
  assert.equal(n.uncommon + n.rare + n.epic + n.legendary, 100);
  assert.equal(r.rare + r.epic + r.legendary, 100);
  assert.equal(f.common + f.uncommon + f.rare + f.epic + f.legendary, 100);
  // 通常宝箱Legendaryは合計1%未満（10種で1種あたり<0.1%）。旧15%から抑制。
  assert.ok(n.legendary < 1);
  assert.ok(n.epic < 20);
  // レア宝箱はLegendary 20%（旧50%）、Epic中心、Rareも出る。
  assert.equal(r.legendary, 20);
  assert.ok(r.epic > r.rare && r.rare > r.legendary);
  // 床ルートLegendaryも1%まで抑制（旧3%）。
  assert.equal(f.legendary, 1);
  // 本家の合計%は未確認のまま記録する。
  assert.equal(v.LOOT_RARITY_V4410.totalsConfirmed, false);
  assert.equal(v.LOOT_RARITY_V4410.confirmedPerWeaponPct.normalChestLegendaryMax, 0.1);
  // エンジンが重みを使う（旧固定抽選が残っていない）。
  const engine = readFileSync(new URL("../src/lib/fortniteEngine.ts", import.meta.url), "utf8");
  assert.ok(engine.includes("CHEST_WEAPON_RARITY_WEIGHTS_V4410"));
  assert.ok(engine.includes("FLOOR_RARITY_WEIGHTS_V4410"));
  assert.ok(!engine.includes('if (rare) return rng() < 0.5 ? "epic" : "legendary"'));
});
