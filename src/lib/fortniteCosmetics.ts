// フォートナイトのスキン（コスメティック）カタログとロッカー保存。
// B班（スキン／ロッカー）が管理する。バトルパス班（D班）・ショップ班（C班）は
// このファイルの SKINS の id と unlockSkin を使って報酬スキンを付与すること。
// 保存先: localStorage "xcord:fortnite:cosmetics"（{ owned, equipped }）。
// SSR 安全（localStorage が無い環境では読み書きを何もしない）。
import type { Rarity } from "./fortniteTypes";

export interface FortniteSkin {
  id: string;
  name: string;
  rarity: Rarity;
  shirtColor: string;
  pantsColor: string;
  skinColor: string;
  accentColor: string;
  /** Vコイン価格。デフォルトスキンは 0。 */
  price: number;
}

export const DEFAULT_SKIN_ID = "default";

const COSMETICS_KEY = "xcord:fortnite:cosmetics";

export const SKINS: FortniteSkin[] = [
  {
    id: "default",
    name: "ブルー・ルーキー",
    rarity: "common",
    shirtColor: "#2f6fd0",
    pantsColor: "#1e3a5f",
    skinColor: "#f2c89b",
    accentColor: "#7fb3ff",
    price: 0,
  },
  {
    id: "ranger",
    name: "フォレストレンジャー",
    rarity: "uncommon",
    shirtColor: "#2e7d32",
    pantsColor: "#1b3a24",
    skinColor: "#f2c89b",
    accentColor: "#a5d6a7",
    price: 200,
  },
  {
    id: "striker",
    name: "クリムゾンストライカー",
    rarity: "rare",
    shirtColor: "#c62828",
    pantsColor: "#4a1020",
    skinColor: "#f2c89b",
    accentColor: "#ff8a80",
    price: 400,
  },
  {
    id: "pop",
    name: "ポップキャンディ",
    rarity: "rare",
    shirtColor: "#ec407a",
    pantsColor: "#4a1942",
    skinColor: "#f2c89b",
    accentColor: "#f8bbd0",
    price: 800,
  },
  {
    id: "snow",
    name: "ホワイトスノー",
    rarity: "epic",
    shirtColor: "#eceff1",
    pantsColor: "#90a4ae",
    skinColor: "#f2c89b",
    accentColor: "#b3e5fc",
    price: 1200,
  },
  {
    id: "shadow",
    name: "ミッドナイトシャドウ",
    rarity: "epic",
    shirtColor: "#6a1b9a",
    pantsColor: "#2a0a3d",
    skinColor: "#e8b98a",
    accentColor: "#ce93d8",
    price: 1200,
  },
  {
    id: "midnight",
    name: "ブラックミッドナイト",
    rarity: "epic",
    shirtColor: "#212121",
    pantsColor: "#111111",
    skinColor: "#d9a06b",
    accentColor: "#90caf9",
    price: 1200,
  },
  {
    id: "legend",
    name: "ゴールデンレジェンド",
    rarity: "legendary",
    shirtColor: "#f9a825",
    pantsColor: "#5d4037",
    skinColor: "#f2c89b",
    accentColor: "#ffe082",
    price: 1500,
  },
  // ---- 2026-11-25 ロビー・コスメ班で追加（合計16種） ----
  {
    id: "surfer",
    name: "サーフライダー",
    rarity: "uncommon",
    shirtColor: "#00acc1",
    pantsColor: "#006064",
    skinColor: "#e8b98a",
    accentColor: "#80deea",
    price: 300,
  },
  {
    id: "sunset",
    name: "メロウサンセット",
    rarity: "uncommon",
    shirtColor: "#ff8a65",
    pantsColor: "#4e342e",
    skinColor: "#f2c89b",
    accentColor: "#ffcc80",
    price: 300,
  },
  {
    id: "pixel",
    name: "ピクセルヒーロー",
    rarity: "rare",
    shirtColor: "#5c6bc0",
    pantsColor: "#1a237e",
    skinColor: "#f2c89b",
    accentColor: "#9fa8da",
    price: 500,
  },
  {
    id: "ember",
    name: "エンバーブレイズ",
    rarity: "rare",
    shirtColor: "#e64a19",
    pantsColor: "#3e2723",
    skinColor: "#d9a06b",
    accentColor: "#ffab91",
    price: 600,
  },
  {
    id: "volt",
    name: "ボルトスパーク",
    rarity: "rare",
    shirtColor: "#fdd835",
    pantsColor: "#424242",
    skinColor: "#f2c89b",
    accentColor: "#fff176",
    price: 800,
  },
  {
    id: "ninja",
    name: "シャドウニンジャ",
    rarity: "epic",
    shirtColor: "#37474f",
    pantsColor: "#102027",
    skinColor: "#e8b98a",
    accentColor: "#ef5350",
    price: 1200,
  },
  {
    id: "aurora",
    name: "オーロラウィスプ",
    rarity: "epic",
    shirtColor: "#7e57c2",
    pantsColor: "#311b92",
    skinColor: "#f2c89b",
    accentColor: "#80cbc4",
    price: 1200,
  },
  {
    id: "galaxy",
    name: "ギャラクシーナイト",
    rarity: "legendary",
    shirtColor: "#4527a0",
    pantsColor: "#12005e",
    skinColor: "#e8b98a",
    accentColor: "#ffd54f",
    price: 2000,
  },
];

export const DEFAULT_GLIDER_ID = "glider-default";
export const DEFAULT_PICKAXE_ID = "pickaxe-default";

/** グライダーの形状（種類ごとに異なるジオメトリで描く）。 */
export type GliderShape = "standard" | "wing" | "umbrella" | "surfboard";

/** グライダー（降下時の見た目。操作班との契約型）。 */
export interface GliderDef {
  id: string;
  name: string;
  rarity: Rarity;
  price: number;
  /** 形状。FortniteGame.tsx のグライダー描画が読む。 */
  shape: GliderShape;
  colors: { canopy: string; frame: string };
}

/** ツルハシ（収穫・近接攻撃時の見た目。操作班との契約型）。 */
export interface PickaxeDef {
  id: string;
  name: string;
  rarity: Rarity;
  price: number;
  colors: { head: string; handle: string };
}

export const GLIDERS: GliderDef[] = [
  {
    id: "glider-default",
    name: "スタンダードグライダー",
    rarity: "common",
    price: 0,
    shape: "standard",
    colors: { canopy: "#7fb3ff", frame: "#2f6fd0" },
  },
  {
    id: "glider-cloud",
    name: "クラウドサーファー",
    rarity: "uncommon",
    price: 400,
    shape: "surfboard",
    colors: { canopy: "#ffffff", frame: "#90caf9" },
  },
  {
    id: "glider-ember",
    name: "エンバーウィング",
    rarity: "rare",
    price: 800,
    shape: "wing",
    colors: { canopy: "#ff7043", frame: "#4a1020" },
  },
  {
    id: "glider-galaxy",
    name: "ギャラクシーセイル",
    rarity: "legendary",
    price: 1500,
    shape: "umbrella",
    colors: { canopy: "#7c4dff", frame: "#ffd54f" },
  },
];

export const PICKAXES: PickaxeDef[] = [
  {
    id: "pickaxe-default",
    name: "スタンダードツルハシ",
    rarity: "common",
    price: 0,
    colors: { head: "#9e9e9e", handle: "#5d4037" },
  },
  {
    id: "pickaxe-candy",
    name: "キャンディハンマー",
    rarity: "uncommon",
    price: 300,
    colors: { head: "#ec407a", handle: "#4a1942" },
  },
  {
    id: "pickaxe-frost",
    name: "フロストアックス",
    rarity: "rare",
    price: 700,
    colors: { head: "#b3e5fc", handle: "#37474f" },
  },
  {
    id: "pickaxe-golden",
    name: "ゴールデンピッケル",
    rarity: "legendary",
    price: 1500,
    colors: { head: "#ffd54f", handle: "#5d4037" },
  },
];

interface CosmeticsSave {
  owned: string[];
  equipped: string;
  /** 旧セーブには無いため optional。無い場合はデフォルトのみ所持扱い。 */
  ownedGliders?: string[];
  equippedGlider?: string;
  ownedPickaxes?: string[];
  equippedPickaxe?: string;
}

function loadSave(): CosmeticsSave {
  const fallback: CosmeticsSave = {
    owned: [DEFAULT_SKIN_ID],
    equipped: DEFAULT_SKIN_ID,
    ownedGliders: [DEFAULT_GLIDER_ID],
    equippedGlider: DEFAULT_GLIDER_ID,
    ownedPickaxes: [DEFAULT_PICKAXE_ID],
    equippedPickaxe: DEFAULT_PICKAXE_ID,
  };
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(COSMETICS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<CosmeticsSave>;
    const owned = Array.isArray(parsed.owned)
      ? parsed.owned.filter((id): id is string => typeof id === "string")
      : [DEFAULT_SKIN_ID];
    const equipped = typeof parsed.equipped === "string" ? parsed.equipped : DEFAULT_SKIN_ID;
    // グライダー／ツルハシ：旧セーブには無いのでデフォルトのみ所持扱い。
    // カタログに無い id は捨てる（将来の削除・改名に備える）。
    const ownedGliders = Array.isArray(parsed.ownedGliders)
      ? parsed.ownedGliders.filter(
          (id): id is string =>
            typeof id === "string" && GLIDERS.some((g) => g.id === id),
        )
      : [];
    if (!ownedGliders.includes(DEFAULT_GLIDER_ID)) ownedGliders.unshift(DEFAULT_GLIDER_ID);
    const equippedGlider =
      typeof parsed.equippedGlider === "string" &&
      ownedGliders.includes(parsed.equippedGlider)
        ? parsed.equippedGlider
        : DEFAULT_GLIDER_ID;
    const ownedPickaxes = Array.isArray(parsed.ownedPickaxes)
      ? parsed.ownedPickaxes.filter(
          (id): id is string =>
            typeof id === "string" && PICKAXES.some((p) => p.id === id),
        )
      : [];
    if (!ownedPickaxes.includes(DEFAULT_PICKAXE_ID)) ownedPickaxes.unshift(DEFAULT_PICKAXE_ID);
    const equippedPickaxe =
      typeof parsed.equippedPickaxe === "string" &&
      ownedPickaxes.includes(parsed.equippedPickaxe)
        ? parsed.equippedPickaxe
        : DEFAULT_PICKAXE_ID;
    return {
      owned: owned.length > 0 ? owned : [DEFAULT_SKIN_ID],
      equipped,
      ownedGliders,
      equippedGlider,
      ownedPickaxes,
      equippedPickaxe,
    };
  } catch {
    return fallback;
  }
}

function saveSave(save: CosmeticsSave): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(COSMETICS_KEY, JSON.stringify(save));
  } catch {
    // 保存失敗時は無視（容量不足などでもゲームは続行できる）。
  }
}

export function getSkinById(id: string): FortniteSkin | undefined {
  return SKINS.find((s) => s.id === id);
}

export function getOwnedSkinIds(): string[] {
  return loadSave().owned;
}

export function isSkinOwned(id: string): boolean {
  return loadSave().owned.includes(id);
}

export function getEquippedSkinId(): string {
  const save = loadSave();
  if (save.owned.includes(save.equipped) && getSkinById(save.equipped)) {
    return save.equipped;
  }
  return DEFAULT_SKIN_ID;
}

export function getEquippedSkin(): FortniteSkin {
  return getSkinById(getEquippedSkinId()) ?? SKINS[0];
}

export function setEquippedSkin(id: string): boolean {
  if (!isSkinOwned(id) || !getSkinById(id)) return false;
  const save = loadSave();
  save.equipped = id;
  saveSave(save);
  return true;
}

export function unlockSkin(id: string): void {
  const save = loadSave();
  if (!save.owned.includes(id)) {
    save.owned.push(id);
    saveSave(save);
  }
}

// ---- グライダー／ツルハシ（2026-11-25 ロビー・コスメ班） ----
// 操作班との契約：getEquippedGlider / getEquippedPickaxe / getGliderById /
// getPickaxeById / unlockGlider / unlockPickaxe / setEquippedGlider /
// setEquippedPickaxe をこの名前・形で export する。保存先はスキンと同じ
// localStorage "xcord:fortnite:cosmetics"（glider / pickaxe 欄を追加）。

export function getGliderById(id: string): GliderDef | undefined {
  return GLIDERS.find((g) => g.id === id);
}

export function getPickaxeById(id: string): PickaxeDef | undefined {
  return PICKAXES.find((p) => p.id === id);
}

export function getOwnedGliderIds(): string[] {
  return [...(loadSave().ownedGliders ?? [DEFAULT_GLIDER_ID])];
}

export function getOwnedPickaxeIds(): string[] {
  return [...(loadSave().ownedPickaxes ?? [DEFAULT_PICKAXE_ID])];
}

export function isGliderOwned(id: string): boolean {
  return getOwnedGliderIds().includes(id);
}

export function isPickaxeOwned(id: string): boolean {
  return getOwnedPickaxeIds().includes(id);
}

export function getEquippedGliderId(): string {
  const save = loadSave();
  const equipped = save.equippedGlider ?? DEFAULT_GLIDER_ID;
  if ((save.ownedGliders ?? []).includes(equipped) && getGliderById(equipped)) {
    return equipped;
  }
  return DEFAULT_GLIDER_ID;
}

export function getEquippedPickaxeId(): string {
  const save = loadSave();
  const equipped = save.equippedPickaxe ?? DEFAULT_PICKAXE_ID;
  if ((save.ownedPickaxes ?? []).includes(equipped) && getPickaxeById(equipped)) {
    return equipped;
  }
  return DEFAULT_PICKAXE_ID;
}

/** 装備中のグライダー。カタログが空でない限り null にはならない（デフォルトにフォールバック）。 */
export function getEquippedGlider(): GliderDef | null {
  return getGliderById(getEquippedGliderId()) ?? GLIDERS[0] ?? null;
}

/** 装備中のツルハシ。カタログが空でない限り null にはならない（デフォルトにフォールバック）。 */
export function getEquippedPickaxe(): PickaxeDef | null {
  return getPickaxeById(getEquippedPickaxeId()) ?? PICKAXES[0] ?? null;
}

/**
 * グライダーを解放する。未所持のものだけ追加し true を返す。
 * 既に所持・存在しない id は何もせず false。
 */
export function unlockGlider(id: string): boolean {
  if (!getGliderById(id)) return false;
  const save = loadSave();
  const owned = save.ownedGliders ?? [DEFAULT_GLIDER_ID];
  if (owned.includes(id)) return false;
  owned.push(id);
  save.ownedGliders = owned;
  saveSave(save);
  return true;
}

/**
 * ツルハシを解放する。未所持のものだけ追加し true を返す。
 * 既に所持・存在しない id は何もせず false。
 */
export function unlockPickaxe(id: string): boolean {
  if (!getPickaxeById(id)) return false;
  const save = loadSave();
  const owned = save.ownedPickaxes ?? [DEFAULT_PICKAXE_ID];
  if (owned.includes(id)) return false;
  owned.push(id);
  save.ownedPickaxes = owned;
  saveSave(save);
  return true;
}

/** グライダーを装備する。未所持・存在しない id は false。 */
export function setEquippedGlider(id: string): boolean {
  if (!isGliderOwned(id) || !getGliderById(id)) return false;
  const save = loadSave();
  save.equippedGlider = id;
  saveSave(save);
  return true;
}

/** ツルハシを装備する。未所持・存在しない id は false。 */
export function setEquippedPickaxe(id: string): boolean {
  if (!isPickaxeOwned(id) || !getPickaxeById(id)) return false;
  const save = loadSave();
  save.equippedPickaxe = id;
  saveSave(save);
  return true;
}
