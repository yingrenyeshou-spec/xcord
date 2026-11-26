// フォートナイトのエモート（ロビープレビュー＋試合中で再生する簡易モーション）。
// 2026-11-25 ロビー・コスメ班が新規作成。2026-11-25 エモート・音班（Team B）で
// 試合中のエモート（Bキーのホイール）・8枠ホイール・新エモート5種を追加。
// ロビープレビュー（FortniteLobby.tsx の SkinPreview3D）と試合中
// （FortniteGame.tsx）は共通の emotePose() を読んで腕・体の動きを付ける。
// 保存先: localStorage "xcord:fortnite:emotes"（{ owned, equipped, wheel, recentEmote }）。
// SSR 安全（localStorage が無い環境では読み書きを何もしない）。
import type { Rarity } from "./fortniteTypes";
import type { SoundName } from "./fortniteTypes";

/** ロビープレビュー／試合中で再生するモーション種別。 */
export type EmoteMotion =
  | "wave"
  | "dance"
  | "cheer"
  | "taunt"
  | "floss"
  | "robot"
  | "bow"
  | "laugh"
  | "spin";

export interface EmoteDef {
  id: string;
  name: string;
  rarity: Rarity;
  /** Vコイン価格。デフォルトエモートは 0。 */
  price: number;
  motion: EmoteMotion;
  /** キャンセルするまでループするか（ダンス系）。false なら約2秒で自動終了。 */
  loop: boolean;
  /**
   * トラバーサルエモートか（2026-11-25 Team C・1902 #1）。
   * true なら踊りながら移動できる（移動速度は上がらない・純粋にコスメ）。
   * 移動キーではキャンセルされず、ジャンプ・発射・死亡でのみキャンセルされる。
   */
  traversal: boolean;
  /** 再生時に鳴らす音（ダンス系は音楽、短いものは効果音）。無音なら null。 */
  music: SoundName | null;
  /** ロビーでの説明文。 */
  description: string;
  /** 隠しエモート（裏技 F1。ショップに出さず、ロッカーにも未所持なら表示しない）。 */
  secret?: boolean;
}

/** ループしないエモートの自動終了までの秒数。 */
export const EMOTE_ONE_SHOT_SECONDS = 2.0;

/** エモートホイールの枠数（本家と同じ8枠）。 */
export const EMOTE_WHEEL_SIZE = 8;
/** うちカスタマイズ可能な枠数（ロッカーで装備する）。残り2枠は予約枠。 */
export const EMOTE_WHEEL_CUSTOM_COUNT = 6;
/** 予約枠7：ビルトインエモート（常に「手を振る」固定）。 */
export const EMOTE_WHEEL_BUILTIN_ID = "wave";

export const DEFAULT_EMOTE_ID = "wave";

const EMOTES_KEY = "xcord:fortnite:emotes";

export const EMOTES: EmoteDef[] = [
  {
    id: "wave",
    name: "手を振る",
    rarity: "common",
    price: 0,
    motion: "wave",
    loop: false,
    traversal: false,
    music: "emote-wave",
    description: "片手を上げて元気に手を振る。",
  },
  {
    id: "cheer",
    name: "大喜び",
    rarity: "uncommon",
    price: 300,
    motion: "cheer",
    loop: false,
    traversal: false,
    music: "emote-cheer",
    description: "両手を上げてぴょんぴょん跳ねて喜ぶ。",
  },
  {
    id: "dance",
    name: "ダンスパーティー",
    rarity: "rare",
    price: 500,
    motion: "dance",
    loop: true,
    traversal: true,
    music: "emote-dance",
    description: "リズムに合わせて腕を振って踊る。",
  },
  {
    id: "taunt",
    name: "挑発ポーズ",
    rarity: "epic",
    price: 800,
    motion: "taunt",
    loop: false,
    traversal: false,
    music: "emote-taunt",
    description: "両腕を前に出して相手を挑発する。",
  },
  {
    id: "floss",
    name: "フロスダンス",
    rarity: "rare",
    price: 500,
    motion: "floss",
    loop: true,
    traversal: true,
    music: "emote-floss",
    description: "腕を左右に大きく振りながら腰を振る人気ダンス。",
  },
  {
    id: "robot",
    name: "ロボットダンス",
    rarity: "epic",
    price: 800,
    motion: "robot",
    loop: true,
    traversal: false,
    music: "emote-robot",
    description: "カクカクした動きでロボットになりきるダンス。",
  },
  {
    id: "bow",
    name: "深々お辞儀",
    rarity: "common",
    price: 200,
    motion: "bow",
    loop: false,
    traversal: false,
    music: null,
    description: "深くお辞儀をして礼儀正しく挨拶する。",
  },
  {
    id: "laugh",
    name: "爆笑",
    rarity: "uncommon",
    price: 500,
    motion: "laugh",
    loop: false,
    traversal: false,
    music: null,
    description: "お腹を抱えて体を揺らして大笑いする。",
  },
  {
    id: "spin",
    name: "スピンダンス",
    rarity: "rare",
    price: 800,
    motion: "spin",
    loop: true,
    traversal: false,
    music: "emote-dance",
    description: "両腕を広げてくるくる回り続けるダンス。",
  },
  {
    // 裏技 F1 (Team C)：ロビーのタイトルを7回クリックでだけ解放される隠しエモート。
    // 価格 0 だがショップには出さず、ロッカーにも未所持なら表示しない。
    id: "secret-dance",
    name: "ひみつのダンス",
    rarity: "legendary",
    price: 0,
    motion: "spin",
    loop: true,
    traversal: false,
    music: "emote-dance",
    description: "ロビーの片隅でだけ踊れる、ひみつのダンス。",
    secret: true,
  },
];

/**
 * エモートのポーズ（純粋関数・テスト可能）。
 * t は再生開始からの秒数。腕の回転（x/z・ラジアン）、体の上下（m）、
 * 体の傾き（x/z・ラジアン）、回転量（spin・ラジアン、絶対値）を返す。
 * ロビープレビューと試合中の描画はどちらもこの値を読む。
 */
export interface EmotePose {
  armLx: number;
  armLz: number;
  armRx: number;
  armRz: number;
  bodyY: number;
  bodyRotX: number;
  bodyRotZ: number;
  spinY: number;
}

export function emotePose(motion: EmoteMotion, t: number): EmotePose {
  const base: EmotePose = {
    armLx: 0,
    armLz: 0,
    armRx: 0,
    armRz: 0,
    bodyY: 0,
    bodyRotX: 0,
    bodyRotZ: 0,
    spinY: 0,
  };
  switch (motion) {
    case "wave":
      return { ...base, armRz: -2.2 + Math.sin(t * 7) * 0.3 };
    case "dance":
      return {
        ...base,
        bodyY: Math.abs(Math.sin(t * 9)) * 0.18,
        armLx: Math.sin(t * 9) * 0.9,
        armRx: -Math.sin(t * 9) * 0.9,
        armLz: 0.4,
        armRz: -0.4,
      };
    case "cheer":
      return {
        ...base,
        bodyY: Math.abs(Math.sin(t * 6)) * 0.22,
        armLz: 2.5,
        armRz: -2.5,
      };
    case "taunt":
      return { ...base, bodyRotZ: 0.12 * Math.sin(t * 3), armLx: -1.1, armRx: -1.1 };
    case "floss":
      return {
        ...base,
        bodyY: Math.abs(Math.sin(t * 5)) * 0.1,
        bodyRotZ: Math.sin(t * 5) * 0.15,
        armLx: Math.sin(t * 10) * 1.1,
        armRx: -Math.sin(t * 10) * 1.1,
        armLz: 0.9,
        armRz: -0.9,
      };
    case "robot": {
      const step = Math.floor(t * 4) % 2;
      return {
        ...base,
        bodyRotZ: step === 1 ? 0.1 : -0.1,
        armLx: step === 1 ? -0.4 : -1.2,
        armRx: -1.5 + step * 0.4,
        armLz: 0.8,
        armRz: -0.8,
      };
    }
    case "bow": {
      // 2秒周期で1回お辞儀する（ループしないエモート用）。
      const ph = t % 2;
      return { ...base, bodyRotX: 0.55 * Math.max(0, Math.sin(ph * Math.PI)), armLx: 0.15, armRx: 0.15 };
    }
    case "laugh":
      return {
        ...base,
        bodyY: Math.abs(Math.sin(t * 12)) * 0.06,
        bodyRotZ: Math.sin(t * 12) * 0.08,
        armLx: -1.2,
        armRx: -1.2,
        armLz: 0.3,
        armRz: -0.3,
      };
    case "spin":
      return { ...base, spinY: t * 4, armLz: 1.2, armRz: -1.2, bodyY: 0.05 };
    default: {
      const _exhaustive: never = motion;
      void _exhaustive;
      return base;
    }
  }
}

interface EmotesSave {
  owned: string[];
  equipped: string;
  /** ホイールのカスタマイズ枠（6枠。旧セーブには無いため optional）。 */
  wheel?: string[];
  /** ホイール予約枠8：さいきん使ったエモート（旧セーブには無いため optional）。 */
  recentEmote?: string;
  /** お気に入りエモート（第2ホイール用。1902 #3。旧セーブには無いため optional）。 */
  favorites?: string[];
}

/** お気に入りの最大数（第2ホイールの枠数と同じ8枠）。 */
export const EMOTE_FAVORITE_MAX = 8;

/** ホイール枠の既定値（所持しているものだけ残す）。 */
const DEFAULT_WHEEL_SLOTS = ["wave", "dance", "cheer", "taunt", "floss", "robot"];

function loadSave(): EmotesSave {
  const fallback: EmotesSave = {
    owned: [DEFAULT_EMOTE_ID],
    equipped: DEFAULT_EMOTE_ID,
    wheel: [...DEFAULT_WHEEL_SLOTS],
    recentEmote: "dance",
    favorites: ["dance", "floss"],
  };
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(EMOTES_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<EmotesSave>;
    const owned = Array.isArray(parsed.owned)
      ? parsed.owned.filter(
          (id): id is string =>
            typeof id === "string" && EMOTES.some((e) => e.id === id),
        )
      : [];
    if (!owned.includes(DEFAULT_EMOTE_ID)) owned.unshift(DEFAULT_EMOTE_ID);
    const equipped =
      typeof parsed.equipped === "string" && owned.includes(parsed.equipped)
        ? parsed.equipped
        : DEFAULT_EMOTE_ID;
    // ホイール枠：所持しているものだけ残し、足りない分は既定値で埋める。
    const wheel = Array.isArray(parsed.wheel)
      ? parsed.wheel.filter(
          (id): id is string => typeof id === "string" && owned.includes(id),
        )
      : [];
    for (const id of DEFAULT_WHEEL_SLOTS) {
      if (wheel.length >= EMOTE_WHEEL_CUSTOM_COUNT) break;
      if (!wheel.includes(id) && owned.includes(id)) wheel.push(id);
    }
    while (wheel.length < EMOTE_WHEEL_CUSTOM_COUNT) wheel.push(DEFAULT_EMOTE_ID);
    const recentEmote =
      typeof parsed.recentEmote === "string" && owned.includes(parsed.recentEmote)
        ? parsed.recentEmote
        : "dance";
    // お気に入り：所持しているものだけ残し、最大8件まで。
    const favorites = Array.isArray(parsed.favorites)
      ? parsed.favorites.filter(
          (id): id is string => typeof id === "string" && owned.includes(id),
        )
      : [];
    return { owned, equipped, wheel, recentEmote, favorites: favorites.slice(0, EMOTE_FAVORITE_MAX) };
  } catch {
    return fallback;
  }
}

function saveSave(save: EmotesSave): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(EMOTES_KEY, JSON.stringify(save));
  } catch {
    // 保存失敗時は無視（ゲームは続行できる）。
  }
}

export function getEmoteById(id: string): EmoteDef | undefined {
  return EMOTES.find((e) => e.id === id);
}

export function getOwnedEmoteIds(): string[] {
  return [...loadSave().owned];
}

export function isEmoteOwned(id: string): boolean {
  return loadSave().owned.includes(id);
}

export function getEquippedEmoteId(): string {
  const save = loadSave();
  if (save.owned.includes(save.equipped) && getEmoteById(save.equipped)) {
    return save.equipped;
  }
  return DEFAULT_EMOTE_ID;
}

/** 装備中のエモート。カタログが空でない限り null にはならない（デフォルトにフォールバック）。 */
export function getEquippedEmote(): EmoteDef | null {
  return getEmoteById(getEquippedEmoteId()) ?? EMOTES[0] ?? null;
}

/**
 * エモートを解放する。未所持のものだけ追加し true を返す。
 * 既に所持・存在しない id は何もせず false。
 */
export function unlockEmote(id: string): boolean {
  if (!getEmoteById(id)) return false;
  const save = loadSave();
  if (save.owned.includes(id)) return false;
  save.owned.push(id);
  saveSave(save);
  return true;
}

/** エモートを装備する。未所持・存在しない id は false。 */
export function setEquippedEmote(id: string): boolean {
  if (!isEmoteOwned(id) || !getEmoteById(id)) return false;
  const save = loadSave();
  save.equipped = id;
  saveSave(save);
  return true;
}

// ---- 取り消し・返品用の取り外し（2026-11-26 0902 #4） ----
// Cancel Purchase／Return Ticket で購入を取り消すとき、所持から外す。
// デフォルトエモートは外せない（false）。装備中・ホイール枠・
// お気に入り・さいきん使った欄にあった場合はデフォルトに戻す。

export function removeEmote(id: string): boolean {
  if (id === DEFAULT_EMOTE_ID || !getEmoteById(id)) return false;
  const save = loadSave();
  if (!save.owned.includes(id)) return false;
  save.owned = save.owned.filter((x) => x !== id);
  if (save.equipped === id) save.equipped = DEFAULT_EMOTE_ID;
  if (save.wheel) {
    save.wheel = save.wheel.map((w) => (w === id ? DEFAULT_EMOTE_ID : w));
  }
  if (save.favorites) {
    save.favorites = save.favorites.filter((f) => f !== id);
  }
  if (save.recentEmote === id) save.recentEmote = DEFAULT_EMOTE_ID;
  saveSave(save);
  return true;
}

/** ホイールのカスタマイズ枠（6枠）の内容。常に6件返す。 */
export function getEmoteWheelSlots(): string[] {
  const save = loadSave();
  const wheel = [...(save.wheel ?? [])];
  while (wheel.length < EMOTE_WHEEL_CUSTOM_COUNT) wheel.push(DEFAULT_EMOTE_ID);
  return wheel.slice(0, EMOTE_WHEEL_CUSTOM_COUNT);
}

/** ホイールのカスタマイズ枠（0..5）にエモートを装備する。未所持・範囲外は false。 */
export function setEmoteWheelSlot(index: number, id: string): boolean {
  if (index < 0 || index >= EMOTE_WHEEL_CUSTOM_COUNT) return false;
  if (!isEmoteOwned(id) || !getEmoteById(id)) return false;
  const save = loadSave();
  const wheel = getEmoteWheelSlots();
  wheel[index] = id;
  save.wheel = wheel;
  saveSave(save);
  return true;
}

/** さいきん使ったエモート（ホイール予約枠8）。 */
export function getRecentEmoteId(): string {
  const save = loadSave();
  return save.recentEmote ?? "dance";
}

/** さいきん使ったエモートを記録する（再生時に呼ぶ）。 */
export function setRecentEmoteId(id: string): void {
  if (!getEmoteById(id)) return;
  const save = loadSave();
  save.recentEmote = id;
  saveSave(save);
}

/**
 * エモートホイール全体（8枠）。
 * [0..5] カスタマイズ枠、[6] ビルトイン「手を振る」固定、
 * [7] さいきん使ったエモート。
 */
export function getEmoteWheel(): string[] {
  return [...getEmoteWheelSlots(), EMOTE_WHEEL_BUILTIN_ID, getRecentEmoteId()];
}

/** お気に入りエモートの id 一覧（第2ホイール用。登録順・最大8件）。 */
export function getFavoriteEmoteIds(): string[] {
  return [...(loadSave().favorites ?? [])];
}

/** エモートがお気に入り登録されているか。 */
export function isEmoteFavorite(id: string): boolean {
  return getFavoriteEmoteIds().includes(id);
}

/**
 * お気に入りの登録／解除を切り替える。登録後の状態（true = お気に入り）を返す。
 * 未所持・存在しない id は false（何もしない）。
 * 上限8件に達しているときの新規登録は false（解除はいつでもできる）。
 */
export function toggleFavoriteEmote(id: string): boolean {
  if (!getEmoteById(id) || !isEmoteOwned(id)) return false;
  const save = loadSave();
  const favorites = [...(save.favorites ?? [])];
  const at = favorites.indexOf(id);
  if (at >= 0) {
    favorites.splice(at, 1);
    save.favorites = favorites;
    saveSave(save);
    return false;
  }
  if (favorites.length >= EMOTE_FAVORITE_MAX) return false;
  favorites.push(id);
  save.favorites = favorites;
  saveSave(save);
  return true;
}

/** 第2ホイール（お気に入り・8枠）。空き枠は null（未登録）になる。 */
export function getFavoriteWheel(): (string | null)[] {
  const favorites = getFavoriteEmoteIds();
  const out: (string | null)[] = [...favorites];
  while (out.length < EMOTE_WHEEL_SIZE) out.push(null);
  return out.slice(0, EMOTE_WHEEL_SIZE);
}
