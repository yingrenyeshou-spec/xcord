import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/loadTs.mjs";

// 2026-12-19 BGM・見た目作り直しの固定。
// BGM: 60BPM 純音ループ → 96BPM 編曲（ドラム/ベース/パッド/プラック）。
// 見た目: 単色背景＋近距離フォグ → 空ドーム＋遠距離フォグ、紫青グラデ廃止。
const audio = loadTs("src/lib/fortniteAudio.ts");
const sky = loadTs("src/lib/fortniteSky.ts");
const theme = loadTs("src/lib/fortniteLobbyTheme.ts");

test("BGM tempo is 96 BPM (bar 2.5s, loop 10s)", () => {
  assert.equal(audio.LOBBY_BGM_BAR_SECONDS, 2.5);
  assert.equal(audio.MOMENT_INTRO_SECONDS, 10);
});

test("all BGM tracks keep 4 chords x 3 notes and 4 melody bars x 8", () => {
  assert.ok(audio.LOBBY_BGM_TRACKS.length >= 15);
  for (const t of audio.LOBBY_BGM_TRACKS) {
    assert.equal(t.chords.length, 4, t.id);
    assert.equal(t.melody.length, 4, t.id);
    for (const c of t.chords) assert.equal(c.length, 3, t.id);
    for (const m of t.melody) assert.equal(m.length, 8, t.id);
  }
});

test("sky colors: fog matches horizon family, zenith is deep blue", () => {
  assert.equal(sky.SKY_HORIZON_COLOR, 0xcfe9f7);
  assert.equal(sky.FOG_COLOR, 0xbfe0f2);
  assert.equal(sky.SKY_ZENITH_COLOR, 0x2f7fd0);
});

test("lobby theme gradients contain no purple-blue AI gradient", () => {
  for (const mode of ["br", "zeroBuild", "creative", "duel"]) {
    const g = theme.getLobbyBackgroundGradientForMode(mode, "不明", false);
    assert.ok(!g.includes("#3b1d5e") && !g.includes("#5e2d5e"), mode);
    assert.ok(g.includes("linear-gradient(180deg"), mode);
  }
});

test("FortniteGame fog reaches across the island and sky is wired", () => {
  const src = readFileSync("src/components/games/FortniteGame.tsx", "utf8");
  assert.match(src, /fogFar: 1100/);
  assert.match(src, /fogFar: 2100/);
  assert.match(src, /buildFortniteSky\(THREE, loadQuality\(\)\)/);
  assert.match(src, /ACESFilmicToneMapping/);
  assert.ok(!src.includes("new THREE.Fog(0x87ceeb"));
});

test("lobby background is a layered island scene, not a purple gradient", () => {
  const src = readFileSync("src/components/games/FortniteLobby.tsx", "utf8");
  assert.match(src, /lobbySceneBackground/);
  assert.ok(!src.includes("#3b1d5e"));
  assert.ok(!src.includes("⚙️"));
});
