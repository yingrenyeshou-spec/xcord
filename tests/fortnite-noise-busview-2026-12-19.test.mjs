import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/loadTs.mjs";

// 2026-12-19 実機報告2件の回帰防止：
// 1. フォートナイトを始めるとノイズが流れる
// 2. バスから何も見れない（バス高度400m > 霧fogFar低250/中350・far低450）

const view = loadTs("src/lib/fortniteViewDistance.ts");
const audio = loadTs("src/lib/fortniteAudio.ts");
const gameSrc = readFileSync("src/components/games/FortniteGame.tsx", "utf8");
const audioSrc = readFileSync("src/lib/fortniteAudio.ts", "utf8");

const LOW = { fogNear: 60, fogFar: 250, drawDistance: 250 };
const MEDIUM = { fogNear: 80, fogFar: 350, drawDistance: 350 };
const HIGH = { fogNear: 100, fogFar: 500, drawDistance: 500 };

test("地上では従来の霧・描画距離のまま", () => {
  for (const base of [LOW, MEDIUM, HIGH]) {
    const v = view.altitudeViewDistance(base, 0);
    assert.equal(v.fogNear, base.fogNear);
    assert.equal(v.fogFar, base.fogFar);
    assert.equal(v.drawDistance, base.drawDistance);
    assert.equal(v.cameraFar, Math.max(base.fogFar + 100, base.drawDistance + 200));
  }
});

test("バス高度400mでは真下の地面が霧の内側・farの内側", () => {
  for (const base of [LOW, MEDIUM, HIGH]) {
    const v = view.altitudeViewDistance(base, 400);
    // 真下の地面（斜距離約400m）に霧がかからない
    assert.ok(v.fogNear > 400, `fogNear=${v.fogNear}`);
    // 島の反対側（斜距離約1400m）も fogFar の内側で薄く見える
    assert.ok(v.fogFar > 1400, `fogFar=${v.fogFar}`);
    assert.ok(v.cameraFar > v.fogFar, `cameraFar=${v.cameraFar}`);
    assert.ok(v.drawDistance >= 1000, `drawDistance=${v.drawDistance}`);
  }
});

test("降下途中でも高度に応じて単調に伸びる", () => {
  let prev = view.altitudeViewDistance(LOW, 0);
  for (const alt of [40, 80, 120, 160, 250, 400]) {
    const v = view.altitudeViewDistance(LOW, alt);
    assert.ok(v.fogFar >= prev.fogFar, `alt=${alt}`);
    assert.ok(v.fogNear < v.fogFar, `alt=${alt}`);
    prev = v;
  }
  // 不正値は地上扱い
  assert.equal(view.altitudeViewDistance(LOW, NaN).fogFar, LOW.fogFar);
});

test("バイオームアンビエントは背景の気配程度の音量", () => {
  for (const biome of ["snow", "cherry", "desert", "grass"]) {
    const p = audio.biomeAmbientParams(biome);
    assert.ok(p.level <= 0.16, `${biome} level=${p.level}`);
  }
});

test("風ループはピンクノイズ・停止漏れなし・バスエンジンは控えめ", () => {
  // 白色ノイズの直接ループではなくピンクノイズバッファを使う
  assert.match(audioSrc, /getWindNoiseBuffer/);
  assert.match(audioSrc, /const buf = getWindNoiseBuffer\(\);/);
  // stopAllAudioLoops がバイオームアンビエントも止める
  const stopAll = audioSrc.slice(audioSrc.indexOf("export function stopAllAudioLoops"));
  assert.match(stopAll.slice(0, 600), /stopBiomeAmbient\(\)/);
  // バスエンジン：風0.32・ドローン0.06＋200Hzローパス
  assert.match(audioSrc, /setWindLevel\(wind, 0\.32\)/);
  assert.match(audioSrc, /oscGain\.gain\.setTargetAtTime\(0\.06/);
});

test("バス中は屋外アンビエントを鳴らさず、霧は高度連動で反映される", () => {
  assert.match(gameSrc, /altitudeViewDistance\(/);
  assert.match(gameSrc, /state\.phase === "bus" \|\|/);
  assert.match(gameSrc, /fog\.far = viewDist\.fogFar/);
  assert.match(gameSrc, /ctx\.camera\.far = viewDist\.cameraFar/);
});
