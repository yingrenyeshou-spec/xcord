// O-NEW198 (入力刻みの片道遅延補正) と O-NEW201 クライアント側
// (リプレイの timeBattle / handicaps / underdogBoost / isCpu 復元) の
// 回帰テスト。純関数だけを対象にする (fighterNet.ts の配線は対象外)。
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./helpers/loadTs.mjs";

const P = loadTs("src/lib/fighterPredict.ts");
const R = loadTs("src/lib/fighterInputReplay.ts");

test("O-NEW198: 片道補正の目標は RTT/2・上限100ms・未計測は null", () => {
  assert.equal(P.oneWayCorrectionTargetMs(100), 50);
  assert.equal(P.oneWayCorrectionTargetMs(0), 0);
  assert.equal(P.oneWayCorrectionTargetMs(400), 100);
  assert.equal(P.oneWayCorrectionTargetMs(null), null);
  assert.equal(P.oneWayCorrectionTargetMs(undefined), null);
  assert.equal(P.oneWayCorrectionTargetMs(NaN), null);
  assert.equal(P.oneWayCorrectionTargetMs(-5), null);
});

test("O-NEW198: 補正量はスルーレート制限付きで目標へ寄る (跳ねない)", () => {
  assert.equal(P.advanceOneWayCorrectionMs(0, 50, 500), 25); // 上昇 50ms/秒
  assert.equal(P.advanceOneWayCorrectionMs(0, 50, 1000), 50);
  assert.equal(P.advanceOneWayCorrectionMs(0, 10, 1000), 10); // 行き過ぎない
  assert.equal(P.advanceOneWayCorrectionMs(50, 10, 250), 25); // 下降 100ms/秒
  assert.equal(P.advanceOneWayCorrectionMs(50, 10, 1000), 10);
  assert.ok(P.advanceOneWayCorrectionMs(0, 100, 16.7) < 1); // 1フレームではほぼ動かない
});

test("O-NEW198: 入力刻みは片道分だけ進み、上限で頭打ちになる", () => {
  assert.equal(P.estimateInputTick(1000, 0, 0, 0), 1000); // 補正なし = 従来
  assert.equal(P.estimateInputTick(1000, 0, 0, 50), 1006);
  assert.equal(P.estimateInputTick(1000, 0, 33.4, 50), 1010);
  assert.equal(P.estimateInputTick(1000, 0, 0, 9999), 1012); // 100ms = 12tick
  // 予測ホライズンも同じ上限を共有する
  assert.ok(Math.abs(P.estimatePredictTick(1000, 0, 0, 10000) - 1012) < 0.01);
});

test("O-NEW198: 補正後は実効遅延が表示 D と一致する (バッファ余裕が戻る)", () => {
  // サーバー式: D = clamp(ceil((遅い方の片道 + 16) / 8.333), 4, 12)、
  // ステップ N は刻み N-D 以下の最新入力を適用する。
  const STEP = 1000 / 120;
  const model = (rttSelf, rttOther, corrected) => {
    const oneWay = rttSelf / 2;
    const D = Math.max(4, Math.min(12, Math.ceil((Math.max(rttSelf, rttOther) / 2 + 16) / STEP)));
    const snapTick = Math.floor(1200 - oneWay / STEP); // 送信直前に届いたスナップショット
    const stamp = corrected
      ? P.estimateInputTick(snapTick, 0, 0, P.oneWayCorrectionTargetMs(rttSelf))
      : snapTick;
    const arrivalTick = 1200 + oneWay / STEP;
    const applyTick = Math.max(arrivalTick, stamp + D);
    return { D, effMs: (applyTick - 1200) * STEP, marginMs: (applyTick - arrivalTick) * STEP };
  };
  for (const [self, other] of [[40, 40], [100, 100], [100, 20], [20, 100], [160, 160]]) {
    const before = model(self, other, false);
    const after = model(self, other, true);
    // 補正前は到着即適用に近く余裕がほぼ無い。補正後は余裕が戻り、
    // 実効遅延は表示 D から1tick以内に収まる (floor の量子化分)。
    assert.ok(after.marginMs > before.marginMs, `${self}/${other} margin`);
    assert.ok(Math.abs(after.effMs - after.D * STEP) <= STEP + 0.01, `${self}/${other} eff==D`);
  }
  // D が頭打ちの回線 (RTT300) では実効 = 片道のまま、余分には遅れない
  const saturated = model(300, 300, true);
  assert.ok(Math.abs(saturated.effMs - 150) <= STEP);
});

const frame = { a: { ...R.EMPTY_REPLAY_INPUT }, b: { ...R.EMPTY_REPLAY_INPUT }, n: 10 };
const baseData = {
  version: "online-input-v2", matchId: "m1", stageId: "battlefield",
  players: [{ name: "A", charId: "mario" }, { name: "B", charId: "link" }],
  stocks: 3, timeLimit: 150, staminaHp: 0, fsMeterOn: false, itemsOn: false,
  teamMode: false, teamAttack: false, launchRate: 1, hazardsOn: true,
  tapJump: true, stickSensitivity: 1, abSmash: false, matchSeed: 12345,
  total: 10, truncated: false, frames: [frame],
};

test("O-NEW201: timeBattle / handicaps / underdogBoost / isCpu を復元する", () => {
  const data = R.normalizeInputReplayData({
    ...baseData, timeBattle: true, handicaps: [100, 50], underdogBoost: true,
    players: [
      { name: "A", charId: "mario", isCpu: false },
      { name: "B", charId: "link", isCpu: true, cpuLevel: 7 },
    ],
  });
  assert.equal(data.timeBattle, true);
  assert.deepEqual(data.handicaps, [100, 50]);
  assert.equal(data.underdogBoost, true);
  assert.equal(data.players[1].cpuLevel, 7);
  const state = R.buildInputReplayState(data);
  assert.equal(state.timeBattle, true);
  assert.equal(state.underdogBoost, true);
  assert.deepEqual(state.handicaps, [100, 50]);
  assert.equal(state.fighters[0].damage, 100);
  assert.equal(state.fighters[1].damage, 50);
  assert.equal(state.fighters[0].isCpu, false);
  assert.equal(state.fighters[1].isCpu, true); // 2人経路でも復元
});

test("O-NEW201: 項目が無い旧リプレイは従来通り再生できる", () => {
  const data = R.normalizeInputReplayData({ ...baseData });
  assert.equal(data.timeBattle, false);
  assert.deepEqual(data.handicaps, [0, 0]);
  assert.equal(data.underdogBoost, false);
  const state = R.buildInputReplayState(data);
  assert.equal(state.timeBattle, false);
  assert.equal(state.fighters[0].damage, 0);
  assert.equal(state.fighters[1].isCpu, false);
});

test("O-NEW201: 不正値は許可範囲へ寄せる", () => {
  const data = R.normalizeInputReplayData({
    ...baseData, timeBattle: "yes", handicaps: [999, -5, 10], underdogBoost: 1,
    players: [
      { name: "A", charId: "mario", isCpu: "yes", cpuLevel: 99 },
      { name: "B", charId: "link", cpuLevel: 0 },
    ],
  });
  assert.equal(data.timeBattle, false);
  assert.deepEqual(data.handicaps, [300, 0]);
  assert.equal(data.underdogBoost, false);
  assert.equal(data.players[0].isCpu, undefined);
  assert.equal(data.players[0].cpuLevel, undefined);
  assert.equal(data.players[1].cpuLevel, undefined);
});

test("O-NEW201: 3人以上でも復元する", () => {
  const data = R.normalizeInputReplayData({
    ...baseData, timeBattle: true, handicaps: [0, 30, 60], underdogBoost: true,
    players: [
      { name: "A", charId: "mario" },
      { name: "B", charId: "link", isCpu: true, cpuLevel: 5 },
      { name: "C", charId: "kirby" },
    ],
    frames: [{ inputs: [{ ...R.EMPTY_REPLAY_INPUT }, { ...R.EMPTY_REPLAY_INPUT }, { ...R.EMPTY_REPLAY_INPUT }], n: 10 }],
  });
  const state = R.buildInputReplayState(data);
  assert.equal(state.fighters.length, 3);
  assert.equal(state.timeBattle, true);
  assert.equal(state.fighters[1].damage, 30);
  assert.equal(state.fighters[2].damage, 60);
  assert.equal(state.fighters[1].isCpu, true);
});
