/**
 * uiModeSpec.ts — uiMode 仕様の単一定義 (Aurora Design System 由来)
 * ---------------------------------------------------------------------
 * 【従来の問題】
 *   uiMode ("discord" | "x" | "hybrid") が ServerRail / SidebarNav /
 *   MobileServerStrip など複数ファイルに isX / isDiscord という形で
 *   分散して判定されており、新しいモードを足すたびに全ファイルを
 *   触る必要があった。
 *
 * 【対応】
 *   各モードで有効になる UI 機能を UiModeSpec として 1 箇所に集約。
 *   コンポーネント側は「モード名で分岐」せず「spec.* フラグで分岐」する。
 *   既存の DB 値 ("discord" | "x" | "hybrid") ・API 契約は一切変更せず、
 *   見た目・挙動は従来と完全互換になるよう値を設定している。
 */

export const UI_MODES = ["discord", "x", "hybrid"] as const;
export type UiMode = (typeof UI_MODES)[number];

export interface UiModeSpec {
  id: UiMode;
  label: string;
  /** サーバーレールを常時表示するか (false の場合、サーバー内にいる時だけ表示) */
  showServerRailAlways: boolean;
  /** デスクトップサイドバーを広め (w-64) にするか。false は X 風の可変幅 */
  sidebarWide: boolean;
  /** ホーム/話題を検索など、タイムライン系のナビ項目を隠すか (Discord のDM画面風) */
  hideTimelineNav: boolean;
  /** モバイル下部のサーバー横スクロール帯を表示するか */
  showMobileServerStrip: boolean;
  /** ロールカラーをアバター周辺に薄く滲ませる (Ambient Role Tint) */
  ambientRoleTint: boolean;
}

export const UI_MODE_SPEC: Readonly<Record<UiMode, UiModeSpec>> = {
  discord: {
    id: "discord",
    label: "Discordモード",
    showServerRailAlways: true,
    sidebarWide: true,
    hideTimelineNav: true,
    showMobileServerStrip: true,
    ambientRoleTint: true,
  },
  x: {
    id: "x",
    label: "Xモード",
    showServerRailAlways: false,
    sidebarWide: false,
    hideTimelineNav: false,
    showMobileServerStrip: false,
    ambientRoleTint: false,
  },
  hybrid: {
    id: "hybrid",
    label: "ハイブリッドモード",
    showServerRailAlways: true,
    sidebarWide: true,
    hideTimelineNav: false,
    showMobileServerStrip: true,
    ambientRoleTint: true,
  },
};

/** 未知の値は hybrid にフォールバック */
export function getUiModeSpec(mode: string | null | undefined): UiModeSpec {
  if (mode && (UI_MODES as readonly string[]).includes(mode)) {
    return UI_MODE_SPEC[mode as UiMode];
  }
  return UI_MODE_SPEC.hybrid;
}
