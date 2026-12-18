// S-2911-NEW320〜325 の回帰テスト (2026-12-18)。
// 320 名前プロフィール個人キー / 321 大型モード中スーパーサドンデス復活 /
// 322 ボーナス敗北 / 323 FP味方被ダメ / 324 ホンキ度0.1刻み /
// 325 トーナメントCPUレベル設定。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/loadTs.mjs";

const modes = loadTs("src/components/games/FighterModes.tsx", {
  "@/lib/fighterEngine": { getStage: () => ({ name: "戦場" }) },
});
const game = readFileSync(new URL("../src/components/games/FighterGame.tsx", import.meta.url), "utf8");
const modesSrc = readFileSync(new URL("../src/components/games/FighterModes.tsx", import.meta.url), "utf8");

test("NEW322 ボーナス敗北は失敗・コンティニューにならず次へ進む", () => {
  const route = modes.classicRoute("mario", ["battlefield", "final", "smashville"]);
  const bonusIdx = route.findIndex((r) => r.bonus);
  assert.ok(bonusIdx > 0);
  const s = { ...modes.newClassic(route, "mario", 2.5), idx: bonusIdx };
  const after = modes.advanceClassic(s, false);
  assert.equal(after.failed, false);
  assert.equal(after.idx, bonusIdx + 1);
  assert.equal(after.intensity, 2.5); // ホンキ度は変わらない
  assert.equal(after.continues, 0);
  // 通常戦の敗北は従来通り失敗。
  const normal = modes.advanceClassic({ ...s, idx: 0 }, false);
  assert.equal(normal.failed, true);
  // ボーナス勝利は従来通り +0.1 で進む。
  const won = modes.advanceClassic(s, true, 0);
  assert.equal(won.idx, bonusIdx + 1);
  assert.equal(won.intensity, 2.6);
});

test("NEW324 ホンキ度開始値は0.1刻みを保持しUIも0.1刻み", () => {
  const route = modes.classicRoute("mario", ["battlefield"]);
  assert.equal(modes.newClassic(route, "mario", 2.3).intensity, 2.3);
  assert.equal(modes.newClassic(route, "mario", 0.1).intensity, 0.1);
  assert.equal(modes.newClassic(route, "mario", 9).intensity, 5);
  assert.ok(modesSrc.includes('step={0.1}'));
  assert.ok(modesSrc.includes("ホンキ度を0.1上げる"));
});

test("NEW325 トーナメントCPUレベルを設定でき entrant に反映される", () => {
  assert.ok(modesSrc.includes("tourneyCpuLevel"));
  assert.ok(modesSrc.includes("おまかせ"));
  assert.ok(game.includes("level: tourneyCpuLevel > 0 ? tourneyCpuLevel : 3 + (i % 4)"));
  assert.ok(game.includes("onTourneyCpuLevel"));
});

test("NEW321 大型モード中はルールセットでもスーパーサドンデス・味方攻撃が復活しない", () => {
  assert.ok(game.includes("const effSuperSudden = bigFixed ? false : superSudden;"));
  assert.ok(game.includes("const effTeamAttack = bigFixed ? false : teamAttack;"));
  assert.ok(game.includes("superSudden: effSuperSudden,"));
  assert.ok(game.includes("teamAttack: effTeamMode && effTeamAttack,"));
  assert.ok(game.includes('setSuperSudden(bigMode !== "off" ? false : r.superSudden)'));
  // 生の superSudden を createMatch へ直接渡す箇所が残っていない。
  assert.ok(!/^\s+superSudden,$/m.test(game));
});

test("NEW323 FPの被ダメージはFPスロットだけに掛かり味方プレイヤーに掛からない", () => {
  assert.ok(game.includes("fighterDamageTakenMult: [1, fpDefMult(fp.level), 1, 1]"));
  assert.ok(game.includes("fighterBalance: [0, atkStep, 0, 0]"));
  assert.ok(game.includes("fighterDamageTakenMult: [1, fpDefMult(fp.level)]"));
  // 相手火力を下げる旧近似 (defStep) は残っていない。
  assert.ok(!game.includes("defStep"));
  // 倍率そのもの: Lv50 で軽減、Lv1 で増加。
  assert.ok(modes.fpDefMult(50) < 0.8);
  assert.ok(modes.fpDefMult(1) > 1.1);
});

test("NEW320 名前プロフィールは個人のキー配置だけを保存・適用・書き戻す", () => {
  assert.ok(game.includes("type ProfileKeys = { solo: KeyMap; vs: KeyMap; cstick: CStickConfig };"));
  // 全体保存・相手スロット適用の旧経路が残っていない。
  assert.ok(!game.includes("prof.keyConfig"));
  assert.ok(!game.includes("keyConfig: structuredClone(keyConfigRef.current)"));
  assert.ok(!game.includes("writeBackProfile({ keyConfig"));
  // 適用は個人の vs 配置を入れる (P1/P2 どちらでも)。
  assert.ok(game.includes("p1: structuredClone(prof.keys.vs)"));
  assert.ok(game.includes("p2: structuredClone(prof.keys.vs)"));
  // 書き戻しは編集スロットのみ。
  assert.ok(game.includes("const writeBackKeys ="));
  assert.ok(game.includes("updateKeyConfigRef.current(next, false, rb.scope)"));
  // 旧形式データの移行がある。
  assert.ok(game.includes("p2Custom && !p1Custom ? legacy.p2 : legacy.p1"));
});
