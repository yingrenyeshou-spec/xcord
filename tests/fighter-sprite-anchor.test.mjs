// コマ絵の重心アンカー補正・試行 (2026-12-18、krool / sephiroth)。
// 符号・スケール換算・対象外キャラ無影響・ローカル/オンライン同一式を固定する。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/loadTs.mjs";

const A = loadTs("src/components/games/fighter/shared/spriteAnchors.ts");
const game = readFileSync(new URL("../src/components/games/FighterGame.tsx", import.meta.url), "utf8");
const online = readFileSync(new URL("../src/components/games/FighterOnline.tsx", import.meta.url), "utf8");

test("anchor offset: 重心が右(+x)なら描画は左へ、スケールは frameDh/66 連動", () => {
  // 描画高さ66 (等倍) では anchor_x そのまま逆符号
  assert.equal(A.spriteAnchorOffsetX(10, 66), -10);
  assert.equal(A.spriteAnchorOffsetX(-10, 66), 10);
  // ポーズ係数・待機頭打ちで frameDh が変われば比例する
  assert.equal(A.spriteAnchorOffsetX(10, 33), -5);
  assert.equal(A.spriteAnchorOffsetX(10, 132), -20);
  // anchor なしは従来描画 (0)
  assert.equal(A.spriteAnchorOffsetX(0, 66), 0);
});

test("対象外キャラ・未読み込みは補正なし (他キャラ影響ゼロ)", () => {
  A.ensureSpriteAnchors("mario");
  assert.equal(A.spriteAnchorX("mario", "dashAttack", "f0009.webp.b64"), 0);
  // 読み込み完了前は0 (完了後に効く。初回数フレームは従来描画)
  assert.equal(A.spriteAnchorX("krool", "dashAttack", "f0009.webp.b64"), 0);
});

test("生成マップ: 2キャラ分・±18クランプ内・モーション数", () => {
  const k = loadTs("src/components/games/fighter/shared/spriteAnchorsKrool.ts").SPRITE_ANCHORS_KROOL;
  const s = loadTs("src/components/games/fighter/shared/spriteAnchorsSephiroth.ts").SPRITE_ANCHORS_SEPHIROTH;
  assert.equal(Object.keys(k).length, 68);
  assert.equal(Object.keys(s).length, 70);
  for (const map of [k, s]) {
    for (const entries of Object.values(map)) {
      for (const v of Object.values(entries)) {
        assert.ok(Math.abs(v) <= 18, `anchor out of clamp: ${v}`);
      }
    }
  }
});

test("ローカル/オンライン同一式・manifest優先・影にもオフセット", () => {
  for (const src of [game, online]) {
    assert.ok(src.includes("entry.anchor_x ?? spriteAnchorX(charId, move, entry.file)"));
    assert.ok(src.includes("frameImg0.canvas > 0 ? 0 : spriteAnchorOffsetX(frameImg0.anchorX, frameDh)"));
    assert.ok(src.includes('extra?.colorFilter ?? "", anchorOffX)'));
    assert.ok(src.includes("ctx.drawImage(frameImg0.img, -frameDw / 2 + anchorOffX, frameTopY, frameDw, frameDh)"));
    assert.ok(src.includes("bctx.drawImage(img, -dw / 2 + offsetX, topY, dw, dh)"));
    // feet_offset_y (縦アンカー) の式は不変
    assert.ok(src.includes("frameTopY = 33 - (ih / 2 + frameImg0.feetOffsetY) * s0 * (frameDh / 66)"));
  }
});
