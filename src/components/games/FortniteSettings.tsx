// フォートナイト設定画面（感度・反転・キー変更）。
// 操作・設定班（2026-11-25 見回り項目 (10)(11)）。
// ロビー画面・ポーズ画面から開くモーダル。保存は localStorage
//（src/lib/fortniteSettings.ts の load/save を通す）。
"use client";
import { useEffect, useState } from "react";
import {
  ADS_SENS_MAX,
  ADS_SENS_MIN,
  BUILD_SENS_MAX,
  BUILD_SENS_MIN,
  EDIT_SENS_MAX,
  EDIT_SENS_MIN,
  BRIGHTNESS_MAX,
  BRIGHTNESS_MIN,
  COLOR_BLIND_STRENGTH_MAX,
  COLOR_BLIND_STRENGTH_MIN,
  DAMAGE_NUMBERS_SCALE_MAX,
  DAMAGE_NUMBERS_SCALE_MIN,
  DEFAULT_FORTNITE_SETTINGS,
  DIAGONAL_ANGLE_MAX,
  DIAGONAL_ANGLE_MIN,
  FORTNITE_COLOR_BLIND_MODES,
  FORTNITE_FPS_LIMITS,
  HUD_SCALE_MAX,
  HUD_SCALE_MIN,
  KEYBOARD_PRESET_LABELS,
  PAD_DEADZONE_MAX,
  PAD_DEADZONE_MIN,
  PAD_LOOK_SENS_MAX,
  PAD_LOOK_SENS_MIN,
  RESOLUTION_SCALE_MAX,
  RESOLUTION_SCALE_MIN,
  TOUCH_DASH_THRESHOLD_MAX,
  TOUCH_DASH_THRESHOLD_MIN,
  SCOPE_SENS_MAX,
  SCOPE_SENS_MIN,
  SLOT_ACTION_IDS,
  UI_CONTRAST_MAX,
  UI_CONTRAST_MIN,
  FORTNITE_ACTIONS,
  SENS_MAX,
  SENS_MIN,
  VOL_MAX,
  VOL_MIN,
  WHEEL_DOWN_CODE,
  WHEEL_UP_CODE,
  applyKeyboardPreset,
  detectKeyboardPreset,
  findKeyConflict,
  isReservedSlotKey,
  isTouchDevice,
  keyLabel,
  keyLabelForBinding,
  loadAutomaticActions,
  mouseButtonCode,
  pxPerFullTurn,
  resetFortniteSettings,
  resolveKeyConflict,
  saveAutomaticActions,
  AUTOMATIC_ACTION_LABELS,
  AUTOMATIC_ACTION_IDS,
  DEFAULT_AUTOMATIC_ACTIONS,
  type FortniteAutomaticActionId,
  type FortniteAutomaticActions,
  type FortniteActionId,
  type FortniteKeyBinding,
  type FortniteFpsLimit,
  type FortniteKeyboardPreset,
  type FortniteSettings,
  type TouchSprintMode,
  type FortniteVolumeSettings,
  type KeyConflictResolution,
} from "@/lib/fortniteSettings";
import { FORTNITE_LANGUAGES, tFortnite } from "@/lib/fortniteI18n";
/**
 * 移動系の設定のエンジンへの即反映（1702 #9 Force Jog・Custom Diagonal
 * Movement）。設定画面で変えた瞬間にエンジンのキャッシュへ送る。
 * FortniteGame.tsx は編集禁止のため、設定画面側からエンジンへ直接送る。
 * 保存（localStorage）自体は onChange → 親の updateSettings が行う。
 */
import { setFortniteMovementSettings, setSimpleEdit, setHoldToSwapPickup, setResetBuildingChoice, setSimpleBuild, setDisablePreEdit } from "@/lib/fortniteEngine";

interface FortniteSettingsPanelProps {
  open: boolean;
  settings: FortniteSettings;
  onChange: (next: FortniteSettings) => void;
  onClose: () => void;
}

const CATEGORIES = ["移動", "戦闘", "建築", "その他"] as const;

export default function FortniteSettingsPanel({
  open,
  settings,
  onChange,
  onClose,
}: FortniteSettingsPanelProps) {
  // キー取得中のアクション（null = 取得中でない）。
  const [capturing, setCapturing] = useState<FortniteActionId | null>(null);
  // 取得中の枠（A-14。主・副のどちらに割り当てるか）。
  const [capturingSlot, setCapturingSlot] = useState<"primary" | "secondary">("primary");
  // キー競合の解決ダイアログ（K-8。null = 表示していない）。
  // 3択（入れ替える／前の割り当てを外す／キャンセル）のため window.confirm は使わない。
  const [conflictDialog, setConflictDialog] = useState<null | {
    code: string;
    action: FortniteActionId;
    slot: "primary" | "secondary";
    conflict: FortniteActionId;
  }>(null);
  // 設定画面のタブ・検索（B-B5。本家の Video／Game／Game UI／
  // Mouse and Keyboard／Controller／Audio の節立てに合わせる）。
  // A-24：タッチとモーション（Touch and Motion）タブを追加。
  // モバイル（タッチデバイス）のときだけ表示する（下のタブ一覧を参照）。
  const [tab, setTab] = useState<"video" | "game" | "gameUi" | "mouseKeyboard" | "controller" | "touch" | "audio">("video");
  const [query, setQuery] = useState("");
  // タッチデバイスか（A-24）。設定画面を開いたときに判定する。
  // モバイルのときだけ「タッチとモーション」タブを出す。
  const [isTouch, setIsTouch] = useState(false);
  // 自動アクション3本（A-24。モバイル専用。メイン設定とは別キーで保存）。
  // 設定画面を開いたときに localStorage から読み込む。
  const [automaticActions, setAutomaticActionsState] = useState<FortniteAutomaticActions>(
    DEFAULT_AUTOMATIC_ACTIONS,
  );
  useEffect(() => {
    if (!open) return;
    setIsTouch(isTouchDevice());
    setAutomaticActionsState(loadAutomaticActions());
  }, [open ]);
  /** 自動アクション1本を切り替えて保存する（A-24）。 */
  const toggleAutomaticAction = (id: FortniteAutomaticActionId) => {
    const next = { ...automaticActions, [id]: !automaticActions[id] };
    setAutomaticActionsState(next);
    saveAutomaticActions(next);
  };
  /** 検索クエリにセクションのキーワードが含まれるか（空なら常に true）。 */
  const hit = (keywords: string): boolean => {
    const q = query.trim().toLowerCase();
    return q === "" || keywords.toLowerCase().includes(q);
  };

  // キー取得中は window の keydown / mousedown を奪い、押されたキー・
  // マウスボタンを割り当てる（1102 #11）。
  // Esc は取得のキャンセル（ポーズのデフォルトキーでもあるため割り当てない）。
  // 競合ダイアログが開いている間は取得を止める（ダイアログのボタンだけを受け付ける）。
  useEffect(() => {
    if (!open || capturing == null || conflictDialog != null) return;
    const applyCode = (code: string) => {
      // 武器スロット切替（Digit1〜6）はスロットアクション（slot1〜5・
      // pickaxeSlot）にだけ割り当て可（B-B7）。他のアクションには従来通り拒否。
      if (isReservedSlotKey(code) && !SLOT_ACTION_IDS.includes(capturing)) {
        window.alert(
          `「${keyLabel(code)}」は武器スロット切替（1〜6キー）で使われているため割り当てできません。武器スロットのキーを変えたいときは「武器スロット 1〜5」「つるはしスロット」の行を使ってください。`,
        );
        return;
      }
      const conflict = findKeyConflict(settings.keys, code, capturing);
      const cur: FortniteKeyBinding = settings.keys[capturing];
      const apply = (nextKeys: FortniteSettings["keys"]) => {
        onChange({ ...settings, keys: nextKeys });
        setCapturing(null);
      };
      if (conflict) {
        // K-8：競合の解決は3択ダイアログで行う（入れ替える／前の割り当てを外す／
        // キャンセル）。window.confirm は2択のため使わない。ダイアログを開いて
        // 取得はそのまま待つ（キャンセルしたら別のキーを押せる）。
        setConflictDialog({ code, action: capturing, slot: capturingSlot, conflict });
        return;
      }
      apply({ ...settings.keys, [capturing]: { ...cur, [capturingSlot]: code } });
    };
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === "Escape") {
        setCapturing(null);
        return;
      }
      applyCode(e.code);
    };
    // マウスボタン（1102 #11）：左・右・中・サイドボタンも割り当て可。
    // 左（Mouse0）・右（Mouse2）は発射／照準の固定操作と兼用になるため
    // 確認してから割り当てる。中・サイドは兼用なし。
    const onMouseDown = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const code = mouseButtonCode(e.button);
      if (e.button === 0 || e.button === 2) {
        const ok = window.confirm(
          `「${keyLabel(code)}」は${e.button === 0 ? "発射" : "照準"}の固定操作と兼用になります。割り当てますか？`,
        );
        if (!ok) return;
      }
      applyCode(code);
    };
    // ホイール（A-15）：取得中はホイールの回転も割り当てに使う。
    // 上＝WheelUp・下＝WheelDown。スクロールを止めるため preventDefault する。
    const onWheelCapture = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      applyCode(e.deltaY > 0 ? WHEEL_DOWN_CODE : WHEEL_UP_CODE);
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("wheel", onWheelCapture, { capture: true, passive: false });
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("wheel", onWheelCapture, { capture: true });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, capturing, conflictDialog]);

  /**
   * 競合ダイアログの解決（K-8）。resolution が "cancel" のときはダイアログを
   * 閉じるだけで取得は続ける（別のキーを押せる）。それ以外は割り当てて取得を終える。
   */
  const resolveConflict = (resolution: KeyConflictResolution) => {
    if (!conflictDialog) return;
    if (resolution === "cancel") {
      setConflictDialog(null);
      return;
    }
    const nextKeys = resolveKeyConflict(
      settings.keys,
      conflictDialog.code,
      conflictDialog.action,
      conflictDialog.slot,
      resolution,
    );
    setConflictDialog(null);
    setCapturing(null);
    if (nextKeys) onChange({ ...settings, keys: nextKeys });
  };

  /**
   * 割り当ての解除（K-7）。主・副のどちらかを消す。消した結果そのアクションの
   * 割り当てがすべてなくなるときは確認する（誤操作防止の最低限のガード）。
   */
  const clearBinding = (actionId: FortniteActionId, slot: "primary" | "secondary") => {
    const b = settings.keys[actionId];
    const other = slot === "primary" ? b.secondary : b.primary;
    if (!other) {
      const label = FORTNITE_ACTIONS.find((a) => a.id === actionId)?.label ?? actionId;
      const ok = window.confirm(`「${label}」の割り当てがすべてなくなります。よろしいですか？`);
      if (!ok) return;
    }
    onChange({
      ...settings,
      keys: {
        ...settings.keys,
        [actionId]: { ...b, [slot]: slot === "primary" ? "" : null },
      },
    });
  };

  if (!open) return null;

  const setSens = (
    field: "sensX" | "sensY" | "adsSensMult" | "scopeSensMult" | "buildSensMult" | "editSensMult",
    v: number,
  ) => {
    onChange({ ...settings, [field]: v });
  };

  /** 音量スライダー（#18）。変えた瞬間に保存され、ゲーム側の updateSettings が
   * setVolumes() でオーディオへ即反映する。 */
  const setVolume = (field: keyof FortniteVolumeSettings, v: number) => {
    onChange({ ...settings, volume: { ...settings.volume, [field]: v } });
  };

  /**
   * 移動系の設定（1702 #9）。Force Jog・斜め移動の角度を変えたら、
   * 保存（onChange）と同時にエンジンへも即反映する。エンジンは起動時に
   * 保存済み設定を遅延読込するため、ここでの送信は「変更中の即反映」が目的。
   */
  const setMovement = (
    patch: Partial<
      Pick<FortniteSettings, "forceJog" | "diagonalAngleDeg" | "sprintCancelsReloading">
    >,
  ) => {
    const next = { ...settings, ...patch };
    setFortniteMovementSettings(next.forceJog, next.diagonalAngleDeg, next.sprintCancelsReloading);
    onChange(next);
  };

  return (
    <div
      data-testid="fortnite-settings"
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 10,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "rgba(0,0,0,0.8)",
        color: "#fff",
        pointerEvents: "auto",
        overflow: "auto",
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: "min(620px, 94%)",
          maxHeight: "92%",
          overflow: "auto",
          background: "#1b2a3a",
          borderRadius: 14,
          border: "1px solid rgba(255,255,255,0.25)",
          padding: "20px 22px",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ fontSize: 22, fontWeight: 900 }}>{tFortnite(settings.language, "settings.title")}</div>
          <button
            onClick={onClose}
            style={{ fontSize: 15, padding: "8px 18px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: "pointer" }}
          >
            {tFortnite(settings.language, "settings.close")}
          </button>
        </div>

        {/* ---- タブ＋検索（B-B5） ---- */}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 14 }}>
          {(
            [
              { id: "video", key: "settings.tab.video" },
              { id: "game", key: "settings.tab.game" },
              { id: "gameUi", key: "settings.tab.gameUi" },
              { id: "mouseKeyboard", key: "settings.tab.mouseKeyboard" },
              { id: "controller", key: "settings.tab.controller" },
              // A-24：タッチとモーション（Touch and Motion）タブ。
              // モバイル（タッチデバイス）のときだけ出す。PC・パッドでは出さない。
              { id: "touch", key: "settings.tab.touch" },
              { id: "audio", key: "settings.tab.audio" },
            ] as const
          )
            .filter((t) => t.id !== "touch" || isTouch)
            .map((t) => (
            <button
              key={t.id}
              type="button"
              data-testid={`fortnite-settings-tab-${t.id}`}
              onClick={() => setTab(t.id)}
              aria-pressed={tab === t.id}
              style={{
                padding: "7px 13px",
                borderRadius: 999,
                border: tab === t.id ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)",
                background: tab === t.id ? "rgba(255,213,79,0.25)" : "transparent",
                color: "#fff",
                fontSize: 13,
                fontWeight: tab === t.id ? 800 : 400,
                cursor: "pointer",
              }}
            >
              {tFortnite(settings.language, t.key)}
            </button>
          ))}
        </div>
        <input
          type="search"
          data-testid="fortnite-settings-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={tFortnite(settings.language, "settings.search")}
          aria-label={tFortnite(settings.language, "settings.search")}
          style={{
            width: "100%",
            marginTop: 10,
            padding: "8px 12px",
            borderRadius: 8,
            border: "1px solid rgba(255,255,255,0.4)",
            background: "rgba(255,255,255,0.08)",
            color: "#fff",
            fontSize: 14,
          }}
        />


        {/* ---- 画質・色覚（B-B2／B-B3。Video タブ） ---- */}
        {tab === "video" && hit("画質 解像度 FPS V-Sync 明るさ モーションブラー 色覚 コントラスト quality fps brightness color blind") && (
          <>
            <div style={{ fontSize: 17, fontWeight: 900, marginTop: 22, paddingTop: 14, borderTop: "1px solid rgba(255,255,255,0.2)" }}>画質</div>
            <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
              学校のゴミPCで重いときは、FPS上限を下げる・解像度スケールを下げる・
              アンチエイリアスを切ると軽くなります。画質の反映（描画エンジン側）は
              FortniteGame.tsx への編集仕様書で行います。
            </div>
            <label style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10, marginTop: 10, fontSize: 15 }}>
              <span style={{ flex: "1 1 180px", minWidth: 180 }}>FPS上限</span>
              <select
                data-testid="fortnite-fps-limit"
                value={settings.fpsLimit}
                onChange={(e) => onChange({ ...settings, fpsLimit: Number(e.target.value) as FortniteFpsLimit })}
                style={{ flex: "1 1 140px", minWidth: 140, padding: "8px 10px", borderRadius: 8, border: "1px solid rgba(255,255,255,0.4)", background: "#1b2a3a", color: "#fff", fontSize: 14, cursor: "pointer" }}
              >
                {FORTNITE_FPS_LIMITS.map((v) => (
                  <option key={v} value={v}>{v === 0 ? "無制限" : `${v} FPS`}</option>
                ))}
              </select>
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 10, fontSize: 15, cursor: "pointer" }}>
              <input
                type="checkbox"
                style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
                data-testid="fortnite-show-fps"
                checked={settings.showFps}
                onChange={(e) => onChange({ ...settings, showFps: e.target.checked })}
              />
              FPSを表示
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 10, fontSize: 15, cursor: "pointer" }}>
              <input
                type="checkbox"
                style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
                data-testid="fortnite-antialias"
                checked={settings.antialias}
                onChange={(e) => onChange({ ...settings, antialias: e.target.checked })}
              />
              アンチエイリアス（オフにすると軽くなる。低画質では自動でオフ）
            </label>
            <label style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10, marginTop: 10, fontSize: 15 }}>
              <span style={{ flex: "1 1 180px", minWidth: 180 }}>解像度スケール</span>
              <input
                type="range"
                data-testid="fortnite-resolution-scale"
                min={RESOLUTION_SCALE_MIN}
                max={RESOLUTION_SCALE_MAX}
                step={0.05}
                value={settings.resolutionScale}
                onChange={(e) => onChange({ ...settings, resolutionScale: Number(e.target.value) })}
                style={{ flex: "1 1 140px", minWidth: 140, accentColor: "#ffd54f", height: 28, cursor: "pointer" }}
              />
              <span style={{ width: 56, flexShrink: 0, textAlign: "right" }}>{Math.round(settings.resolutionScale * 100)}%</span>
            </label>
            <label style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10, marginTop: 10, fontSize: 15 }}>
              <span style={{ flex: "1 1 180px", minWidth: 180 }}>明るさ</span>
              <input
                type="range"
                data-testid="fortnite-brightness"
                min={BRIGHTNESS_MIN}
                max={BRIGHTNESS_MAX}
                step={0.05}
                value={settings.brightness}
                onChange={(e) => onChange({ ...settings, brightness: Number(e.target.value) })}
                style={{ flex: "1 1 140px", minWidth: 140, accentColor: "#ffd54f", height: 28, cursor: "pointer" }}
              />
              <span style={{ width: 56, flexShrink: 0, textAlign: "right" }}>{Math.round(settings.brightness * 100)}%</span>
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 10, fontSize: 15, cursor: "pointer" }}>
              <input
                type="checkbox"
                style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
                data-testid="fortnite-motion-blur"
                checked={settings.motionBlur}
                onChange={(e) => onChange({ ...settings, motionBlur: e.target.checked })}
              />
              モーションブラー（設定項目のみ。描画への反映は次回以降）
            </label>
            <div style={{ fontSize: 17, fontWeight: 900, marginTop: 22, paddingTop: 14, borderTop: "1px solid rgba(255,255,255,0.2)" }}>色覚・見やすさ</div>
            <label style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10, marginTop: 10, fontSize: 15 }}>
              <span style={{ flex: "1 1 180px", minWidth: 180 }}>色覚モード</span>
              <select
                data-testid="fortnite-color-blind-mode"
                value={settings.colorBlindMode}
                onChange={(e) => onChange({ ...settings, colorBlindMode: e.target.value as FortniteSettings["colorBlindMode"] })}
                style={{ flex: "1 1 140px", minWidth: 140, padding: "8px 10px", borderRadius: 8, border: "1px solid rgba(255,255,255,0.4)", background: "#1b2a3a", color: "#fff", fontSize: 14, cursor: "pointer" }}
              >
                {FORTNITE_COLOR_BLIND_MODES.map((m) => (
                  <option key={m.id} value={m.id}>{m.label}</option>
                ))}
              </select>
            </label>
            {settings.colorBlindMode !== "off" && (
              <label style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10, marginTop: 10, fontSize: 15 }}>
                <span style={{ flex: "1 1 180px", minWidth: 180 }}>色覚モードの強度</span>
                <input
                  type="range"
                  data-testid="fortnite-color-blind-strength"
                  min={COLOR_BLIND_STRENGTH_MIN}
                  max={COLOR_BLIND_STRENGTH_MAX}
                  step={1}
                  value={settings.colorBlindStrength}
                  onChange={(e) => onChange({ ...settings, colorBlindStrength: Number(e.target.value) })}
                  style={{ flex: "1 1 140px", minWidth: 140, accentColor: "#ffd54f", height: 28, cursor: "pointer" }}
                />
                <span style={{ width: 56, flexShrink: 0, textAlign: "right" }}>{settings.colorBlindStrength}</span>
              </label>
            )}
            <label style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10, marginTop: 10, fontSize: 15 }}>
              <span style={{ flex: "1 1 180px", minWidth: 180 }}>UIコントラスト</span>
              <input
                type="range"
                data-testid="fortnite-ui-contrast"
                min={UI_CONTRAST_MIN}
                max={UI_CONTRAST_MAX}
                step={0.05}
                value={settings.uiContrast}
                onChange={(e) => onChange({ ...settings, uiContrast: Number(e.target.value) })}
                style={{ flex: "1 1 140px", minWidth: 140, accentColor: "#ffd54f", height: 28, cursor: "pointer" }}
              />
              <span style={{ width: 56, flexShrink: 0, textAlign: "right" }}>{Math.round(settings.uiContrast * 100)}%</span>
            </label>
            <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
              色覚モードは HUD の色をずらして見やすくします（軽さを落とさない簡易対応）。
              画質の「低・中・高」3択はポーズ画面にあります。
            </div>
          </>
        )}

        {/* ---- HUD・ダメージ数字（B-B4／B-C7。Game UI タブ） ---- */}
        {tab === "gameUi" && hit("HUD スケール 体力 ミニマップ クイックバー ターゲット キルフィード ダメージ数字 レティクル hud scale damage") && (
          <>
            <div style={{ fontSize: 17, fontWeight: 900, marginTop: 22, paddingTop: 14, borderTop: "1px solid rgba(255,255,255,0.2)" }}>HUD</div>
            <label style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10, marginTop: 10, fontSize: 15 }}>
              <span style={{ flex: "1 1 180px", minWidth: 180 }}>HUDスケール</span>
              <input
                type="range"
                data-testid="fortnite-hud-scale"
                min={HUD_SCALE_MIN}
                max={HUD_SCALE_MAX}
                step={5}
                value={settings.hudScale}
                onChange={(e) => onChange({ ...settings, hudScale: Number(e.target.value) })}
                style={{ flex: "1 1 140px", minWidth: 140, accentColor: "#ffd54f", height: 28, cursor: "pointer" }}
              />
              <span style={{ width: 56, flexShrink: 0, textAlign: "right" }}>{settings.hudScale}%</span>
            </label>
            {(
              [
                { field: "health", label: "体力バーを表示", testid: "fortnite-hud-show-health" },
                { field: "resources", label: "素材・弾薬を表示", testid: "fortnite-hud-show-resources" },
                { field: "minimap", label: "ミニマップを表示", testid: "fortnite-hud-show-minimap" },
                { field: "quickbar", label: "クイックバー（武器スロット）を表示", testid: "fortnite-hud-show-quickbar" },
                { field: "targetInfo", label: "ターゲット情報（敵の体力バー）を表示", testid: "fortnite-hud-show-target-info" },
                { field: "killfeed", label: "キルフィードを表示", testid: "fortnite-hud-show-killfeed" },
              ] as const
            ).map((row) => (
              <label key={row.field} style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, fontSize: 15, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
                  data-testid={row.testid}
                  checked={settings.hudToggles[row.field]}
                  onChange={(e) => onChange({ ...settings, hudToggles: { ...settings.hudToggles, [row.field]: e.target.checked } })}
                />
                {row.label}
              </label>
            ))}
            <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
              HUDへの倍率・表示切替の反映は FortniteGame.tsx への編集仕様書で行います。
            </div>
            <div style={{ fontSize: 17, fontWeight: 900, marginTop: 22, paddingTop: 14, borderTop: "1px solid rgba(255,255,255,0.2)" }}>ダメージ数字</div>
            <label style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10, marginTop: 10, fontSize: 15 }}>
              <span style={{ flex: "1 1 180px", minWidth: 180 }}>ダメージ数字</span>
              <select
                data-testid="fortnite-damage-numbers"
                value={settings.damageNumbers}
                onChange={(e) => onChange({ ...settings, damageNumbers: e.target.value as FortniteSettings["damageNumbers"] })}
                style={{ flex: "1 1 140px", minWidth: 140, padding: "8px 10px", borderRadius: 8, border: "1px solid rgba(255,255,255,0.4)", background: "#1b2a3a", color: "#fff", fontSize: 14, cursor: "pointer" }}
              >
                <option value="cumulative">Cumulative（合計）</option>
                <option value="list">List（一覧）</option>
                <option value="off">オフ</option>
              </select>
            </label>
            <label style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10, marginTop: 10, fontSize: 15 }}>
              <span style={{ flex: "1 1 180px", minWidth: 180 }}>レティクルのダメージ表示</span>
              <select
                data-testid="fortnite-reticle-damage-feedback"
                value={settings.reticleDamageFeedback}
                onChange={(e) => onChange({ ...settings, reticleDamageFeedback: e.target.value as FortniteSettings["reticleDamageFeedback"] })}
                style={{ flex: "1 1 140px", minWidth: 140, padding: "8px 10px", borderRadius: 8, border: "1px solid rgba(255,255,255,0.4)", background: "#1b2a3a", color: "#fff", fontSize: 14, cursor: "pointer" }}
              >
                <option value="hit-icons">Hit &amp; Icons（命中＋アイコン）</option>
                <option value="hit">Hit Only（命中だけ）</option>
                <option value="off">オフ</option>
              </select>
            </label>
            <label style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10, marginTop: 10, fontSize: 15 }}>
              <span style={{ flex: "1 1 180px", minWidth: 180 }}>ダメージ数字の大きさ</span>
              <input
                type="range"
                data-testid="fortnite-damage-numbers-scale"
                min={DAMAGE_NUMBERS_SCALE_MIN}
                max={DAMAGE_NUMBERS_SCALE_MAX}
                step={5}
                value={settings.damageNumbersScale}
                onChange={(e) => onChange({ ...settings, damageNumbersScale: Number(e.target.value) })}
                style={{ flex: "1 1 140px", minWidth: 140, accentColor: "#ffd54f", height: 28, cursor: "pointer" }}
              />
              <span style={{ width: 56, flexShrink: 0, textAlign: "right" }}>{settings.damageNumbersScale}%</span>
            </label>
            <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
              ダメージ数字・ヒットマーカーの表示自体は 0502 #13 の対応範囲のため、ここでは設定項目だけを作っています。表示が付いたらこの設定が効きます。
            </div>
          </>
        )}

        {/* ---- コントローラー（B-B7。Controller タブ） ---- */}
        {tab === "controller" && hit("コントローラー パッド デッドゾーン 感度 controller gamepad deadzone") && (
          <>
            <div style={{ fontSize: 17, fontWeight: 900, marginTop: 22, paddingTop: 14, borderTop: "1px solid rgba(255,255,255,0.2)" }}>コントローラー</div>
            <label style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10, marginTop: 10, fontSize: 15 }}>
              <span style={{ flex: "1 1 180px", minWidth: 180 }}>視点感度（パッド）</span>
              <input
                type="range"
                data-testid="fortnite-pad-look-sens"
                min={PAD_LOOK_SENS_MIN}
                max={PAD_LOOK_SENS_MAX}
                step={0.05}
                value={settings.padLookSens}
                onChange={(e) => onChange({ ...settings, padLookSens: Number(e.target.value) })}
                style={{ flex: "1 1 140px", minWidth: 140, accentColor: "#ffd54f", height: 28, cursor: "pointer" }}
              />
              <span style={{ width: 56, flexShrink: 0, textAlign: "right" }}>{settings.padLookSens.toFixed(2)}倍</span>
            </label>
            <label style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10, marginTop: 10, fontSize: 15 }}>
              <span style={{ flex: "1 1 180px", minWidth: 180 }}>デッドゾーン（左スティック・移動）</span>
              <input
                type="range"
                data-testid="fortnite-pad-deadzone-left"
                min={PAD_DEADZONE_MIN}
                max={PAD_DEADZONE_MAX}
                step={0.01}
                value={settings.padDeadzoneLeft}
                onChange={(e) => onChange({ ...settings, padDeadzoneLeft: Number(e.target.value) })}
                style={{ flex: "1 1 140px", minWidth: 140, accentColor: "#ffd54f", height: 28, cursor: "pointer" }}
              />
              <span style={{ width: 56, flexShrink: 0, textAlign: "right" }}>{Math.round(settings.padDeadzoneLeft * 100)}%</span>
            </label>
            <label style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10, marginTop: 10, fontSize: 15 }}>
              <span style={{ flex: "1 1 180px", minWidth: 180 }}>デッドゾーン（右スティック・視点）</span>
              <input
                type="range"
                data-testid="fortnite-pad-deadzone-right"
                min={PAD_DEADZONE_MIN}
                max={PAD_DEADZONE_MAX}
                step={0.01}
                value={settings.padDeadzoneRight}
                onChange={(e) => onChange({ ...settings, padDeadzoneRight: Number(e.target.value) })}
                style={{ flex: "1 1 140px", minWidth: 140, accentColor: "#ffd54f", height: 28, cursor: "pointer" }}
              />
              <span style={{ width: 56, flexShrink: 0, textAlign: "right" }}>{Math.round(settings.padDeadzoneRight * 100)}%</span>
            </label>
            <label style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10, marginTop: 10, fontSize: 15 }}>
              <span style={{ flex: "1 1 180px", minWidth: 180 }}>タッチのダッシュしきい値（仮想ジョイスティック）</span>
              <input
                type="range"
                data-testid="fortnite-touch-dash-threshold"
                min={TOUCH_DASH_THRESHOLD_MIN}
                max={TOUCH_DASH_THRESHOLD_MAX}
                step={0.01}
                value={settings.touchDashThreshold}
                onChange={(e) => onChange({ ...settings, touchDashThreshold: Number(e.target.value) })}
                style={{ flex: "1 1 140px", minWidth: 140, accentColor: "#ffd54f", height: 28, cursor: "pointer" }}
              />
              <span style={{ width: 56, flexShrink: 0, textAlign: "right" }}>{Math.round(settings.touchDashThreshold * 100)}%</span>
            </label>
            <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
              デッドゾーンの既定は左 6%・右 10%（ガイド類の推奨 5〜7%・9〜11%）。
              視点速度には視点感度（パッド）と ADS・スコープ倍率が反映されます。
              タッチのダッシュしきい値は、仮想ジョイスティックをここまで倒したらダッシュになる境目です（既定 92%）。
              プリセット選択（Old School／Builder Pro 等）は今回は未対応です（次回以降）。
              パッドのボタン割り当てUIは今回は未対応です（次回以降）。
            </div>
          </>
        )}

        {/* ---- タッチとモーション（A-24。本家の Settings > Touch and Motion） ---- */}
        {/* モバイル（タッチデバイス）のときだけ出す。PC・パッドではタブ自体を出さない。
            自動アクション3本（Automatic Actions）。ラベルだけで説明文は付けない。
            エンジン側の自動実行は B班。配線はチームノートの「B班との契約」を参照。 */}
        {isTouch && tab === "touch" && hit("タッチ モーション 自動アクション コンテナ ジップライン アセンダー 蘇生 ダッシュ スプリント touch motion automatic actions containers ziplines ascenders revive sprint") && (
          <>
            <div style={{ fontSize: 17, fontWeight: 900, marginTop: 22, paddingTop: 14, borderTop: "1px solid rgba(255,255,255,0.2)" }}>タッチとモーション</div>
            <label style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10, marginTop: 14, fontSize: 15 }}>
              <span style={{ flex: "1 1 180px", minWidth: 180 }}>ダッシュ方式（スティック前倒し）</span>
              <select
                data-testid="fortnite-touch-sprint-mode"
                value={settings.touchSprintMode}
                onChange={(e) => onChange({ ...settings, touchSprintMode: e.target.value as TouchSprintMode })}
                style={{ flex: "1 1 140px", minWidth: 140, padding: "8px 10px", borderRadius: 8, border: "1px solid rgba(255,255,255,0.4)", background: "#1b2a3a", color: "#fff", fontSize: 14, cursor: "pointer" }}
              >
                <option value="both">スティック＋ボタン</option>
                <option value="replace">スティックだけ</option>
                <option value="off">ボタンだけ</option>
              </select>
            </label>
            <div style={{ fontSize: 15, fontWeight: 700, marginTop: 14 }}>自動アクション</div>
            {AUTOMATIC_ACTION_IDS.map((id) => (
              <label key={id} style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, fontSize: 15, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
                  data-testid={`fortnite-auto-${id === "autoOpenContainers" ? "open-containers" : id === "autoUseZiplines" ? "use-ziplines" : "revive"}`}
                  checked={automaticActions[id]}
                  onChange={() => toggleAutomaticAction(id)}
                />
                {AUTOMATIC_ACTION_LABELS[id]}
              </label>
            ))}
          </>
        )}
        {tab === "mouseKeyboard" && hit("マウス 感度 生入力 反転 mouse sensitivity") && (
          <>
        {/* ---- マウス感度 ---- */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 22, paddingTop: 14, borderTop: "1px solid rgba(255,255,255,0.2)" }}>
          <div style={{ fontSize: 17, fontWeight: 900 }}>マウス感度</div>
          {/* 感度だけリセット（2026-11-26 マウスC＋2330 B-B6）。キー配置・音量は変えない。
              スコープ感度も対象（B-B6。以前は scopeSensMult だけ残ってしまい、
              「リセットしたのにスコープだけ速い／遅い」状態になっていた）。 */}
          <button
            type="button"
            data-testid="fortnite-reset-sens"
            onClick={() =>
              onChange({
                ...settings,
                sensX: DEFAULT_FORTNITE_SETTINGS.sensX,
                sensY: DEFAULT_FORTNITE_SETTINGS.sensY,
                adsSensMult: DEFAULT_FORTNITE_SETTINGS.adsSensMult,
                scopeSensMult: DEFAULT_FORTNITE_SETTINGS.scopeSensMult,
                buildSensMult: DEFAULT_FORTNITE_SETTINGS.buildSensMult,
                editSensMult: DEFAULT_FORTNITE_SETTINGS.editSensMult,
                invertX: DEFAULT_FORTNITE_SETTINGS.invertX,
                invertY: DEFAULT_FORTNITE_SETTINGS.invertY,
                rawInput: DEFAULT_FORTNITE_SETTINGS.rawInput,
              })
            }
            style={{ fontSize: 13, padding: "6px 14px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: "pointer" }}
          >
            感度だけリセット
          </button>
        </div>
        {(
          [
            { field: "sensX", label: "感度 X（左右）", min: SENS_MIN, max: SENS_MAX, step: 0.1, value: settings.sensX },
            { field: "sensY", label: "感度 Y（上下）", min: SENS_MIN, max: SENS_MAX, step: 0.1, value: settings.sensY },
            { field: "adsSensMult", label: "ADS感度倍率（右クリック照準中）", min: ADS_SENS_MIN, max: ADS_SENS_MAX, step: 0.05, value: settings.adsSensMult },
            { field: "scopeSensMult", label: "スコープ感度倍率（スナイパーのスコープ照準中）", min: SCOPE_SENS_MIN, max: SCOPE_SENS_MAX, step: 0.05, value: settings.scopeSensMult }, // 0702 #6
            { field: "buildSensMult", label: "建築モード感度倍率（建築中の視点）", min: BUILD_SENS_MIN, max: BUILD_SENS_MAX, step: 0.1, value: settings.buildSensMult }, // A-5
            { field: "editSensMult", label: "エディット感度倍率（エディット中の視点）", min: EDIT_SENS_MIN, max: EDIT_SENS_MAX, step: 0.1, value: settings.editSensMult }, // A-5
          ] as const
        ).map((row) => (
          <label key={row.field} style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10, marginTop: 10, fontSize: 15 }}>
            <span style={{ flex: "1 1 180px", minWidth: 180 }}>{row.label}</span>
            <input
              type="range"
              data-testid={`fortnite-sens-${row.field}`}
              min={row.min}
              max={row.max}
              step={row.step}
              value={row.value}
              onChange={(e) => setSens(row.field, Number(e.target.value))}
              style={{ flex: "1 1 140px", minWidth: 140, accentColor: "#ffd54f", height: 28, cursor: "pointer" }}
            />
            <span style={{ width: 56, flexShrink: 0, textAlign: "right" }}>{row.value.toFixed(2)}倍</span>
          </label>
        ))}
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          感度 X {settings.sensX.toFixed(2)}倍：360°回転に約{Math.round(pxPerFullTurn(settings.sensX))}px
          （800DPIのマウスで約{(pxPerFullTurn(settings.sensX) / 800 * 2.54).toFixed(1)}cm）。
          本家プロ相当は感度 0.2〜0.3倍・ADS 0.4〜0.5倍くらいが目安。
        </div>
        {/* 実効感度（2026-11-26 マウスC）：照準中の実際の速さを腰だめ感度×倍率で表示。
            スコープ行は表示の整合性確認のみ（スライダー自体は 0702 修正ラウンドの担当）。 */}
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          実効感度：ADS中は X {(settings.sensX * settings.adsSensMult).toFixed(2)}倍・Y{" "}
          {(settings.sensY * settings.adsSensMult).toFixed(2)}倍、スコープ中は X{" "}
          {(settings.sensX * settings.scopeSensMult).toFixed(2)}倍・Y{" "}
          {(settings.sensY * settings.scopeSensMult).toFixed(2)}倍。
          既定は腰だめ 1.00倍・ADS 0.50倍・スコープ 0.25倍。
        </div>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          スコープ感度はボルトアクションスナイパー等のスコープ付き武器で右クリック照準したときだけ使われます（本家の「Scope Sensitivity」。既定 0.25倍）。
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 18, marginTop: 10, fontSize: 15 }}>
          <label style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer" }}>
            <input
              type="checkbox"
              style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
              checked={settings.invertX}
              onChange={(e) => onChange({ ...settings, invertX: e.target.checked })}
            />
            X軸を反転
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer" }}>
            <input
              type="checkbox"
              style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
              checked={settings.invertY}
              onChange={(e) => onChange({ ...settings, invertY: e.target.checked })}
            />
            Y軸を反転
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer" }}>
            <input
              type="checkbox"
              style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
              data-testid="fortnite-invert-airborne"
              checked={settings.invertAirborne}
              onChange={(e) => onChange({ ...settings, invertAirborne: e.target.checked })}
            />
            空中時の操作を反転（本家の「Invert Airborne Controls」。既定オフ）{/* M-6・20巡 */}
          </label>
        </div>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          オンにするとジャンプ中・落下中・グライダー／スカイダイビング中の視点移動が両軸とも反転します。地上では通常の反転設定だけが効きます。
        </div>
        {/* 生入力（Team B 2026-11-26。本家の「Raw Input」）。オンだと OS の
            マウス加速を切った生の動きで視点が回る。オフだと OS 加速込みになる。 */}
        <label style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer", marginTop: 10, fontSize: 15 }}>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
            checked={settings.rawInput}
            onChange={(e) => onChange({ ...settings, rawInput: e.target.checked })}
          />
          生入力（マウス加速を切る）
        </label>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          オン（既定）だとマウスを速く動かしても感度が変わらない生の動きになります。オフにすると Windows／macOS のポインター加速が効いた動きになります。対応ブラウザは Chrome／Edge です。
        </div>

          </>
        )}
        {tab === "audio" && hit("音量 音質 バックグラウンド 3Dヘッドフォン 字幕 ボイスチャット volume audio") && (
          <>
        {/* ---- 音量（#18） ---- */}
        <div style={{ fontSize: 17, fontWeight: 900, marginTop: 22, paddingTop: 14, borderTop: "1px solid rgba(255,255,255,0.2)" }}>音量</div>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          音楽だけ小さくして効果音（足音・銃声）を大きくする、といった調整ができます。
          本家の推奨は音楽を小さめにすることです。
        </div>
        {(
          [
            { field: "master", label: "マスター音量", value: settings.volume.master },
            { field: "music", label: "音楽（ロビーBGM・エモート音楽）", value: settings.volume.music },
            { field: "sfx", label: "効果音（銃声・足音・建築など）", value: settings.volume.sfx },
          ] as const
        ).map((row) => (
          <label key={row.field} style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10, marginTop: 10, fontSize: 15 }}>
            <span style={{ flex: "1 1 180px", minWidth: 180 }}>{row.label}</span>
            <input
              type="range"
              data-testid={`fortnite-volume-${row.field}`}
              min={VOL_MIN}
              max={VOL_MAX}
              step={0.01}
              value={row.value}
              onChange={(e) => setVolume(row.field, Number(e.target.value))}
              style={{ flex: "1 1 140px", minWidth: 140, accentColor: "#ffd54f", height: 28, cursor: "pointer" }}
            />
            <span style={{ width: 48, flexShrink: 0, textAlign: "right" }}>{Math.round(row.value * 100)}%</span>
          </label>
        ))}

        {/* ---- 音質・バックグラウンド音声（2330 #13） ---- */}
        <div style={{ fontSize: 15, fontWeight: 900, marginTop: 16 }}>音質</div>
        <div style={{ display: "flex", gap: 10, marginTop: 8, flexWrap: "wrap" }}>
          {(
            [
              { value: "high", label: "High（高音質）" },
              { value: "low", label: "Low（軽い）" },
            ] as const
          ).map((opt) => (
            <button
              key={opt.value}
              type="button"
              data-testid={`fortnite-sound-quality-${opt.value}`}
              onClick={() => onChange({ ...settings, soundQuality: opt.value })}
              aria-pressed={settings.soundQuality === opt.value}
              style={{
                padding: "8px 16px",
                borderRadius: 999,
                border: settings.soundQuality === opt.value ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)",
                background: settings.soundQuality === opt.value ? "rgba(255,213,79,0.25)" : "transparent",
                color: "#fff",
                fontSize: 14,
                fontWeight: settings.soundQuality === opt.value ? 800 : 400,
                cursor: "pointer",
              }}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          Low にするとシンセの同時発音数が半分（8→4）になり、残響も切れて弱いPCでの負荷が下がります。音量は変わりません。既定は High です。
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 10, fontSize: 15, cursor: "pointer" }}>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
            data-testid="fortnite-background-audio"
            checked={settings.backgroundAudio}
            onChange={(e) => onChange({ ...settings, backgroundAudio: e.target.checked })}
          />
          バックグラウンド音声（タブが非表示でも音楽を続ける）
        </label>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          オン（既定）のときは別のタブを見ていてもロビーBGMが流れ続けます。オフにするとタブが非表示の間は音楽が止まります。
        </div>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          ※ セリフ（Dialogue）・ボイスチャット（Voice Chat）・ムービー（Cinematics）の音量は、鳴らす音源がまだ存在しないため作っていません。音源ができたらバスと一緒に増やします。
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 10, fontSize: 15, cursor: "pointer" }}>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
            data-testid="fortnite-headphones-3d"
            checked={settings.headphones3d}
            onChange={(e) => onChange({ ...settings, headphones3d: e.target.checked })}
          />
          3Dヘッドフォン（立体音響）
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 10, fontSize: 15, cursor: "pointer" }}>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
            data-testid="fortnite-subtitles"
            checked={settings.subtitles}
            onChange={(e) => onChange({ ...settings, subtitles: e.target.checked })}
          />
          字幕を表示
        </label>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          ボイスチャットは未対応です（実装が大規模のため次回以降）。3Dヘッドフォン・字幕の表示への反映も次回以降の対応です。
        </div>
          </>
        )}
        {/* ---- 言語（B-B1。Game タブ） ---- */}
        {tab === "game" && hit("言語 language 日本語 英語") && (
          <>
            <div style={{ fontSize: 17, fontWeight: 900, marginTop: 22, paddingTop: 14, borderTop: "1px solid rgba(255,255,255,0.2)" }}>言語</div>
            <label style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10, marginTop: 10, fontSize: 15 }}>
              <span style={{ flex: "1 1 180px", minWidth: 180 }}>言語</span>
              <select
                data-testid="fortnite-language"
                value={settings.language}
                onChange={(e) => onChange({ ...settings, language: e.target.value as FortniteSettings["language"] })}
                style={{ flex: "1 1 140px", minWidth: 140, padding: "8px 10px", borderRadius: 8, border: "1px solid rgba(255,255,255,0.4)", background: "#1b2a3a", color: "#fff", fontSize: 14, cursor: "pointer" }}
              >
                {FORTNITE_LANGUAGES.map((l) => (
                  <option key={l.id} value={l.id}>{l.label}</option>
                ))}
              </select>
            </label>
            <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
              設定画面のタブ・見出しと HUD の主要文言が切り替わります。
              画面全体の完全翻訳は次ラウンドの対応です（fortniteI18n.ts のカバー範囲を参照）。
            </div>
          </>
        )}
        {tab === "game" && hit("エモート 挑発 emote") && (
          <>
        {/* ---- 挑発エモートの表示（2330 #9・17巡 E-5：本家 v29.30 の3択） ---- */}
        <div style={{ fontSize: 17, fontWeight: 900, marginTop: 22, paddingTop: 14, borderTop: "1px solid rgba(255,255,255,0.2)" }}>エモート</div>
        <div data-testid="fortnite-see-confrontational-emotes" style={{ marginTop: 8 }}>
          <div style={{ fontSize: 15, fontWeight: 700 }}>挑発エモートを表示する（See Confrontational Emotes）</div>
          {(
            [
              ["anyone", "全員から表示する"],
              ["friends", "パーティのフレンドからのみ表示する"],
              ["never", "表示しない"],
            ] as const
          ).map(([value, label]) => (
            <label
              key={value}
              style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, fontSize: 15, cursor: "pointer" }}
            >
              <input
                type="radio"
                name="fortnite-see-confrontational-emotes"
                style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
                data-testid={`fortnite-see-confrontational-emotes-${value}`}
                checked={settings.seeConfrontationalEmotes === value}
                onChange={() => onChange({ ...settings, seeConfrontationalEmotes: value })}
              />
              {label}
            </label>
          ))}
        </div>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          他プレイヤー・ボットの挑発エモート（爆笑・挑発ポーズ）の表示範囲です。自分のエモートは変わりません。既定は「パーティのフレンドからのみ表示する」です。
        </div>

          </>
        )}
        {tab === "game" && hit("音の可視化 音 visualize sound") && (
          <>
        {/* ---- 音の可視化（1902 #9） ---- */}
        <div style={{ fontSize: 17, fontWeight: 900, marginTop: 22, paddingTop: 14, borderTop: "1px solid rgba(255,255,255,0.2)" }}>音の可視化</div>
        <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, fontSize: 15, cursor: "pointer" }}>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
            data-testid="fortnite-visualize-sound-effects"
            checked={settings.visualizeSoundEffects}
            onChange={(e) => onChange({ ...settings, visualizeSoundEffects: e.target.checked })}
          />
          音の可視化（Visualize Sound Effects）
        </label>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          オンにすると足音・銃声・宝箱・ストーム警告をクロスヘア周りの方向アイコンで表示します（本家と同じ。既定オフ）。音を出せない環境でも索敵情報が分かります。
        </div>

          </>
        )}
        {tab === "game" && hit("拾得 自動拾得 pickup") && (
          <>
        {/* ---- 拾得 ---- */}
        <div style={{ fontSize: 17, fontWeight: 900, marginTop: 22, paddingTop: 14, borderTop: "1px solid rgba(255,255,255,0.2)" }}>拾得</div>
        <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, fontSize: 15, cursor: "pointer" }}>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
            checked={settings.autoPickupWeapons}
            onChange={(e) => onChange({ ...settings, autoPickupWeapons: e.target.checked })}
          />
          武器の自動拾得（オフ＝Eキーで拾う。本家の「Auto Pick Up Weapons」と同じ既定オフ）
        </label>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          オフのときは武器だけEキーで拾い、弾薬・回復・素材は自動で拾います。満杯のときの自動交換は「同じ武器種のより高いレア度」のときだけです。
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, fontSize: 15, cursor: "pointer" }}>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
            data-testid="fortnite-hold-to-swap-pickup"
            checked={settings.holdToSwapPickup}
            onChange={(e) => {
              const next = { ...settings, holdToSwapPickup: e.target.checked };
              // エンジンへ即反映する（保存だけではエンジンのキャッシュが古いままになるため）。
              setHoldToSwapPickup(next.holdToSwapPickup);
              onChange(next);
            }}
          />
          満杯時にEキーで武器を交換する（本家の「Hold to Swap Pickup」。既定オン）{/* K-12・20巡 */}
        </label>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          オンにするとインベントリ満杯のときにEキーで拾うと装備中の武器と交換します。オフにすると満杯のときは交換せず、地面の武器はそのまま残ります。空きがあるときは設定に関わらず拾います。
        </div>

          </>
        )}
        {tab === "game" && hit("操作 ダッシュ しゃがみ 照準 建築 エディット ドア 斜め移動 sprint crouch") && (
          <>
        {/* ---- 操作（2102 #1/#2/#4） ---- */}
        <div style={{ fontSize: 17, fontWeight: 900, marginTop: 22, paddingTop: 14, borderTop: "1px solid rgba(255,255,255,0.2)" }}>操作</div>
        <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, fontSize: 15, cursor: "pointer" }}>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
            data-testid="fortnite-sprint-by-default"
            checked={settings.sprintByDefault}
            onChange={(e) => onChange({ ...settings, sprintByDefault: e.target.checked })}
          />
          常時ダッシュ（本家の「Sprint By Default」。オフ＝Shift長押しでダッシュが既定）{/* 0702 #3 */}
        </label>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          オンにすると何も押さなくてもダッシュで移動し、ダッシュキー（Shift）を押している間だけ歩行になります。長時間の移動でShiftを押し続ける必要がなくなります。
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, fontSize: 15, cursor: "pointer" }}>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
            data-testid="fortnite-toggle-sprint"
            checked={settings.toggleSprint}
            onChange={(e) => onChange({ ...settings, toggleSprint: e.target.checked })}
          />
          ダッシュトグル（本家の「Toggle Sprint」。オフ＝長押しが既定）{/* 0702 #3 */}
        </label>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          オンにするとダッシュキー（Shift）を1回押すごとにダッシュのオン／オフが切り替わります。常時ダッシュと組み合わせると、押すごとにダッシュ／歩行が切り替わります。
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, fontSize: 15, cursor: "pointer" }}>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
            data-testid="fortnite-sprint-cancels-reloading"
            checked={settings.sprintCancelsReloading}
            onChange={(e) => setMovement({ sprintCancelsReloading: e.target.checked })}
          />
          ダッシュでリロードをキャンセル（本家の「Sprint Cancels Reloading」。既定オフ）{/* A-12 */}
        </label>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          オンにするとダッシュを始めた瞬間にリロードが止まります。本家の既定値は未確認のため、従来の挙動（リロードが最後まで進む）を既定に残しています。
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, fontSize: 15, cursor: "pointer" }}>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
            data-testid="fortnite-force-jog"
            checked={settings.forceJog}
            onChange={(e) => setMovement({ forceJog: e.target.checked })}
          />
          ゆっくり歩く（本家の「Force Jog」。オフ＝通常の走りが既定）{/* 1702 #9 */}
        </label>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          オンにすると移動がジョグ（2m/s）になり、ダッシュしなくなります。足音を立てずにゆっくり動きたいとき用です。しゃがみながらの移動も 2m/s になります（本家の Crouch Jogging と同じ速さ）。
        </div>
        <label style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10, marginTop: 10, fontSize: 15 }}>
          <span style={{ flex: "1 1 180px", minWidth: 180 }}>斜め移動の角度（本家の「Custom Diagonal Movement」）</span>{/* 1702 #9 */}
          <input
            type="range"
            data-testid="fortnite-diagonal-angle"
            min={DIAGONAL_ANGLE_MIN}
            max={DIAGONAL_ANGLE_MAX}
            step={1}
            value={settings.diagonalAngleDeg}
            onChange={(e) => setMovement({ diagonalAngleDeg: Number(e.target.value) })}
            style={{ flex: "1 1 140px", minWidth: 140, accentColor: "#ffd54f", height: 28, cursor: "pointer" }}
          />
          <span style={{ width: 56, flexShrink: 0, textAlign: "right" }}>{settings.diagonalAngleDeg}°</span>
        </label>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          W+D などの斜め移動の向きを前方向からこの角度にします。既定 45°。小さくすると前寄り、大きくすると横寄りに進みます。前・後・左・右だけの移動は変わりません。
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, fontSize: 15, cursor: "pointer" }}>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
            data-testid="fortnite-turbo-building"
            checked={settings.turboBuilding}
            onChange={(e) => onChange({ ...settings, turboBuilding: e.target.checked })}
          />
          ターボ建築（長押しで連続設置。本家の「Turbo Building」と同じ既定オン）
        </label>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          オンにすると建築モードで左クリックを押し続けるだけで連続設置できます（最大20個/秒）。オフにすると1クリック1ピースになります。
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, fontSize: 15, cursor: "pointer" }}>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
            data-testid="fortnite-auto-material-change"
            checked={settings.autoMaterialChange}
            onChange={(e) => onChange({ ...settings, autoMaterialChange: e.target.checked })}
          />
          素材切れで自動で次の素材に切り替える（本家の「Auto Material Change」。既定オン）{/* 0702 #7 */}
        </label>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          オンにすると使っている素材が切れたときに在庫のある次の素材へ自動で切り替わります（木→レンガ→金属の順）。オフにすると素材切れで建築が止まります。
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, fontSize: 15, cursor: "pointer" }}>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
            data-testid="fortnite-auto-confirm-edits"
            checked={settings.autoConfirmEdits}
            onChange={(e) => onChange({ ...settings, autoConfirmEdits: e.target.checked })}
          />
          自動でエディットを確定する（本家の「Auto Confirm Edits」。既定オフ）{/* 0702 #4b */}
        </label>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          オンにするとエディットで狙ったタイルが決まった瞬間に確定します（クリック不要）。オフのときは左クリック・Gキーで確定します。
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, fontSize: 15, cursor: "pointer" }}>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
            data-testid="fortnite-confirm-edit-on-release"
            checked={settings.confirmEditOnRelease}
            onChange={(e) => onChange({ ...settings, confirmEditOnRelease: e.target.checked })}
          />
          離したときにエディットを確定する（本家の「Confirm Edit on Release」。既定オフ）{/* 0702 #4b */}
        </label>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          オンにすると左クリックを離したときに確定します（プロは全員オン）。オフのときは左クリックを押したときに確定します。自動確定がオンのときはこちらが優先されません。
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, fontSize: 15, cursor: "pointer" }}>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
            data-testid="fortnite-simple-edit"
            checked={settings.simpleEdit}
            onChange={(e) => {
              const next = { ...settings, simpleEdit: e.target.checked };
              // エンジンへ即反映する（保存だけではエンジンのキャッシュが古いままになるため）。
              setSimpleEdit(next.simpleEdit);
              onChange(next);
            }}
          />
          シンプルエディット（本家の「Simple Edit」。既定オフ）{/* K-6 */}
        </label>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          オンにすると Gキー1回押しでクロスヘア位置に応じた編集プリセットがその場で適用されます（壁の中央＝窓→ドア→全開、隅＝三角→角→全開、床＝ハーフ→クォーター→全開）。もう一度押すと次へ進み、最後の次は元に戻ります。階段は1回押しで向きが反転します。
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, fontSize: 15, cursor: "pointer" }}>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
            data-testid="fortnite-simple-build"
            checked={settings.simpleBuild}
            onChange={(e) => {
              const next = { ...settings, simpleBuild: e.target.checked };
              // エンジンへ即反映する（保存だけではエンジンのキャッシュが古いままになるため）。
              setSimpleBuild(next.simpleBuild);
              onChange(next);
            }}
          />
          シンプルビルド（本家の「Simple Build」。既定オフ）{/* K-11・20巡 */}
        </label>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          オンにすると建築の2つ目のボタンで視点方向からピースが自動で決まります（上向き＝階段、下向き＝床、もう1回下向き＝屋根、水平＝床）。壁は常に1つ目のボタンです。キーボード／マウスでは建築ボタンが直接押せるため恩恵は小さいです。
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, fontSize: 15, cursor: "pointer" }}>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
            data-testid="fortnite-disable-pre-edit"
            checked={settings.disablePreEdit}
            onChange={(e) => {
              const next = { ...settings, disablePreEdit: e.target.checked };
              // エンジンへ即反映する（保存だけではエンジンのキャッシュが古いままになるため）。
              setDisablePreEdit(next.disablePreEdit);
              onChange(next);
            }}
          />
          プリ・エディットを無効にする（本家の「Disable Pre-Edit Option」。既定オフ）{/* K-13・20巡 */}
        </label>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          オンにすると設置前のブループリント状態でタイルを選んでも、設置時に編集が反映されません。オフのとき選んだタイルが設置時にそのまま反映されます。
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, fontSize: 15, cursor: "pointer" }}>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
            data-testid="fortnite-reset-building-choice"
            checked={settings.resetBuildingChoice}
            onChange={(e) => {
              const next = { ...settings, resetBuildingChoice: e.target.checked };
              // エンジンへ即反映する（保存だけではエンジンのキャッシュが古いままになるため）。
              setResetBuildingChoice(next.resetBuildingChoice);
              onChange(next);
            }}
          />
          建築モードに入るたび壁から始める（本家の「Reset Building Choice」。既定オフ）{/* K-14・20巡 */}
        </label>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          オンにすると建築モードに入るたび選択が壁に戻ります。オフのとき前回選んだピース（床・階段・屋根）が建築モードを出入りしても残ります。
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, fontSize: 15, cursor: "pointer" }}>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
            data-testid="fortnite-open-doors-automatically"
            checked={settings.openDoorsAutomatically}
            onChange={(e) => onChange({ ...settings, openDoorsAutomatically: e.target.checked })}
          />
          ドアに近づくと自動で開く（本家の「Open doors automatically」。既定オン）{/* 0702 #8 */}
        </label>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          オンにするとドアに近づくだけで開きます。オフのときはEキーで開閉します。ボットは設定に関わらず自動で開けます。
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, fontSize: 15, cursor: "pointer" }}>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
            data-testid="fortnite-toggle-crouch"
            checked={settings.toggleCrouch}
            onChange={(e) => onChange({ ...settings, toggleCrouch: e.target.checked })}
          />
          しゃがみトグル（本家の「Toggle Crouch」。オフ＝長押しが既定）
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, fontSize: 15, cursor: "pointer" }}>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
            data-testid="fortnite-toggle-targeting"
            checked={settings.toggleTargeting}
            onChange={(e) => onChange({ ...settings, toggleTargeting: e.target.checked })}
          />
          照準トグル（本家の「Toggle Targeting」。オフ＝右クリック長押しが既定）
        </label>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          オンのときは右クリック1回ごとに照準のオン／オフが切り替わります。ゲームパッドのLT・タッチの照準ボタンも同じ方式になります。
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, fontSize: 15, cursor: "pointer" }}>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, accentColor: "#ffd54f", flexShrink: 0 }}
            data-testid="fortnite-mark-danger-when-targeting"
            checked={settings.markDangerWhenTargeting}
            onChange={(e) => onChange({ ...settings, markDangerWhenTargeting: e.target.checked })}
          />
          ADS中のマーカーを危険マーカーにする（本家の「Mark Danger When Targeting」。既定オン）
        </label>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          オンにすると照準中に置いたマーカーが赤い危険マーカーになります。オフにすると照準中でも黄色い位置マーカーのままです。
        </div>

          </>
        )}
        {tab === "mouseKeyboard" && hit("キー設定 キーバインド マップ 武器スロット keybind") && (
          <>
        {/* ---- キー変更 ---- */}
        <div style={{ fontSize: 17, fontWeight: 900, marginTop: 22, paddingTop: 14, borderTop: "1px solid rgba(255,255,255,0.2)" }}>キー設定</div>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          主・副の2つのボタンを押してからキー・マウスボタン・ホイールを押すと割り当てが変わります（1アクション2キーまで。本家と同じ）。
          主・副の「×」で割り当てを消せます（最後の1つを消すときは確認します）。ホイールは回すと「ホイール上／下」として割り当てられます（「建築エディットのリセット」への割り当てにおすすめ）。
          1〜6キーは「武器スロット 1〜5」「つるはしスロット」の行で変えられます（他のアクションには割り当てできません）。
          Esc（ポーズ）は取得のキャンセルと兼ねているため割り当てを変えられません。パッドの割り当ては今回は未対応です。
          左・右クリックは発射／照準と兼用になります。
          本家デフォルト（F＝修理、G＝建築編集、E＝使う、M＝マップなど）と違う配置は、
          ここでキーを変えることで本家に寄せられます。
        </div>
        {/* キーボードプリセット（K-5。本家の「Keyboard Binding Presets」2種）。
            選ぶとキー割り当てが一括で置き換わる。手でキーを変えると「カスタム」になる。 */}
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 12, fontSize: 15, flexWrap: "wrap" }}>
          <span>キーボードプリセット</span>
          <select
            data-testid="fortnite-keyboard-preset"
            value={detectKeyboardPreset(settings.keys)}
            onChange={(e) => {
              const preset = e.target.value as FortniteKeyboardPreset;
              if (preset !== "standard" && preset !== "oldSchool") return;
              const ok = window.confirm(
                `キーボードプリセットを「${KEYBOARD_PRESET_LABELS[preset]}」にします。現在のキー割り当てはすべて置き換わります。よろしいですか？`,
              );
              if (!ok) return;
              onChange(applyKeyboardPreset(settings, preset));
            }}
            style={{
              padding: "8px 12px",
              borderRadius: 8,
              border: "1px solid rgba(255,255,255,0.4)",
              background: "rgba(255,255,255,0.08)",
              color: "#fff",
              fontSize: 15,
              cursor: "pointer",
            }}
          >
            <option value="standard">Standard（既定）</option>
            <option value="oldSchool">Old School</option>
            {detectKeyboardPreset(settings.keys) === "custom" && (
              <option value="custom" disabled>カスタム</option>
            )}
          </select>
        </div>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          Standard は建築ボタンが移動キーの下（壁 Z・床 X・階段 C・屋根 V）。Old School は本家の元の配置（建築スロット F1〜F4、F＝修理など。つるはしはスロット6＋左クリック、素材切替は N のまま。詳しくは設定の注記を参照）。
        </div>
        {CATEGORIES.map((cat) => (
          <div key={cat} style={{ marginTop: 10 }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: "#ffd54f" }}>{cat}</div>
            {FORTNITE_ACTIONS.filter((a) => a.category === cat).map((a) => (
              <div key={a.id} style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 6 }}>
                <span style={{ flex: 1, fontSize: 15 }}>
                  {a.label}
                  {a.note && (
                    <span style={{ display: "block", fontSize: 13, color: "rgba(255,255,255,0.85)", lineHeight: 1.5 }}>
                      {a.note}
                    </span>
                  )}
                </span>
                <button
                  onClick={() => { setCapturingSlot("primary"); setCapturing(a.id); }}
                  data-testid={`fortnite-key-primary-${a.id}`}
                  style={{
                    minWidth: 110,
                    padding: "8px 14px",
                    borderRadius: 8,
                    border: capturing === a.id && capturingSlot === "primary" ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)",
                    background: capturing === a.id && capturingSlot === "primary" ? "rgba(255,213,79,0.25)" : "rgba(255,255,255,0.08)",
                    color: "#fff",
                    fontSize: 15,
                    cursor: "pointer",
                  }}
                >
                  {capturing === a.id && capturingSlot === "primary"
                    ? "キーを押してください…"
                    : settings.keys[a.id].primary
                      ? keyLabel(settings.keys[a.id].primary)
                      : "主：未割り当て"}
                </button>
                {settings.keys[a.id].primary && (
                  <button
                    onClick={() => clearBinding(a.id, "primary")}
                    data-testid={`fortnite-key-clear-primary-${a.id}`}
                    title="主割り当てを消す"
                    style={{
                      padding: "8px 10px",
                      borderRadius: 8,
                      border: "1px solid rgba(255,255,255,0.4)",
                      background: "transparent",
                      color: "#fff",
                      fontSize: 15,
                      cursor: "pointer",
                    }}
                  >
                    ×
                  </button>
                )}
                <button
                  onClick={() => { setCapturingSlot("secondary"); setCapturing(a.id); }}
                  data-testid={`fortnite-key-secondary-${a.id}`}
                  style={{
                    minWidth: 110,
                    padding: "8px 14px",
                    borderRadius: 8,
                    border: capturing === a.id && capturingSlot === "secondary" ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)",
                    background: capturing === a.id && capturingSlot === "secondary" ? "rgba(255,213,79,0.25)" : "rgba(255,255,255,0.08)",
                    color: "#fff",
                    fontSize: 15,
                    cursor: "pointer",
                  }}
                >
                  {capturing === a.id && capturingSlot === "secondary"
                    ? "キーを押してください…"
                    : settings.keys[a.id].secondary
                      ? keyLabel(settings.keys[a.id].secondary)
                      : "副：未割り当て"}
                </button>
                {settings.keys[a.id].secondary && (
                  <button
                    onClick={() => clearBinding(a.id, "secondary")}
                    data-testid={`fortnite-key-clear-secondary-${a.id}`}
                    title="副割り当てを消す"
                    style={{
                      padding: "8px 10px",
                      borderRadius: 8,
                      border: "1px solid rgba(255,255,255,0.4)",
                      background: "transparent",
                      color: "#fff",
                      fontSize: 15,
                      cursor: "pointer",
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
          </div>
        ))}

          </>
        )}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 24 }}>
          <button
            onClick={() => {
              const d = resetFortniteSettings();
              // 移動系の設定もエンジンへ即反映する（1702 #9）。
              setFortniteMovementSettings(d.forceJog, d.diagonalAngleDeg, d.sprintCancelsReloading);
              onChange(d);
              // A-24：自動アクションも既定（全てオフ）に戻して保存する。
              const a = { ...DEFAULT_AUTOMATIC_ACTIONS };
              setAutomaticActionsState(a);
              saveAutomaticActions(a);
            }}
            style={{ fontSize: 15, padding: "10px 22px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: "pointer" }}
          >
            デフォルトに戻す
          </button>
          <button
            onClick={onClose}
            style={{ fontSize: 15, fontWeight: 700, padding: "10px 26px", borderRadius: 999, border: "none", background: "#ffd54f", color: "#222", cursor: "pointer" }}
          >
            完了
          </button>
        </div>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.8)", marginTop: 12, lineHeight: 1.6 }}>
          ※ Mキー（マップ）は「マップを開く」としてキー一覧に入っています（旧注記は古かったため修正）。
        </div>
      </div>
      {/* キー競合の解決ダイアログ（K-8）。本家は1キーに1アクションしか割り当てられず、
          新しいアクションにキーを割り当てると前のアクションは未割り当てになる。 */}
      {conflictDialog && (
        <div
          data-testid="fortnite-key-conflict-dialog"
          style={{
            position: "fixed",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "rgba(0,0,0,0.6)",
            zIndex: 60,
            overflowY: "auto",
            overscrollBehavior: "contain",
            touchAction: "pan-y",
            padding: 16,
          }}
        >
          <div
            style={{
              width: "min(92vw, 460px)",
              maxHeight: "calc(100dvh - 32px)",
              overflowY: "auto",
              overscrollBehavior: "contain",
              margin: "auto",
              padding: 20,
              borderRadius: 16,
              background: "#1c2733",
              border: "1px solid rgba(255,255,255,0.25)",
              color: "#fff",
              boxShadow: "0 12px 40px rgba(0,0,0,0.5)",
            }}
          >
            <div style={{ fontSize: 17, fontWeight: 900 }}>キーが重なっています</div>
            <div style={{ fontSize: 14, marginTop: 10, lineHeight: 1.7 }}>
              「{keyLabel(conflictDialog.code)}」はすでに「
              {FORTNITE_ACTIONS.find((a) => a.id === conflictDialog.conflict)?.label ?? conflictDialog.conflict}
              」に割り当てられています。どうしますか？
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 16 }}>
              <button
                data-testid="fortnite-key-conflict-swap"
                onClick={() => resolveConflict("swap")}
                style={{ padding: "10px 14px", borderRadius: 10, border: "1px solid rgba(255,255,255,0.4)", background: "rgba(255,255,255,0.08)", color: "#fff", fontSize: 15, cursor: "pointer", textAlign: "left" }}
              >
                入れ替える（前のアクションに今のキーを渡す）
              </button>
              <button
                data-testid="fortnite-key-conflict-unbind"
                onClick={() => resolveConflict("unbind")}
                style={{ padding: "10px 14px", borderRadius: 10, border: "1px solid rgba(255,255,255,0.4)", background: "rgba(255,255,255,0.08)", color: "#fff", fontSize: 15, cursor: "pointer", textAlign: "left" }}
              >
                前の割り当てを外す（本家と同じ）
              </button>
              <button
                data-testid="fortnite-key-conflict-cancel"
                onClick={() => resolveConflict("cancel")}
                style={{ padding: "10px 14px", borderRadius: 10, border: "none", background: "#ffd54f", color: "#222", fontSize: 15, fontWeight: 700, cursor: "pointer" }}
              >
                キャンセル
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
