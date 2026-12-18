// V-2911-NEW357〜361 回帰テスト (2026-12-18 視覚編)。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
const game = read("../src/components/games/FighterGame.tsx");
const online = read("../src/components/games/FighterOnline.tsx");
const vs = read("../src/components/games/FighterVsScreen.tsx");

test("NEW357 TNT pressure plate is drawn with armed state in both files", () => {
  for (const src of [game, online]) {
    assert.match(src, /type SteveTntEnt = \{[^}]*plate\?: boolean; armed\?: boolean \}/);
    assert.match(src, /V-2911-NEW357: 感圧板/);
    assert.match(src, /if \(tn\.plate\) \{/);
    assert.match(src, /tn\.armed \? "#d8c49a" : "#8a7a5c"/);
  }
});

test("NEW358 left conveyor arrows flow outward in both files", () => {
  for (const src of [game, online]) {
    assert.match(src, /const ax = side === 0 \? bx0 \+ 260 - flow : bx0 \+ flow;/);
  }
});

test("NEW359 char select glow/cursor/sparkle cover P3-P8", () => {
  assert.match(game, /const pickedSlots = \[isP1 \? 0 : -1, isP2 \? 1 : -1, \.\.\.extraSels\.map/);
  assert.match(game, /\{pickedSlots\.map\(\(i, k\) => \(/);
  assert.match(game, /port=\{i === 1 && mode === "cpu" \? "CPU" : String\(i \+ 1\)\}/);
  assert.match(game, /\{pickedSlots\.length > 0 && \(/);
  assert.match(game, /hoverChar === ch\.id && pickIdx >= 0 && !pickedSlots\.includes\(pickIdx\)/);
});

test("NEW360 VS screen has 8 port colors matching in-match COLORS", () => {
  const m = vs.match(/FIGHTER_VS_SLOT_COLORS = \[([^\]]+)\]/);
  assert.ok(m);
  const colors = [...m[1].matchAll(/"#[0-9a-f]+"/g)].map((x) => x[0]);
  assert.deepEqual(colors, ['"#ff2222"', '"#2266ff"', '"#ffd60a"', '"#2ecc40"', '"#ff7f00"', '"#33ccff"', '"#ff6eb4"', '"#a020f0"']);
  assert.match(online, /const COLORS = \["#ff2222", "#2266ff", "#ffd60a", "#2ecc40", "#ff7f00", "#33ccff", "#ff6eb4", "#a020f0"\];/);
});

test("NEW361 grab whiff arc flips with facing in both files", () => {
  for (const src of [game, online]) {
    assert.match(src, /if \(drawFacing >= 0\) ctx\.arc\(cx \+ drawFacing \* 55, cy - 10, 18 \+ wp \* 22, -0\.9, 0\.9\);/);
    assert.match(src, /else ctx\.arc\(cx \+ drawFacing \* 55, cy - 10, 18 \+ wp \* 22, Math\.PI - 0\.9, Math\.PI \+ 0\.9\);/);
  }
});
