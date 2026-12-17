// M-40（タッチスプリント前方向判定・方式3択）と
// M-41（近接・ツルハシのエイムアシスト距離）の回帰テスト。
// 2026-12-17 21:02巡フォートナイトスイープ対応。純関数だけ対象。
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./helpers/loadTs.mjs";

const S = loadTs("src/lib/fortniteSettings.ts");

test("M-40: 前への倒し切りだけスプリントになる", () => {
  assert.equal(S.touchStickSprint("both", 0, 1, 0.92), true); // 前
  assert.equal(S.touchStickSprint("both", 0.71, 0.71, 0.92), true); // 右前45°
  assert.equal(S.touchStickSprint("both", 1, 0, 0.92), false); // 横
  assert.equal(S.touchStickSprint("both", -1, 0, 0.92), false); // 左
  assert.equal(S.touchStickSprint("both", 0, -1, 0.92), false); // 後ろ
  assert.equal(S.touchStickSprint("both", 0.71, -0.71, 0.92), false); // 右後ろ
  assert.equal(S.touchStickSprint("both", 0, 0.5, 0.92), false); // しきい値未満
  assert.equal(S.touchStickSprint("both", 0, 0.92, 0.92), false); // ちょうどは超えていない
});

test("M-40: 方式 off はスティックで走らない、replace は走る", () => {
  assert.equal(S.touchStickSprint("off", 0, 1, 0.92), false);
  assert.equal(S.touchStickSprint("replace", 0, 1, 0.92), true);
  assert.equal(S.DEFAULT_FORTNITE_SETTINGS.touchSprintMode, "both");
});

test("M-41: 近接・ツルハシは6m、銃は60mまで", () => {
  assert.equal(S.aimAssistMaxDistM(true), 6);
  assert.equal(S.aimAssistMaxDistM(false), 60);
  assert.equal(S.aimAssistParamsFor({ aimAssistStrength: 100 }).enabled, true);
  assert.equal(S.aimAssistParamsFor({ aimAssistStrength: 0 }).enabled, false);
});
