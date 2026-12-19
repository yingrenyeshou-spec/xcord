import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync("src/components/games/fighter/shared/selectUi.ts", "utf8");
const game = readFileSync("src/components/games/FighterGame.tsx", "utf8");
const online = readFileSync("src/components/games/FighterOnline.tsx", "utf8");

test("選択画面CSSは入口と同じ白地・赤スラッシュで紫グラデーションを使わない", () => {
  assert.match(css, /#f4f4f6/);
  assert.match(css, /#e60012/);
  assert.doesNotMatch(css, /#241f4e|#5b3fd4|124, 92, 255/);
});

test("ローカル大乱闘の選択画面に fg-select が付き game-shell を使わない", () => {
  assert.match(game, /className="fg-select p-4 space-y-4"/);
  assert.match(game, /FIGHTER_SELECT_CSS/);
});

test("オンラインのロビー/待機も同じ fg-select、試合中は従来のまま", () => {
  assert.match(online, /phase === "lobby" \|\| phase === "waiting" \? "fg-select" : "game-shell"/);
  assert.match(online, /FIGHTER_SELECT_CSS/);
});

test("選択中タイルは赤地、丸ピルは斜めタイル化される", () => {
  assert.match(css, /aria-pressed="true"/);
  assert.match(css, /button\.rounded-full \{[^}]*skewX\(-8deg\)/);
});
