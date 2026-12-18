// コマ絵の重心アンカー補正 (2026-12-18 試行: krool / sephiroth)。
//
// 背景: トレース形式のコマ絵は外接矩形の中心をキャラ中心に合わせて描くため、
// 腕・翼・砲身を伸ばすコマで体が横に跳ぶ (全キャラ計測でモーション最大跳び
// 中央値33.7px)。コマごとのアルファ重心 anchor_x (局所単位、描画高さ66換算、
// 正=重心が右) を生成し、描画時に重心がキャラ中心に来るよう横へずらす。
// 判定・ダメージ・速度には触れない (描画xのみ)。
//
// anchor_x の置き場所は本来 manifest の各コマ。ただしローカル manifest は
// main 未送付コマを含むため、試行中はキャラ別に生成したマップを遅延読み込み
// して使う (選んだキャラの分だけ。krool/sephiroth 各 gzip 約22-25KB)。
// manifest に anchor_x が入ったコマはそちらを優先する。
// 生成: scripts/gen-sprite-anchors.py

type AnchorMap = Record<string, Record<string, number>>;

const anchorMaps = new Map<string, AnchorMap>();
const anchorLoading = new Set<string>();

/** 試行対象キャラのアンカーマップを遅延読み込みする (対象外は何もしない)。 */
export function ensureSpriteAnchors(charId: string): void {
  if (anchorMaps.has(charId) || anchorLoading.has(charId)) return;
  if (charId !== "krool" && charId !== "sephiroth") return;
  anchorLoading.add(charId);
  const load = charId === "krool"
    ? import("./spriteAnchorsKrool").then((m) => m.SPRITE_ANCHORS_KROOL)
    : import("./spriteAnchorsSephiroth").then((m) => m.SPRITE_ANCHORS_SEPHIROTH);
  load
    .then((map) => { anchorMaps.set(charId, map); })
    .catch(() => { /* 読み込み失敗時は補正なしで従来描画 */ })
    .finally(() => { anchorLoading.delete(charId); });
}

/** コマの anchor_x (局所単位)。未読み込み・対象外・未登録は 0 (従来描画)。 */
export function spriteAnchorX(charId: string, move: string, file: string): number {
  return anchorMaps.get(charId)?.[move]?.[file] ?? 0;
}

/**
 * 描画xオフセット (局所単位)。重心をキャラ中心へ合わせるため anchor_x と逆符号。
 * frameDh は描画高さ (66×ポーズ係数、待機の幅頭打ち縮小込み)。
 * 向き反転は呼び出し側の ctx.scale(facing, 1) の内側で描くため、
 * ここでは向きを考えなくてよい (符号は自動で反転する)。
 */
export function spriteAnchorOffsetX(anchorX: number, frameDh: number): number {
  if (!anchorX) return 0;
  return -anchorX * (frameDh / 66);
}
