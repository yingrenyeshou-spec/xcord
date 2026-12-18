// フォートナイトのエモート（ロビープレビュー＋試合中で再生する簡易モーション）。
// 2026-11-25 ロビー・コスメ班が新規作成。2026-11-25 エモート・音班（Team B）で
// 試合中のエモート（Bキーのホイール）・8枠ホイール・新エモート5種を追加。
// ロビープレビュー（FortniteLobby.tsx の SkinPreview3D）と試合中
// （FortniteGame.tsx）は共通の emotePose() を読んで腕・体の動きを付ける。
// 保存先: localStorage "xcord:fortnite:emotes"（{ owned, equipped, wheel, recentEmote }）。
// SSR 安全（localStorage が無い環境では読み書きを何もしない）。
import type { Rarity } from "./fortniteTypes";
import type { SoundName } from "./fortniteTypes";
import {
  normalizeConfrontationalEmotesVisibility,
  type ConfrontationalEmotesVisibility,
} from "./fortniteSettings";
import {
  getArchivedIds,
  getEquippedEmoticonId,
  getEquippedSkinId,
  getEquippedToyId,
  getSkinById,
  isArchived,
  setArchivedFlag,
} from "./fortniteCosmetics";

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
  /**
   * グループ／シンクロエモートか（A-9・2026-11-27 1502）。
   * true のエモートだけが参加プロンプトの対象になる（本家はグループエモート
   * だけが独立した種別で、任意のループエモートでは参加プロンプトは出ない）。
   * 未指定は false（通常エモート）扱い。
   */
  group?: boolean;
  /** ロビーでの説明文。 */
  description: string;
  /** 隠しエモート（裏技 F1。ショップに出さず、ロッカーにも未所持なら表示しない）。 */
  secret?: boolean;
  /**
   * イベント・トラック専用報酬（2026-12-17 E-43）。ショップの日替わり枠・
   * ロッカー購入の対象外。コスメ側の passOnly と同じ流儀。
   */
  eventOnly?: boolean;
  /** 期間限定販売の終了時刻（epoch ms。スキンの limitedUntil と同じ流儀）。 */
  limitedUntil?: number;
}

/** ループしないエモートの自動終了までの秒数。 */
export const EMOTE_ONE_SHOT_SECONDS = 2.0;

/** エモートホイールの枠数（本家と同じ8枠）。 */
export const EMOTE_WHEEL_SIZE = 8;
/** うちカスタマイズ可能な枠数（ロッカーで装備する）。残り2枠は予約枠。 */
export const EMOTE_WHEEL_CUSTOM_COUNT = 6;
/**
 * 予約枠7のフォールバック（2026-11-27 1502 A-4 で廃止）。
 * 旧実装はビルトインが無いスキンでも「手を振る」を返していたが、本家では
 * スキンにビルトインが無ければ枠は空欄のまま（gamingpicked「If your current
 * skin has none, those slots just stay blank」）。そのためフォールバックは
 * 使わず、getBuiltInEmoteIdForSkin() は無ければ null を返す。
 * 定数自体は互換のため残すが、ホイールの組み立てでは読まないこと。
 * @deprecated ビルトイン無しは null（空欄）。フォールバックに使わないこと。
 */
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
    // A-5（2026-11-27 1502）：本家ではその場で踊る Standard（Dance Moves）。
    // 旧 traversal: true は誤りだったため false にする。
    traversal: false,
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
    // A-5（2026-11-27 1502）：本家ではその場で踊る Standard。旧 true は誤り。
    traversal: false,
    music: "emote-floss",
    description: "腕を左右に大きく振りながら腰を振る人気ダンス。",
  },
  {
    // A-5（2026-11-27 1502）：本物のトラバーサルエモート。
    // 本家で最初のトラバーサルエモートは Conga（Fortnite Wiki「Emotes」）。
    // dance / floss を Standard に戻すとトラバーサルが0種になるため追加する。
    // ポーズは dance モーションの流用（列になって進みながら踊る）。
    id: "conga",
    name: "コンガ",
    rarity: "rare",
    price: 500,
    motion: "dance",
    loop: true,
    traversal: true,
    music: "emote-dance",
    description: "列になって進みながら踊る、本家で最初のトラバーサルエモート。",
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
    // A-9（2026-11-27 1502）：グループ／シンクロエモート。
    // 本家で最初に導入されたグループエモートは High Five（thespike.gg）。
    // 単独で使うと片手を上げて待つポーズになり、誰かが近づいて画面の
    // ボタンを押すと一緒にハイファイブする。単独時の「手を上げて待つ」
    // ポーズの描画は FortniteGame.tsx 側のため次ラウンド送り。
    // ここでは group: true の種別と isGroupEmote() の土台を作る。
    // ポーズは wave モーションの流用（片手を上げる）。
    id: "high-five",
    name: "ハイファイブ",
    rarity: "epic",
    price: 800,
    motion: "wave",
    loop: true,
    traversal: false,
    group: true,
    music: null,
    description: "片手を上げて待つ。誰かが近づいて参加すると一緒にハイファイブするグループエモート。",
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
  {
    // E-43（2026-12-17）：v44.10 Infinite Progression Track の報酬
    // エモート「Infinite Glitter」。解放に必要な連勝数は未確認のため
    // 付与条件は確定まで保留（fortniteInfiniteTrack.ts）。
    // モーションは既存の spin を流用（公式モーションは未確認）。
    id: "infinite-glitter",
    name: "Infinite Glitter",
    rarity: "legendary",
    price: 0,
    motion: "spin",
    loop: true,
    traversal: false,
    music: null,
    description: "Infinite Progression Track の報酬エモート。",
    eventOnly: true,
  },
  {
    // L-54（2026-12-18）：Avengers: Doomsday コラボ。300 Vコイン、
    // 販売は 2027-01-01 19:00 ET（＝01-02 00:00 UTC）まで。
    // モーションは既存の taunt を流用（公式モーションは未確認）。
    id: "stormbreaker-block",
    name: "Stormbreaker Block",
    rarity: "rare",
    price: 300,
    motion: "taunt",
    loop: false,
    traversal: false,
    music: null,
    description: "ストームブレイカーを受け止めるポーズのエモート。",
    limitedUntil: Date.UTC(2027, 0, 2, 0, 0, 0),
  },
];

/**
 * エモートのポーズ（純粋関数・テスト可能）。
 * t は再生開始からの秒数。腕の回転（x/z・ラジアン）、体の上下（m）、
 * 体の傾き（x/z・ラジアン）、回転量（spin・ラジアン、絶対値）を返す。
 * ロビープレビューと試合中の描画はどちらもこの値を読む。
 * 脚の回転 legLx・legRx（2330 B-A7）：dance・floss・cheer 等の
 * ダンスで足踏みを付ける。旧版は脚のフィールドが無く、FortniteGame.tsx
 * がエモート中に脚を 0 に固定していた（下半身が棒立ち）。
 */
export interface EmotePose {
  armLx: number;
  armLz: number;
  armRx: number;
  armRz: number;
  /** 左脚の回転（x・ラジアン。前＋／後ろ−）。 */
  legLx: number;
  /** 右脚の回転（x・ラジアン。前＋／後ろ−）。 */
  legRx: number;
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
    legLx: 0,
    legRx: 0,
    bodyY: 0,
    bodyRotX: 0,
    bodyRotZ: 0,
    spinY: 0,
  };
  switch (motion) {
    case "wave":
      return { ...base, armRz: -2.2 + Math.sin(t * 7) * 0.3 };
    case "dance":
      // 足踏み：腕の振り（9Hz）と同期して左右の脚を交互に上げる。
      return {
        ...base,
        bodyY: Math.abs(Math.sin(t * 9)) * 0.18,
        armLx: Math.sin(t * 9) * 0.9,
        armRx: -Math.sin(t * 9) * 0.9,
        armLz: 0.4,
        armRz: -0.4,
        legLx: -Math.max(0, Math.sin(t * 9)) * 0.7,
        legRx: -Math.max(0, -Math.sin(t * 9)) * 0.7,
      };
    case "cheer":
      // 両脚で小さく跳ねる（両脚を同時に少し曲げる）。
      return {
        ...base,
        bodyY: Math.abs(Math.sin(t * 6)) * 0.22,
        armLz: 2.5,
        armRz: -2.5,
        legLx: -Math.abs(Math.sin(t * 6)) * 0.45,
        legRx: -Math.abs(Math.sin(t * 6)) * 0.45,
      };
    case "taunt":
      return { ...base, bodyRotZ: 0.12 * Math.sin(t * 3), armLx: -1.1, armRx: -1.1 };
    case "floss":
      // フロス：腰の振り（5Hz）に合わせて左右の脚を交互に踏む。
      return {
        ...base,
        bodyY: Math.abs(Math.sin(t * 5)) * 0.1,
        bodyRotZ: Math.sin(t * 5) * 0.15,
        armLx: Math.sin(t * 10) * 1.1,
        armRx: -Math.sin(t * 10) * 1.1,
        armLz: 0.9,
        armRz: -0.9,
        legLx: -Math.max(0, Math.sin(t * 5)) * 0.6,
        legRx: -Math.max(0, -Math.sin(t * 5)) * 0.6,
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
        // ロボットはカクカクと片脚ずつ踏み出す。
        legLx: step === 1 ? -0.5 : 0,
        legRx: step === 1 ? 0 : -0.5,
      };
    }
    case "bow": {
      // 2秒周期で1回お辞儀する（ループしないエモート用）。
      // お辞儀の最中は膝を少し曲げる。
      const ph = t % 2;
      const bowAmt = Math.max(0, Math.sin(ph * Math.PI));
      return {
        ...base,
        bodyRotX: 0.55 * bowAmt,
        armLx: 0.15,
        armRx: 0.15,
        legLx: -0.2 * bowAmt,
        legRx: -0.2 * bowAmt,
      };
    }
    case "laugh":
      // 笑いながら小さく跳ねる（両脚を同時に少し曲げる）。
      return {
        ...base,
        bodyY: Math.abs(Math.sin(t * 12)) * 0.06,
        bodyRotZ: Math.sin(t * 12) * 0.08,
        armLx: -1.2,
        armRx: -1.2,
        armLz: 0.3,
        armRz: -0.3,
        legLx: -Math.abs(Math.sin(t * 12)) * 0.3,
        legRx: -Math.abs(Math.sin(t * 12)) * 0.3,
      };
    case "spin":
      // 回りながら小さく足踏みする。
      return {
        ...base,
        spinY: t * 4,
        armLz: 1.2,
        armRz: -1.2,
        bodyY: 0.05,
        legLx: -Math.max(0, Math.sin(t * 4)) * 0.4,
        legRx: -Math.max(0, -Math.sin(t * 4)) * 0.4,
      };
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
  /** ホイール予約枠8：さいきん使ったエモート（A-3 でホイール枠ではなくなったが、記録としては残す）。 */
  recentEmote?: string;
  /** お気に入りエモート（第2ホイール用。1902 #3。旧セーブには無いため optional）。 */
  favorites?: string[];
  /** ホイール並び替え（E-44。旧セーブには無いため optional）。 */
  wheelSort?: EmoteWheelSort;
}

/**
 * お気に入りの旧上限（第2ホイールの枠数と同じ8枠）。
 * 29巡 E-9（2026-02のホイール更新で本家はお気に入り無制限）で上限を撤廃
 * したため、lib 側ではもう使わない。FortniteLocker.tsx がまだ参照する
 * ため export は残す（画面側の上限撤廃は3人目への申し送り）。
 * @deprecated お気に入りは無制限。第2ホイールは getFavoriteWheelPage で
 * ページ分けする。表示の上限として使わないこと。
 */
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
    // お気に入り：所持しているものだけ残す。29巡 E-9 で上限を撤廃したため
    // 切り捨てはしない（旧セーブの8件超もそのまま読む）。
    const favorites = Array.isArray(parsed.favorites)
      ? parsed.favorites.filter(
          (id): id is string => typeof id === "string" && owned.includes(id),
        )
      : [];
    const wheelSort = normalizeEmoteWheelSort(parsed.wheelSort);
    return { owned, equipped, wheel, recentEmote, favorites, wheelSort };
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

export function getEmoteById(id: string | null | undefined): EmoteDef | undefined {
  if (typeof id !== "string" || id.length === 0) return undefined;
  return EMOTES.find((e) => e.id === id);
}

/**
 * グループ／シンクロエモートか（A-9・2026-11-27 1502）。
 * EmoteDef.group === true のものだけ true。存在しない id・通常エモートは false。
 */
export function isGroupEmote(emoteId: string | null | undefined): boolean {
  return getEmoteById(emoteId)?.group === true;
}

/**
 * ミミックできるか（A-3・2026-11-27 1502）。
 * 本家は「同じエモートを持っているときだけ」ミミック可。未所持・存在しない
 * id・空／null の対象はすべて false。ownedEmoteIds は所持中の id 一覧
 * （getOwnedEmoteIds() の戻り値をそのまま渡す）。
 */
export function canMimic(
  ownedEmoteIds: readonly string[],
  emoteId: string | null | undefined,
): boolean {
  if (typeof emoteId !== "string" || emoteId.length === 0) return false;
  if (!getEmoteById(emoteId)) return false;
  return ownedEmoteIds.includes(emoteId);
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

/** ホイールのカスタマイズ枠（0..5）にエモートを装備する。未所持・範囲外・
 * アーカイブ済みは false。 */
export function setEmoteWheelSlot(index: number, id: string): boolean {
  if (index < 0 || index >= EMOTE_WHEEL_CUSTOM_COUNT) return false;
  if (!isEmoteOwned(id) || !getEmoteById(id)) return false;
  // アーカイブ済みはホイールに入れられない（2026-11-27 0902 #3）。
  if (isEmoteArchived(id)) return false;
  const save = loadSave();
  const wheel = getEmoteWheelSlots();
  wheel[index] = id;
  save.wheel = wheel;
  saveSave(save);
  return true;
}

/** さいきん使ったエモート（A-3 でホイール枠ではなくなった。記録・ロッカー表示用に残す）。 */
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
 * スキンのビルトインエモート（2026-11-26 2330 #4、2026-11-27 1502 A-4 で変更）。
 * スキン定義の builtInEmote を返し、無効なもの（存在しない id・
 * 隠しエモート・未指定）のときは null を返す（空欄）。
 * 本家ではスキンにビルトインが無ければ枠は空欄のまま（gamingpicked
 * 「If your current skin has none, those slots just stay blank」）で、
 * 「手を振る」へのフォールバックはしない（旧実装の誤り）。
 * ビルトインはスキンに付属するため、エモート自体の所持は問わない。
 */
export function getBuiltInEmoteIdForSkin(skinId: string): string | null {
  const skin = getSkinById(skinId);
  const builtIn = skin?.builtInEmote;
  if (typeof builtIn === "string") {
    const def = getEmoteById(builtIn);
    if (def && !def.secret) return def.id;
  }
  return null;
}

/** 装備中のスキンのビルトインエモート。無ければ null（空欄）。 */
export function getEquippedBuiltInEmoteId(): string | null {
  return getBuiltInEmoteIdForSkin(getEquippedSkinId());
}

// ---- 挑発エモートの非表示（2026-11-26 2330 #9） ----
// 本家 v29.30 の「See Confrontational Emotes」設定の対象は Laugh It Up／
// Take the L／Whipcrack／Make It Plantain の4種。xcord にある対応物は
// 「爆笑」（laugh＝Laugh It Up 相当）と「挑発ポーズ」（taunt＝Take the L
// 相当）の2種で、この2種を挑発エモートとして扱う。「大喜び」は祝いの
// エモートのため対象外。

/** 挑発エモートの id 一覧（本家の See Confrontational Emotes 対象の xcord 対応物）。 */
export const CONFRONTATIONAL_EMOTE_IDS: readonly string[] = ["laugh", "taunt"];

/**
 * 他プレイヤーの挑発エモートを隠すか（2026-11-26 2330 #9・17巡 E-5）。
 * 本家 v29.30 の3択「See Confrontational Emotes」に従う。
 * "anyone" なら誰の挑発も表示する。"never" なら挑発エモート
 * （laugh／taunt）は常に隠す。"friends"（既定）ならパーティのフレンドの
 * 挑発だけ表示し、それ以外は隠す。
 * このヘルパーは「自分か他人か」を知らないため、呼ぶ側（Team B の
 * ボット描画側）は他プレイヤー・ボットのエモートにだけ呼ぶこと。
 * 自分のエモートには呼ばない（自分の挑発は設定に関わらず表示される）。
 * 第3引数 isPartyFriend：エモートした相手がパーティのフレンドかどうか。
 * 省略時は友達でない扱い（ボットは常に友達でないため、既存の呼び出し側は
 * そのままで正しく動く。実プレイヤーの友達判定は描画ラウンドで渡すこと）。
 * 旧セーブの boolean が流れ込んでも正規化して扱う。
 */
export function isConfrontationalEmoteHidden(
  emoteId: string,
  settings: { seeConfrontationalEmotes: ConfrontationalEmotesVisibility | boolean },
  isPartyFriend = false,
): boolean {
  if (!(CONFRONTATIONAL_EMOTE_IDS as readonly string[]).includes(emoteId)) return false;
  const visibility = normalizeConfrontationalEmotesVisibility(
    settings.seeConfrontationalEmotes,
  );
  if (visibility === "anyone") return false;
  if (visibility === "never") return true;
  return !isPartyFriend;
}

// ---- ホイールへのエモーティコン／トイ登録（2026-11-26 2330 #5/#6） ----
// エモーティコン・トイはエモートホイールに登録されるコスメだが、
// ホイールの8枠はエモート専用のため、ここでは「装備中の1件」を
// ホイール付随枠として登録する形にする。描画側（FortniteGame.tsx・
// Team B）は getWheelCosmetics() / getEmoteWheelEntries() を読んで、
// エモート8枠とは別枠として表示すること。ゲーム内での頭上表示
// （エモーティコン）・投げる挙動（トイ）は次ラウンド送り。

/** ホイールに登録されているエモーティコン／トイ（装備中の各1件）。 */
export interface WheelCosmetics {
  /** 装備中のエモーティコン。未装備のことはない（デフォルトにフォールバック）。 */
  emoticonId: string | null;
  /** 装備中のトイ。未装備のことはない（デフォルトにフォールバック）。 */
  toyId: string | null;
}

/** ホイールに登録されているエモーティコン（装備中のもの）。 */
export function getWheelEmoticonId(): string | null {
  return getEquippedEmoticonId();
}

/** ホイールに登録されているトイ（装備中のもの）。 */
export function getWheelToyId(): string | null {
  return getEquippedToyId();
}

/** ホイールに登録されているエモーティコン／トイをまとめて返す。 */
export function getWheelCosmetics(): WheelCosmetics {
  return { emoticonId: getWheelEmoticonId(), toyId: getWheelToyId() };
}

/** ホイールの1枠（エモート8枠＋エモーティコン／トイの付随枠）。 */
export interface EmoteWheelEntry {
  kind: "emote" | "emoticon" | "toy";
  id: string;
}

/**
 * ホイール全体の型付き一覧（Team B 用の契約）。
 * [0..5] カスタマイズ枠、[6] 装備中スキンのビルトイン（無ければ除外＝空欄）、
 * [7] ミミック（対象が無ければ除外＝空欄）、続けて装備中のエモーティコン・
 * トイの付随枠。空欄は一覧に入れない（ホイールの位置は getEmoteWheel() の
 * 添字で見ること）。エモート8枠だけが要るときは getEmoteWheel() を使うこと。
 */
export function getEmoteWheelEntries(skinId?: string): EmoteWheelEntry[] {
  const entries: EmoteWheelEntry[] = [];
  for (const id of getEmoteWheel(skinId)) {
    if (typeof id === "string" && id.length > 0 && getEmoteById(id)) {
      entries.push({ kind: "emote" as const, id });
    }
  }
  const cosmetics = getWheelCosmetics();
  if (cosmetics.emoticonId) {
    entries.push({ kind: "emoticon", id: cosmetics.emoticonId });
  }
  if (cosmetics.toyId) {
    entries.push({ kind: "toy", id: cosmetics.toyId });
  }
  return entries;
}

/**
 * エモートホイール全体（8枠）。
 * [0..5] カスタマイズ枠、[6] 装備中のスキンのビルトインエモート（無ければ null＝空欄）、
 * [7] ミミック（無ければ null＝空欄）。
 * A-3（2026-11-27 1502）：旧 [7]「さいきん使ったエモート」は本家に存在しないため
 * 廃止し、ミミック枠にした（本家：8枠のうちカスタマイズ可は6枠のみ、残り2枠は
 * ビルトイン用とミミック用の予約枠。dotesports）。
 * mimicEmoteId にはミミック対象（近くで踊るボット等）のエモート id を渡す。
 * 所持しているものだけ枠に入り、未所持・対象無し・存在しない id は null になる
 * （canMimic() で判定）。呼び出し元が対象を渡さない間は [7] は null のまま。
 * 描画側は null を空欄として扱う（FortniteGame.tsx / FortniteLobby.tsx は
 * 既に def null を「—」表示＋無効化で扱える。getEmoteById() も null 可）。
 * skinId を渡すとそのスキンのビルトインを使い、省略すると装備中の
 * スキンのものを使う（FortniteGame.tsx は引数なしで呼ぶだけでよい）。
 */
export function getEmoteWheel(
  skinId?: string,
  mimicEmoteId?: string | null,
): (string | null)[] {
  const builtIn =
    typeof skinId === "string"
      ? getBuiltInEmoteIdForSkin(skinId)
      : getEquippedBuiltInEmoteId();
  const mimic =
    typeof mimicEmoteId === "string" && canMimic(getOwnedEmoteIds(), mimicEmoteId)
      ? mimicEmoteId
      : null;
  return [...getEmoteWheelSlots(), builtIn, mimic];
}

/** お気に入りエモートの id 一覧（第2ホイール用。登録順・上限なし。29巡 E-9）。 */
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
 * 29巡 E-9：お気に入りは無制限（2026-02の本家ホイール更新通り）のため、
 * 上限による拒否はしない（解除はいつでもできる）。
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
  favorites.push(id);
  save.favorites = favorites;
  saveSave(save);
  return true;
}

/** 第2ホイール（お気に入り・8枠）。空き枠は null（未登録）になる。 */
export function getFavoriteWheel(): (string | null)[] {
  return getFavoriteWheelPage(0);
}

/**
 * 第2ホイールの指定ページ（29巡 E-9。お気に入り無制限に伴う複数ページ化）。
 * 1ページ8枠。page 0 は従来の getFavoriteWheel() と同じ（先頭8件）。
 * 範囲外のページは空き枠だけ（全 null）を返す。描画側は
 * getFavoriteWheelPageCount() でページ数を取って切り替えること。
 */
export function getFavoriteWheelPage(page: number): (string | null)[] {
  // E-44：並び替え設定を試合中の第2ホイールにも適用する
  // （v44.10 で本家が直した「試合中に並び替えが効かない」不具合の裏返し）。
  const favorites = getSortedFavoriteEmoteIds();
  const start = Math.max(0, Math.floor(page)) * EMOTE_WHEEL_SIZE;
  const slice = favorites.slice(start, start + EMOTE_WHEEL_SIZE);
  const out: (string | null)[] = [...slice];
  while (out.length < EMOTE_WHEEL_SIZE) out.push(null);
  return out;
}

/**
 * 第2ホイールのページ数（29巡 E-9）。お気に入り0件でも1ページ。
 * 8件まで1ページ、9〜16件で2ページ、17〜24件で3ページ、…。
 */
export function getFavoriteWheelPageCount(): number {
  return Math.max(1, Math.ceil(getFavoriteEmoteIds().length / EMOTE_WHEEL_SIZE));
}

// ---- ホイール並び替え（E-44・2026-12-18 0502） ----
// 本家 v44.10「Fixed an issue where the Emote Wheel sorting options
// wouldn't apply correctly during a match」＝ホイールに並び替え
// オプションがあり、試合中にも適用される。選択肢の具体名は
// ロッカー側 Sort Filter（Latest Acquired／A-Z／Series／Season 等、
// Fortnite Wiki「Locker」）と、レアリティ・最新入手順の並び替えが
// 確認できた範囲で、xcord のデータで再現できるものだけ置く。
// シリーズ・シーズンはエモート定義に該当データが無いため置かない
// （推測で埋めない）。カスタム枠6つは自分で置いた位置そのものなので
// 並び替え対象にせず、お気に入り第2ホイールとロッカー一覧に適用する。

/** ホイール並び替えの種類。custom は登録順（従来どおり）。 */
export type EmoteWheelSort = "custom" | "name" | "rarity" | "latest";

/** 並び替え選択肢（表示順）。 */
export const EMOTE_WHEEL_SORT_OPTIONS: readonly {
  id: EmoteWheelSort;
  label: string;
}[] = [
  { id: "custom", label: "登録順" },
  { id: "name", label: "名前順" },
  { id: "rarity", label: "レアリティ順" },
  { id: "latest", label: "入手順（新しい順）" },
];

/** 不正な保存値を custom に倒す。 */
export function normalizeEmoteWheelSort(value: unknown): EmoteWheelSort {
  return value === "name" || value === "rarity" || value === "latest"
    ? value
    : "custom";
}

const RARITY_RANK: Record<Rarity, number> = {
  common: 0,
  uncommon: 1,
  rare: 2,
  epic: 3,
  legendary: 4,
};

/**
 * エモート id 一覧を並び替える（純粋関数・元の配列は変えない）。
 * ownedOrder は所持順（getOwnedEmoteIds()）で、latest の判定に使う。
 * 未所持（ownedOrder に無いもの）は latest では後ろに回る。
 * 同順位は元の順序を保つ（安定ソート）。
 */
export function sortEmoteIds(
  ids: readonly string[],
  sort: EmoteWheelSort,
  ownedOrder: readonly string[] = [],
): string[] {
  const out = [...ids];
  if (sort === "custom") return out;
  const ownedIndex = new Map(ownedOrder.map((id, i) => [id, i]));
  return out
    .map((id, i) => ({ id, i }))
    .sort((a, b) => {
      let d = 0;
      if (sort === "name") {
        const an = getEmoteById(a.id)?.name ?? a.id;
        const bn = getEmoteById(b.id)?.name ?? b.id;
        d = an.localeCompare(bn, "ja");
      } else if (sort === "rarity") {
        const ar = RARITY_RANK[getEmoteById(a.id)?.rarity ?? "common"];
        const br = RARITY_RANK[getEmoteById(b.id)?.rarity ?? "common"];
        d = br - ar;
      } else {
        // latest：入手が新しい（ownedOrder の後ろ）順。未所持は最後。
        const ai = ownedIndex.get(a.id);
        const bi = ownedIndex.get(b.id);
        if (ai === undefined && bi === undefined) d = 0;
        else if (ai === undefined) d = 1;
        else if (bi === undefined) d = -1;
        else d = bi - ai;
      }
      return d !== 0 ? d : a.i - b.i;
    })
    .map((x) => x.id);
}

/** 現在の並び替え設定。未設定・不正値は custom。 */
export function getEmoteWheelSort(): EmoteWheelSort {
  return normalizeEmoteWheelSort(loadSave().wheelSort);
}

/** 並び替え設定を保存する。不正値は custom として保存する。 */
export function setEmoteWheelSort(sort: EmoteWheelSort): EmoteWheelSort {
  const normalized = normalizeEmoteWheelSort(sort);
  const save = loadSave();
  save.wheelSort = normalized;
  saveSave(save);
  return normalized;
}

/** お気に入りを現在の並び替え設定で並べた一覧（第2ホイールの実順序）。 */
export function getSortedFavoriteEmoteIds(): string[] {
  const save = loadSave();
  return sortEmoteIds(
    save.favorites ?? [],
    normalizeEmoteWheelSort(save.wheelSort),
    save.owned,
  );
}

// ---- アーカイブ（2026-11-27 0902 #3） ----
// 本家 v21.30：アーカイブしたエモートは通常のロッカーに出ない。
// フラグは fortniteCosmetics.ts のアーカイブ保存（"xcord:fortnite:archived"）
// に置く。お気に入りのアーカイブは自動でお気に入り解除、ホイール枠・
// さいきん使った欄・装備もデフォルトに戻す（removeEmote と同じ流儀）。

/** アーカイブ済みエモート id 一覧。 */
export function getArchivedEmoteIds(): string[] {
  return getArchivedIds("emote");
}

/** エモートがアーカイブ済みか。 */
export function isEmoteArchived(id: string): boolean {
  return isArchived("emote", id);
}

/**
 * エモートのアーカイブ／解除。デフォルト・存在しない id・未所持は false。
 * アーカイブ時はお気に入り解除・ホイール枠とさいきん欄をデフォルトに・
 * 装備中ならデフォルトに戻す。解除はフラグを外すだけ（装備・ホイール枠は
 * 戻らないので、使うときはロッカーで入れ直す）。
 */
export function setEmoteArchived(id: string, archived: boolean): boolean {
  if (id === DEFAULT_EMOTE_ID || !getEmoteById(id) || !isEmoteOwned(id)) return false;
  if (!setArchivedFlag("emote", id, archived)) return false;
  if (archived) {
    const save = loadSave();
    if (save.favorites) save.favorites = save.favorites.filter((f) => f !== id);
    if (save.wheel) save.wheel = save.wheel.map((w) => (w === id ? DEFAULT_EMOTE_ID : w));
    if (save.recentEmote === id) save.recentEmote = DEFAULT_EMOTE_ID;
    if (save.equipped === id) save.equipped = DEFAULT_EMOTE_ID;
    saveSave(save);
  }
  return true;
}
