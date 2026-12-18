// フォートナイトのスキン（コスメティック）カタログとロッカー保存。
// B班（スキン／ロッカー）が管理する。バトルパス班（D班）・ショップ班（C班）は
// このファイルの SKINS の id と unlockSkin を使って報酬スキンを付与すること。
// 保存先: localStorage "xcord:fortnite:cosmetics"（{ owned, equipped }）。
// SSR 安全（localStorage が無い環境では読み書きを何もしない）。
import type { Rarity } from "./fortniteTypes";

export interface FortniteSkin {
  id: string;
  name: string;
  /** 説明文（ロッカー表示用。エモート類と同じ流儀）。 */
  description?: string;
  /** セット名（本家の "Part of the ○○ set"。未設定＝無所属）。 */
  set?: string;
  rarity: Rarity;
  shirtColor: string;
  pantsColor: string;
  skinColor: string;
  accentColor: string;
  /** Vコイン価格。デフォルトスキンは 0。 */
  price: number;
  /**
   * 期間限定販売の終了時刻（epoch ms。2026-11-28 19巡 新-1：ワンピース
   * コラボは 2026-12-05 23:59 UTC で販売終了）。未設定＝常設。
   * 終了後はショップの日替わり枠・ロッカー購入の対象外になる。
   */
  limitedUntil?: number;
  /**
   * バトルパス専用報酬（2026-11-28 19巡 新-1：エース／ニコ・ロビン）。
   * ショップの日替わり枠・ロッカー購入の対象外。パス報酬でのみ入手できる。
   */
  passOnly?: boolean;
  /**
   * ビルトインエモート（2026-11-26 2330 #4、2026-11-27 1502 A-4 で縮小）。
   * このスキンを装備しているときだけ使える固有エモートの id。
   * EMOTES にあるものだけ有効（secret は不可）。未指定ならビルトインなしで、
   * ホイールのビルトイン枠は空欄のまま（本家：Built-in Cosmetics は特定の
   * スキンにだけ付属し、無ければ枠は空欄）。
   * 本家でビルトイン付きが plausible なのはごく一部の特別なスキンのため、
   * xcord では epic / legendary の「 signature 」3スキン（legend・galaxy・
   * shadow）だけに残し、他の21スキンからは外してある。
   */
  builtInEmote?: string;
}

export const DEFAULT_SKIN_ID = "default";

/**
 * ワンピースコラボ（Treasure Hunters）のショップ販売終了時刻
 * （2026-11-28 19巡 新-1：本家は 2026-12-05 23:59 UTC で販売終了）。
 * SKINS のコラボ品の limitedUntil に使う。
 */
export const ONE_PIECE_SALE_END_MS = Date.UTC(2026, 11, 5, 23, 59, 59);

/**
 * Avengers: Doomsday コラボのショップ販売終了時刻（2026-12-18 L-54 確定。
 * 2027-01-01 19:00 ET ＝ 2027-01-02 00:00 UTC ＝ 09:00 JST）。
 * スキン／ツルハシ／バックブリングの limitedUntil に使う。
 */
export const DOOMSDAY_SALE_END_MS = Date.UTC(2027, 0, 2, 0, 0, 0);

/**
 * Winterfest 2026 ショップ新規枠（2026-12-18 L-58）の販売終了時刻。
 * 12月24日まで組（Tuff／Rudy／Elf on the Shelf 等）は
 * 2026-12-24 19:00 ET ＝ 12-25 00:00 UTC ＝ 09:00 JST。
 * 12月20日まで組（Flakey／Guffmas Tree／Winterfest Bushranger）は
 * 同じ流儀で 12-20 19:00 ET ＝ 12-21 00:00 UTC ＝ 09:00 JST とする
 * （集計出典の「Leaves Dec 20/24」表記。正確な時刻は未確認）。
 */
export const WINTERFEST_2026_DEC24_SALE_END_MS = Date.UTC(2026, 11, 25, 0, 0, 0);
export const WINTERFEST_2026_DEC20_SALE_END_MS = Date.UTC(2026, 11, 21, 0, 0, 0);

/** ワンピースコラボのショップ販売スキン id（6人。2026-12-04 L-35：
 * チョッパーはスキンからサイドキックに移行したためここから外した。
 * サイドキック版は ONE_PIECE_SIDEKICK_IDS を参照）。 */
export const ONE_PIECE_SKIN_IDS: readonly string[] = [
  "luffy",
  "nami",
  "usopp",
  "zoro",
  "sanji",
  "buggy",
];

/**
 * ワンピースコラボのショップ販売サイドキック id（2026-12-04 L-35）。
 * 本家はチョッパーを Sidekick として 1,500 V-Bucks で販売する。
 * 旧スキン "chopper" の所持者は loadSave の移行で自動付与される。
 */
export const ONE_PIECE_SIDEKICK_IDS: readonly string[] = ["chopper"];

/** ワンピースコラボの販売期間中か（終了時刻を含む）。 */
export function isOnePieceSaleActive(date: Date = new Date()): boolean {
  return date.getTime() <= ONE_PIECE_SALE_END_MS;
}

const COSMETICS_KEY = "xcord:fortnite:cosmetics";

export const SKINS: FortniteSkin[] = [
  {
    id: "default",
    name: "ブルー・ルーキー",
    description: "島に降り立ったばかりのルーキー。青いユニフォームが目印。",
    set: "ルーキー",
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
    description: "森に溶け込むレンジャー。静かに敵を狙う。",
    set: "レンジャー",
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
    description: "赤いユニフォームのストライカー。正面突破が得意。",
    set: "ストライカー",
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
    description: "甘くてポップなキャンディカラーのアウトフィット。",
    set: "ポップ",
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
    description: "雪原に映える白いアウトフィット。",
    set: "スノー",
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
    description: "夜の闇に紛れる紫のシャドウ。ビルトインエモート付き。",
    set: "シャドウ",
    rarity: "epic",
    shirtColor: "#6a1b9a",
    pantsColor: "#2a0a3d",
    skinColor: "#e8b98a",
    accentColor: "#ce93d8",
    price: 1200,
    builtInEmote: "robot",
  },
  {
    id: "midnight",
    name: "ブラックミッドナイト",
    description: "真夜中の闇をまとった黒のアウトフィット。",
    set: "ミッドナイト",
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
    description: "金色に輝く伝説のアウトフィット。ビルトインエモート付き。",
    set: "レジェンド",
    rarity: "legendary",
    shirtColor: "#f9a825",
    pantsColor: "#5d4037",
    skinColor: "#f2c89b",
    accentColor: "#ffe082",
    price: 1500,
    builtInEmote: "laugh",
  },
  // ---- 2026-11-25 ロビー・コスメ班で追加（合計16種） ----
  {
    id: "surfer",
    name: "サーフライダー",
    description: "波乗り気分のサーファー。",
    set: "サーフ",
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
    description: "夕焼け色のメロウなアウトフィット。",
    set: "サンセット",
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
    description: "ドット絵のヒーロー。レトロゲームの主人公気分。",
    set: "ピクセル",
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
    description: "燃え上がる炎のような赤いアウトフィット。",
    set: "エンバー",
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
    description: "黄色く光る電撃のスパーク。",
    set: "ボルト",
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
    description: "影に潜むニンジャ。赤い差し色が目印。",
    set: "ニンジャ",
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
    description: "夜空のオーロラをまとった不思議なアウトフィット。",
    set: "オーロラ",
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
    description: "銀河をまとった夜の騎士。ビルトインエモート付き。",
    set: "ギャラクシー",
    rarity: "legendary",
    shirtColor: "#4527a0",
    pantsColor: "#12005e",
    skinColor: "#e8b98a",
    accentColor: "#ffd54f",
    price: 2000,
    builtInEmote: "bow",
  },
  // ---- 2026-11-26 1902 #4 で追加（色違いバリエーション8種。新規アセットの
  // 大量取得はせず、既存の色組み合わせを流用して品数を増やす） ----
  {
    id: "coral-pop",
    name: "コーラルポップ",
    description: "サンゴ色のポップなアウトフィット。",
    set: "ポップ",
    rarity: "rare",
    shirtColor: "#ff7043",
    pantsColor: "#4e342e",
    skinColor: "#f2c89b",
    accentColor: "#ffcc80",
    price: 800,
  },
  {
    id: "frost-ranger",
    name: "フロストレンジャー",
    description: "氷の森のレンジャー。",
    set: "レンジャー",
    rarity: "uncommon",
    shirtColor: "#b3e5fc",
    pantsColor: "#37474f",
    skinColor: "#f2c89b",
    accentColor: "#eceff1",
    price: 300,
  },
  {
    id: "golden-volt",
    name: "ゴールデンボルト",
    description: "金色の電撃をまとったボルト。",
    set: "ボルト",
    rarity: "rare",
    shirtColor: "#ffd54f",
    pantsColor: "#5d4037",
    skinColor: "#e8b98a",
    accentColor: "#ff8f00",
    price: 800,
  },
  {
    id: "shadow-pixel",
    name: "シャドウピクセル",
    description: "影色のドットヒーロー。",
    set: "ピクセル",
    rarity: "rare",
    shirtColor: "#37474f",
    pantsColor: "#102027",
    skinColor: "#e8b98a",
    accentColor: "#9fa8da",
    price: 500,
  },
  {
    id: "mint-surfer",
    name: "ミントサーファー",
    description: "ミント色の爽やかなサーファー。",
    set: "サーフ",
    rarity: "uncommon",
    shirtColor: "#80cbc4",
    pantsColor: "#00695c",
    skinColor: "#f2c89b",
    accentColor: "#e0f2f1",
    price: 300,
  },
  {
    id: "crimson-aurora",
    name: "クリムゾンオーロラ",
    description: "深紅のオーロラをまとったアウトフィット。",
    set: "オーロラ",
    rarity: "epic",
    shirtColor: "#c62828",
    pantsColor: "#311b92",
    skinColor: "#f2c89b",
    accentColor: "#ce93d8",
    price: 1200,
  },
  {
    id: "midnight-galaxy",
    name: "ミッドナイトギャラクシー",
    description: "真夜中の銀河をまとったアウトフィット。",
    set: "ギャラクシー",
    rarity: "legendary",
    shirtColor: "#12005e",
    pantsColor: "#212121",
    skinColor: "#d9a06b",
    accentColor: "#7c4dff",
    price: 2000,
  },
  {
    id: "sunset-ember",
    name: "サンセットエンバー",
    description: "夕焼けと炎の赤いアウトフィット。",
    set: "エンバー",
    rarity: "rare",
    shirtColor: "#ff8a65",
    pantsColor: "#3e2723",
    skinColor: "#d9a06b",
    accentColor: "#ffab91",
    price: 600,
  },
  // ---- ワンピースコラボ（Treasure Hunters・2026-11-28 19巡 新-1） ----
  // 本家のショップ価格（V-Bucks）をそのまま Vコイン価格として使う。
  // ショップ販売は 2026-12-05 23:59 UTC まで。アートは既存スキンと
  // 同じ色フィールド方式（実写・公式画像は使わない）。
  // 2026-12-04 L-35：チョッパーはスキンからサイドキックに移行したため
  // ここには無い（SIDEKICKS の "chopper" を参照）。旧所持者の移行は
  // loadSave が行う。
  {
    id: "luffy",
    name: "モンキー・D・ルフィ",
    description: "ゴムゴムの実の能力者。海賊王を目指す麦わらの一味の船長。",
    set: "麦わらの一味",
    rarity: "legendary",
    shirtColor: "#d32f2f",
    pantsColor: "#1a237e",
    skinColor: "#f2c89b",
    accentColor: "#f6d365",
    price: 1800,
    limitedUntil: ONE_PIECE_SALE_END_MS,
  },
  {
    id: "nami",
    name: "ナミ",
    description: "航海士のナミ。お金とみかんが大好き。",
    set: "麦わらの一味",
    rarity: "epic",
    shirtColor: "#ef6c00",
    pantsColor: "#1565c0",
    skinColor: "#f2c89b",
    accentColor: "#ffffff",
    price: 1600,
    limitedUntil: ONE_PIECE_SALE_END_MS,
  },
  {
    id: "usopp",
    name: "ウソップ",
    description: "狙撃手のウソップ。勇敢なる海の戦士を目指す。",
    set: "麦わらの一味",
    rarity: "epic",
    shirtColor: "#6d4c41",
    pantsColor: "#33691e",
    skinColor: "#8d6e63",
    accentColor: "#ffeb3b",
    price: 1600,
    limitedUntil: ONE_PIECE_SALE_END_MS,
  },
  {
    id: "zoro",
    name: "ロロノア・ゾロ",
    description: "三刀流の剣士ロロノア・ゾロ。世界一の大剣豪を目指す。",
    set: "麦わらの一味",
    rarity: "legendary",
    shirtColor: "#2e7d32",
    pantsColor: "#212121",
    skinColor: "#f2c89b",
    accentColor: "#ffffff",
    price: 1800,
    limitedUntil: ONE_PIECE_SALE_END_MS,
  },
  {
    id: "sanji",
    name: "サンジ",
    description: "コックのサンジ。足技の達人。",
    set: "麦わらの一味",
    rarity: "epic",
    shirtColor: "#1565c0",
    pantsColor: "#0d47a1",
    skinColor: "#f2c89b",
    accentColor: "#ffeb3b",
    price: 1600,
    limitedUntil: ONE_PIECE_SALE_END_MS,
  },
  {
    id: "buggy",
    name: "バギー",
    description: "バラバラの実の能力者。バギー海賊団の船長。",
    set: "バギー海賊団",
    rarity: "epic",
    shirtColor: "#c62828",
    pantsColor: "#283593",
    skinColor: "#f2c89b",
    accentColor: "#ffffff",
    price: 1600,
    limitedUntil: ONE_PIECE_SALE_END_MS,
  },
  {
    id: "ace",
    name: "ポートガス・D・エース",
    description: "メラメラの実の能力者。白ひげ海賊団2番隊隊長。",
    set: "白ひげ海賊団",
    rarity: "legendary",
    shirtColor: "#e65100",
    pantsColor: "#37474f",
    skinColor: "#f2c89b",
    accentColor: "#ff5722",
    price: 0,
    passOnly: true,
  },
  {
    id: "robin",
    name: "ニコ・ロビン",
    description: "考古学者のニコ・ロビン。花を咲かせる能力者。",
    set: "麦わらの一味",
    rarity: "legendary",
    shirtColor: "#6a1b9a",
    pantsColor: "#212121",
    skinColor: "#f2c89b",
    accentColor: "#ce93d8",
    price: 0,
    passOnly: true,
  },
  // ---- 2026-11-28 21巡 BP-6（パス分岐選択）・BP-7（キャプテンXトラック） ----
  // 本家 Treasure Hunters パスの分岐選択・最終報酬。パス専用（passOnly）で、
  // ショップでは買えない。アートは既存の色ブロック方式（公式アートは未導入）。
  {
    id: "kawaii-leader",
    name: "カワイイチームリーダー",
    description: "宝探しチームのリーダー。かわいさと元気が武器。",
    set: "トレジャーハンター",
    rarity: "epic",
    shirtColor: "#f48fb1",
    pantsColor: "#4a148c",
    skinColor: "#f2c89b",
    accentColor: "#ff80ab",
    price: 0,
    passOnly: true,
  },
  {
    id: "buccaneer-jones",
    name: "海賊ジョーンズ",
    description: "海賊姿のジョーンズ。宝の地図を手に島を駆ける。",
    set: "トレジャーハンター",
    rarity: "epic",
    shirtColor: "#5d4037",
    pantsColor: "#3e2723",
    skinColor: "#f2c89b",
    accentColor: "#ffd54f",
    price: 0,
    passOnly: true,
  },
  {
    id: "charlotte-sensei",
    name: "シャーロット先生",
    description: "宝探しの先生シャーロット。知識が一番の武器。",
    set: "トレジャーハンター",
    rarity: "legendary",
    shirtColor: "#37474f",
    pantsColor: "#263238",
    skinColor: "#f2c89b",
    accentColor: "#80cbc4",
    price: 0,
    passOnly: true,
  },
  {
    id: "captain-x",
    name: "キャプテンX",
    description: "伝説の宝を追うキャプテンX。シーズンの顔。",
    set: "トレジャーハンター",
    rarity: "legendary",
    shirtColor: "#0d47a1",
    pantsColor: "#1a237e",
    skinColor: "#f2c89b",
    accentColor: "#ffd54f",
    price: 0,
    passOnly: true,
  },
  // ---- 2026-12-17 L-51 Winterfest 2026 プレゼント報酬スキン ----
  // Epic 公式（2026-12-17）：プレゼント4個開封で Snaffle、8個開封で
  // Tanker 解放。イベント専用（passOnly 流儀＝非売品・ショップに出ない）。
  // 色は xcord の色ブロック方式（公式アートは未導入）。
  {
    id: "snaffle",
    name: "Snaffle",
    description: "Winterfest 2026 のプレゼント4個開封で解放。",
    set: "Winterfest 2026",
    rarity: "epic",
    shirtColor: "#c62828",
    pantsColor: "#2e7d32",
    skinColor: "#f2c89b",
    accentColor: "#ffd54f",
    price: 0,
    passOnly: true,
  },
  {
    id: "tanker",
    name: "Tanker",
    description: "Winterfest 2026 のプレゼント8個開封で解放。",
    set: "Winterfest 2026",
    rarity: "epic",
    shirtColor: "#f48fb1",
    pantsColor: "#37474f",
    skinColor: "#f8bbd0",
    accentColor: "#ffffff",
    price: 0,
    passOnly: true,
  },
  // ---- 2026-12-17 E-43 Infinite Progression Track 報酬 ----
  // v44.10 ノート転載：連勝で進むトラックの報酬に Infinite Starbloom
  // アウトフィット／ツルハシ／バックブリングと Infinite Glitter エモート。
  // 解放に必要な連勝数は未確認のため、付与条件は確定まで保留
  // （fortniteInfiniteTrack.ts）。非売品（passOnly 流儀）。
  {
    id: "infinite-starbloom",
    name: "Infinite Starbloom",
    description: "Infinite Progression Track の報酬アウトフィット。",
    set: "Infinite Starbloom",
    rarity: "legendary",
    shirtColor: "#311b92",
    pantsColor: "#1a237e",
    skinColor: "#f2c89b",
    accentColor: "#ff80ab",
    price: 0,
    passOnly: true,
  },
  // ---- 2026-12-18 L-54 Avengers: Doomsday コラボ（価格確定） ----
  // 各 1,500 Vコイン（対応バックブリング付き販売）。販売は
  // 2027-01-01 19:00 ET まで。色は xcord の色ブロック方式。
  {
    id: "doctor-doom-doomsday",
    name: "Doctor Doom (Avengers: Doomsday)",
    description: "緑のマントと金属のマスクのドゥーム。Avengers: Doomsday コラボ。",
    set: "Avengers: Doomsday",
    rarity: "legendary",
    shirtColor: "#2e7d32",
    pantsColor: "#1b3a24",
    skinColor: "#9e9e9e",
    accentColor: "#ffd54f",
    price: 1500,
    limitedUntil: DOOMSDAY_SALE_END_MS,
  },
  {
    id: "cyclops-doomsday",
    name: "Cyclops (Avengers: Doomsday)",
    description: "紺のスーツに黄色いストラップとバイザーのサイクロップス。",
    set: "Avengers: Doomsday",
    rarity: "legendary",
    shirtColor: "#1a237e",
    pantsColor: "#0d1440",
    skinColor: "#f2c89b",
    accentColor: "#ff5252",
    price: 1500,
    limitedUntil: DOOMSDAY_SALE_END_MS,
  },
  // ---- 2026-12-18 L-57 Chani Cup 報酬スキン ----
  // 本家：12月18日の Chani Cup 上位入賞で Chani (Dune 3) Outfit が報酬
  // （ショップ販売 L-50 とは別の先行入手導線。価格は未発表のまま）。
  // 大会報酬のため非売品（passOnly）。色は砂漠の色ブロック方式。
  {
    id: "chani-dune3",
    name: "Chani (Dune 3)",
    description: "Chani Cup の上位入賞報酬アウトフィット。",
    set: "Dune: Part Three",
    rarity: "epic",
    shirtColor: "#8d6e63",
    pantsColor: "#4e342e",
    skinColor: "#d7a17a",
    accentColor: "#ffb74d",
    price: 0,
    passOnly: true,
  },
  // ---- 2026-12-18 L-58 Winterfest ショップ新規枠 ----
  // 12月18日リセット投入。価格・期間はショップ集計出典で確定分のみ
  // （fortniteShop.ts の L-58 欄参照）。色は色ブロック方式。
  {
    id: "tuff",
    name: "Tuff",
    description: "Winterfest Squad のアウトフィット。Sharpflake バックブリング付き販売。",
    set: "Winterfest Squad",
    rarity: "epic",
    shirtColor: "#c62828",
    pantsColor: "#37474f",
    skinColor: "#f2c89b",
    accentColor: "#ffffff",
    price: 1200,
    limitedUntil: WINTERFEST_2026_DEC24_SALE_END_MS,
  },
  {
    id: "rudy",
    name: "Rudy",
    description: "Winterfest Squad のアウトフィット。Winterfest Cookie Tin バックブリング付き販売。",
    set: "Winterfest Squad",
    rarity: "epic",
    shirtColor: "#2e7d32",
    pantsColor: "#4e342e",
    skinColor: "#f2c89b",
    accentColor: "#ffd54f",
    price: 1200,
    limitedUntil: WINTERFEST_2026_DEC24_SALE_END_MS,
  },
  {
    id: "flakey-the-snowbird",
    name: "Flakey the Snowbird",
    description: "雪の小鳥のアウトフィット。Flakey's Snowbag バックブリング付き販売。",
    set: "Winterfest 2026",
    rarity: "epic",
    shirtColor: "#eceff1",
    pantsColor: "#90caf9",
    skinColor: "#ffffff",
    accentColor: "#ff7043",
    price: 1200,
    limitedUntil: WINTERFEST_2026_DEC20_SALE_END_MS,
  },
  {
    id: "guffmas-tree",
    name: "Guffmas Tree",
    description: "クリスマスツリーのガフ。Celebration Bell バックブリング付き販売。",
    set: "Winterfest 2026",
    rarity: "epic",
    shirtColor: "#1b5e20",
    pantsColor: "#2e7d32",
    skinColor: "#a5d6a7",
    accentColor: "#ffd54f",
    price: 1200,
    limitedUntil: WINTERFEST_2026_DEC20_SALE_END_MS,
  },
  {
    id: "winterfest-bushranger",
    name: "Winterfest Bushranger",
    description: "冬仕様のブッシュレンジャー。2023年12月からファイル内にあり、ショップ初販売。",
    set: "Winterfest 2026",
    rarity: "rare",
    shirtColor: "#33691e",
    pantsColor: "#1b3a24",
    skinColor: "#8d6e63",
    accentColor: "#e53935",
    price: 800,
    limitedUntil: WINTERFEST_2026_DEC20_SALE_END_MS,
  },
];

// ---- サイドキック（2026-12-04 L-35） ----
// 本家のサイドキックはロッカーの独立セクションで、プレイヤーの横を歩く
// コンパニオン。スキンとは別種別で、装備しても見た目は変わらない。
// 第1号はワンピースのチョッパー（本家は Sidekick として 1,500 V-Bucks
// で販売。2026-11-29 のユーザー決定でスキンから移行）。
// 色は旧スキン定義のものを流用し、簡易プレビュー（SidekickPreview・
// ロッカー側）で使う。試合中の追従挙動は Team B（ロビー／マッチ）の範囲。
// icon はロッカー表示用の絵文字（エモーティコンの icon と同じ流儀）。
// 装備は「1体のみ・なし可」（equippedSidekick は string | null）で、
// デフォルトのサイドキックは無い（未装備＝相棒なし）。

/** サイドキック（プレイヤーの横を歩く相棒。操作班との契約型）。 */
export interface SidekickDef {
  id: string;
  name: string;
  /** 説明文（ロッカー表示用。スキンと同じ流儀）。 */
  description?: string;
  /** セット名（本家の "Part of the ○○ set"。未設定＝無所属）。 */
  set?: string;
  rarity: Rarity;
  /** ロッカー表示用の絵文字・短い文字。 */
  icon: string;
  /** 簡易プレビュー用の色（スキンの色フィールドと同じ流儀）。 */
  shirtColor: string;
  pantsColor: string;
  skinColor: string;
  accentColor: string;
  /** Vコイン価格。 */
  price: number;
  /**
   * 期間限定販売の終了時刻（epoch ms。スキンの limitedUntil と同じ流儀）。
   * 未設定＝常設。終了後はショップの日替わり枠・ロッカー購入の対象外になる。
   */
  limitedUntil?: number;
  /** パス専用（スキンの passOnly と同じ流儀）。日替わりショップには出ない。 */
  passOnly?: boolean;
}

export const SIDEKICKS: SidekickDef[] = [
  {
    id: "chopper",
    name: "トニートニー・チョッパー",
    description: "ヒトヒトの実を食べたトナカイの船医。プレイヤーの横を歩く相棒。",
    set: "麦わらの一味",
    rarity: "rare",
    icon: "🦌",
    shirtColor: "#8d6e63",
    pantsColor: "#a1887f",
    skinColor: "#d7ccc8",
    accentColor: "#f48fb1",
    price: 1500,
    limitedUntil: ONE_PIECE_SALE_END_MS,
  },
  // L-51（2026-12-17）：Winterfest 2026 プレゼント報酬の雪だるま Sprite
  // 「Snowbud」（Epic 公式）。xcord には Sprite コスメ種別がないため、
  // 横を歩く相棒としてサイドキック種別で付与する。試合中の Sprite 効果
  // （滑走速度アップ等）は未実装。非売品（passOnly）。
  {
    id: "snowbud",
    name: "Snowbud",
    description: "Winterfest 2026 のプレゼント報酬。雪だるまのSprite。",
    set: "Winterfest 2026",
    rarity: "epic",
    icon: "⛄",
    shirtColor: "#ffffff",
    pantsColor: "#e1f5fe",
    skinColor: "#ffffff",
    accentColor: "#ff7043",
    price: 0,
    passOnly: true,
  },
  // L-58（2026-12-18）：Elf on the Shelf コンパニオン（1,200）。
  // xcord ではサイドキック種別で販売する。12月24日まで。
  {
    id: "elf-on-the-shelf",
    name: "Elf on the Shelf",
    description: "棚の上のエルフのコンパニオン。横を歩く相棒。",
    set: "Winterfest 2026",
    rarity: "epic",
    icon: "🧝",
    shirtColor: "#c62828",
    pantsColor: "#2e7d32",
    skinColor: "#f2c89b",
    accentColor: "#ffffff",
    price: 1200,
    limitedUntil: WINTERFEST_2026_DEC24_SALE_END_MS,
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
  /** 説明文（ロッカー表示用。エモート類と同じ流儀）。 */
  description?: string;
  /** セット名（本家の "Part of the ○○ set"。未設定＝無所属）。 */
  set?: string;
  rarity: Rarity;
  price: number;
  /** 形状。FortniteGame.tsx のグライダー描画が読む。 */
  shape: GliderShape;
  colors: { canopy: string; frame: string };
  /** パス専用（BP-9 初勝利グライダー等）。日替わりショップには出ない。 */
  passOnly?: boolean;
}

/** ツルハシ（収穫・近接攻撃時の見た目。操作班との契約型）。 */
export interface PickaxeDef {
  id: string;
  name: string;
  /** 説明文（ロッカー表示用。エモート類と同じ流儀）。 */
  description?: string;
  /** セット名（本家の "Part of the ○○ set"。未設定＝無所属）。 */
  set?: string;
  rarity: Rarity;
  price: number;
  colors: { head: string; handle: string };
  /** パス・クエスト専用（グライダーの passOnly と同じ流儀）。日替わりショップには出ない。 */
  passOnly?: boolean;
  /** 期間限定販売の終了時刻（epoch ms。スキンの limitedUntil と同じ流儀）。 */
  limitedUntil?: number;
}

export const GLIDERS: GliderDef[] = [
  {
    id: "glider-default",
    name: "スタンダードグライダー",
    description: "誰でも使える基本のグライダー。",
    set: "スタンダード",
    rarity: "common",
    price: 0,
    shape: "standard",
    colors: { canopy: "#7fb3ff", frame: "#2f6fd0" },
  },
  {
    id: "glider-cloud",
    name: "クラウドサーファー",
    description: "雲の上でサーフィンする気分のグライダー。",
    set: "クラウド",
    rarity: "uncommon",
    price: 400,
    shape: "surfboard",
    colors: { canopy: "#ffffff", frame: "#90caf9" },
  },
  {
    id: "glider-ember",
    name: "エンバーウィング",
    description: "炎の翼で空を滑るグライダー。",
    set: "エンバー",
    rarity: "rare",
    price: 800,
    shape: "wing",
    colors: { canopy: "#ff7043", frame: "#4a1020" },
  },
  {
    id: "glider-galaxy",
    name: "ギャラクシーセイル",
    description: "銀河の星屑をまとった傘型グライダー。",
    set: "ギャラクシー",
    rarity: "legendary",
    price: 1500,
    shape: "umbrella",
    colors: { canopy: "#7c4dff", frame: "#ffd54f" },
  },
  // ---- 2026-11-26 1902 #4 で追加（色違いバリエーション4種） ----
  {
    id: "glider-rainbow",
    name: "レインボーセイル",
    description: "虹色の帆で空を渡るグライダー。",
    set: "レインボー",
    rarity: "rare",
    price: 800,
    shape: "standard",
    colors: { canopy: "#ff5252", frame: "#448aff" },
  },
  {
    id: "glider-frost",
    name: "フロストウィング",
    description: "氷の翼で冷たい空を滑るグライダー。",
    set: "フロスト",
    rarity: "rare",
    price: 800,
    shape: "wing",
    colors: { canopy: "#b3e5fc", frame: "#37474f" },
  },
  {
    id: "glider-shadow",
    name: "シャドウグライダー",
    description: "影に紛れて静かに降下するグライダー。",
    set: "シャドウ",
    rarity: "epic",
    price: 1200,
    shape: "standard",
    colors: { canopy: "#37474f", frame: "#ef5350" },
  },
  {
    id: "glider-sunset",
    name: "サンセットサーファー",
    description: "夕焼け色のサーフボードで空を滑る。",
    set: "サンセット",
    rarity: "uncommon",
    price: 400,
    shape: "surfboard",
    colors: { canopy: "#ff8a65", frame: "#4e342e" },
  },
  // ---- 2026-11-28 21巡 BP-9（シーズン初勝利グライダー） ----
  // 本家 Treasure Hunters の初勝利報酬「Crow's Nest Cascade」。
  // パス専用（passOnly）で日替わりショップには出ない。価格は 0（非売品）。
  {
    id: "glider-crows-nest",
    name: "Crow's Nest Cascade",
    description: "シーズン初勝利の証。見張り台から飛び立つグライダー。",
    set: "トレジャーハンター",
    rarity: "legendary",
    price: 0,
    shape: "wing",
    colors: { canopy: "#ffd54f", frame: "#5d4037" },
    passOnly: true,
  },
  // ---- 2026-11-28 26巡 BP-7 フォローアップ（キャプテンX 14件の置き換え） ----
  // 本家はバックブリング「Rogue Wave and Tidecutter」だが xcord に
  // バックブリング種別がないため、同等の既存種別（グライダー）に置き換えた。
  // 名称は本家のまま使う。パス・クエスト専用（passOnly）で非売品。
  {
    id: "glider-rogue-wave",
    name: "Rogue Wave and Tidecutter",
    description: "キャプテンXの軌跡。荒波を切り裂くグライダー。",
    set: "トレジャーハンター",
    rarity: "epic",
    price: 0,
    shape: "wing",
    colors: { canopy: "#26a69a", frame: "#ffd54f" },
    passOnly: true,
  },
  // L-51（2026-12-17）：Winterfest 2026 プレゼント報酬グライダー
  // 「Holiday Herald」（Epic 公式）。非売品（passOnly）。
  {
    id: "glider-holiday-herald",
    name: "Holiday Herald",
    description: "Winterfest 2026 のプレゼント報酬グライダー。",
    set: "Winterfest 2026",
    rarity: "epic",
    price: 0,
    shape: "standard",
    colors: { canopy: "#c62828", frame: "#2e7d32" },
    passOnly: true,
  },
];

export const PICKAXES: PickaxeDef[] = [
  {
    id: "pickaxe-default",
    name: "スタンダードツルハシ",
    description: "誰でも使える基本のツルハシ。",
    set: "スタンダード",
    rarity: "common",
    price: 0,
    colors: { head: "#9e9e9e", handle: "#5d4037" },
  },
  {
    id: "pickaxe-candy",
    name: "キャンディハンマー",
    description: "甘いキャンディ色のハンマー。",
    set: "ポップ",
    rarity: "uncommon",
    price: 300,
    colors: { head: "#ec407a", handle: "#4a1942" },
  },
  {
    id: "pickaxe-frost",
    name: "フロストアックス",
    description: "氷の刃で素材を砕くアックス。",
    set: "フロスト",
    rarity: "rare",
    price: 700,
    colors: { head: "#b3e5fc", handle: "#37474f" },
  },
  {
    id: "pickaxe-golden",
    name: "ゴールデンピッケル",
    description: "黄金に輝くピッケル。収穫もゴージャスに。",
    set: "レジェンド",
    rarity: "legendary",
    price: 1500,
    colors: { head: "#ffd54f", handle: "#5d4037" },
  },
  // ---- 2026-11-26 1902 #4 で追加（色違いバリエーション4種） ----
  {
    id: "pickaxe-ember",
    name: "エンバーハンマー",
    description: "炎をまとったハンマー。",
    set: "エンバー",
    rarity: "rare",
    price: 700,
    colors: { head: "#ff7043", handle: "#4a1020" },
  },
  {
    id: "pickaxe-galaxy",
    name: "ギャラクシーピッケル",
    description: "銀河の輝きを宿したピッケル。",
    set: "ギャラクシー",
    rarity: "legendary",
    price: 1500,
    colors: { head: "#7c4dff", handle: "#ffd54f" },
  },
  {
    id: "pickaxe-mint",
    name: "ミントピッケル",
    description: "ミント色の爽やかなピッケル。",
    set: "ミント",
    rarity: "uncommon",
    price: 300,
    colors: { head: "#80cbc4", handle: "#00695c" },
  },
  {
    id: "pickaxe-rainbow",
    name: "レインボーピッケル",
    description: "虹色に輝くピッケル。",
    set: "レインボー",
    rarity: "epic",
    price: 1200,
    colors: { head: "#ff5252", handle: "#448aff" },
  },
  // ---- 2026-11-28 26巡 BP-7 フォローアップ（キャプテンX 18件） ----
  // 本家通りツルハシ「High Tide」。出典は Beebom のみ（確度：中）。
  // パス・クエスト専用（passOnly）で非売品。
  {
    id: "pickaxe-high-tide",
    name: "High Tide",
    description: "キャプテンXのツルハシ。満ち潮の力で砕く。",
    set: "トレジャーハンター",
    rarity: "epic",
    price: 0,
    colors: { head: "#26a69a", handle: "#37474f" },
    passOnly: true,
  },
  // L-51（2026-12-17）：Winterfest 2026 プレゼント報酬ツルハシ2種
  // （Epic 公式）。非売品（passOnly）。
  {
    id: "pickaxe-snowy-ravers",
    name: "Snowy Ravers",
    description: "Winterfest 2026 のプレゼント報酬ツルハシ。",
    set: "Winterfest 2026",
    rarity: "epic",
    price: 0,
    colors: { head: "#81d4fa", handle: "#37474f" },
    passOnly: true,
  },
  {
    id: "pickaxe-peppermint-thumper",
    name: "Peppermint Thumper",
    description: "Winterfest 2026 のプレゼント報酬ツルハシ。",
    set: "Winterfest 2026",
    rarity: "epic",
    price: 0,
    colors: { head: "#e53935", handle: "#ffffff" },
    passOnly: true,
  },
  // L-57（2026-12-18）：Chani Cup 上位入賞報酬ツルハシ（本家確定名）。
  // 大会報酬のため非売品（passOnly）。ショップ価格は未発表。
  {
    id: "pickaxe-chanis-crysknife",
    name: "Chani's Crysknife",
    description: "Chani Cup の上位入賞報酬ツルハシ。サンドワームの牙の短剣。",
    set: "Dune: Part Three",
    rarity: "epic",
    price: 0,
    colors: { head: "#efebe9", handle: "#4e342e" },
    passOnly: true,
  },
  // E-43（2026-12-17）：Infinite Progression Track 報酬ツルハシ。
  // 解放連勝数は未確認（fortniteInfiniteTrack.ts）。非売品。
  {
    id: "pickaxe-infinite-starbloom",
    name: "Infinite Starbloom",
    description: "Infinite Progression Track の報酬ツルハシ。",
    set: "Infinite Starbloom",
    rarity: "legendary",
    price: 0,
    colors: { head: "#ff80ab", handle: "#311b92" },
    passOnly: true,
  },
  // L-54（2026-12-18）：Avengers: Doomsday コラボのツルハシ2種（価格確定）。
  {
    id: "pickaxe-latverian-magic",
    name: "Latverian Magic",
    description: "緑の炎をまとった両手のツルハシ。ドゥームの魔術。",
    set: "Avengers: Doomsday",
    rarity: "epic",
    price: 800,
    colors: { head: "#69f0ae", handle: "#1b5e20" },
    limitedUntil: DOOMSDAY_SALE_END_MS,
  },
  {
    id: "pickaxe-sliced-sentinel-arm",
    name: "Sliced Sentinel Arm",
    description: "切り取られたセンチネルの腕のツルハシ。火花が散る。",
    set: "Avengers: Doomsday",
    rarity: "rare",
    price: 500,
    colors: { head: "#7e57c2", handle: "#37474f" },
    limitedUntil: DOOMSDAY_SALE_END_MS,
  },
  // L-58（2026-12-18）：Winterfest ショップ新規枠のツルハシ3種。
  {
    id: "pickaxe-winters-wand",
    name: "Winter's Wand",
    description: "雪の結晶の杖ツルハシ。Flakey セット。",
    set: "Winterfest 2026",
    rarity: "rare",
    price: 500,
    colors: { head: "#b3e5fc", handle: "#0277bd" },
    limitedUntil: WINTERFEST_2026_DEC20_SALE_END_MS,
  },
  {
    id: "pickaxe-present-pummeler",
    name: "Present Pummeler",
    description: "プレゼント箱のツルハシ。Guffmas Tree セット。",
    set: "Winterfest 2026",
    rarity: "epic",
    price: 800,
    colors: { head: "#e53935", handle: "#2e7d32" },
    limitedUntil: WINTERFEST_2026_DEC20_SALE_END_MS,
  },
  {
    id: "pickaxe-elfcalibur",
    name: "ELFCALIBUR",
    description: "エルフの聖剣ツルハシ。Elf on the Shelf セット。",
    set: "Winterfest 2026",
    rarity: "epic",
    price: 800,
    colors: { head: "#ffd54f", handle: "#c62828" },
    limitedUntil: WINTERFEST_2026_DEC24_SALE_END_MS,
  },
];

// ---- コントレイル（2026-11-26 0502 #2） ----
// 本家のコントレイルはロッカーの独立したコスメ枠で、バスから降りて
// スカイダイビング中・グライダー中にグライダーの後ろに軌跡を引く。
// 描画は FortniteGame.tsx が THREE.Line（頂点カラーで先細りにフェード）で
// 行う。style は軌跡の見た目（line＝連続ライン／dots＝点々のパフ／
// sparkle＝キラキラ混じりのライン）で、描画側が読み分ける。

export const DEFAULT_CONTRAIL_ID = "contrail-default";

/** コントレイルの軌跡スタイル。 */
export type ContrailStyle = "line" | "dots" | "sparkle";

/** コントレイル（降下時の軌跡。操作班との契約型）。 */
export interface ContrailDef {
  id: string;
  name: string;
  /** 説明文（ロッカー表示用。エモート類と同じ流儀）。 */
  description?: string;
  /** セット名（本家の "Part of the ○○ set"。未設定＝無所属）。 */
  set?: string;
  rarity: Rarity;
  price: number;
  /** 軌跡の見た目。 */
  style: ContrailStyle;
  colors: { primary: string; secondary: string };
  /** ミュージカルコントレイルの音楽トラックID（任意。B-10）。実音源が無い現状は未設定のまま。 */
  musicTrackId?: string;
  /** パス・クエスト専用（グライダーの passOnly と同じ流儀）。日替わりショップには出ない。 */
  passOnly?: boolean;
}

export const CONTRAILS: ContrailDef[] = [
  {
    id: "contrail-default",
    name: "ホワイトスモーク",
    description: "白い煙の基本の軌跡。",
    set: "スタンダード",
    rarity: "common",
    price: 0,
    style: "line",
    colors: { primary: "#ffffff", secondary: "#cfd8dc" },
  },
  {
    id: "contrail-rainbow",
    name: "レインボートレイル",
    description: "虹色のラインで空に線を引く。",
    set: "レインボー",
    rarity: "rare",
    price: 800,
    style: "line",
    colors: { primary: "#ff5252", secondary: "#448aff" },
  },
  {
    id: "contrail-ember",
    name: "エンバーフレイム",
    description: "炎のきらめきを残して降りる。",
    set: "エンバー",
    rarity: "epic",
    price: 1200,
    style: "sparkle",
    colors: { primary: "#ff7043", secondary: "#ffd54f" },
  },
  {
    id: "contrail-frost",
    name: "フロストスノー",
    description: "雪の結晶が舞う軌跡。",
    set: "フロスト",
    rarity: "rare",
    price: 800,
    style: "dots",
    colors: { primary: "#b3e5fc", secondary: "#e1f5fe" },
  },
  {
    id: "contrail-galaxy",
    name: "ギャラクシースパークル",
    description: "星屑をまき散らす銀河の軌跡。",
    set: "ギャラクシー",
    rarity: "legendary",
    price: 1500,
    style: "sparkle",
    colors: { primary: "#7c4dff", secondary: "#ffd54f" },
  },
  {
    id: "contrail-golden",
    name: "ゴールデンリボン",
    description: "金色のリボンのような軌跡。",
    set: "レジェンド",
    rarity: "epic",
    price: 1200,
    style: "line",
    colors: { primary: "#ffd54f", secondary: "#ff8f00" },
  },
  // ---- 2026-11-26 1902 #4 で追加（色違いバリエーション4種） ----
  {
    id: "contrail-mint",
    name: "ミントトレイル",
    description: "ミント色の点々が残る爽やかな軌跡。",
    set: "ミント",
    rarity: "uncommon",
    price: 500,
    style: "dots",
    colors: { primary: "#80cbc4", secondary: "#e0f2f1" },
  },
  {
    id: "contrail-crimson",
    name: "クリムゾントレイル",
    description: "深紅のラインで空を切る。",
    set: "クリムゾン",
    rarity: "rare",
    price: 800,
    style: "line",
    colors: { primary: "#c62828", secondary: "#ff8a80" },
  },
  {
    id: "contrail-shadow",
    name: "シャドウトレイル",
    description: "影のきらめきを残す軌跡。",
    set: "シャドウ",
    rarity: "epic",
    price: 1200,
    style: "sparkle",
    colors: { primary: "#37474f", secondary: "#ef5350" },
  },
  {
    id: "contrail-sunset",
    name: "サンセットトレイル",
    description: "夕焼け色のラインで降りる。",
    set: "サンセット",
    rarity: "rare",
    price: 800,
    style: "line",
    colors: { primary: "#ff8a65", secondary: "#ffcc80" },
  },
  // ---- 2026-11-28 26巡 BP-7 フォローアップ（キャプテンX 20件） ----
  // 本家通りコントレイル「Captain X's」。出典は Beebom のみ（確度：中）。
  // パス・クエスト専用（passOnly）で非売品。
  {
    id: "contrail-captain-x",
    name: "Captain X's",
    description: "キャプテンXのコントレイル。金色のきらめき。",
    set: "トレジャーハンター",
    rarity: "epic",
    price: 0,
    style: "sparkle",
    colors: { primary: "#ffd54f", secondary: "#26a69a" },
    passOnly: true,
  },
  // L-51（2026-12-17）：Winterfest 2026 プレゼント報酬コントレイル
  // 「Wintry Roadfaller」（Epic 公式）。非売品（passOnly）。
  {
    id: "contrail-wintry-roadfaller",
    name: "Wintry Roadfaller",
    description: "Winterfest 2026 のプレゼント報酬コントレイル。",
    set: "Winterfest 2026",
    rarity: "epic",
    price: 0,
    style: "dots",
    colors: { primary: "#ffffff", secondary: "#81d4fa" },
    passOnly: true,
  },
];

/** 軌跡に保持する点の最大数（約0.4秒分・60fps換算で24点）。 */
export const CONTRAIL_TRAIL_MAX_POINTS = 24;

/**
 * 軌跡の点列を1点進める（純粋関数・テスト可能）。
 * 新しい位置を末尾に追加し、最大数を超えた分は古い方から捨てる。
 * dots スタイルは1フレームおきに点を足す（描画側が間引いて使うため
 * ここでは足すだけにしてある）。
 */
export function updateContrailTrail(
  prev: { x: number; y: number; z: number }[],
  pos: { x: number; y: number; z: number },
  maxPoints: number = CONTRAIL_TRAIL_MAX_POINTS,
): { x: number; y: number; z: number }[] {
  const next = [...prev, { x: pos.x, y: pos.y, z: pos.z }];
  return next.length > maxPoints
    ? next.slice(next.length - maxPoints)
    : next;
}

/** 16進カラー文字列（#rrggbb）を 0..1 の RGB に分解する。 */
function hexToRgb01(hex: string): { r: number; g: number; b: number } {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  if (!Number.isFinite(n)) return { r: 1, g: 1, b: 1 };
  return { r: ((n >> 16) & 0xff) / 255, g: ((n >> 8) & 0xff) / 255, b: (n & 0xff) / 255 };
}

function rgb01ToHex(c: { r: number; g: number; b: number }): string {
  const to = (v: number): string =>
    Math.round(Math.max(0, Math.min(1, v)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${to(c.r)}${to(c.g)}${to(c.b)}`;
}

/**
 * 軌跡の i 番目（0＝最も古い点）の色（純粋関数・テスト可能）。
 * primary → secondary へ補間しながら、古い方ほど暗くフェードする
 * （描画側はこの色を頂点カラーに使う）。total が 1 以下のときは primary。
 */
export function contrailSegmentColor(
  def: ContrailDef,
  i: number,
  total: number,
): string {
  const from = hexToRgb01(def.colors.primary);
  const to = hexToRgb01(def.colors.secondary);
  const t = total <= 1 ? 0 : Math.max(0, Math.min(1, i / (total - 1)));
  // 古い点（i が小さい）ほど暗く：0.35〜1.0 のフェード。
  const fade = 0.35 + 0.65 * t;
  return rgb01ToHex({
    r: (from.r + (to.r - from.r) * t) * fade,
    g: (from.g + (to.g - from.g) * t) * fade,
    b: (from.b + (to.b - from.b) * t) * fade,
  });
}

/**
 * ボットのコントレイル（id のハッシュで決定的に選ぶ。グライダーと同じ流儀）。
 * ロッカー装備はプレイヤーだけが持つため、ボットは見た目のバラつき用に
 * カタログから選ぶ。カタログが空なら null。
 */
export function contrailForBot(botId: string): ContrailDef | null {
  if (CONTRAILS.length === 0) return null;
  let h = 0;
  for (let i = 0; i < botId.length; i++) {
    h = (h * 31 + botId.charCodeAt(i)) | 0;
  }
  return CONTRAILS[Math.abs(h) % CONTRAILS.length];
}

// ---- スプレー（2026-11-26 0502 #3） ----
// 本家のスプレーはロッカーの独立したコスメ枠で、壁・床などの表面に
// グラフィティ画像を貼る。xcord では外部画像を使わず、Canvas に図形・文字を
// 描いてテクスチャにする（FortniteGame.tsx の drawSprayGlyph）。
// glyph が描く図形、text は text グリフの文字（それ以外はロッカー表示用の
//  short label としても使う）。

export const DEFAULT_SPRAY_ID = "spray-gg";

/** スプレーの図形種別。 */
export type SprayGlyph = "star" | "heart" | "crown" | "bolt" | "skull" | "text";

/** スプレー（表面に貼るグラフィティ。操作班との契約型）。 */
export interface SprayDef {
  id: string;
  name: string;
  /** 説明文（ロッカー表示用。エモート類と同じ流儀）。 */
  description?: string;
  /** セット名（本家の "Part of the ○○ set"。未設定＝無所属）。 */
  set?: string;
  rarity: Rarity;
  price: number;
  glyph: SprayGlyph;
  /** text グリフの文字（それ以外はロッカーでの表示ラベル）。 */
  text: string;
  colors: { primary: string; secondary: string };
  /** パス・クエスト専用（グライダーの passOnly と同じ流儀）。日替わりショップには出ない。 */
  passOnly?: boolean;
}

export const SPRAYS: SprayDef[] = [
  {
    id: "spray-gg",
    name: "GG！",
    description: "試合の終わりに「Good Game！」と伝えるスプレー。",
    set: "スタンダード",
    rarity: "common",
    price: 0,
    glyph: "text",
    text: "GG",
    colors: { primary: "#ffd54f", secondary: "#212121" },
  },
  {
    id: "spray-star",
    name: "ゴールデンスター",
    description: "金色の星を壁に残す。",
    set: "スター",
    rarity: "uncommon",
    price: 300,
    glyph: "star",
    text: "★",
    colors: { primary: "#ffd54f", secondary: "#ff8f00" },
  },
  {
    id: "spray-heart",
    name: "ハートマーク",
    description: "感謝の気持ちをハートで伝える。",
    set: "ハート",
    rarity: "rare",
    price: 500,
    glyph: "heart",
    text: "♥",
    colors: { primary: "#ec407a", secondary: "#ad1457" },
  },
  {
    id: "spray-crown",
    name: "クラウン",
    description: "勝利の証のクラウンを壁に貼る。",
    set: "クラウン",
    rarity: "epic",
    price: 800,
    glyph: "crown",
    text: "♛",
    colors: { primary: "#ffd54f", secondary: "#7c4dff" },
  },
  {
    id: "spray-bolt",
    name: "ライトニング",
    description: "稲妻のマークを残す。",
    set: "ライトニング",
    rarity: "rare",
    price: 500,
    glyph: "bolt",
    text: "⚡",
    colors: { primary: "#ffee58", secondary: "#1565c0" },
  },
  {
    id: "spray-skull",
    name: "スカルマーク",
    description: "ドクロのマークで敵を威嚇。",
    set: "スカル",
    rarity: "epic",
    price: 800,
    glyph: "skull",
    text: "☠",
    colors: { primary: "#eceff1", secondary: "#37474f" },
  },
  // ---- 2026-11-26 1902 #4 で追加（文字・色違いバリエーション4種） ----
  {
    id: "spray-moon",
    name: "ムーンマーク",
    description: "三日月を静かに残す。",
    set: "ムーン",
    rarity: "uncommon",
    price: 300,
    glyph: "text",
    text: "☾",
    colors: { primary: "#eceff1", secondary: "#37474f" },
  },
  {
    id: "spray-flame",
    name: "フレイムマーク",
    description: "炎のマークを残す。",
    set: "フレイム",
    rarity: "rare",
    price: 500,
    glyph: "text",
    text: "🔥",
    colors: { primary: "#ff7043", secondary: "#ffd54f" },
  },
  {
    id: "spray-wave",
    name: "ウェーブマーク",
    description: "波のマークを残す。",
    set: "ウェーブ",
    rarity: "rare",
    price: 500,
    glyph: "text",
    text: "🌊",
    colors: { primary: "#4fc3f7", secondary: "#1565c0" },
  },
  {
    id: "spray-diamond",
    name: "ダイヤモンドマーク",
    description: "ダイヤの輝きを壁に残す。",
    set: "ダイヤモンド",
    rarity: "epic",
    price: 800,
    glyph: "text",
    text: "◆",
    colors: { primary: "#80cbc4", secondary: "#00695c" },
  },
  // ---- 2026-11-28 26巡 BP-7 フォローアップ／BP-14／BP-16（クエスト・パス専用スプレー） ----
  // すべて passOnly（非売品）で日替わりショップには出ない。
  // spray-treasure-begins：BP-7 4件の置き換え。本家はローディング画面
  // 「The Treasure Hunt Begins」だが xcord に種別がないためスプレーに置き換えた。
  {
    id: "spray-treasure-begins",
    name: "トレジャーハント開始",
    description: "宝探しの始まりを告げるスプレー。",
    set: "トレジャーハンター",
    rarity: "epic",
    price: 0,
    glyph: "text",
    text: "🏴‍☠️",
    colors: { primary: "#ffd54f", secondary: "#37474f" },
    passOnly: true,
  },
  // spray-all-treasure：BP-7 12件。本家通りスプレー「He Who Sees All Treasure」。
  {
    id: "spray-all-treasure",
    name: "He Who Sees All Treasure",
    description: "すべてを見通す宝の目。",
    set: "トレジャーハンター",
    rarity: "epic",
    price: 0,
    glyph: "text",
    text: "👁️",
    colors: { primary: "#80cbc4", secondary: "#00695c" },
    passOnly: true,
  },
  // spray-luffy-zoro：BP-14 エピソードクエスト1件達成の無料スプレー。
  {
    id: "spray-luffy-zoro",
    name: "ルフィ＆ゾロ",
    description: "ルフィとゾロのコンビスプレー。肉が目印。",
    set: "麦わらの一味",
    rarity: "epic",
    price: 0,
    glyph: "text",
    text: "🍖",
    colors: { primary: "#ff5252", secondary: "#2e7d32" },
    passOnly: true,
  },
  // spray-nami-usopp：BP-14 エピソードクエスト3件達成の無料スプレー。
  {
    id: "spray-nami-usopp",
    name: "ナミ＆ウソップ",
    description: "ナミとウソップのコンビスプレー。みかんが目印。",
    set: "麦わらの一味",
    rarity: "epic",
    price: 0,
    glyph: "text",
    text: "🍊",
    colors: { primary: "#ff8f00", secondary: "#5d4037" },
    passOnly: true,
  },
  // spray-treasure-map：BP-16a マップの欠片6枚達成の置き換え。本家は
  // ローディング画面だが xcord に種別がないためスプレーに置き換えた。
  {
    id: "spray-treasure-map",
    name: "キャプテンの地図",
    description: "キャプテンの宝の地図。",
    set: "トレジャーハンター",
    rarity: "epic",
    price: 0,
    glyph: "text",
    text: "🗺️",
    colors: { primary: "#d4af37", secondary: "#5d4037" },
    passOnly: true,
  },
  // L-51（2026-12-17）：Winterfest 2026 プレゼント報酬スプレー2種
  // （Epic 公式）。非売品（passOnly）。
  {
    id: "spray-snaffles-walkabout",
    name: "Snaffle's Walkabout",
    description: "Winterfest 2026 のプレゼント報酬スプレー。",
    set: "Winterfest 2026",
    rarity: "rare",
    price: 0,
    glyph: "text",
    text: "🎄",
    colors: { primary: "#c62828", secondary: "#2e7d32" },
    passOnly: true,
  },
  {
    id: "spray-winter-flex",
    name: "Winter Flex",
    description: "Winterfest 2026 のプレゼント報酬スプレー。",
    set: "Winterfest 2026",
    rarity: "rare",
    price: 0,
    glyph: "text",
    text: "💪",
    colors: { primary: "#f48fb1", secondary: "#37474f" },
    passOnly: true,
  },
  // L-57（2026-12-18）：Chani Cup ポイント到達報酬スプレー（本家確定名）。
  {
    id: "spray-determined-chani",
    name: "Determined Chani",
    description: "Chani Cup のポイント到達報酬スプレー。",
    set: "Dune: Part Three",
    rarity: "rare",
    price: 0,
    glyph: "text",
    text: "🏜️",
    colors: { primary: "#ffb74d", secondary: "#4e342e" },
    passOnly: true,
  },
];

/** スプレーのクールダウン（ms。連打防止）。 */
export const SPRAY_COOLDOWN_MS = 3000;
/** 試合中に残せるスプレーの最大数（超えたら古いものから消える）。 */
export const SPRAY_MAX_COUNT = 20;
/** スプレーが消えるまでの時間（ms）。 */
export const SPRAY_LIFETIME_MS = 60000;
/** スプレーを貼る位置：プレイヤーの前方何mか。 */
export const SPRAY_DISTANCE_M = 2.5;

/**
 * スプレーを貼る地面上の点（純粋関数・テスト可能）。
 * プレイヤーの前方 SPRAY_DISTANCE_M の地点を返す。高さ（y）は地形の
 * heightAt を描画側で足す。yaw は fortniteEngine と同じ定義
 * （forward = (-sin yaw, -cos yaw)）。
 */
export function sprayGroundPoint(
  pos: { x: number; z: number },
  yaw: number,
  distance: number = SPRAY_DISTANCE_M,
): { x: number; z: number } {
  return {
    x: pos.x + -Math.sin(yaw) * distance,
    z: pos.z + -Math.cos(yaw) * distance,
  };
}

// ---- エモーティコン（2026-11-26 2330 #5） ----
// 本家のエモーティコンは Season 2 からある独立したコスメ種で、頭上に表示する
// 2Dアイコン。xcord ではカタログ＋ロッカー装備＋ホイール登録までをこの
// ラウンドで作る。ゲーム内での頭上表示は次ラウンド（FortniteGame.tsx は
// Team B の管轄のため、このラウンドでは触れない）。
// icon はロッカー表示用の絵文字・短い文字（外部画像は使わない）。

export const DEFAULT_EMOTICON_ID = "emoticon-gg";

/** エモーティコン（頭上に表示するスタンプ。操作班との契約型）。 */
export interface EmoticonDef {
  id: string;
  name: string;
  rarity: Rarity;
  price: number;
  /** ロッカー表示用の絵文字・短い文字。次ラウンドで頭上表示にも使う。 */
  icon: string;
  description: string;
  /** パス・クエスト専用（グライダーの passOnly と同じ流儀）。日替わりショップには出ない。 */
  passOnly?: boolean;
}

export const EMOTICONS: EmoticonDef[] = [
  { id: "emoticon-gg", name: "GG！", rarity: "common", price: 0, icon: "GG", description: "試合の終わりに「Good Game！」と伝える。" },
  { id: "emoticon-thanks", name: "ありがとう", rarity: "uncommon", price: 300, icon: "🙏", description: "助けてもらったときのお礼。" },
  { id: "emoticon-amazing", name: "すごい！", rarity: "rare", price: 500, icon: "🤩", description: "味方のすごいプレイをたたえる。" },
  { id: "emoticon-sorry", name: "ごめん", rarity: "uncommon", price: 300, icon: "🙇", description: "ミスしたときの謝罪。" },
  { id: "emoticon-heart", name: "ハート", rarity: "rare", price: 500, icon: "❤️", description: "味方への感謝と好意を伝える。" },
  { id: "emoticon-like", name: "いいね！", rarity: "common", price: 200, icon: "👍", description: "作戦への賛成・ナイスプレイの合図。" },
  { id: "emoticon-laugh", name: "笑", rarity: "common", price: 200, icon: "😂", description: "面白かったときの笑い。" },
  { id: "emoticon-help", name: "助けて！", rarity: "uncommon", price: 300, icon: "🆘", description: "ダウンしたとき・敵に囲まれたときの救援要請。" },
  { id: "emoticon-go", name: "行くよ！", rarity: "uncommon", price: 300, icon: "🏃", description: "突撃・移動の合図。" },
  { id: "emoticon-otsu", name: "おつかれ！", rarity: "rare", price: 500, icon: "👋", description: "試合の終わりのあいさつ。" },
  // ---- 2026-11-28 26巡 BP-7 フォローアップ（キャプテンX 8件の置き換え） ----
  // 本家はバナーアイコンだが xcord に種別がないため、同等の既存種別
  // （エモーティコン）に置き換えた。パス・クエスト専用（passOnly）で非売品。
  { id: "emoticon-treasure-hunt", name: "トレジャーハント", rarity: "rare", price: 0, icon: "🏴‍☠️", description: "宝探しの合図。", passOnly: true },
  // L-51（2026-12-17）：Winterfest 2026 プレゼント報酬エモーティコン
  // 「Deerest Holidays」（Epic 公式）。非売品（passOnly）。
  { id: "emoticon-deerest-holidays", name: "Deerest Holidays", rarity: "rare", price: 0, icon: "🦌", description: "Winterfest 2026 のプレゼント報酬エモーティコン。", passOnly: true },
];

// ---- トイ（2026-11-26 2330 #6） ----
// 本家のトイは Season 5 からあるインタラクティブなコスメ・エモートで、
// エモートホイールに装備して使う。バスケットボール・ゴルフボール等があり、
// 投げたボールは他のプレイヤーも触って遊べる。xcord ではカタログ＋
// ロッカー装備＋ホイール登録までをこのラウンドで作る。投げて遊ぶ挙動は
// エンジン（fortniteEngine.ts）の仕事のため次ラウンド送り。
// kind は投げる物の種別（今はボール類だけ。将来の追加に備えて型だけ用意）。

export const DEFAULT_TOY_ID = "toy-basketball";

/** トイの種別。 */
export type ToyKind = "ball";

/** トイ（投げて遊ぶおもちゃ。操作班との契約型）。 */
export interface ToyDef {
  id: string;
  name: string;
  rarity: Rarity;
  price: number;
  kind: ToyKind;
  /** ロッカー表示用の絵文字。次ラウンドで投げる物の見た目にも使う。 */
  icon: string;
  description: string;
}

export const TOYS: ToyDef[] = [
  { id: "toy-basketball", name: "バスケットボール", rarity: "uncommon", price: 300, kind: "ball", icon: "🏀", description: "投げてドリブルできるボール。味方とパスし合って遊べる。" },
  { id: "toy-soccer", name: "サッカーボール", rarity: "uncommon", price: 300, kind: "ball", icon: "⚽", description: "蹴って転がせるボール。" },
  { id: "toy-golf", name: "ゴルフボール", rarity: "rare", price: 500, kind: "ball", icon: "⛳", description: "小さくて遠くまで転がるボール。" },
  { id: "toy-beach", name: "ビーチボール", rarity: "rare", price: 500, kind: "ball", icon: "🏐", description: "軽くてふわりと飛ぶ大きなボール。" },
  { id: "toy-tennis", name: "テニスボール", rarity: "uncommon", price: 300, kind: "ball", icon: "🎾", description: "小さくて跳ねるボール。" },
  { id: "toy-bowling", name: "ボウリングボール", rarity: "epic", price: 800, kind: "ball", icon: "🎳", description: "重くてまっすぐ転がるボール。" },
];

/** ギズモ（BP-50：今は Portable Extractor のみ）。本家では Portable
 * Extractor／Port-a-Crate／Infinite Anchor／Sprite Locator の4種。
 * ギズモは使い切りのユーティリティ道具で、スプライト抽出まわりの
 * 効果を持つ。使う挙動はスプライト系統（D-58）の対応待ちのため、
 * ここではカタログと所持の管理だけ。 */
export interface GadgetDef {
  id: string;
  name: string;
  rarity: Rarity;
  /** Vコイン価格。クエスト報酬のみの入手のため 0（ショップでは売らない）。 */
  price: number;
  /** ロッカー表示用の絵文字。 */
  icon: string;
  description: string;
}

export const GADGETS: GadgetDef[] = [
  // BP-50（2026-12-10 171巡）：ウィークリー5件目完了の報酬。本家は
  // Portable Extractor（games.gg・dexerto・gamesnews.gg で確定）。
  // レアリティはレジェンダリー（Fortnite Wiki 経由の timesaver.gg）。
  // 効果：装備中のスプライトを島のどこからでも抽出できる（1個のみ・
  // 使い切り。使用時間5秒・クールダウン15秒）。使う挙動は D-58 待ち。
  { id: "gadget-portable-extractor", name: "ポータブルエクストラクター", rarity: "legendary", price: 0, icon: "🧲", description: "装備中のスプライトを、島のどこからでも抽出できるギズモ。1個のスプライトだけ抽出できる（使い切り）。" },
];

// ---- バックブリング（2026-12-17 L-51） ----
// 本家のバックブリングはロッカーの独立コスメ枠。xcord には種別自体が
// 無く、Winterfest 2026 プレゼント報酬（Winter Kit Bag／Snow Scanner）と
// Infinite Progression Track 報酬（Infinite Starbloom）の付与先が無かった
// ため新設した。カタログ＋ロッカー装備＋アーカイブまで。試合中の背中
// 描画は未実装（サイドキック新設時と同じ段階）。装備は「1個のみ・なし可」。

/** バックブリング（背中に付けるコスメ）。 */
export interface BackBlingDef {
  id: string;
  name: string;
  description?: string;
  set?: string;
  rarity: Rarity;
  /** ロッカー表示用の絵文字。 */
  icon: string;
  colors: { primary: string; secondary: string };
  /** Vコイン価格。イベント報酬は 0（非売品）。 */
  price: number;
  /** パス・イベント専用。日替わりショップ・ロッカー購入の対象外。 */
  passOnly?: boolean;
  /** 期間限定販売の終了時刻（epoch ms。スキンの limitedUntil と同じ流儀）。 */
  limitedUntil?: number;
}

export const BACK_BLINGS: BackBlingDef[] = [
  // L-51：Winterfest 2026 プレゼント報酬2種（Epic 公式）。非売品。
  {
    id: "backbling-winter-kit-bag",
    name: "Winter Kit Bag",
    description: "Winterfest 2026 のプレゼント報酬バックブリング。",
    set: "Winterfest 2026",
    rarity: "epic",
    icon: "🎒",
    colors: { primary: "#c62828", secondary: "#2e7d32" },
    price: 0,
    passOnly: true,
  },
  {
    id: "backbling-snow-scanner",
    name: "Snow Scanner",
    description: "Winterfest 2026 のプレゼント報酬バックブリング。",
    set: "Winterfest 2026",
    rarity: "epic",
    icon: "❄️",
    colors: { primary: "#81d4fa", secondary: "#37474f" },
    price: 0,
    passOnly: true,
  },
  // E-43：Infinite Progression Track 報酬。解放連勝数は未確認。非売品。
  {
    id: "backbling-infinite-starbloom",
    name: "Infinite Starbloom",
    description: "Infinite Progression Track の報酬バックブリング。",
    set: "Infinite Starbloom",
    rarity: "legendary",
    icon: "🌸",
    colors: { primary: "#ff80ab", secondary: "#311b92" },
    price: 0,
    passOnly: true,
  },
  // L-54（2026-12-18）：Avengers: Doomsday コラボ。アウトフィットに
  // 付属するほか単品 300 Vコインでも販売（価格確定）。
  {
    id: "backbling-doctor-dooms-book-of-spells",
    name: "Doctor Doom's Book of Spells",
    description: "ルーンと魔法陣の開いた魔導書のバックブリング。",
    set: "Avengers: Doomsday",
    rarity: "epic",
    icon: "📖",
    colors: { primary: "#2e7d32", secondary: "#ffd54f" },
    price: 300,
    limitedUntil: DOOMSDAY_SALE_END_MS,
  },
  {
    id: "backbling-scorched-sentinel-head",
    name: "Scorched Sentinel Head",
    description: "光る亀裂の入った紫のセンチネルの頭のバックブリング。",
    set: "Avengers: Doomsday",
    rarity: "epic",
    icon: "🤖",
    colors: { primary: "#7e57c2", secondary: "#ff5252" },
    price: 300,
    limitedUntil: DOOMSDAY_SALE_END_MS,
  },
  // L-58（2026-12-18）：Winterfest ショップ新規枠のバックブリング4種。
  {
    id: "backbling-sharpflake",
    name: "Sharpflake",
    description: "鋭い雪の結晶のバックブリング。Tuff セット。",
    set: "Winterfest Squad",
    rarity: "rare",
    icon: "❄️",
    colors: { primary: "#b3e5fc", secondary: "#ffffff" },
    price: 300,
    limitedUntil: WINTERFEST_2026_DEC24_SALE_END_MS,
  },
  {
    id: "backbling-winterfest-cookie-tin",
    name: "Winterfest Cookie Tin",
    description: "クッキー缶のバックブリング。Rudy セット。",
    set: "Winterfest Squad",
    rarity: "rare",
    icon: "🍪",
    colors: { primary: "#c62828", secondary: "#ffd54f" },
    price: 300,
    limitedUntil: WINTERFEST_2026_DEC24_SALE_END_MS,
  },
  {
    id: "backbling-flakeys-snowbag",
    name: "Flakey's Snowbag",
    description: "雪だるまバッグのバックブリング。Flakey セット。",
    set: "Winterfest 2026",
    rarity: "rare",
    icon: "🎒",
    colors: { primary: "#eceff1", secondary: "#90caf9" },
    price: 300,
    limitedUntil: WINTERFEST_2026_DEC20_SALE_END_MS,
  },
  {
    id: "backbling-celebration-bell",
    name: "Celebration Bell",
    description: "お祝いのベルのバックブリング。Guffmas Tree セット。",
    set: "Winterfest 2026",
    rarity: "rare",
    icon: "🔔",
    colors: { primary: "#ffd54f", secondary: "#c62828" },
    price: 300,
    limitedUntil: WINTERFEST_2026_DEC20_SALE_END_MS,
  },
];

/**
 * Winterfest 2026 報酬コスメの id 一覧（L-51 ロッカーフィルター用）。
 * 本家は過去 Winterfest 分も含むフィルターだが、xcord で Winterfest
 * 報酬として確定しているのはこの一覧のみ。
 */
export const WINTERFEST_COSMETIC_IDS: ReadonlySet<string> = new Set([
  "snaffle",
  "tanker",
  "snowbud",
  "backbling-winter-kit-bag",
  "backbling-snow-scanner",
  "pickaxe-snowy-ravers",
  "pickaxe-peppermint-thumper",
  "glider-holiday-herald",
  "contrail-wintry-roadfaller",
  "spray-snaffles-walkabout",
  "spray-winter-flex",
  "emoticon-deerest-holidays",
]);

interface CosmeticsSave {
  owned: string[];
  equipped: string;
  /** 旧セーブには無いため optional。無い場合はデフォルトのみ所持扱い。 */
  ownedGliders?: string[];
  equippedGlider?: string;
  ownedPickaxes?: string[];
  equippedPickaxe?: string;
  ownedContrails?: string[];
  equippedContrail?: string;
  ownedSprays?: string[];
  equippedSpray?: string;
  /** 旧セーブには無いため optional。無い場合はデフォルトのみ所持扱い。 */
  ownedEmoticons?: string[];
  equippedEmoticon?: string;
  ownedToys?: string[];
  equippedToy?: string;
  /**
   * ギズモ（BP-50）。旧セーブには無いため optional。装備の概念はなく
   * 所持だけを管理する（ギズモは使い切りの消耗品のため）。
   */
  ownedGadgets?: string[];
  /**
   * サイドキック（2026-12-04 L-35）。旧セーブには無いため optional。
   * 無い場合は未所持・未装備扱い。装備は「1体のみ・なし可」のため
   * equippedSidekick は string | null（null＝相棒なし）。
   */
  ownedSidekicks?: string[];
  equippedSidekick?: string | null;
  /**
   * バックブリング（2026-12-17 L-51）。旧セーブには無いため optional。
   * 装備は「1個のみ・なし可」のため equippedBackBling は string | null。
   */
  ownedBackBlings?: string[];
  equippedBackBling?: string | null;
}

function loadSave(): CosmeticsSave {
  const fallback: CosmeticsSave = {
    owned: [DEFAULT_SKIN_ID],
    equipped: DEFAULT_SKIN_ID,
    ownedGliders: [DEFAULT_GLIDER_ID],
    equippedGlider: DEFAULT_GLIDER_ID,
    ownedPickaxes: [DEFAULT_PICKAXE_ID],
    equippedPickaxe: DEFAULT_PICKAXE_ID,
    ownedContrails: [DEFAULT_CONTRAIL_ID],
    equippedContrail: DEFAULT_CONTRAIL_ID,
    ownedSprays: [DEFAULT_SPRAY_ID],
    equippedSpray: DEFAULT_SPRAY_ID,
    ownedEmoticons: [DEFAULT_EMOTICON_ID],
    equippedEmoticon: DEFAULT_EMOTICON_ID,
    ownedToys: [DEFAULT_TOY_ID],
    equippedToy: DEFAULT_TOY_ID,
    ownedGadgets: [],
    ownedSidekicks: [],
    equippedSidekick: null,
    ownedBackBlings: [],
    equippedBackBling: null,
  };
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(COSMETICS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<CosmeticsSave>;
    // 2026-12-04 L-35 移行：旧スキン "chopper" の所持者をサイドキックへ。
    // owned に "chopper" があればサイドキック "chopper" を自動付与し、
    // スキン側の owned からは外す（SKINS に定義が無くなったため）。
    // 装備中スキンが "chopper" だった場合はデフォルトスキンに戻す。
    // この移行は読み込み時に毎回適用するため冪等で、旧セーブのままでも
    // 壊れない（保存し直しは次回の書き込み時に行われる）。
    const owned = Array.isArray(parsed.owned)
      ? parsed.owned.filter((id): id is string => typeof id === "string")
      : [DEFAULT_SKIN_ID];
    const hadChopperSkin = owned.includes("chopper");
    const ownedSkins = hadChopperSkin
      ? owned.filter((id) => id !== "chopper")
      : owned;
    let equipped = typeof parsed.equipped === "string" ? parsed.equipped : DEFAULT_SKIN_ID;
    if (equipped === "chopper") equipped = DEFAULT_SKIN_ID;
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
    // コントレイル／スプレー：旧セーブには無いのでデフォルトのみ所持扱い。
    const ownedContrails = Array.isArray(parsed.ownedContrails)
      ? parsed.ownedContrails.filter(
          (id): id is string =>
            typeof id === "string" && CONTRAILS.some((c) => c.id === id),
        )
      : [];
    if (!ownedContrails.includes(DEFAULT_CONTRAIL_ID)) ownedContrails.unshift(DEFAULT_CONTRAIL_ID);
    const equippedContrail =
      typeof parsed.equippedContrail === "string" &&
      ownedContrails.includes(parsed.equippedContrail)
        ? parsed.equippedContrail
        : DEFAULT_CONTRAIL_ID;
    const ownedSprays = Array.isArray(parsed.ownedSprays)
      ? parsed.ownedSprays.filter(
          (id): id is string =>
            typeof id === "string" && SPRAYS.some((s) => s.id === id),
        )
      : [];
    if (!ownedSprays.includes(DEFAULT_SPRAY_ID)) ownedSprays.unshift(DEFAULT_SPRAY_ID);
    const equippedSpray =
      typeof parsed.equippedSpray === "string" &&
      ownedSprays.includes(parsed.equippedSpray)
        ? parsed.equippedSpray
        : DEFAULT_SPRAY_ID;
    // エモーティコン／トイ：旧セーブには無いのでデフォルトのみ所持扱い。
    const ownedEmoticons = Array.isArray(parsed.ownedEmoticons)
      ? parsed.ownedEmoticons.filter(
          (id): id is string =>
            typeof id === "string" && EMOTICONS.some((e) => e.id === id),
        )
      : [];
    if (!ownedEmoticons.includes(DEFAULT_EMOTICON_ID)) ownedEmoticons.unshift(DEFAULT_EMOTICON_ID);
    const equippedEmoticon =
      typeof parsed.equippedEmoticon === "string" &&
      ownedEmoticons.includes(parsed.equippedEmoticon)
        ? parsed.equippedEmoticon
        : DEFAULT_EMOTICON_ID;
    const ownedToys = Array.isArray(parsed.ownedToys)
      ? parsed.ownedToys.filter(
          (id): id is string =>
            typeof id === "string" && TOYS.some((t) => t.id === id),
        )
      : [];
    if (!ownedToys.includes(DEFAULT_TOY_ID)) ownedToys.unshift(DEFAULT_TOY_ID);
    const equippedToy =
      typeof parsed.equippedToy === "string" &&
      ownedToys.includes(parsed.equippedToy)
        ? parsed.equippedToy
        : DEFAULT_TOY_ID;
    // サイドキック：旧セーブには無いので未所持・未装備扱い。
    // 旧スキン "chopper" の所持者は上で移行した分をここで付与する。
    // カタログに無い id は捨てる（将来の削除・改名に備える）。
    const ownedSidekicks = Array.isArray(parsed.ownedSidekicks)
      ? parsed.ownedSidekicks.filter(
          (id): id is string =>
            typeof id === "string" && SIDEKICKS.some((s) => s.id === id),
        )
      : [];
    if (hadChopperSkin && !ownedSidekicks.includes("chopper")) {
      ownedSidekicks.push("chopper");
    }
    const equippedSidekick =
      typeof parsed.equippedSidekick === "string" &&
      ownedSidekicks.includes(parsed.equippedSidekick)
        ? parsed.equippedSidekick
        : null;
    // ギズモ（BP-50）：旧セーブには無いので未所持扱い。
    // カタログに無い id は捨てる（将来の削除・改名に備える）。
    const ownedGadgets = Array.isArray(parsed.ownedGadgets)
      ? parsed.ownedGadgets.filter(
          (id): id is string =>
            typeof id === "string" && GADGETS.some((g) => g.id === id),
        )
      : [];
    // バックブリング（2026-12-17 L-51）：旧セーブには無いので未所持・未装備。
    const ownedBackBlings = Array.isArray(parsed.ownedBackBlings)
      ? parsed.ownedBackBlings.filter(
          (id): id is string =>
            typeof id === "string" && BACK_BLINGS.some((b) => b.id === id),
        )
      : [];
    const equippedBackBling =
      typeof parsed.equippedBackBling === "string" &&
      ownedBackBlings.includes(parsed.equippedBackBling)
        ? parsed.equippedBackBling
        : null;
    return {
      owned: ownedSkins.length > 0 ? ownedSkins : [DEFAULT_SKIN_ID],
      equipped,
      ownedGliders,
      equippedGlider,
      ownedPickaxes,
      equippedPickaxe,
      ownedContrails,
      equippedContrail,
      ownedSprays,
      equippedSpray,
      ownedEmoticons,
      equippedEmoticon,
      ownedToys,
      equippedToy,
      ownedSidekicks,
      equippedSidekick,
      ownedGadgets,
      ownedBackBlings,
      equippedBackBling,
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

/**
 * スキンが今買えるか（2026-11-28 19巡 新-1）。
 * パス専用（passOnly）は買えない。期間限定品は終了時刻を過ぎると買えない。
 * 既に所持している場合の判定はここではしない（呼び出し側の所持チェックと併用）。
 */
export function isSkinPurchasable(id: string, date: Date = new Date()): boolean {
  const skin = getSkinById(id);
  if (!skin) return false;
  if (skin.passOnly) return false;
  if (
    typeof skin.limitedUntil === "number" &&
    date.getTime() > skin.limitedUntil
  ) {
    return false;
  }
  return true;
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

// ---- 取り消し・返品用の取り外し（2026-11-26 0902 #4） ----
// Cancel Purchase／Return Ticket で購入を取り消すとき、所持から外す。
// デフォルト品は外せない（false）。装備中だった場合はデフォルトに
// 戻す。存在しない id・未所持は false。

export function removeSkin(id: string): boolean {
  if (id === DEFAULT_SKIN_ID || !getSkinById(id)) return false;
  const save = loadSave();
  if (!save.owned.includes(id)) return false;
  save.owned = save.owned.filter((x) => x !== id);
  if (save.equipped === id) save.equipped = DEFAULT_SKIN_ID;
  saveSave(save);
  return true;
}

/** グライダーを所持から外す（デフォルト品は外せない）。 */
export function removeGlider(id: string): boolean {
  if (id === DEFAULT_GLIDER_ID || !getGliderById(id)) return false;
  const save = loadSave();
  const owned = save.ownedGliders ?? [DEFAULT_GLIDER_ID];
  if (!owned.includes(id)) return false;
  save.ownedGliders = owned.filter((x) => x !== id);
  if (save.equippedGlider === id) save.equippedGlider = DEFAULT_GLIDER_ID;
  saveSave(save);
  return true;
}

/** ツルハシを所持から外す（デフォルト品は外せない）。 */
export function removePickaxe(id: string): boolean {
  if (id === DEFAULT_PICKAXE_ID || !getPickaxeById(id)) return false;
  const save = loadSave();
  const owned = save.ownedPickaxes ?? [DEFAULT_PICKAXE_ID];
  if (!owned.includes(id)) return false;
  save.ownedPickaxes = owned.filter((x) => x !== id);
  if (save.equippedPickaxe === id) save.equippedPickaxe = DEFAULT_PICKAXE_ID;
  saveSave(save);
  return true;
}

/** コントレイルを所持から外す（デフォルト品は外せない）。 */
export function removeContrail(id: string): boolean {
  if (id === DEFAULT_CONTRAIL_ID || !getContrailById(id)) return false;
  const save = loadSave();
  const owned = save.ownedContrails ?? [DEFAULT_CONTRAIL_ID];
  if (!owned.includes(id)) return false;
  save.ownedContrails = owned.filter((x) => x !== id);
  if (save.equippedContrail === id) save.equippedContrail = DEFAULT_CONTRAIL_ID;
  saveSave(save);
  return true;
}

/** スプレーを所持から外す（デフォルト品は外せない）。 */
export function removeSpray(id: string): boolean {
  if (id === DEFAULT_SPRAY_ID || !getSprayById(id)) return false;
  const save = loadSave();
  const owned = save.ownedSprays ?? [DEFAULT_SPRAY_ID];
  if (!owned.includes(id)) return false;
  save.ownedSprays = owned.filter((x) => x !== id);
  if (save.equippedSpray === id) save.equippedSpray = DEFAULT_SPRAY_ID;
  saveSave(save);
  return true;
}

/** エモーティコンを所持から外す（デフォルト品は外せない）。 */
export function removeEmoticon(id: string): boolean {
  if (id === DEFAULT_EMOTICON_ID || !getEmoticonById(id)) return false;
  const save = loadSave();
  const owned = save.ownedEmoticons ?? [DEFAULT_EMOTICON_ID];
  if (!owned.includes(id)) return false;
  save.ownedEmoticons = owned.filter((x) => x !== id);
  if (save.equippedEmoticon === id) save.equippedEmoticon = DEFAULT_EMOTICON_ID;
  saveSave(save);
  return true;
}

/** トイを所持から外す（デフォルト品は外せない）。 */
export function removeToy(id: string): boolean {
  if (id === DEFAULT_TOY_ID || !getToyById(id)) return false;
  const save = loadSave();
  const owned = save.ownedToys ?? [DEFAULT_TOY_ID];
  if (!owned.includes(id)) return false;
  save.ownedToys = owned.filter((x) => x !== id);
  if (save.equippedToy === id) save.equippedToy = DEFAULT_TOY_ID;
  saveSave(save);
  return true;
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

// ---- コントレイル／スプレー（2026-11-26 0502 #2/#3） ----
// グライダー／ツルハシと同じ流儀：getContrailById / getSprayById、
// getEquipped* / unlock* / setEquipped* をこの名前・形で export する。
// 保存先はスキンと同じ localStorage "xcord:fortnite:cosmetics"
// （contrail / spray 欄を追加）。

export function getContrailById(id: string): ContrailDef | undefined {
  return CONTRAILS.find((c) => c.id === id);
}

export function getSprayById(id: string): SprayDef | undefined {
  return SPRAYS.find((s) => s.id === id);
}

export function getOwnedContrailIds(): string[] {
  return [...(loadSave().ownedContrails ?? [DEFAULT_CONTRAIL_ID])];
}

export function getOwnedSprayIds(): string[] {
  return [...(loadSave().ownedSprays ?? [DEFAULT_SPRAY_ID])];
}

export function isContrailOwned(id: string): boolean {
  return getOwnedContrailIds().includes(id);
}

export function isSprayOwned(id: string): boolean {
  return getOwnedSprayIds().includes(id);
}

export function getEquippedContrailId(): string {
  const save = loadSave();
  const equipped = save.equippedContrail ?? DEFAULT_CONTRAIL_ID;
  if ((save.ownedContrails ?? []).includes(equipped) && getContrailById(equipped)) {
    return equipped;
  }
  return DEFAULT_CONTRAIL_ID;
}

export function getEquippedSprayId(): string {
  const save = loadSave();
  const equipped = save.equippedSpray ?? DEFAULT_SPRAY_ID;
  if ((save.ownedSprays ?? []).includes(equipped) && getSprayById(equipped)) {
    return equipped;
  }
  return DEFAULT_SPRAY_ID;
}

/** 装備中のコントレイル。カタログが空でない限り null にはならない（デフォルトにフォールバック）。 */
export function getEquippedContrail(): ContrailDef | null {
  return getContrailById(getEquippedContrailId()) ?? CONTRAILS[0] ?? null;
}

/** 装備中のスプレー。カタログが空でない限り null にはならない（デフォルトにフォールバック）。 */
export function getEquippedSpray(): SprayDef | null {
  return getSprayById(getEquippedSprayId()) ?? SPRAYS[0] ?? null;
}

/**
 * コントレイルを解放する。未所持のものだけ追加し true を返す。
 * 既に所持・存在しない id は何もせず false。
 */
export function unlockContrail(id: string): boolean {
  if (!getContrailById(id)) return false;
  const save = loadSave();
  const owned = save.ownedContrails ?? [DEFAULT_CONTRAIL_ID];
  if (owned.includes(id)) return false;
  owned.push(id);
  save.ownedContrails = owned;
  saveSave(save);
  return true;
}

/**
 * スプレーを解放する。未所持のものだけ追加し true を返す。
 * 既に所持・存在しない id は何もせず false。
 */
export function unlockSpray(id: string): boolean {
  if (!getSprayById(id)) return false;
  const save = loadSave();
  const owned = save.ownedSprays ?? [DEFAULT_SPRAY_ID];
  if (owned.includes(id)) return false;
  owned.push(id);
  save.ownedSprays = owned;
  saveSave(save);
  return true;
}

/** コントレイルを装備する。未所持・存在しない id は false。 */
export function setEquippedContrail(id: string): boolean {
  if (!isContrailOwned(id) || !getContrailById(id)) return false;
  const save = loadSave();
  save.equippedContrail = id;
  saveSave(save);
  return true;
}

/** スプレーを装備する。未所持・存在しない id は false。 */
export function setEquippedSpray(id: string): boolean {
  if (!isSprayOwned(id) || !getSprayById(id)) return false;
  const save = loadSave();
  save.equippedSpray = id;
  saveSave(save);
  return true;
}

// ---- エモーティコン／トイ（2026-11-26 2330 #5/#6） ----
// コントレイル／スプレーと同じ流儀：getEmoticonById / getToyById、
// getEquipped* / unlock* / setEquipped* をこの名前・形で export する。
// 保存先はスキンと同じ localStorage "xcord:fortnite:cosmetics"
// （emoticon / toy 欄を追加）。

export function getEmoticonById(id: string): EmoticonDef | undefined {
  return EMOTICONS.find((e) => e.id === id);
}

export function getToyById(id: string): ToyDef | undefined {
  return TOYS.find((t) => t.id === id);
}

export function getOwnedEmoticonIds(): string[] {
  return [...(loadSave().ownedEmoticons ?? [DEFAULT_EMOTICON_ID])];
}

export function getOwnedToyIds(): string[] {
  return [...(loadSave().ownedToys ?? [DEFAULT_TOY_ID])];
}

export function isEmoticonOwned(id: string): boolean {
  return getOwnedEmoticonIds().includes(id);
}

export function isToyOwned(id: string): boolean {
  return getOwnedToyIds().includes(id);
}

export function getEquippedEmoticonId(): string {
  const save = loadSave();
  const equipped = save.equippedEmoticon ?? DEFAULT_EMOTICON_ID;
  if ((save.ownedEmoticons ?? []).includes(equipped) && getEmoticonById(equipped)) {
    return equipped;
  }
  return DEFAULT_EMOTICON_ID;
}

export function getEquippedToyId(): string {
  const save = loadSave();
  const equipped = save.equippedToy ?? DEFAULT_TOY_ID;
  if ((save.ownedToys ?? []).includes(equipped) && getToyById(equipped)) {
    return equipped;
  }
  return DEFAULT_TOY_ID;
}

/** 装備中のエモーティコン。カタログが空でない限り null にはならない（デフォルトにフォールバック）。 */
export function getEquippedEmoticon(): EmoticonDef | null {
  return getEmoticonById(getEquippedEmoticonId()) ?? EMOTICONS[0] ?? null;
}

/** 装備中のトイ。カタログが空でない限り null にはならない（デフォルトにフォールバック）。 */
export function getEquippedToy(): ToyDef | null {
  return getToyById(getEquippedToyId()) ?? TOYS[0] ?? null;
}

/**
 * エモーティコンを解放する。未所持のものだけ追加し true を返す。
 * 既に所持・存在しない id は何もせず false。
 */
export function unlockEmoticon(id: string): boolean {
  if (!getEmoticonById(id)) return false;
  const save = loadSave();
  const owned = save.ownedEmoticons ?? [DEFAULT_EMOTICON_ID];
  if (owned.includes(id)) return false;
  owned.push(id);
  save.ownedEmoticons = owned;
  saveSave(save);
  return true;
}

/**
 * トイを解放する。未所持のものだけ追加し true を返す。
 * 既に所持・存在しない id は何もせず false。
 */
export function unlockToy(id: string): boolean {
  if (!getToyById(id)) return false;
  const save = loadSave();
  const owned = save.ownedToys ?? [DEFAULT_TOY_ID];
  if (owned.includes(id)) return false;
  owned.push(id);
  save.ownedToys = owned;
  saveSave(save);
  return true;
}

/** エモーティコンを装備する。未所持・存在しない id は false。 */
export function setEquippedEmoticon(id: string): boolean {
  if (!isEmoticonOwned(id) || !getEmoticonById(id)) return false;
  const save = loadSave();
  save.equippedEmoticon = id;
  saveSave(save);
  return true;
}

/** トイを装備する。未所持・存在しない id は false。 */
export function setEquippedToy(id: string): boolean {
  if (!isToyOwned(id) || !getToyById(id)) return false;
  const save = loadSave();
  save.equippedToy = id;
  saveSave(save);
  return true;
}

/** ギズモを id で取得する（BP-50）。 */
export function getGadgetById(id: string): GadgetDef | undefined {
  return GADGETS.find((g) => g.id === id);
}

/** 所持中のギズモ id 一覧（常にコピーを返す。BP-50）。 */
export function getOwnedGadgetIds(): string[] {
  return [...(loadSave().ownedGadgets ?? [])];
}

/** ギズモを所持しているか（BP-50）。 */
export function isGadgetOwned(id: string): boolean {
  return getOwnedGadgetIds().includes(id);
}

/**
 * ギズモを解放する。未所持のものだけ追加し true を返す。
 * 既に所持・存在しない id は何もせず false。装備の概念はない
 * （ギズモは使い切りのため。使う挙動は D-58 の対応待ち）。
 */
export function unlockGadget(id: string): boolean {
  if (!getGadgetById(id)) return false;
  const save = loadSave();
  const owned = save.ownedGadgets ?? [];
  if (owned.includes(id)) return false;
  owned.push(id);
  save.ownedGadgets = owned;
  saveSave(save);
  return true;
}

// ---- サイドキック（2026-12-04 L-35） ----
// トイと同じ流儀：getSidekickById、getEquippedSidekick* / unlockSidekick /
// setEquippedSidekickId をこの名前・形で export する。保存先はスキンと
// 同じ localStorage "xcord:fortnite:cosmetics"（ownedSidekicks /
// equippedSidekick 欄を追加）。装備は「1体のみ・なし可」のため
// equippedSidekick は string | null（null＝相棒なし）。デフォルトの
// サイドキックは無い。試合中の追従挙動は Team B（ロビー／マッチ）の範囲。

export function getSidekickById(id: string): SidekickDef | undefined {
  return SIDEKICKS.find((s) => s.id === id);
}

/**
 * サイドキックが今買えるか（スキンの isSkinPurchasable と同じ流儀）。
 * パス専用（passOnly）は買えない。期間限定品は終了時刻を過ぎると買えない。
 * 既に所持している場合の判定はここではしない（呼び出し側の所持チェックと併用）。
 */
export function isSidekickPurchasable(id: string, date: Date = new Date()): boolean {
  const def = getSidekickById(id);
  if (!def) return false;
  if (def.passOnly) return false;
  if (
    typeof def.limitedUntil === "number" &&
    date.getTime() > def.limitedUntil
  ) {
    return false;
  }
  return true;
}

export function getOwnedSidekickIds(): string[] {
  return [...(loadSave().ownedSidekicks ?? [])];
}

export function isSidekickOwned(id: string): boolean {
  return getOwnedSidekickIds().includes(id);
}

/** 装備中のサイドキック id。未装備（相棒なし）は null。 */
export function getEquippedSidekickId(): string | null {
  const save = loadSave();
  const equipped = save.equippedSidekick ?? null;
  if (
    equipped !== null &&
    (save.ownedSidekicks ?? []).includes(equipped) &&
    getSidekickById(equipped)
  ) {
    return equipped;
  }
  return null;
}

/** 装備中のサイドキック。未装備（相棒なし）は null。 */
export function getEquippedSidekick(): SidekickDef | null {
  const id = getEquippedSidekickId();
  return id === null ? null : (getSidekickById(id) ?? null);
}

/**
 * サイドキックを解放する。未所持のものだけ追加し true を返す。
 * 既に所持・存在しない id は何もせず false。
 */
export function unlockSidekick(id: string): boolean {
  if (!getSidekickById(id)) return false;
  const save = loadSave();
  const owned = save.ownedSidekicks ?? [];
  if (owned.includes(id)) return false;
  owned.push(id);
  save.ownedSidekicks = owned;
  saveSave(save);
  return true;
}

/**
 * サイドキックを装備する／外す。未所持・存在しない id は false。
 * id が null のときは装備を外す（相棒なしにする）。
 */
export function setEquippedSidekickId(id: string | null): boolean {
  if (id === null) {
    const save = loadSave();
    save.equippedSidekick = null;
    saveSave(save);
    return true;
  }
  if (!isSidekickOwned(id) || !getSidekickById(id)) return false;
  const save = loadSave();
  save.equippedSidekick = id;
  saveSave(save);
  return true;
}

/** サイドキックを所持から外す（取り消し・返品用。デフォルト品は無いため全品対象）。 */
export function removeSidekick(id: string): boolean {
  if (!getSidekickById(id)) return false;
  const save = loadSave();
  const owned = save.ownedSidekicks ?? [];
  if (!owned.includes(id)) return false;
  save.ownedSidekicks = owned.filter((x) => x !== id);
  if (save.equippedSidekick === id) save.equippedSidekick = null;
  saveSave(save);
  return true;
}

// ---- バックブリング（2026-12-17 L-51） ----
// サイドキックと同じ流儀。保存先は同じ localStorage
// "xcord:fortnite:cosmetics"（ownedBackBlings / equippedBackBling）。

export function getBackBlingById(id: string): BackBlingDef | undefined {
  return BACK_BLINGS.find((b) => b.id === id);
}

/** バックブリングが今買えるか。パス・イベント専用（passOnly）は買えない。 */
export function isBackBlingPurchasable(id: string, date: Date = new Date()): boolean {
  const def = getBackBlingById(id);
  if (!def) return false;
  if (def.passOnly) return false;
  if (typeof def.limitedUntil === "number" && date.getTime() > def.limitedUntil) {
    return false;
  }
  return true;
}

export function getOwnedBackBlingIds(): string[] {
  return [...(loadSave().ownedBackBlings ?? [])];
}

export function isBackBlingOwned(id: string): boolean {
  return getOwnedBackBlingIds().includes(id);
}

export function getEquippedBackBlingId(): string | null {
  const save = loadSave();
  const equipped = save.equippedBackBling ?? null;
  if (
    equipped !== null &&
    (save.ownedBackBlings ?? []).includes(equipped) &&
    getBackBlingById(equipped)
  ) {
    return equipped;
  }
  return null;
}

export function getEquippedBackBling(): BackBlingDef | null {
  const id = getEquippedBackBlingId();
  return id === null ? null : (getBackBlingById(id) ?? null);
}

/** バックブリングを解放する。既に所持・存在しない id は false。 */
export function unlockBackBling(id: string): boolean {
  if (!getBackBlingById(id)) return false;
  const save = loadSave();
  const owned = save.ownedBackBlings ?? [];
  if (owned.includes(id)) return false;
  owned.push(id);
  save.ownedBackBlings = owned;
  saveSave(save);
  return true;
}

/** バックブリングを装備する／外す（null）。未所持・存在しない id は false。 */
export function setEquippedBackBlingId(id: string | null): boolean {
  if (id === null) {
    const save = loadSave();
    save.equippedBackBling = null;
    saveSave(save);
    return true;
  }
  if (!isBackBlingOwned(id) || !getBackBlingById(id)) return false;
  const save = loadSave();
  save.equippedBackBling = id;
  saveSave(save);
  return true;
}

/** バックブリングを所持から外す（取り消し・返品用）。 */
export function removeBackBling(id: string): boolean {
  if (!getBackBlingById(id)) return false;
  const save = loadSave();
  const owned = save.ownedBackBlings ?? [];
  if (!owned.includes(id)) return false;
  save.ownedBackBlings = owned.filter((x) => x !== id);
  if (save.equippedBackBling === id) save.equippedBackBling = null;
  saveSave(save);
  return true;
}

// ---- アーカイブ（2026-11-27 0902 #3） ----
// 本家 v21.30：ロッカーのコスメはアーカイブでき、アーカイブしたものは
// 通常のロッカーに表示されなくなる。フィルター「アーカイブ済み」で
// 閲覧・再装備・アーカイブ解除ができる。
// フラグの保存先は別キー "xcord:fortnite:archived"（{ kind: string[] }）。
// コスメ8種・エモート・ロビー音楽の10種を1キーにまとめるため、
// 将来のアカウント同期でもこの1キーだけ追加すればよい。
// 永続化は既存の localStorage の流儀（アカウント同期のゲーム配線は
// 別ラウンド待ちのため、ここでは localStorage に合わせる）。

/** アーカイブできる所持品の種別（ロッカーの10タブ分）。 */
export type ArchivableKind =
  | "skin"
  | "glider"
  | "pickaxe"
  | "contrail"
  | "spray"
  | "emoticon"
  | "toy"
  | "sidekick"
  | "backBling"
  | "emote"
  | "music";

/** アーカイブできるコスメの種別（このファイルのカタログにある8種）。 */
export type CosmeticsArchivableKind =
  | "skin"
  | "glider"
  | "pickaxe"
  | "contrail"
  | "spray"
  | "emoticon"
  | "toy"
  | "sidekick"
  | "backBling";

const ARCHIVED_KEY = "xcord:fortnite:archived";

type ArchivedSave = Partial<Record<ArchivableKind, string[]>>;

function loadArchived(): ArchivedSave {
  const fallback: ArchivedSave = {};
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(ARCHIVED_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null) return fallback;
    const out: ArchivedSave = {};
    for (const [kind, ids] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(ids)) continue;
      out[kind as ArchivableKind] = ids.filter(
        (id): id is string => typeof id === "string",
      );
    }
    return out;
  } catch {
    return fallback;
  }
}

function saveArchived(save: ArchivedSave): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(ARCHIVED_KEY, JSON.stringify(save));
  } catch {
    // 保存失敗時は無視（ゲームは続行できる）。
  }
}

/** アーカイブ済み id 一覧（種別ごと。常にコピーを返す）。 */
export function getArchivedIds(kind: ArchivableKind): string[] {
  return [...(loadArchived()[kind] ?? [])];
}

/** アーカイブ済みか。 */
export function isArchived(kind: ArchivableKind, id: string): boolean {
  return getArchivedIds(kind).includes(id);
}

/**
 * アーカイブ済みフラグだけを付ける／外す（種別を問わない低レイヤー）。
 * カタログ・所持・装備の検証はしない（呼ぶ側の setArchived／
 * setEmoteArchived・ロッカーの音楽処理が行う）。空の id は false。
 */
export function setArchivedFlag(
  kind: ArchivableKind,
  id: string,
  archived: boolean,
): boolean {
  if (typeof id !== "string" || id.length === 0) return false;
  const save = loadArchived();
  const list = [...(save[kind] ?? [])];
  const at = list.indexOf(id);
  if (archived) {
    if (at < 0) list.push(id);
  } else if (at >= 0) {
    list.splice(at, 1);
  }
  save[kind] = list;
  saveArchived(save);
  return true;
}

interface ArchiveKindMeta {
  exists: (id: string) => boolean;
  isOwned: (id: string) => boolean;
  getOwnedIds: () => string[];
  getEquippedId: () => string;
  resetEquipped: () => void;
  defaultId: string;
}

/** 種別ごとのカタログ・所持・装備の対応表（setArchived／getVisibleOwnedIds 用）。 */
const ARCHIVE_META: Record<CosmeticsArchivableKind, ArchiveKindMeta> = {
  skin: {
    exists: (id) => getSkinById(id) !== undefined,
    isOwned: isSkinOwned,
    getOwnedIds: getOwnedSkinIds,
    getEquippedId: getEquippedSkinId,
    resetEquipped: () => {
      setEquippedSkin(DEFAULT_SKIN_ID);
    },
    defaultId: DEFAULT_SKIN_ID,
  },
  glider: {
    exists: (id) => getGliderById(id) !== undefined,
    isOwned: isGliderOwned,
    getOwnedIds: getOwnedGliderIds,
    getEquippedId: getEquippedGliderId,
    resetEquipped: () => {
      setEquippedGlider(DEFAULT_GLIDER_ID);
    },
    defaultId: DEFAULT_GLIDER_ID,
  },
  pickaxe: {
    exists: (id) => getPickaxeById(id) !== undefined,
    isOwned: isPickaxeOwned,
    getOwnedIds: getOwnedPickaxeIds,
    getEquippedId: getEquippedPickaxeId,
    resetEquipped: () => {
      setEquippedPickaxe(DEFAULT_PICKAXE_ID);
    },
    defaultId: DEFAULT_PICKAXE_ID,
  },
  contrail: {
    exists: (id) => getContrailById(id) !== undefined,
    isOwned: isContrailOwned,
    getOwnedIds: getOwnedContrailIds,
    getEquippedId: getEquippedContrailId,
    resetEquipped: () => {
      setEquippedContrail(DEFAULT_CONTRAIL_ID);
    },
    defaultId: DEFAULT_CONTRAIL_ID,
  },
  spray: {
    exists: (id) => getSprayById(id) !== undefined,
    isOwned: isSprayOwned,
    getOwnedIds: getOwnedSprayIds,
    getEquippedId: getEquippedSprayId,
    resetEquipped: () => {
      setEquippedSpray(DEFAULT_SPRAY_ID);
    },
    defaultId: DEFAULT_SPRAY_ID,
  },
  emoticon: {
    exists: (id) => getEmoticonById(id) !== undefined,
    isOwned: isEmoticonOwned,
    getOwnedIds: getOwnedEmoticonIds,
    getEquippedId: getEquippedEmoticonId,
    resetEquipped: () => {
      setEquippedEmoticon(DEFAULT_EMOTICON_ID);
    },
    defaultId: DEFAULT_EMOTICON_ID,
  },
  toy: {
    exists: (id) => getToyById(id) !== undefined,
    isOwned: isToyOwned,
    getOwnedIds: getOwnedToyIds,
    getEquippedId: getEquippedToyId,
    resetEquipped: () => {
      setEquippedToy(DEFAULT_TOY_ID);
    },
    defaultId: DEFAULT_TOY_ID,
  },
  // サイドキック（2026-12-04 L-35）：デフォルト品は無いため defaultId は
  // 空文字（実在の id と一致しない）。装備の戻しは「外す」（null）にする。
  sidekick: {
    exists: (id) => getSidekickById(id) !== undefined,
    isOwned: isSidekickOwned,
    getOwnedIds: getOwnedSidekickIds,
    getEquippedId: () => getEquippedSidekickId() ?? "",
    resetEquipped: () => {
      setEquippedSidekickId(null);
    },
    defaultId: "",
  },
  // バックブリング（2026-12-17 L-51）：サイドキックと同じくデフォルト品なし。
  backBling: {
    exists: (id) => getBackBlingById(id) !== undefined,
    isOwned: isBackBlingOwned,
    getOwnedIds: getOwnedBackBlingIds,
    getEquippedId: () => getEquippedBackBlingId() ?? "",
    resetEquipped: () => {
      setEquippedBackBlingId(null);
    },
    defaultId: "",
  },
};

/**
 * コスメ（8種）のアーカイブ／解除。デフォルト品・存在しない id・未所持は false。
 * サイドキックにはデフォルト品が無いため全品が対象。
 * 装備中のものをアーカイブすると装備がデフォルトに戻る（サイドキックは外れる）。
 * 解除はフラグを外すだけ（装備は戻らない）。
 */
export function setArchived(
  kind: CosmeticsArchivableKind,
  id: string,
  archived: boolean,
): boolean {
  const meta = ARCHIVE_META[kind];
  if (!meta) return false;
  if (id === meta.defaultId || !meta.exists(id) || !meta.isOwned(id)) return false;
  if (!setArchivedFlag(kind, id, archived)) return false;
  if (archived && meta.getEquippedId() === id) meta.resetEquipped();
  return true;
}

/**
 * アーカイブ済みを除いた所持一覧。ロッカーの通常表示の母集団で、
 * 将来ランダム装備が付いたときの抽選母集団にもなる（アーカイブ済みは
 * ランダム装備の対象外＝本家通り。現状ランダム装備機能自体は未実装）。
 */
export function getVisibleOwnedIds(kind: CosmeticsArchivableKind): string[] {
  const meta = ARCHIVE_META[kind];
  if (!meta) return [];
  const archived = new Set(getArchivedIds(kind));
  return meta.getOwnedIds().filter((id) => !archived.has(id));
}
