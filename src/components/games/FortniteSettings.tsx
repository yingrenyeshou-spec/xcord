// フォートナイト設定画面（感度・反転・キー変更）。
// 操作・設定班（2026-11-25 見回り項目 (10)(11)）。
// ロビー画面・ポーズ画面から開くモーダル。保存は localStorage
//（src/lib/fortniteSettings.ts の load/save を通す）。
"use client";
import { useEffect, useState } from "react";
import {
  ADS_SENS_MAX,
  ADS_SENS_MIN,
  DEFAULT_FORTNITE_SETTINGS,
  DIAGONAL_ANGLE_MAX,
  DIAGONAL_ANGLE_MIN,
  SCOPE_SENS_MAX,
  SCOPE_SENS_MIN,
  FORTNITE_ACTIONS,
  SENS_MAX,
  SENS_MIN,
  VOL_MAX,
  VOL_MIN,
  findKeyConflict,
  isReservedSlotKey,
  keyLabel,
  mouseButtonCode,
  pxPerFullTurn,
  resetFortniteSettings,
  type FortniteActionId,
  type FortniteSettings,
  type FortniteVolumeSettings,
} from "@/lib/fortniteSettings";
/**
 * 移動系の設定のエンジンへの即反映（1702 #9 Force Jog・Custom Diagonal
 * Movement）。設定画面で変えた瞬間にエンジンのキャッシュへ送る。
 * FortniteGame.tsx は編集禁止のため、設定画面側からエンジンへ直接送る。
 * 保存（localStorage）自体は onChange → 親の updateSettings が行う。
 */
import { setFortniteMovementSettings } from "@/lib/fortniteEngine";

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

  // キー取得中は window の keydown / mousedown を奪い、押されたキー・
  // マウスボタンを割り当てる（1102 #11）。
  // Esc は取得のキャンセル（ポーズのデフォルトキーでもあるため割り当てない）。
  useEffect(() => {
    if (!open || capturing == null) return;
    const applyCode = (code: string) => {
      if (isReservedSlotKey(code)) {
        window.alert(
          `「${keyLabel(code)}」は武器スロット切替（1〜6キー）で使われているため割り当てできません。`,
        );
        return;
      }
      const conflict = findKeyConflict(settings.keys, code, capturing);
      const apply = (nextKeys: FortniteSettings["keys"]) => {
        onChange({ ...settings, keys: nextKeys });
        setCapturing(null);
      };
      if (conflict) {
        const other = FORTNITE_ACTIONS.find((a) => a.id === conflict);
        const ok = window.confirm(
          `「${keyLabel(code)}」はすでに「${other?.label ?? conflict}」に割り当てられています。入れ替えますか？`,
        );
        if (!ok) return;
        // 入れ替え：相手アクションには今のキーを渡す。
        const nextKeys = { ...settings.keys };
        nextKeys[conflict] = settings.keys[capturing];
        nextKeys[capturing] = code;
        apply(nextKeys);
        return;
      }
      apply({ ...settings.keys, [capturing]: code });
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
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("mousedown", onMouseDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("mousedown", onMouseDown, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, capturing]);

  if (!open) return null;

  const setSens = (field: "sensX" | "sensY" | "adsSensMult" | "scopeSensMult", v: number) => {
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
    patch: Partial<Pick<FortniteSettings, "forceJog" | "diagonalAngleDeg">>,
  ) => {
    const next = { ...settings, ...patch };
    setFortniteMovementSettings(next.forceJog, next.diagonalAngleDeg);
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
          <div style={{ fontSize: 22, fontWeight: 900 }}>フォートナイト設定</div>
          <button
            onClick={onClose}
            style={{ fontSize: 15, padding: "8px 18px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: "pointer" }}
          >
            閉じる
          </button>
        </div>

        {/* ---- マウス感度 ---- */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 22, paddingTop: 14, borderTop: "1px solid rgba(255,255,255,0.2)" }}>
          <div style={{ fontSize: 17, fontWeight: 900 }}>マウス感度</div>
          {/* 感度だけリセット（2026-11-26 マウスC）。キー配置・音量は変えない。
              スコープ感度は 0702 修正ラウンドの担当のため、ここでは触らない
              （下の「デフォルトに戻す」は全体リセットで従来通り対象）。 */}
          <button
            type="button"
            data-testid="fortnite-reset-sens"
            onClick={() =>
              onChange({
                ...settings,
                sensX: DEFAULT_FORTNITE_SETTINGS.sensX,
                sensY: DEFAULT_FORTNITE_SETTINGS.sensY,
                adsSensMult: DEFAULT_FORTNITE_SETTINGS.adsSensMult,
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
              step={0.05}
              value={row.value}
              onChange={(e) => setVolume(row.field, Number(e.target.value))}
              style={{ flex: "1 1 140px", minWidth: 140, accentColor: "#ffd54f", height: 28, cursor: "pointer" }}
            />
            <span style={{ width: 48, flexShrink: 0, textAlign: "right" }}>{Math.round(row.value * 100)}%</span>
          </label>
        ))}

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

        {/* ---- キー変更 ---- */}
        <div style={{ fontSize: 17, fontWeight: 900, marginTop: 22, paddingTop: 14, borderTop: "1px solid rgba(255,255,255,0.2)" }}>キー設定</div>
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.88)", marginTop: 4, lineHeight: 1.6 }}>
          行をクリックしてからキーまたはマウスボタン（左・右・中・サイド）を押すと割り当てが変わります。Escでキャンセル。
          1〜6キーは武器スロット切替（6＝つるはし）の予約キーのため割り当てできません。
          左・右クリックは発射／照準と兼用になります。
          本家デフォルト（F＝修理、G＝建築編集、E＝使う、M＝マップなど）と違う配置は、
          ここでキーを変えることで本家に寄せられます。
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
                  onClick={() => setCapturing(a.id)}
                  style={{
                    minWidth: 120,
                    padding: "8px 14px",
                    borderRadius: 8,
                    border: capturing === a.id ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)",
                    background: capturing === a.id ? "rgba(255,213,79,0.25)" : "rgba(255,255,255,0.08)",
                    color: "#fff",
                    fontSize: 15,
                    cursor: "pointer",
                  }}
                >
                  {capturing === a.id ? "キーを押してください…" : keyLabel(settings.keys[a.id])}
                </button>
              </div>
            ))}
          </div>
        ))}

        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 24 }}>
          <button
            onClick={() => {
              const d = resetFortniteSettings();
              // 移動系の設定もエンジンへ即反映する（1702 #9）。
              setFortniteMovementSettings(d.forceJog, d.diagonalAngleDeg);
              onChange(d);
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
          ※ Mキー（マップ）は、対応する機能（マップUI）がまだ無いため今回はキー一覧に入れていません。
        </div>
      </div>
    </div>
  );
}
