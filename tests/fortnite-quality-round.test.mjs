import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadTs } from "./helpers/loadTs.mjs";

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

test("engine records hit events for player damage and exposes drainHitEvents", () => {
  const engine = read("../src/lib/fortniteEngine.ts");
  assert.match(engine, /export type HitEvent = \{/);
  assert.match(engine, /export function drainHitEvents\(state: GameState\)/);
  assert.match(engine, /noteHitEvent\(/);
  const mod = loadTs("src/lib/fortniteEngine.ts");
  const s = mod.createGame(1, { mode: "br" });
  assert.deepEqual(mod.drainHitEvents(s), []);
});

test("HUD renders damage numbers and hit marker", () => {
  const game = read("../src/components/games/FortniteGame.tsx");
  assert.match(game, /drainHitEvents\(state\)/);
  assert.match(game, /data-testid="fortnite-damage-number"/);
  assert.match(game, /data-testid="fortnite-hitmarker"/);
  assert.match(game, /fnHitPop/);
  assert.match(game, /hitMarks: \[\]/);
});

test("fortnite visuals: character details, piece textures, terrain detail, keg rendering", () => {
  const game = read("../src/components/games/FortniteGame.tsx");
  assert.match(game, /hairTop/);
  assert.match(game, /リュック/);
  assert.match(game, /function piecePatternTexture\(/);
  assert.match(game, /tex\.repeat\.set\(48, 48\)/);
  assert.match(game, /getShieldKegs\(state\)/);
  assert.match(game, /data-testid="fortnite-weapon-specs"/);
  assert.match(game, /ヘッドショット倍率/);
  assert.match(game, /data-testid="fortnite-reload-bar"/);
  assert.match(game, /data-testid="fortnite-damage-vignette"/);
  assert.match(game, /stormMesh\.rotation\.y \+= dt \* 0\.06/);
  assert.match(game, /createLinearGradient\(0, 0, 0, 64\)/);
});
