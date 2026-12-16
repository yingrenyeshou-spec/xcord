// フォートナイトのマップ描画用・純粋関数群（2026-11-26 世界・見た目・UI改善 Team C）。
// FortniteGame.tsx / fortniteEngine.ts は他班が編集中のため直接触らず、
// ここにワールド座標→マップ座標の変換と描画データの抽出だけを置く。
// ストームの挙動・数値自体は変えない（表示だけ扱う）。
// 座標系: ワールドは X/Z が水平面・中心 0,0・半辺 1000m（2000x2000）。
// マップは左上が (-1000,-1000)、右下が (+1000,+1000)。北（-Z）が上。
import type { GameState, StormState, Vec3, World } from "./fortniteTypes";
import { getBiome } from "./fortniteWorld";
import { getWallX } from "./fortniteTerrain";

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

/** ランドマークのマーカー（ワールド座標のまま返す）。 */
export interface LandmarkMarker {
  name: string;
  kind: string;
  x: number;
  z: number;
}

/** バス経路の描画データ（マップ座標 px）。 */
export interface BusRouteMapData {
  from: MapPoint;
  to: MapPoint;
  /** バスの現在位置（搭乗中のみ。null = 位置不明）。 */
  pos: MapPoint | null;
}

/** グリッドの列ラベル（A〜J）。1マス＝200m。 */
export const MAP_GRID_COLS = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"] as const;
/** グリッドの行ラベル（1〜10）。 */
export const MAP_GRID_ROWS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

/**
 * ワールド座標 (x, z) のグリッドセル名（例：B4）。本家と同じ A〜J・1〜10
 * の固定座標。x が -1000〜1000 を10等分して A〜J、z を10等分して 1〜10。
 */
export function gridCellLabel(x: number, z: number): string {
  const col = Math.max(0, Math.min(9, Math.floor(((x + MAP_WORLD_HALF) / MAP_WORLD_SIZE) * 10)));
  const row = Math.max(0, Math.min(9, Math.floor(((z + MAP_WORLD_HALF) / MAP_WORLD_SIZE) * 10)));
  return `${MAP_GRID_COLS[col]}${MAP_GRID_ROWS[row]}`;
}

/**
 * World.landmarks からランドマークマーカー一覧を作る。無い場合は []。
 * （Team A のデータが未着でもエラーにならないよう防御的に ?? []）。
 */
export function getLandmarkMarkers(world: World | null | undefined): LandmarkMarker[] {
  if (!world) return [];
  return (world.landmarks ?? []).map((l) => ({
    name: l.name,
    kind: l.kind,
    x: l.x,
    z: l.z,
  }));
}

/**
 * バス経路（from→to・現在位置）をマップ座標に変換する。
 * bus が null / 未指定なら null（バス搭乗中でないときは描かない）。
 */
export function busRouteMapPoints(
  bus: { from: { x: number; z: number }; to: { x: number; z: number }; pos?: { x: number; z: number } | null } | null | undefined,
  size: number,
): BusRouteMapData | null {
  if (!bus) return null;
  return {
    from: worldToMap(bus.from.x, bus.from.z, size),
    to: worldToMap(bus.to.x, bus.to.z, size),
    pos: bus.pos ? worldToMap(bus.pos.x, bus.pos.z, size) : null,
  };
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

/**
 * 全体マップのクリック／タップ位置をワールド座標に変換する（着地点ピン用）。
 * canvas の表示サイズ（CSS px）と内部解像度（size）が違っても、
 * getBoundingClientRect の比率で補正する。範囲外は端にクランプする。
 */
export function mapClickToWorld(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  size: number,
): { x: number; z: number } {
  const rx = rect.width > 0 ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) : 0.5;
  const ry = rect.height > 0 ? Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)) : 0.5;
  return mapToWorld(rx * size, ry * size, size);
}

/**
 * 全体マップを閉じるキーか。Esc は常に閉じる。マップキー自体は設定済みの
 * バインド（主＋副のコード一覧）に従うため、キーを変更しても閉じられる。
 * 固定の KeyM では判定しない（変更後に M で閉じてしまう不具合の防止）。
 */
export function isMapCloseCode(code: string, mapKeyCodes: readonly string[]): boolean {
  return code === "Escape" || mapKeyCodes.includes(code);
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
 * 14か所あるはずで、0件なら呼び出し側（＝ワールド生成）がおかしい。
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
 * HUD の botDots をマップ上のマーカーに変換する。本家通り、敵の位置は
 * 表示しない（2330-map #12）：味方（ally=true）で生きているボットだけ
 * を返す。敵はフィルタで落とす。FortniteGame.tsx は触らないため、
 * ここ（fortniteMap.ts の描画側）で区別する。ally の区別が無い
 * 入力（旧データ）は描かない（敵かもしれないため安全側に倒す）。
 */
export function botMarkers(
  bots: { x: number; z: number; alive: boolean; ally: boolean }[],
  size: number,
): BotMarker[] {
  const out: BotMarker[] = [];
  for (const b of bots) {
    if (!b.alive) continue;
    if (!b.ally) continue;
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
 * 地形の明るさ 0..1（heightAt を 1〜56m から正規化。山の頂上は約 60〜75m）。
 * マップ背景の濃淡に使うだけの表示用。world が無ければ 0.5（平坦）を返す。
 */
export function terrainLightness(world: World | null | undefined, x: number, z: number): number {
  if (!world) return 0.5;
  const h = world.heightAt(x, z);
  return Math.max(0, Math.min(1, (h - 1) / 55));
}

/**
 * マップの地形セル1マスの色（2330-map #6・#9、2026-12-07・Barrier Bay 化）。
 * バイオームで塗り分ける：雪＝白、青い森＝青みがかった緑、秋の森＝橙がかった
 * 茶、それ以外＝高さで濃淡の付いた緑。低地（h < 2.2）は砂浜色。
 * 湖の周り（楕円の 1.5倍以内）はスラープ色にする。
 */
export function terrainCellColor(
  world: World | null | undefined,
  x: number,
  z: number,
): string {
  if (!world) return "rgb(24, 64, 40)";
  const h = world.heightAt(x, z);
  const t = terrainLightness(world, x, z);
  if (h < 2.2) return "rgb(194, 168, 107)";
  const biome = getBiome(x, z);
  if (biome === "snow") {
    const v = Math.round(225 + t * 25);
    return `rgb(${v}, ${v}, ${Math.min(255, v + 5)})`;
  }
  if (biome === "cherry") {
    return `rgb(${Math.round(96 + t * 24)}, ${Math.round(128 + t * 20)}, ${Math.round(168 + t * 18)})`;
  }
  if (biome === "desert") {
    return `rgb(${Math.round(172 + t * 26)}, ${Math.round(112 + t * 18)}, ${Math.round(64 + t * 12)})`;
  }
  // スラープ地帯：湖の周りは明るい青。
  for (const lake of world.lakes ?? []) {
    const ex = (x - lake.x) / (lake.rx * 1.5);
    const ez = (z - lake.z) / (lake.rz * 1.5);
    if (ex * ex + ez * ez <= 1) return `rgb(${Math.round(52 + t * 20)}, ${Math.round(148 + t * 22)}, ${Math.round(216 + t * 16)})`;
  }
  const green = Math.round(52 + t * 42);
  const blue = Math.round(40 - t * 18);
  return `rgb(24, ${green}, ${Math.max(18, blue)})`;
}

/** 角丸長方形のパスを作る（g.roundRect が無い環境でも動くよう自前で組む）。 */
export function roundRectPath(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  g.beginPath();
  g.moveTo(x + r, y);
  g.lineTo(x + w - r, y);
  g.quadraticCurveTo(x + w, y, x + w, y + r);
  g.lineTo(x + w, y + h - r);
  g.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  g.lineTo(x + r, y + h);
  g.quadraticCurveTo(x, y + h, x, y + h - r);
  g.lineTo(x, y + r);
  g.quadraticCurveTo(x, y, x + r, y);
  g.closePath();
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
  /**
   * バス経路（2330-map #11）。バス搭乗中にだけ渡す。null / 未指定なら
   * 経路線を描かない。FortniteGame.tsx から busPos が渡されるまでは
   * 未指定のままになる（配線は次ラウンド送り。描画側は実装済み）。
   */
  bus?: {
    from: { x: number; z: number };
    to: { x: number; z: number };
    /** バスの現在位置。null / 未指定なら経路線だけ描く。 */
    pos?: { x: number; z: number } | null;
  } | null;
}

/**
 * マップ1枚分を canvas に描く。ミニマップと全体マップで共通。
 * 描くもの（下から上へ）：周囲の海 → 島（砂浜の海岸線＋地形の濃淡・
 * バイオーム色）→ グリッド（全体マップのみ）→ 湖 → 川 → 道路・橋 →
 * 壁 →
 * バス経路（搭乗中のみ）→ ストーム外の紫かぶせ → ストーム円
 * （紫）→ 次の円（白）→ 安全地帯への経路（白／青）→ POIドット＋名前 →
 * ランドマーク（◆＋名前）→ リブートバン（＋）→ 味方ボット（緑のみ。
 * 敵は本家通り表示しない）→ ピン（黄／赤ダイヤ）→
 * プレイヤー向き矢印（青）→ バスの現在位置 → 北（N）の表示。
 */
// ---- マップ背景キャッシュ ----
// 地形（16x16=256回の heightAt サンプリング）・湖・川・グリッド・道路・
// 橋・壁は試合中変わらないため、ワールド×サイズ×ラベル有無ごとに
// オフスクリーン canvas へ1回だけ描いて使い回す。HUD 更新のたびに描くのは
// ストーム・ピン・プレイヤー等の動くものだけになる。
// ワールドは試合ごとに作り直されるため WeakMap で保持し、試合が終われば
// 自然に解放される（新しい試合で古い背景が残らない）。
const mapBackgroundCache = new WeakMap<object, Map<string, HTMLCanvasElement>>();
let mapBackgroundHits = 0;
let mapBackgroundMisses = 0;
let mapTerrainSamples = 0;

/** 背景キャッシュの計測値（描画コスト削減の確認・テスト用）。 */
export function fortniteMapBackgroundStats(): {
  hits: number;
  misses: number;
  terrainSamples: number;
} {
  return { hits: mapBackgroundHits, misses: mapBackgroundMisses, terrainSamples: mapTerrainSamples };
}

/** 背景キャッシュ計測のリセット（テスト用）。 */
export function resetFortniteMapBackgroundStats(): void {
  mapBackgroundHits = 0;
  mapBackgroundMisses = 0;
  mapTerrainSamples = 0;
}

function drawMapBackground(g: CanvasRenderingContext2D, input: MapDrawInput): void {
  const size = input.size;
  const W = size;
  const H = size;
  g.clearRect(0, 0, W, H);

  // 背景：周囲の海（2330-map #6）。島は角丸の形で描き、海岸線が
  // 分かるように砂浜色の縁を残す。
  g.fillStyle = "rgb(22, 78, 126)";
  g.fillRect(0, 0, W, H);
  const islandInset = W * 0.025;
  const islandR = W * 0.1;
  roundRectPath(g, islandInset, islandInset, W - islandInset * 2, H - islandInset * 2, islandR);
  g.fillStyle = "rgb(194, 168, 107)";
  g.fill();
  // 地形：16x16 セルで heightAt をサンプリングして濃淡・バイオーム色
  // を付ける（ミニマップ 200px なら 256 回の呼び出し）。島の形の
  // 内側だけに描く（海岸線の砂浜が縁として残る）。
  const terrainInset = W * 0.04;
  const terrainR = W * 0.085;
  g.save();
  roundRectPath(g, terrainInset, terrainInset, W - terrainInset * 2, H - terrainInset * 2, terrainR);
  g.clip();
  g.fillStyle = "rgb(24, 64, 40)";
  g.fillRect(0, 0, W, H);
  if (input.showTerrain && input.world) {
    const cells = 16;
    mapTerrainSamples += cells * cells;
    const cw = W / cells;
    for (let j = 0; j < cells; j++) {
      for (let i = 0; i < cells; i++) {
        const wx = -MAP_WORLD_HALF + ((i + 0.5) / cells) * MAP_WORLD_SIZE;
        const wz = -MAP_WORLD_HALF + ((j + 0.5) / cells) * MAP_WORLD_SIZE;
        g.fillStyle = terrainCellColor(input.world, wx, wz);
        g.fillRect(i * cw, j * cw, cw + 1, cw + 1);
      }
    }
  } else if (input.world) {
    // showTerrain=false でもバイオームの大まかな塗り分けだけ残す。
    g.fillStyle = "rgb(24, 64, 40)";
    g.fillRect(0, 0, W, H);
  }
  // 湖（2330-map #5、2026-12-07・浅瀬の縁を追加）：水色の楕円。
  if (input.world) {
    for (const lake of input.world.lakes ?? []) {
      const c = worldToMap(lake.x, lake.z, size);
      const rx = (lake.rx / MAP_WORLD_SIZE) * size;
      const rz = (lake.rz / MAP_WORLD_SIZE) * size;
      // 浅瀬の縁（湖より一回り大きい砂色の楕円）。
      g.fillStyle = "rgba(194, 168, 107, 0.55)";
      g.beginPath();
      g.ellipse(c.x, c.y, Math.max(1, rx * 1.3), Math.max(1, rz * 1.3), 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = "rgba(74, 163, 223, 0.9)";
      g.beginPath();
      g.ellipse(c.x, c.y, Math.max(1, rx), Math.max(1, rz), 0, 0, Math.PI * 2);
      g.fill();
    }
    // 川（2026-11-27・エディット配線。マップ地形・建築改善で追加された
    // world.rivers を、湖と同じ色で幅 river.width の帯として描く）。
    for (const river of input.world.rivers ?? []) {
      const path = river.path ?? [];
      if (path.length < 2) continue;
      const p0 = worldToMap(path[0].x, path[0].z, size);
      g.strokeStyle = "rgba(74, 163, 223, 0.9)";
      g.lineWidth = Math.max(1, (river.width / MAP_WORLD_SIZE) * size);
      g.lineCap = "round";
      g.lineJoin = "round";
      g.beginPath();
      g.moveTo(p0.x, p0.y);
      for (let i = 1; i < path.length; i++) {
        const p = worldToMap(path[i].x, path[i].z, size);
        g.lineTo(p.x, p.y);
      }
      g.stroke();
    }
  }
  g.restore();

  // グリッド（2330-map #13。全体マップのみ＝showLabels のときだけ）。
  // A〜J・1〜10、1マス＝200m。線は薄く、ラベルは上辺・左辺に置く。
  if (input.showLabels) {
    const step = size / 10;
    g.strokeStyle = "rgba(255, 255, 255, 0.22)";
    g.lineWidth = 1;
    for (let k = 1; k < 10; k++) {
      g.beginPath();
      g.moveTo(k * step, 0);
      g.lineTo(k * step, H);
      g.stroke();
      g.beginPath();
      g.moveTo(0, k * step);
      g.lineTo(W, k * step);
      g.stroke();
    }
    const scale = size / 200;
    g.font = `700 ${Math.max(11, 13 * scale)}px sans-serif`;
    g.textAlign = "center";
    g.fillStyle = "rgba(255, 255, 255, 0.9)";
    g.lineWidth = 3;
    g.strokeStyle = "rgba(0,0,0,0.7)";
    for (let k = 0; k < 10; k++) {
      const cx = (k + 0.5) * step;
      g.strokeText(MAP_GRID_COLS[k], cx, 16 * scale);
      g.fillText(MAP_GRID_COLS[k], cx, 16 * scale);
      const cy = (k + 0.5) * step;
      g.strokeText(String(MAP_GRID_ROWS[k]), 12 * scale, cy + 4 * scale);
      g.fillText(String(MAP_GRID_ROWS[k]), 12 * scale, cy + 4 * scale);
    }
  }

  // 道路・橋（2330-map #7。全体マップ・ミニマップ両方に描く）。
  if (input.world) {
    const scale = size / 200;
    for (const road of input.world.roads ?? []) {
      const path = road.path ?? [];
      if (path.length < 2) continue;
      g.strokeStyle = "rgba(64, 64, 64, 0.9)";
      g.lineWidth = Math.max(2, 4 * scale);
      g.beginPath();
      path.forEach((pt, i) => {
        const p = worldToMap(pt.x, pt.z, size);
        if (i === 0) g.moveTo(p.x, p.y);
        else g.lineTo(p.x, p.y);
      });
      g.stroke();
    }
    for (const bridge of input.world.bridges ?? []) {
      const c = worldToMap(bridge.x, bridge.z, size);
      const len = (bridge.length / MAP_WORLD_SIZE) * size;
      const wid = Math.max(3, (bridge.width / MAP_WORLD_SIZE) * size);
      g.save();
      g.translate(c.x, c.y);
      g.rotate(-bridge.rotY);
      g.fillStyle = "rgba(138, 109, 75, 0.95)";
      g.fillRect(-wid / 2, -len / 2, wid, len);
      g.strokeStyle = "rgba(255, 255, 255, 0.7)";
      g.lineWidth = 1;
      g.strokeRect(-wid / 2, -len / 2, wid, len);
      g.restore();
    }
  }

  // 巨大な壁（2026-12-07・Barrier Bay 化）：東の縁を走る淡い石の線。
  // getWallX で 40m ごとにサンプリングしてポリラインで描く。
  // 全体マップ・ミニマップ両方に描く（ストーム円より下の層）。
  {
    g.strokeStyle = "rgba(216, 210, 196, 0.95)";
    g.lineWidth = Math.max(2, size / 90);
    g.lineCap = "round";
    g.beginPath();
    for (let z = -1000; z <= 1000; z += 40) {
      const p = worldToMap(getWallX(z), z, size);
      if (z === -1000) g.moveTo(p.x, p.y);
      else g.lineTo(p.x, p.y);
    }
    g.stroke();
    if (input.showLabels) {
      const mid = worldToMap(getWallX(0), 0, size);
      const s2 = size / 200;
      g.font = `700 ${Math.max(10, 12 * s2)}px sans-serif`;
      g.textAlign = "center";
      g.lineWidth = 3;
      g.strokeStyle = "rgba(0,0,0,0.85)";
      g.strokeText("壁", mid.x - 14 * s2, mid.y);
      g.fillStyle = "#ffffff";
      g.fillText("壁", mid.x - 14 * s2, mid.y);
    }
  }

}

export function drawFortniteMap(
  g: CanvasRenderingContext2D,
  input: MapDrawInput,
): void {
  const size = input.size;
  const W = size;
  const H = size;
  // 背景はキャッシュから貼る（ワールドがある場合のみ。document が無い
  // 環境では従来どおり毎回描く）。
  let cached: HTMLCanvasElement | null = null;
  if (input.world && typeof document !== "undefined") {
    const key = `${size}|${input.showLabels ? 1 : 0}|${input.showTerrain ? 1 : 0}`;
    let perWorld = mapBackgroundCache.get(input.world);
    if (!perWorld) {
      perWorld = new Map();
      mapBackgroundCache.set(input.world, perWorld);
    }
    cached = perWorld.get(key) ?? null;
    if (cached) {
      mapBackgroundHits++;
    } else {
      mapBackgroundMisses++;
      const off = document.createElement("canvas");
      off.width = size;
      off.height = size;
      const og = off.getContext("2d");
      if (og) {
        drawMapBackground(og, input);
        perWorld.set(key, off);
        cached = off;
      }
    }
  }
  if (cached) {
    g.clearRect(0, 0, size, size);
    g.drawImage(cached, 0, 0);
  } else {
    drawMapBackground(g, input);
  }

  // バス経路（2330-map #11。bus が渡されたとき＝バス搭乗中のみ）。
  const busRoute = busRouteMapPoints(input.bus ?? null, size);
  if (busRoute) {
    g.strokeStyle = "rgba(56, 189, 248, 0.95)";
    g.lineWidth = Math.max(2, size / 160);
    g.setLineDash([10, 6]);
    g.beginPath();
    g.moveTo(busRoute.from.x, busRoute.from.y);
    g.lineTo(busRoute.to.x, busRoute.to.y);
    g.stroke();
    g.setLineDash([]);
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

  // POI（名前付きの場所。14か所）。ドット＋アクセント色の枠。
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

  // ランドマーク（2330-map #4）。琥珀色のダイヤ＋名前（全体マップのみ）。
  for (const lm of getLandmarkMarkers(input.world)) {
    const p = worldToMap(lm.x, lm.z, size);
    const s = 5 * scale;
    g.fillStyle = "#f59e0b";
    g.beginPath();
    g.moveTo(p.x, p.y - s);
    g.lineTo(p.x + s, p.y);
    g.lineTo(p.x, p.y + s);
    g.lineTo(p.x - s, p.y);
    g.closePath();
    g.fill();
    g.strokeStyle = "#ffffff";
    g.lineWidth = 1.5;
    g.stroke();
    if (input.showLabels) {
      g.font = `700 ${Math.max(10, 12 * scale)}px sans-serif`;
      g.textAlign = "center";
      g.lineWidth = 3;
      g.strokeStyle = "rgba(0,0,0,0.85)";
      g.strokeText(lm.name, p.x, p.y - 9 * scale);
      g.fillStyle = "#ffffff";
      g.fillText(lm.name, p.x, p.y - 9 * scale);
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

  // ボット（2330-map #12。本家通り、敵は表示しない。味方だけ緑で描く。
  // botMarkers が敵を除外済みのため、ここに来るのは味方だけ）。
  for (const b of botMarkers(input.bots, size)) {
    g.fillStyle = "#22c55e";
    g.beginPath();
    g.arc(b.x, b.y, 3.5 * scale, 0, Math.PI * 2);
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

  // バスの現在位置（2330-map #11。経路線と一緒に渡されたときだけ）。
  if (busRoute && busRoute.pos) {
    g.fillStyle = "#38bdf8";
    g.beginPath();
    g.arc(busRoute.pos.x, busRoute.pos.y, Math.max(4, 6 * scale), 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = "#ffffff";
    g.lineWidth = 2;
    g.stroke();
    if (input.showLabels) {
      g.font = `700 ${Math.max(10, 12 * scale)}px sans-serif`;
      g.textAlign = "center";
      g.lineWidth = 3;
      g.strokeStyle = "rgba(0,0,0,0.85)";
      g.strokeText("バス", busRoute.pos.x, busRoute.pos.y - 10 * scale);
      g.fillStyle = "#ffffff";
      g.fillText("バス", busRoute.pos.x, busRoute.pos.y - 10 * scale);
    }
  }

  // 北（N）の表示。マップの上（-Z）が北。
  g.font = `800 ${Math.max(11, 14 * scale)}px sans-serif`;
  g.textAlign = "center";
  g.fillStyle = "#ffffff";
  g.strokeStyle = "rgba(0,0,0,0.8)";
  g.lineWidth = 3;
  g.strokeText("N", size / 2, 16 * scale);
  g.fillText("N", size / 2, 16 * scale);
}
