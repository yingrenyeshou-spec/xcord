// フォートナイトの高度連動の視界（2026-12-19 バス視界バグ修正）。
//
// バトルバスの飛行高度は 400m（fortniteEngine BUS_ALTITUDE）なのに、
// 霧（fogFar 低250/中350/高500）とカメラ far（描画距離+200 = 低450/中550）
// が地上用に固定されていたため、バスから真下の地面（約400m先）ですら
// 霧の向こう／far の外になり、島が何も見えなかった。降下中も高度が
// fogFar を切るまで同じ状態だった。
//
// ここでは「地面からの高度」に応じて霧・カメラ far・オブジェクト描画距離を
// 滑らかに伸ばす純粋関数だけを持つ。地上（高度40m以下）では従来値そのまま、
// 高度160m以上で最大値になる。バス（400m）では霧 600〜2200m・far 2600m で、
// 真下の地面は霧なし、島の反対側（斜距離約1400m）も薄く見える。

export interface ViewDistanceBase {
  fogNear: number;
  fogFar: number;
  drawDistance: number;
}

export interface AltitudeViewDistance {
  fogNear: number;
  fogFar: number;
  cameraFar: number;
  drawDistance: number;
}

/** 高空での上限値（バス高度400mで島全体が見渡せる値）。 */
export const HIGH_ALTITUDE_VIEW = {
  fogNear: 600,
  fogFar: 2200,
  cameraFar: 2600,
  drawDistance: 1200,
} as const;

/** この高度以下では地上用の従来値をそのまま使う。 */
export const VIEW_ALTITUDE_START = 40;
/** この高度以上で高空用の最大値になる。 */
export const VIEW_ALTITUDE_FULL = 160;

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * 地面からの高度（m）に応じた霧・カメラ far・描画距離を返す。
 * altitudeAboveGround が不正値なら地上用（従来値）を返す。
 */
export function altitudeViewDistance(
  base: ViewDistanceBase,
  altitudeAboveGround: number,
): AltitudeViewDistance {
  const alt = Number.isFinite(altitudeAboveGround)
    ? Math.max(0, altitudeAboveGround)
    : 0;
  const raw = clamp01(
    (alt - VIEW_ALTITUDE_START) / (VIEW_ALTITUDE_FULL - VIEW_ALTITUDE_START),
  );
  // smoothstep で着地・離陸時の霧の戻りを滑らかにする。
  const k = raw * raw * (3 - 2 * raw);
  const fogNear = lerp(base.fogNear, HIGH_ALTITUDE_VIEW.fogNear, k);
  const fogFar = Math.max(
    fogNear + 10,
    lerp(base.fogFar, HIGH_ALTITUDE_VIEW.fogFar, k),
  );
  const cameraFar = Math.max(
    fogFar + 100,
    lerp(base.drawDistance + 200, HIGH_ALTITUDE_VIEW.cameraFar, k),
  );
  const drawDistance = lerp(
    base.drawDistance,
    HIGH_ALTITUDE_VIEW.drawDistance,
    k,
  );
  return { fogNear, fogFar, cameraFar, drawDistance };
}
