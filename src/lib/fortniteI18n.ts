// フォートナイトの言語設定・翻訳テーブル（B-B1・2026-11-26 2330-controls）。
// 日本語／英語の2言語から始める翻訳基盤。設定画面・HUDの主要文言が対象。
// フォートナイト画面全体の完全翻訳は次ラウンドの対応範囲（本ファイルの
// カバー範囲は下の FORTNITE_I18N_COVERAGE を参照）。
// 使い方：設定の language を読み、`tFortnite(lang, "hud.alive")` のように
// 呼ぶ。未翻訳のキーは日本語の原文を返す（フォールバック）。

/** 対応言語。ja＝日本語（既定）、en＝英語。 */
export type FortniteLanguage = "ja" | "en";

export const FORTNITE_LANGUAGES: { id: FortniteLanguage; label: string }[] = [
  { id: "ja", label: "日本語" },
  { id: "en", label: "English" },
];

/** 翻訳キー。設定画面の見出し・HUDの主要文言。 */
export type FortniteI18nKey =
  | "settings.title"
  | "settings.close"
  | "settings.done"
  | "settings.resetAll"
  | "settings.resetSens"
  | "settings.search"
  | "settings.tab.video"
  | "settings.tab.game"
  | "settings.tab.gameUi"
  | "settings.tab.mouseKeyboard"
  | "settings.tab.controller"
  | "settings.tab.touch"
  | "settings.tab.audio"
  | "settings.language"
  | "settings.video.quality"
  | "settings.video.fpsLimit"
  | "settings.video.showFps"
  | "settings.video.antialias"
  | "settings.video.resolutionScale"
  | "settings.video.brightness"
  | "settings.video.motionBlur"
  | "settings.video.colorBlindMode"
  | "settings.video.colorBlindStrength"
  | "settings.video.uiContrast"
  | "settings.hud.scale"
  | "settings.hud.showHealth"
  | "settings.hud.showResources"
  | "settings.hud.showMinimap"
  | "settings.hud.showQuickbar"
  | "settings.hud.showTargetInfo"
  | "settings.hud.showKillfeed"
  | "settings.damageNumbers"
  | "settings.reticleDamageFeedback"
  | "settings.damageNumbersScale"
  | "settings.audio.soundQuality"
  | "settings.audio.headphones3d"
  | "settings.audio.subtitles"
  | "settings.audio.voiceChatNote"
  | "hud.alive"
  | "hud.kills"
  | "hud.storm"
  | "hud.hp"
  | "hud.shield"
  | "hud.stamina"
  | "hud.ammo"
  | "hud.buildMode"
  | "hud.crouching"
  | "hud.sliding"
  | "hud.pickaxe"
  | "common.unlimited"
  | "common.off"
  | "common.on";

/** 翻訳テーブル。日本語が原文（フォールバック）で、英語を併記する。 */
export const FORTNITE_I18N: Record<FortniteLanguage, Record<FortniteI18nKey, string>> = {
  ja: {
    "settings.title": "フォートナイト設定",
    "settings.close": "閉じる",
    "settings.done": "完了",
    "settings.resetAll": "デフォルトに戻す",
    "settings.resetSens": "感度だけリセット",
    "settings.search": "設定を検索…",
    "settings.tab.video": "ビデオ",
    "settings.tab.game": "ゲーム",
    "settings.tab.gameUi": "ゲームUI",
    "settings.tab.mouseKeyboard": "マウスとキーボード",
    "settings.tab.controller": "コントローラー",
    "settings.tab.touch": "タッチとモーション",
    "settings.tab.audio": "オーディオ",
    "settings.language": "言語",
    "settings.video.quality": "画質",
    "settings.video.fpsLimit": "FPS上限",
    "settings.video.showFps": "FPSを表示",
    "settings.video.antialias": "アンチエイリアス",
    "settings.video.resolutionScale": "解像度スケール",
    "settings.video.brightness": "明るさ",
    "settings.video.motionBlur": "モーションブラー",
    "settings.video.colorBlindMode": "色覚モード",
    "settings.video.colorBlindStrength": "色覚モードの強度",
    "settings.video.uiContrast": "UIコントラスト",
    "settings.hud.scale": "HUDスケール",
    "settings.hud.showHealth": "体力バーを表示",
    "settings.hud.showResources": "素材・弾薬を表示",
    "settings.hud.showMinimap": "ミニマップを表示",
    "settings.hud.showQuickbar": "クイックバー（武器スロット）を表示",
    "settings.hud.showTargetInfo": "ターゲット情報（敵の体力バー）を表示",
    "settings.hud.showKillfeed": "キルフィードを表示",
    "settings.damageNumbers": "ダメージ数字",
    "settings.reticleDamageFeedback": "レティクルのダメージ表示",
    "settings.damageNumbersScale": "ダメージ数字の大きさ",
    "settings.audio.soundQuality": "音質",
    "settings.audio.headphones3d": "3Dヘッドフォン",
    "settings.audio.subtitles": "字幕を表示",
    "settings.audio.voiceChatNote": "ボイスチャットは未対応です（次回以降の対応）。",
    "hud.alive": "残り",
    "hud.kills": "キル",
    "hud.storm": "ストーム",
    "hud.hp": "体力",
    "hud.shield": "シールド",
    "hud.stamina": "スタミナ",
    "hud.ammo": "弾薬",
    "hud.buildMode": "建築モード",
    "hud.crouching": "しゃがみ中",
    "hud.sliding": "スライド中",
    "hud.pickaxe": "つるはし",
    "common.unlimited": "無制限",
    "common.off": "オフ",
    "common.on": "オン",
  },
  en: {
    "settings.title": "Fortnite Settings",
    "settings.close": "Close",
    "settings.done": "Done",
    "settings.resetAll": "Reset to Defaults",
    "settings.resetSens": "Reset Sensitivity Only",
    "settings.search": "Search settings…",
    "settings.tab.video": "Video",
    "settings.tab.game": "Game",
    "settings.tab.gameUi": "Game UI",
    "settings.tab.mouseKeyboard": "Mouse and Keyboard",
    "settings.tab.controller": "Controller",
    "settings.tab.touch": "Touch and Motion",
    "settings.tab.audio": "Audio",
    "settings.language": "Language",
    "settings.video.quality": "Quality",
    "settings.video.fpsLimit": "Frame Rate Limit",
    "settings.video.showFps": "Show FPS",
    "settings.video.antialias": "Anti-Aliasing",
    "settings.video.resolutionScale": "Resolution Scale",
    "settings.video.brightness": "Brightness",
    "settings.video.motionBlur": "Motion Blur",
    "settings.video.colorBlindMode": "Color Blind Mode",
    "settings.video.colorBlindStrength": "Color Blind Strength",
    "settings.video.uiContrast": "UI Contrast",
    "settings.hud.scale": "HUD Scale",
    "settings.hud.showHealth": "Show Health Bar",
    "settings.hud.showResources": "Show Resources & Ammo",
    "settings.hud.showMinimap": "Show Minimap",
    "settings.hud.showQuickbar": "Show Quick Bar (Weapon Slots)",
    "settings.hud.showTargetInfo": "Show Target Info (Enemy Health Bar)",
    "settings.hud.showKillfeed": "Show Elimination Feed",
    "settings.damageNumbers": "Damage Numbers",
    "settings.reticleDamageFeedback": "Reticle Damage Feedback",
    "settings.damageNumbersScale": "Damage Numbers Scale",
    "settings.audio.soundQuality": "Sound Quality",
    "settings.audio.headphones3d": "3D Headphones",
    "settings.audio.subtitles": "Show Subtitles",
    "settings.audio.voiceChatNote": "Voice chat is not supported yet.",
    "hud.alive": "Remaining",
    "hud.kills": "Eliminations",
    "hud.storm": "Storm",
    "hud.hp": "Health",
    "hud.shield": "Shield",
    "hud.stamina": "Stamina",
    "hud.ammo": "Ammo",
    "hud.buildMode": "Build Mode",
    "hud.crouching": "Crouching",
    "hud.sliding": "Sliding",
    "hud.pickaxe": "Pickaxe",
    "common.unlimited": "Unlimited",
    "common.off": "Off",
    "common.on": "On",
  },
};

/**
 * 翻訳カバー範囲（B-B1。次ラウンドへの申し送り）。
 * 対応済み：設定画面のタブ・見出し・新規項目のラベル、HUDの主要文言
 * （残り人数・キル・ストーム・体力・シールド・スタミナ・弾薬・建築モード等）。
 * 未対応（次ラウンド）：既存の設定項目の説明文、キー設定のアクション名、
 * ロビー・ショップ・バトルパスの文言、試合中のプロンプト・バナー類、
 * 勝利／敗北画面。キーが無ければ日本語原文を返す。
 */
export const FORTNITE_I18N_COVERAGE =
  "settings tabs/headings/new items + main HUD labels (ja/en); existing descriptions, keybind names, lobby/shop/battle pass, in-match prompts and result screens are NOT yet translated";

/** 指定言語の文言を返す。キーが無ければ日本語原文を返す。 */
export function tFortnite(lang: FortniteLanguage, key: FortniteI18nKey): string {
  return FORTNITE_I18N[lang]?.[key] ?? FORTNITE_I18N.ja[key] ?? key;
}

/** 言語コードの正規化（保存値が壊れていれば日本語）。 */
export function normalizeFortniteLanguage(v: unknown): FortniteLanguage {
  return v === "en" ? "en" : "ja";
}
