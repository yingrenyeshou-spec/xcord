// V-2911-NEW352〜356 の回帰テスト (2026-12-18)。
// 352 待機モーション不規則間隔・10キャラ分岐 / 353 ソードビーム反転 /
// 354 トロッコのレール跡 / 355 ストーン形態のエンジン同期 /
// 356 終点星雲の matchSeed 同期。描画側はソース文字列で確認する。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/loadTs.mjs";

const E = loadTs("src/lib/fighterEngine.ts");
const game = readFileSync(new URL("../src/components/games/FighterGame.tsx", import.meta.url), "utf8");
const online = readFileSync(new URL("../src/components/games/FighterOnline.tsx", import.meta.url), "utf8");

const idle = () => ({ left: false, right: false, up: false, down: false, jump: false, attack: false, special: false, shield: false, grab: false, taunt: false });

function runKirbyStone(seed) {
  const m = E.createMatch({ stageId: "battlefield", p1Char: "kirby", p2Char: "mario", stocks: 3, matchSeed: seed });
  m.countdown = 0;
  const forms = [];
  for (let round = 0; round < 4; round++) {
    // 下B (down + special) を1フレームだけ押す
    E.stepMatch(m, 1000 / 60, [{ ...idle(), down: true, special: true }, idle()], 1);
    forms.push(m.fighters[0].stoneForm);
    for (let t = 0; t < 240; t++) E.stepMatch(m, 1000 / 60, [idle(), idle()], 1);
  }
  return { forms, count: m.fighters[0].stoneCount };
}

test("NEW355 ストーン形態は matchSeed から決定的 (同じ試合=同じ形態列)", () => {
  const a = runKirbyStone(4242);
  const b = runKirbyStone(4242);
  assert.deepEqual(a.forms, b.forms);
  assert.equal(a.count, 4);
  for (const f of a.forms) assert.ok(f >= 0 && f <= 5);
  // 描画側のクライアント抽選は残っていない
  assert.ok(!game.includes("kirbyStoneFormById") && !online.includes("kirbyStoneFormById"));
  assert.ok(game.includes("f.stoneForm") && online.includes("f.stoneForm"));
});

test("NEW354 トロッコがレールの跡を残し加速区間を記録する", () => {
  const m = E.createMatch({ stageId: "battlefield", p1Char: "steve", p2Char: "mario", stocks: 3, matchSeed: 77 });
  m.countdown = 0;
  // 横B でトロッコ (初期素材: 金0なので通常。金とレッドストーンを足して加速版に)
  m.fighters[0].steveMats.gold = 5;
  m.fighters[0].steveMats.redstone = 5;
  E.stepMatch(m, 1000 / 60, [{ ...idle(), right: true, special: true }, idle()], 1);
  let cart = null;
  for (let t = 0; t < 180; t++) {
    E.stepMatch(m, 1000 / 60, [{ ...idle(), right: true }, idle()], 1);
    if (m.steveCarts[0]) cart = m.steveCarts[0];
  }
  assert.ok(cart, "トロッコが出ている");
  assert.ok(Array.isArray(cart.railTrail) && cart.railTrail.length >= 9, `railTrail=${cart.railTrail?.length}`);
  assert.equal(cart.railTrail.length % 3, 0);
  assert.ok(cart.railTrail.some((v, i) => i % 3 === 2 && v === 1), "加速区間が記録されている");
  assert.ok(game.includes("railTrail") && online.includes("railTrail"));
});

test("NEW352 待機モーションは不規則間隔で10キャラ分岐がある", () => {
  for (const src of [game, online]) {
    assert.ok(!src.includes("const cycle = (t + f.id * 1.7) % 5;"));
    assert.ok(src.includes("idleStart"));
    for (const c of ["samus", "yoshi", "fox", "falcon", "marth", "chrom", "rob", "littlemac", "joker", "sephiroth"]) {
      assert.ok(src.includes(`f.charId === "${c}"`), c);
    }
  }
});

test("NEW353 リンクのソードビーム弧が進行方向で反転する", () => {
  for (const src of [game, online]) {
    assert.ok(!src.includes("ctx.arc(p.x, p.y, p.radius + 8, -0.9, 0.9);"));
    assert.ok(src.includes("dir > 0 ? -0.9 : Math.PI - 0.9"));
  }
});

test("NEW356 終点星雲は matchSeed から決まる", () => {
  for (const src of [game, online]) {
    assert.ok(src.includes("backdropInfoReuse.nebulaStart = ((m.matchSeed % 3) + 3) % 3 * 30;"));
    assert.ok(src.includes("info?.nebulaStart ?? FINAL_NEBULA_START"));
  }
});
