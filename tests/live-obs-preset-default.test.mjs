// OBS既定プリセットが high (1080p60・3層) であることの回帰テスト。
// 2026-12-19 ユーザー指示で balanced 既定から戻した。balanced/light は
// 選択肢として残り、保存済みの明示選択は尊重される。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("サーバー側の既定プリセットは high で、3層スペックと音声設定が維持される", () => {
  const src = read("src/lib/liveKitServer.ts");
  assert.match(src, /export const DEFAULT_OBS_QUALITY_PRESET: ObsQualityPreset = "high";/);
  // high = 1080p60 8Mbps / 720p 4Mbps / 360p 1Mbps の3層
  assert.match(src, /width: 1920, height: 1080, bitrate: 8_000_000/);
  assert.match(src, /width: 1280, height: 720, bitrate: 4_000_000/);
  assert.match(src, /width: 640, height: 360, bitrate: 1_000_000/);
  // balanced / light も選択肢として残る
  assert.match(src, /export const OBS_QUALITY_PRESETS: readonly ObsQualityPreset\[\] = \["high", "balanced", "light"\];/);
  // 音声 Opus ステレオ256kbps・DTX無効
  assert.match(src, /export const OBS_AUDIO_BITRATE = 256_000;/);
  assert.match(src, /export const OBS_AUDIO_CHANNELS = 2;/);
  assert.match(src, /disableDtx: true/);
});

test("クライアント側の初期値は high で、保存済みの明示選択を尊重する", () => {
  const src = read("src/components/live/LiveRoomClient.tsx");
  assert.match(src, /useState<"high" \| "balanced" \| "light">\("high"\)/);
  assert.match(src, /localStorage\.getItem\("xcord-live-obs-preset"\)/);
  assert.match(src, /savedPreset === "high" \|\| savedPreset === "balanced" \|\| savedPreset === "light"/);
  assert.match(src, /<option value="balanced">/);
});
