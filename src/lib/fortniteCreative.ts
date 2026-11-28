// フォートナイト・クリエ（自由建築モード）の島・保存・設定。
// 設計書項目4（2026-11-25・クリエ班）。three には依存しない純粋ロジックのみ。
// エンジン（fortniteEngine.ts）がここから島の生成・設定・ピース上限を読み、
// FortniteGame.tsx がここから保存スロット・島設定パネルの操作を行う。
// 1v1班（並行）もエディット穴の描画に wallHoleSegments を流用すること。
//
// 保存先は localStorage（サーバー保存なし）。島コード共有は作らない（第2弾）。

import type {
  BuildMaterial,
  BuildPiece,
  BuildPieceType,
  GameState,
  Vec3,
  World,
} from "./fortniteTypes";
import { pieceHpFor } from "./fortniteBuild";

/** 保存JSONのバージョン。ピースの型が変わったら上げること。 */
export const CREATIVE_VERSION = 1;

/** 島あたりのピース数上限（設計書の設計値。描画負荷のため）。 */
export const CREATIVE_PIECE_LIMIT = 500;

/** クリエの島の半辺（m）。400×400m の平らな空き島。 */
export const CREATIVE_ISLAND_HALF = 200;

/** クリエの素材（本家の「実質無限」に相当。各9999で固定）。 */
export const CREATIVE_MATERIALS = 9999;

/** フライの移動速度（m/s）。歩行 6m/s の2倍。Shift でさらに2倍（24m/s）。 */
export const CREATIVE_FLY_SPEED = 12;

/** Space二回押しとみなす間隔（ms。本家は二回押しで飛行モードに入る）。 */
export const CREATIVE_FLY_DOUBLE_PRESS_MS = 350;

/** 削除（Deleteキー）の到達距離（m。P1のエディットと同じ 5m）。 */
export const CREATIVE_DELETE_RANGE = 5;

// ---- 島の生成 ----

/**
 * クリエの平らな空き島（400×400m・高低差なし・プロップなし・建物なし）。
 * World 型は BR と同じ形で返すため、エンジン・描画班はそのまま使える。
 * heightAt は常に 0（平ら）。lootSpots / chestSpots は空
 * （ストームなし・ボットなし・ルートなし・武器なし）。
 */
export function createCreativeWorld(seed: number): World {
  return {
    seed,
    size: CREATIVE_ISLAND_HALF * 2,
    half: CREATIVE_ISLAND_HALF,
    heightAt: () => 0,
    props: [],
    buildings: [],
    pois: [],
    lootSpots: [],
    chestSpots: [],
    busFrom: { x: 0, y: 0, z: 0 },
    busTo: { x: 0, y: 0, z: 0 },
  };
}

// ---- 島設定（My Island・簡易版） ----

/** 重力の設定値。 */
export type CreativeGravity = "normal" | "low" | "high";
/** 時間制限（秒）。0 = なし。 */
export type CreativeTimeLimit = 0 | 300 | 600;

export interface CreativeSettings {
  /** 落下ダメージ on/off（既定 on。本家 My Island の既定に合わせる）。 */
  fallDamage: boolean;
  /** 重力（既定 normal。low = 0.5倍・high = 1.5倍）。 */
  gravity: CreativeGravity;
  /** 飛行 on/off（既定 on。off のとき Space二回押しでも飛べない）。 */
  fly: boolean;
  /** 時間制限（既定 0=なし。超過で自動終了してロビーに戻る）。 */
  timeLimit: CreativeTimeLimit;
}

export const DEFAULT_CREATIVE_SETTINGS: CreativeSettings = {
  fallDamage: true,
  gravity: "normal",
  fly: true,
  timeLimit: 0,
};

/** 重力倍率（通常の重力 -25m/s^2 に掛ける）。 */
export const CREATIVE_GRAVITY_MULT: Record<CreativeGravity, number> = {
  normal: 1,
  low: 0.5,
  high: 1.5,
};

export const CREATIVE_TIME_LIMIT_LABELS: Record<CreativeTimeLimit, string> = {
  0: "なし",
  300: "5分",
  600: "10分",
};

const CREATIVE_SETTINGS_KEY = "xcord:fortnite:creative:settings";

/** 現在の島設定（モジュール内に保持。エンジンが毎ティック読む）。 */
let currentCreativeSettings: CreativeSettings = {
  ...DEFAULT_CREATIVE_SETTINGS,
};

export function getCreativeSettings(): CreativeSettings {
  return { ...currentCreativeSettings };
}

export function setCreativeSettings(next: Partial<CreativeSettings>): CreativeSettings {
  currentCreativeSettings = { ...currentCreativeSettings, ...next };
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(
        CREATIVE_SETTINGS_KEY,
        JSON.stringify(currentCreativeSettings),
      );
    }
  } catch {
    // 保存できなくても遊べる
  }
  return { ...currentCreativeSettings };
}

/** 保存された島設定を読み、モジュール内の現在値に反映する（起動時に呼ぶ）。 */
export function loadCreativeSettings(): CreativeSettings {
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(CREATIVE_SETTINGS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<CreativeSettings>;
        currentCreativeSettings = {
          fallDamage: parsed.fallDamage !== false,
          gravity:
            parsed.gravity === "low" || parsed.gravity === "high"
              ? parsed.gravity
              : "normal",
          fly: parsed.fly !== false,
          timeLimit:
            parsed.timeLimit === 300 || parsed.timeLimit === 600
              ? parsed.timeLimit
              : 0,
        };
      }
    }
  } catch {
    // 壊れていれば既定値のまま
  }
  return { ...currentCreativeSettings };
}

/**
 * 時間制限の超過判定（純粋関数。プローブ・UIの両方から使う）。
 * timeLimit が 0（なし）のときは常に false。
 */
export function creativeTimeUp(
  state: GameState,
  settings: CreativeSettings,
): boolean {
  if (settings.timeLimit <= 0) return false;
  return state.time >= settings.timeLimit;
}

// ---- クリエイティブの XP（2026-11-28 19巡 新-3） ----
// 本家はどのモードで稼いだ XP も全パスに同時反映される（2024-12-01 以降）。
// xcord はクリエで遊んでもパスが一切進まなかったため、プレイ時間と
// 建築数に応じた XP をエンジンがセッション中に少しずつ付与する。
// BR 1試合の約 9,000 XP（1902 B-3 のアコレード制）に対し、クリエは
// 放置・量産での稼ぎを防ぐため 1セッション 4,000 XP で頭打ちにする。

/** クリエの時間 XP：60秒ごとに付与する XP。 */
export const CREATIVE_XP_PER_MINUTE = 300;
/** クリエの時間 XP のセッション上限（10分で頭打ち）。 */
export const CREATIVE_XP_TIME_CAP = 3000;
/** クリエの建築 XP：10ピースごとに付与する XP。 */
export const CREATIVE_XP_PER_10_PIECES = 100;
/** クリエの建築 XP のセッション上限（100ピース分で頭打ち）。 */
export const CREATIVE_XP_BUILD_CAP = 1000;
/** クリエの XP のセッション合計上限（時間＋建築の合計）。 */
export const CREATIVE_XP_SESSION_CAP = 4000;

/**
 * クリエイティブの累計 XP を計算する（純粋関数。エンジン・プローブ共用）。
 * playSeconds：セッションの累計プレイ時間（秒）。piecesBuilt：建てた
 * ピース数。alreadyAwarded：このセッションで付与済みの XP。
 * 時間 XP（60秒ごとに 300、上限 3000）と建築 XP（10ピースごとに 100、
 * 上限 1000）の合計をセッション上限 4000 で頭打ちし、付与済み分を
 * 引いた「今回付与すべき分」を返す。0 以下なら 0。
 */
export function calcCreativeXp(args: {
  playSeconds: number;
  piecesBuilt: number;
  alreadyAwarded: number;
}): { xp: number; timeXp: number; buildXp: number } {
  // 1e-6 の余裕：dt=1/60 の累積は浮動小数点誤差で 60.0 を僅かに下回る
  // ことがあり（59.9999999…秒）、そのまま floor すると 60秒ちょうどで
  // 0XP になってしまうため。
  const seconds = Math.max(0, Math.floor(args.playSeconds + 1e-6));
  const pieces = Math.max(0, Math.floor(args.piecesBuilt));
  const already = Math.max(0, Math.floor(args.alreadyAwarded));
  const timeXp = Math.min(
    CREATIVE_XP_TIME_CAP,
    Math.floor(seconds / 60) * CREATIVE_XP_PER_MINUTE,
  );
  const buildXp = Math.min(
    CREATIVE_XP_BUILD_CAP,
    Math.floor(pieces / 10) * CREATIVE_XP_PER_10_PIECES,
  );
  const total = Math.min(CREATIVE_XP_SESSION_CAP, timeXp + buildXp);
  return { xp: Math.max(0, total - already), timeXp, buildXp };
}

// ---- エディットした壁の穴の描画（1v1班と共有） ----

/**
 * エディットで穴が開いた壁を描くための分割ボックス（共有関数）。
 * 壁ピースは 4×4×4m の箱として描かれる。穴は中央の 2×2m を
 * 前後（Z方向）に貫通する開口部とし、残りを左右の柱＋上下の桟の
 * 4つの箱に分ける。戻り値はピース中心からの相対オフセットとサイズ。
 * 描画班（FortniteGame.tsx・1v1班のデュエル描画）はこの配列の通りに
 * 箱を並べること。穴の部分だけ描かないため、開けた穴が見える。
 * 壁以外・edited でないピースには使わないこと。
 */
export function wallHoleSegments(): {
  dx: number;
  dy: number;
  dz: number;
  w: number;
  h: number;
  d: number;
}[] {
  return [
    // 左の柱（x -2..-1・高さ 4m・奥行き 4m）
    { dx: -1.5, dy: 0, dz: 0, w: 1, h: 4, d: 4 },
    // 右の柱（x 1..2）
    { dx: 1.5, dy: 0, dz: 0, w: 1, h: 4, d: 4 },
    // 上の桟（x -1..1・y 1..2）
    { dx: 0, dy: 1.5, dz: 0, w: 2, h: 1, d: 4 },
    // 下の桟（x -1..1・y -2..-1）
    { dx: 0, dy: -1.5, dz: 0, w: 2, h: 1, d: 4 },
  ];
}

/**
 * 3x3 エディットタイルの描画セグメント（0702 #4・2026-11-26）。
 * openTiles に入っているタイルを除いた、残りのタイル1枚ずつの箱を返す。
 * 1タイルは 4/3 x 4/3m（奥行き 4m。壁全体と同じ）。
 * dx = 左右（col-1 に 4/3 を掛けたもの）、dy = 上下（1-row に 4/3 を掛けたもの）。
 * wallHoleSegments（中央 2x2m の穴）とは別物。旧 edited のみの壁は
 * 従来通り wallHoleSegments を使う（FortniteGame.tsx 側で使い分ける）。
 */
export function wallTileSegments(openTiles: number[]): {
  dx: number;
  dy: number;
  dz: number;
  w: number;
  h: number;
  d: number;
}[] {
  const open = new Set(openTiles.filter((t) => Number.isInteger(t) && t >= 0 && t <= 8));
  const segs: { dx: number; dy: number; dz: number; w: number; h: number; d: number }[] = [];
  const size = 4 / 3;
  for (let tile = 0; tile < 9; tile++) {
    if (open.has(tile)) continue;
    const col = tile % 3;
    const row = Math.floor(tile / 3);
    segs.push({
      dx: (col - 1) * size,
      dy: (1 - row) * size,
      dz: 0,
      w: size,
      h: size,
      d: 4,
    });
  }
  return segs;
}

/**
 * 3x3 エディットタイルの描画セグメント（水平面版。2026-11-27・エディット配線）。
 * 床・屋根の残りタイル1枚ずつの箱を返す。1タイルは 4/3 x 4/3m
 * （厚さ 0.3m＝床の薄板と同じ）。壁版 wallTileSegments と同じ並び
 * （u＝左右、v＝奥行き＝facing 方向）で、グループの rotation.y =
 * facing に合わせたローカル座標に変換してある：dx = u（facing の右方向）、
 * dz = -v（ローカル +z は facing と逆向き）。dy = 0（ピース中心＝薄板の中心）。
 * 屋根は FortniteGame.tsx 側で dy を -1.85 にずらして底面に置く
 * （ピラミッドの代わりに平板で描く。穴が見えるための妥協）。
 */
export function floorTileSegments(openTiles: number[]): {
  dx: number;
  dy: number;
  dz: number;
  w: number;
  h: number;
  d: number;
}[] {
  const open = new Set(openTiles.filter((t) => Number.isInteger(t) && t >= 0 && t <= 8));
  const segs: { dx: number; dy: number; dz: number; w: number; h: number; d: number }[] = [];
  const size = 4 / 3;
  for (let tile = 0; tile < 9; tile++) {
    if (open.has(tile)) continue;
    const col = tile % 3;
    const row = Math.floor(tile / 3);
    const u = (col - 1) * size;
    const v = (1 - row) * size;
    segs.push({
      dx: u,
      dy: 0,
      dz: -v,
      w: size,
      h: 0.3,
      d: size,
    });
  }
  return segs;
}

// ---- 保存（localStorage・スロット3個） ----

/** 保存するピース1件の形（id は保存しない。読込時に振り直す）。 */
export interface SavedPieceData {
  type: BuildPieceType;
  material: BuildMaterial;
  gx: number;
  gz: number;
  level: number;
  hp: number;
}

export interface SavedIslandData {
  version: number;
  pieces: SavedPieceData[];
}

export interface CreativeSlot {
  /** スロットの名前（ユーザーが付けられる。既定は「島1」等）。 */
  name: string;
  /** 更新日時（ISO文字列。表示用）。 */
  updatedAt: string;
  data: SavedIslandData;
}

export const CREATIVE_SLOT_COUNT = 3;
const CREATIVE_SLOTS_KEY = "xcord:fortnite:creative:islands";

/** スロット一覧（空きは null。localStorage が無ければ全て空き）。 */
export function listCreativeSlots(): (CreativeSlot | null)[] {
  const empty: (CreativeSlot | null)[] = [null, null, null];
  try {
    if (typeof localStorage === "undefined") return empty;
    const raw = localStorage.getItem(CREATIVE_SLOTS_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return empty;
    const out: (CreativeSlot | null)[] = [null, null, null];
    for (let i = 0; i < CREATIVE_SLOT_COUNT; i++) {
      const s = parsed[i] as Partial<CreativeSlot> | null | undefined;
      if (
        s &&
        typeof s.name === "string" &&
        typeof s.updatedAt === "string" &&
        s.data &&
        typeof s.data === "object"
      ) {
        out[i] = {
          name: s.name,
          updatedAt: s.updatedAt,
          data: s.data as SavedIslandData,
        };
      }
    }
    return out;
  } catch {
    return empty;
  }
}

function writeCreativeSlots(slots: (CreativeSlot | null)[]): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(CREATIVE_SLOTS_KEY, JSON.stringify(slots));
  } catch {
    // 保存できなくても遊べる（容量オーバーのときは黙って諦める）
  }
}

/** 現在のピース一覧をスロットへ保存する（version を必ず入れる）。 */
export function saveCreativeIsland(
  slotIndex: number,
  name: string,
  pieces: BuildPiece[],
): CreativeSlot | null {
  if (slotIndex < 0 || slotIndex >= CREATIVE_SLOT_COUNT) return null;
  const slots = listCreativeSlots();
  const slot: CreativeSlot = {
    name: name.trim() === "" ? `島${slotIndex + 1}` : name.trim().slice(0, 20),
    updatedAt: new Date().toISOString(),
    data: {
      version: CREATIVE_VERSION,
      pieces: pieces.map((p) => ({
        type: p.type,
        material: p.material,
        gx: p.gx,
        gz: p.gz,
        level: p.level,
        hp: p.hp,
      })),
    },
  };
  slots[slotIndex] = slot;
  writeCreativeSlots(slots);
  return slot;
}

export type LoadCreativeResult =
  | { ok: true; data: SavedIslandData }
  | { ok: false; reason: "empty" | "version" | "broken" };

/**
 * スロットから島を読み込む。バージョン不一致なら
 * reason "version" を返し、UI は「古い島は読めません」と表示すること。
 */
export function loadCreativeIsland(slotIndex: number): LoadCreativeResult {
  const slots = listCreativeSlots();
  const slot = slots[slotIndex];
  if (!slot) return { ok: false, reason: "empty" };
  if (slot.data.version !== CREATIVE_VERSION) {
    return { ok: false, reason: "version" };
  }
  if (!Array.isArray(slot.data.pieces)) {
    return { ok: false, reason: "broken" };
  }
  return { ok: true, data: slot.data };
}

/** スロットを空にする。 */
export function clearCreativeSlot(slotIndex: number): void {
  if (slotIndex < 0 || slotIndex >= CREATIVE_SLOT_COUNT) return;
  const slots = listCreativeSlots();
  slots[slotIndex] = null;
  writeCreativeSlots(slots);
}

/**
 * スロットのエクスポート用 JSON（クリップボードにコピーする想定）。
 * 空きスロットなら null を返す。
 */
export function exportCreativeIsland(slotIndex: number): string | null {
  const slots = listCreativeSlots();
  const slot = slots[slotIndex];
  if (!slot) return null;
  return JSON.stringify(slot);
}

/** インポート用 JSON を検証してスロットへ入れる（貼り付け用）。 */
export function importCreativeIsland(
  slotIndex: number,
  json: string,
): LoadCreativeResult {
  if (slotIndex < 0 || slotIndex >= CREATIVE_SLOT_COUNT) {
    return { ok: false, reason: "broken" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { ok: false, reason: "broken" };
  }
  const p = parsed as Partial<CreativeSlot> | null;
  if (
    !p ||
    typeof p !== "object" ||
    typeof p.name !== "string" ||
    typeof p.updatedAt !== "string" ||
    !p.data ||
    typeof p.data !== "object"
  ) {
    return { ok: false, reason: "broken" };
  }
  const data = p.data as Partial<SavedIslandData>;
  if (data.version !== CREATIVE_VERSION || !Array.isArray(data.pieces)) {
    // バージョン不一致は古い島として扱う（broken ではなく version）。
    if (typeof data.version === "number" && data.version !== CREATIVE_VERSION) {
      return { ok: false, reason: "version" };
    }
    return { ok: false, reason: "broken" };
  }
  // ピース1件ずつ型を確認する（壊れた行があれば全体を拒否する）。
  for (const piece of data.pieces) {
    const pc = piece as Partial<SavedPieceData>;
    if (
      pc.type !== "wall" &&
      pc.type !== "floor" &&
      pc.type !== "stair" &&
      pc.type !== "roof"
    ) {
      return { ok: false, reason: "broken" };
    }
    if (
      pc.material !== "wood" &&
      pc.material !== "brick" &&
      pc.material !== "metal"
    ) {
      return { ok: false, reason: "broken" };
    }
    if (
      typeof pc.gx !== "number" ||
      typeof pc.gz !== "number" ||
      typeof pc.level !== "number" ||
      typeof pc.hp !== "number"
    ) {
      return { ok: false, reason: "broken" };
    }
  }
  const slots = listCreativeSlots();
  slots[slotIndex] = {
    name: p.name.slice(0, 20),
    updatedAt: p.updatedAt,
    data: data as SavedIslandData,
  };
  writeCreativeSlots(slots);
  return { ok: true, data: data as SavedIslandData };
}

/** 保存したピース一覧を現在の GameState へ反映する（読込時に使う）。 */
export function applyIslandPieces(
  state: GameState,
  data: SavedIslandData,
): number {
  const pieces: BuildPiece[] = [];
  for (const saved of data.pieces) {
    // 15巡 B-2：最大HPはピース種別ごとに決める（階段・床・屋根は壁より低い）。
    const maxHp = pieceHpFor(saved.type, saved.material).max;
    pieces.push({
      id: state.nextId++,
      type: saved.type,
      material: saved.material,
      gx: saved.gx,
      gz: saved.gz,
      level: saved.level,
      hp: Math.max(1, Math.min(maxHp, Math.floor(saved.hp))),
      maxHp,
      ownerId: state.player.id,
    });
  }
  state.pieces = pieces;
  return pieces.length;
}

/**
 * ピース一覧の署名（未保存の変更の検出用）。
 * 並び順も含めて JSON 化する。保存・読込の直後にこの値を控え、
 * 現在の pieces と比べることで「未保存の変更があるか」が分かる。
 */
export function islandSignature(pieces: BuildPiece[]): string {
  return JSON.stringify(
    pieces.map((p) => [
      p.type,
      p.material,
      p.gx,
      p.gz,
      p.level,
      p.hp,
      p.edited === true,
    ]),
  );
}

/** 削除対象を探す方向ベクトル（yaw=0 で -Z が前。build 班と共有）。 */
export function creativeDeleteTarget(
  state: GameState,
  f: { pos: Vec3; yaw: number; id: string },
): BuildPiece | null {
  const fx = -Math.sin(f.yaw);
  const fz = -Math.cos(f.yaw);
  let best: BuildPiece | null = null;
  let bestD = Infinity;
  for (const p of state.pieces) {
    if (p.ownerId !== f.id) continue;
    const dx = p.gx * 4 - f.pos.x;
    const dz = p.gz * 4 - f.pos.z;
    const d = Math.hypot(dx, dz);
    if (d > CREATIVE_DELETE_RANGE || d >= bestD) continue;
    // 前方にあるものだけ（真横・真後ろは対象外。至近距離 1m 未満は例外）。
    if (d >= 1 && (dx * fx + dz * fz) / d < 0.3) continue;
    best = p;
    bestD = d;
  }
  return best;
}
