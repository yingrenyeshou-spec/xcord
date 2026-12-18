import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

test("clicker ranking stores world tier and log-scale score", () => {
  const route = read("../src/app/api/games/results/route.ts");
  const schema = read("../prisma/schema.prisma");
  const migration = read("../prisma/migrations/20261218140000_game_result_clicker_rank/migration.sql");
  assert.match(route, /tier はクリッカーでのみ指定できます/);
  assert.match(route, /Math\.floor\(Math\.log10\(body\.score\) \* 1000\)/);
  assert.match(route, /tier: clickerTier/);
  assert.match(schema, /tier\s+Int\?/);
  assert.match(schema, /scoreLog\s+Int\?/);
  assert.match(migration, /ADD COLUMN "scoreLog" INTEGER/);
});

test("leaderboard and my-ranks sort clicker by world tier then score magnitude", () => {
  for (const file of ["../src/app/api/games/leaderboard/route.ts", "../src/app/api/games/my-ranks/route.ts"]) {
    const src = read(file);
    assert.match(src, /_max: \{ score: true, tier: true, scoreLog: true \}/);
    assert.match(src, /\(b\.tier \?\? 0\) - \(a\.tier \?\? 0\)/);
    assert.match(src, /\(b\.scoreLog \?\? 0\) - \(a\.scoreLog \?\? 0\)/);
  }
  const lb = read("../src/app/api/games/leaderboard/route.ts");
  assert.match(lb, /tier: game === "clicker" \? r\.tier : null/);
});

test("clicker sync sends the current world tier and the UI shows the world", () => {
  const game = read("../src/components/games/ClickerGame.tsx");
  const stats = read("../src/lib/gameStats.ts");
  assert.match(game, /updateScoreRecord\("clicker:total", state\.totalEarned, \{ tier: transcended\.tier \}\)/);
  assert.match(game, /updateScoreRecord\("clicker:total", s\.totalEarned \+ pendingRef\.current\.earned, \{ tier: s\.tier \?\? 0 \}\)/);
  assert.match(game, /次の世界まで/);
  assert.match(game, /tierName\(worldTier\)/);
  assert.match(stats, /game === "clicker" && typeof options\.tier === "number" \? \{ tier: options\.tier \}/);
  const lb = read("../src/components/games/Leaderboard.tsx");
  assert.match(lb, /ClickerWorldChip/);
  assert.match(lb, /上の世界に進んだ人が上位/);
});

test("fortnite renders thrown splash items, present and shield kegs", () => {
  const game = read("../src/components/games/FortniteGame.tsx");
  assert.match(game, /chugsplash: 0xf59e0b/);
  assert.match(game, /present: 0xdc2626/);
  assert.match(game, /getShieldKegs\(state\)/);
  assert.match(game, /BoxGeometry\(0\.42, 0\.42, 0\.42\)/);
});
