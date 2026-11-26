// フォートナイトのマップ描画用・純粋関数群（2026-11-26 世界・見た目・UI改善 Team C）。
// FortniteGame.tsx / fortniteEngine.ts は他班が編集中のため直接触らず、
// ここにワールド座標→マップ座標の変換と描画データの抽出だけを置く。
// ストームの挙動・数値自体は変えない（表示だけ扱う）。
// 座標系: ワールドは X/Z が水平面・中心 0,0・半辺 1000m（2000x2000）。
// マップは左上が (-1000,-1000)、右下が (+1000,+1000)。北（-Z）が上。
import type { GameState, StormState, Vec3, World } from "./fortniteTypes";

/** ワールドの半辺（m）。fortniteTerrain.ts の HALF と同じ値。 */
export const MAP_WORLD_HALF = 1000;
/** ワールドの一辺（m）。fortniteTerrain.ts の SIZE と同じ値。 */
export const MAP_WORLD_SIZE = 2000;

/** マップ上の点（px。左上原点）。 */
export interface MapPoint {
  x: number;
  y: number;
}

/** マップ上の円（中心 px・半径 px）。 */
export interface MapCircle extends MapPoint {
  r: number;
}

/** POIマーカー（ワールド座標のまま返す。色は PoiDef.accent）。 */
export interface PoiMarker {
  name: string;
  theme: string;
  color: string;
  x: number;
  z: number;
}

/** ボット／味方のマーカー（マップ座標 px）。 */
export interface BotMarker extends MapPoint {
  alive: boolean;
  ally: boolean;
}

/** ストーム円の描画データ（マップ座標 px）。 */
export interface StormMapData {
  /** ストーム自体が有効か（false = ストームなしモード）。 */
  enabled: boolean;
  state: StormState;
  /** 現在のストーム円。無効なら null。 */
  current: MapCircle | null;
  /** 次のサークル（縮小先）。done のとき・無効なら null。 */
  next: MapCircle | null;
}

/** ワールド座標 (x, z) をマップ座標 (px) に変換する。範囲外は端にクランプする。 */
export function worldToMap(x: number, z: number, size: number): MapPoint {
  const cx = Math.max(-MAP_WORLD_HALF, Math.min(MAP_WORLD_HALF, x));
  const cz = Math.max(-MAP_WORLD_HALF, Math.min(MAP_WORLD_HALF, z));
  return {
    x: ((cx + MAP_WORLD_HALF) / MAP_WORLD_SIZE) * size,
    y: ((cz + MAP_WORLD_HALF) / MAP_WORLD_SIZE) * size,
  };
}

/** worldToMap の Vec3 版（y は無視する）。 */
export function worldVecToMap(p: Vec3, size: number): MapPoint {
  return worldToMap(p.x, p.z, size);
}

/** マップ座標 (px) をワールド座標 (x, z) に戻す（worldToMap の逆変換）。 */
export function mapToWorld(mx: number, my: number, size: number): { x: number; z: number } {
  return {
    x: (mx / size) * MAP_WORLD_SIZE - MAP_WORLD_HALF,
    z: (my / size) * MAP_WORLD_SIZE - MAP_WORLD_HALF,
  };
}

/** ワールド座標がマップ範囲内か（端ちょうどを含む）。 */
export function isInsideWorld(x: number, z: number): boolean {
  return Math.abs(x) <= MAP_WORLD_HALF && Math.abs(z) <= MAP_WORLD_HALF;
}

/** ワールド半径（m）をマップ上の半径（px）に変換する。 */
export function worldRadiusToMap(radius: number, size: number): number {
  return (Math.max(0, radius) / MAP_WORLD_SIZE) * size;
}

/**
 * World.pois から POIマーカー一覧を作る。順序は World.pois のまま。
 * 6か所あるはずで、0件なら呼び出し側（＝ワールド生成）がおかしい。
 */
export function getPoiMarkers(world: World | null | undefined): PoiMarker[] {
  if (!world) return [];
  return world.pois.map((p) => ({
    name: p.name,
    theme: p.theme,
    color: p.accent,
    x: p.x,
    z: p.z,
  }));
}

/**
 * エンジンの state.storm から描画用のストーム円を抽出する。
 * 数値は一切変えず、中心・半径をマップ座標に変換するだけ。
 * 次の円は state が "done" のとき描かない（既存ミニマップと同じ扱い）。
 */
export function stormMapCircles(
  storm: GameState["storm"],
  size: number,
): StormMapData {
  if (!storm.enabled) {
    return { enabled: false, state: storm.state, current: null, next: null };
  }
  const c = worldToMap(storm.center.x, storm.center.z, size);
  const current: MapCircle = {
    x: c.x,
    y: c.y,
    r: Math.max(1, worldRadiusToMap(storm.radius, size)),
  };
  const next =
    storm.state === "done"
      ? null
      : (() => {
          const t = worldToMap(storm.targetCenter.x, storm.targetCenter.z, size);
          return {
            x: t.x,
            y: t.y,
            r: Math.max(1, worldRadiusToMap(storm.targetRadius, size)),
          } satisfies MapCircle;
        })();
  return { enabled: true, state: storm.state, current, next };
}

/**
 * HUD の botDots をマップ上のマーカーに変換する（死んでいるボットは除外）。
 * 味方 ally=true は緑、敵は赤で描く（描画側の色分けの元データ）。
 */
export function botMarkers(
  bots: { x: number; z: number; alive: boolean; ally: boolean }[],
  size: number,
): BotMarker[] {
  const out: BotMarker[] = [];
  for (const b of bots) {
    if (!b.alive) continue;
    const p = worldToMap(b.x, b.z, size);
    out.push({ x: p.x, y: p.y, alive: b.alive, ally: b.ally });
  }
  return out;
}

/**
 * プレイヤーの向き矢印（三角形）の3頂点を返す。yaw の前方は
 * fortniteEngine.ts の forwardOf と同じ (-sin yaw, -cos yaw)。
 * マップ上では -Z が上なので、そのままマップ座標のベクトルになる。
 * 戻り値は [先端, 左後, 右後]。
 */
export function playerArrowPoints(
  cx: number,
  cy: number,
  yaw: number,
  len: number,
  halfWidth: number,
): [MapPoint, MapPoint, MapPoint] {
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  // 右方向 = (cos yaw, -sin yaw)（forwardOf / rightOf と同じ）。
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);
  return [
    { x: cx + fx * len, y: cy + fz * len },
    { x: cx - fx * len * 0.6 + rx * halfWidth, y: cy - fz * len * 0.6 + rz * halfWidth },
    { x: cx - fx * len * 0.6 - rx * halfWidth, y: cy - fz * len * 0.6 - rz * halfWidth },
  ];
}

/** 点が円の外にあるか（ワールド座標・m 単位）。 */
export function isOutsideCircle(
  px: number,
  pz: number,
  center: { x: number; z: number },
  radius: number,
): boolean {
  return Math.hypot(px - center.x, pz - center.z) > radius;
}

/**
 * プレイヤー位置から円周上の最寄り点への経路（ワールド座標）。
 * 既存ミニマップの白線／青線と同じ計算。円の内側にいれば null。
 */
export function routeToCircle(
  player: { x: number; z: number },
  center: { x: number; z: number },
  radius: number,
): { from: { x: number; z: number }; to: { x: number; z: number } } | null {
  const dist = Math.hypot(player.x - center.x, player.z - center.z);
  if (dist <= radius || dist < 0.001 || radius <= 0) return null;
  const ux = (player.x - center.x) / dist;
  const uz = (player.z - center.z) / dist;
  return {
    from: { x: player.x, z: player.z },
    to: { x: center.x + ux * radius, z: center.z + uz * radius },
  };
}

/**
 * 地形の明るさ 0..1（heightAt を 1〜30m から正規化）。マップ背景の
 * 濃淡に使うだけの表示用。world が無ければ 0.5（平坦）を返す。
 */
export function terrainLightness(world: World | null | undefined, x: number, z: number): number {
  if (!world) return 0.5;
  const h = world.heightAt(x, z);
  return Math.max(0, Math.min(1, (h - 1) / 29));
}

// ---- 描画（Canvas 2D）。入力だけから描く純粋な描画関数 ----

/** drawFortniteMap への入力。FortniteGame.tsx の hud + state.world から作る。 */
export interface MapDrawInput {
  /** 描画する正方形キャンバスの一辺（px）。 */
  size: number;
  world: World | null;
  player: { x: number; z: number };
  /** プレイヤーの向き yaw（ラジアン。hud.yaw）。 */
  yaw: number;
  storm: GameState["storm"];
  bots: { x: number; z: number; alive: boolean; ally: boolean }[];
  rebootVans: { x: number; z: number; ready: boolean }[];
  /** ピン／マーカー（1102 #8）。null = なし。 */
  marker: { x: number; z: number; danger: boolean } | null;
  /** POI名の文字を描くか（全体マップ=true、ミニマップ=false 推奨）。 */
  showLabels: boolean;
  /** 地形の濃淡（heightAt のサンプリング）を描くか。重い場合は false。 */
  showTerrain: boolean;
}

/**
 * マップ1枚分を canvas に描く。ミニマップと全体マップで共通。
 * 描くもの（下から上へ）：地形の濃淡 → ストーム外の紫かぶせ → ストーム円
 * （紫）→ 次の円（白）→ 安全地帯への経路（白／青）→ POIドット＋名前 →
 * リブートバン（＋）→ ボット（味方=緑・敵=赤）→ ピン（黄／赤ダイヤ）→
 * プレイヤー向き矢印（青）→ 北（N）の表示。
 */
export function drawFortniteMap(
  g: CanvasRenderingContext2D,
  input: MapDrawInput,
): void {
  const size = input.size;
  const W = size;
  const H = size;
  g.clearRect(0, 0, W, H);

  // 背景：緑の地形。showTerrain のときは 16x16 セルで heightAt を
  // サンプリングして濃淡を付ける（ミニマップ 200px なら 256 回の呼び出し）。
  g.fillStyle = "rgba(20, 40, 24, 0.9)";
  g.fillRect(0, 0, W, H);
  if (input.showTerrain && input.world) {
    const cells = 16;
    const cw = W / cells;
    for (let j = 0; j < cells; j++) {
      for (let i = 0; i < cells; i++) {
        const wx = -MAP_WORLD_HALF + ((i + 0.5) / cells) * MAP_WORLD_SIZE;
        const wz = -MAP_WORLD_HALF + ((j + 0.5) / cells) * MAP_WORLD_SIZE;
        const t = terrainLightness(input.world, wx, wz);
        // 高いほど明るい緑、低い（海／崖）ほど暗い青緑。
        const green = Math.round(52 + t * 42);
        const blue = Math.round(40 - t * 18);
        g.fillStyle = `rgb(24, ${green}, ${Math.max(18, blue)})`;
        g.fillRect(i * cw, j * cw, cw + 1, cw + 1);
      }
    }
  }

  const storm = stormMapCircles(input.storm, size);
  // ストーム外の紫かぶせ（現在の円の外側だけを暗くする）。
  if (storm.current) {
    g.save();
    g.beginPath();
    g.rect(0, 0, W, H);
    g.arc(storm.current.x, storm.current.y, storm.current.r, 0, Math.PI * 2, true);
    g.fillStyle = "rgba(168, 85, 247, 0.35)";
    g.fill("evenodd");
    g.restore();
    // 現在のストーム円（紫の線＋薄い塗り）。
    g.strokeStyle = "#c026d3";
    g.lineWidth = Math.max(2, size / 100);
    g.beginPath();
    g.arc(storm.current.x, storm.current.y, storm.current.r, 0, Math.PI * 2);
    g.stroke();
    g.fillStyle = "rgba(192, 38, 211, 0.12)";
    g.beginPath();
    g.arc(storm.current.x, storm.current.y, storm.current.r, 0, Math.PI * 2);
    g.fill();
  }
  // 次のサークル（白円。done のときは stormMapCircles が null を返す）。
  if (storm.next) {
    g.strokeStyle = "#ffffff";
    g.lineWidth = Math.max(2, size / 100);
    g.beginPath();
    g.arc(storm.next.x, storm.next.y, storm.next.r, 0, Math.PI * 2);
    g.stroke();
    // 白線：次のサークルへの最短経路（次の円の外にいるとき）。
    const toNext = routeToCircle(
      input.player,
      input.storm.targetCenter,
      input.storm.targetRadius,
    );
    if (toNext) {
      const a = worldToMap(toNext.from.x, toNext.from.z, size);
      const b = worldToMap(toNext.to.x, toNext.to.z, size);
      g.strokeStyle = "rgba(255,255,255,0.85)";
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(a.x, a.y);
      g.lineTo(b.x, b.y);
      g.stroke();
    }
    // 青線：ストーム内から安全地帯への経路（現在の円の外にいるとき）。
    if (storm.current) {
      const toCur = routeToCircle(input.player, input.storm.center, input.storm.radius);
      if (toCur) {
        const a = worldToMap(toCur.from.x, toCur.from.z, size);
        const b = worldToMap(toCur.to.x, toCur.to.z, size);
        g.strokeStyle = "rgba(59,130,246,0.9)";
        g.lineWidth = 1.5;
        g.beginPath();
        g.moveTo(a.x, a.y);
        g.lineTo(b.x, b.y);
        g.stroke();
      }
    }
  }

  // POI（名前付きの場所。6か所）。ドット＋アクセント色の枠。
  const scale = size / 200;
  for (const poi of getPoiMarkers(input.world)) {
    const p = worldToMap(poi.x, poi.z, size);
    g.fillStyle = poi.color;
    g.beginPath();
    g.arc(p.x, p.y, Math.max(3, 5 * scale), 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = "#ffffff";
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(p.x, p.y, Math.max(3, 5 * scale), 0, Math.PI * 2);
    g.stroke();
    if (input.showLabels) {
      g.font = `700 ${Math.max(11, 13 * scale)}px sans-serif`;
      g.textAlign = "center";
      g.lineWidth = 3;
      g.strokeStyle = "rgba(0,0,0,0.85)";
      g.strokeText(poi.name, p.x, p.y - 9 * scale);
      g.fillStyle = "#ffffff";
      g.fillText(poi.name, p.x, p.y - 9 * scale);
    }
  }

  // リブートバン（使える＝緑の＋、クールダウン中＝灰色の＋）。
  for (const v of input.rebootVans) {
    const p = worldToMap(v.x, v.z, size);
    const s = 5 * scale;
    g.strokeStyle = v.ready ? "#4ade80" : "#9ca3af";
    g.lineWidth = 2.5;
    g.beginPath();
    g.moveTo(p.x - s, p.y);
    g.lineTo(p.x + s, p.y);
    g.moveTo(p.x, p.y - s);
    g.lineTo(p.x, p.y + s);
    g.stroke();
  }

  // ボット（味方=緑・敵=赤。死んでいるボットは botMarkers が除外済み）。
  for (const b of botMarkers(input.bots, size)) {
    g.fillStyle = b.ally ? "#22c55e" : "#ef4444";
    g.beginPath();
    g.arc(b.x, b.y, b.ally ? 3.5 * scale : 2.5 * scale, 0, Math.PI * 2);
    g.fill();
  }

  // ピン／マーカー（黄色いダイヤ、危険マーカーは赤いダイヤ）。
  if (input.marker) {
    const m = worldToMap(input.marker.x, input.marker.z, size);
    g.fillStyle = input.marker.danger ? "#e53935" : "#ffd54f";
    g.beginPath();
    g.moveTo(m.x, m.y - 6 * scale);
    g.lineTo(m.x + 5 * scale, m.y);
    g.lineTo(m.x, m.y + 6 * scale);
    g.lineTo(m.x - 5 * scale, m.y);
    g.closePath();
    g.fill();
  }

  // プレイヤー：向き矢印（青の三角形＋白枠）。従来の青ドットから置き換え。
  const pp = worldToMap(input.player.x, input.player.z, size);
  const arrowLen = 9 * scale;
  const [tip, left, right] = playerArrowPoints(pp.x, pp.y, input.yaw, arrowLen, 5.5 * scale);
  g.fillStyle = "#3b82f6";
  g.strokeStyle = "#ffffff";
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(tip.x, tip.y);
  g.lineTo(left.x, left.y);
  g.lineTo(right.x, right.y);
  g.closePath();
  g.fill();
  g.stroke();

  // 北（N）の表示。マップの上（-Z）が北。
  g.font = `800 ${Math.max(11, 14 * scale)}px sans-serif`;
  g.textAlign = "center";
  g.fillStyle = "#ffffff";
  g.strokeStyle = "rgba(0,0,0,0.8)";
  g.lineWidth = 3;
  g.strokeText("N", size / 2, 16 * scale);
  g.fillText("N", size / 2, 16 * scale);
}
