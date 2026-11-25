// フォートナイト設定画面（感度・反転・キー変更）。
// 操作・設定班（2026-11-25 見回り項目 (10)(11)）。
// ロビー画面・ポーズ画面から開くモーダル。保存は localStorage
//（src/lib/fortniteSettings.ts の load/save を通す）。
"use client";
import { useEffect, useState } from "react";
import {
  ADS_SENS_MAX,
  ADS_SENS_MIN,
  FORTNITE_ACTIONS,
  SENS_MAX,
  SENS_MIN,
  VOL_MAX,
  VOL_MIN,
  findKeyConflict,
  isReservedSlotKey,
  keyLabel,
  mouseButtonCode,
  resetFortniteSettings,
  type FortniteActionId,
  type FortniteSettings,
  type FortniteVolumeSettings,
} from "@/lib/fortniteSettings";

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

  const setSens = (field: "sensX" | "sensY" | "adsSensMult", v: number) => {
    onChange({ ...settings, [field]: v });
  };

  /** 音量スライダー（#18）。変えた瞬間に保存され、ゲーム側の updateSettings が
   * setVolumes() でオーディオへ即反映する。 */
  const setVolume = (field: keyof FortniteVolumeSettings, v: number) => {
    onChange({ ...settings, volume: { ...settings.volume, [field]: v } });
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
        background: "rgba(0,0,0,0.72)",
        color: "#fff",
        pointerEvents: "auto",
        overflow: "auto",
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: "min(560px, 92%)",
          maxHeight: "92%",
          overflow: "auto",
          background: "#14202e",
          borderRadius: 14,
          border: "1px solid rgba(255,255,255,0.25)",
          padding: "18px 20px",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ fontSize: 20, fontWeight: 900 }}>フォートナイト設定</div>
          <button
            onClick={onClose}
            style={{ fontSize: 14, padding: "6px 14px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: "pointer" }}
          >
            閉じる
          </button>
        </div>

        {/* ---- マウス感度 ---- */}
        <div style={{ fontSize: 15, fontWeight: 800, marginTop: 16 }}>マウス感度</div>
        {(
          [
            { field: "sensX", label: "感度 X（左右）", min: SENS_MIN, max: SENS_MAX, step: 0.05, value: settings.sensX },
            { field: "sensY", label: "感度 Y（上下）", min: SENS_MIN, max: SENS_MAX, step: 0.05, value: settings.sensY },
            { field: "adsSensMult", label: "ADS感度倍率（右クリック照準中）", min: ADS_SENS_MIN, max: ADS_SENS_MAX, step: 0.05, value: settings.adsSensMult },
          ] as const
        ).map((row) => (
          <label key={row.field} style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, fontSize: 14 }}>
            <span style={{ width: 210, flexShrink: 0 }}>{row.label}</span>
            <input
              type="range"
              min={row.min}
              max={row.max}
              step={row.step}
              value={row.value}
              onChange={(e) => setSens(row.field, Number(e.target.value))}
              style={{ flex: 1, accentColor: "#ffd54f" }}
            />
            <span style={{ width: 48, textAlign: "right" }}>{row.value.toFixed(2)}倍</span>
          </label>
        ))}
        <div style={{ display: "flex", gap: 18, marginTop: 10, fontSize: 14 }}>
          <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={settings.invertX}
              onChange={(e) => onChange({ ...settings, invertX: e.target.checked })}
            />
            X軸を反転
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={settings.invertY}
              onChange={(e) => onChange({ ...settings, invertY: e.target.checked })}
            />
            Y軸を反転
          </label>
        </div>

        {/* ---- 音量（#18） ---- */}
        <div style={{ fontSize: 15, fontWeight: 800, marginTop: 18 }}>音量</div>
        <div style={{ fontSize: 12, color: "rgba(255,255,255,0.7)", marginTop: 4, lineHeight: 1.6 }}>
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
          <label key={row.field} style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, fontSize: 14 }}>
            <span style={{ width: 210, flexShrink: 0 }}>{row.label}</span>
            <input
              type="range"
              data-testid={`fortnite-volume-${row.field}`}
              min={VOL_MIN}
              max={VOL_MAX}
              step={0.05}
              value={row.value}
              onChange={(e) => setVolume(row.field, Number(e.target.value))}
              style={{ flex: 1, accentColor: "#ffd54f" }}
            />
            <span style={{ width: 48, textAlign: "right" }}>{Math.round(row.value * 100)}%</span>
          </label>
        ))}

        {/* ---- 音の可視化（1902 #9） ---- */}
        <div style={{ fontSize: 15, fontWeight: 800, marginTop: 18 }}>音の可視化</div>
        <label style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 8, fontSize: 14, cursor: "pointer" }}>
          <input
            type="checkbox"
            data-testid="fortnite-visualize-sound-effects"
            checked={settings.visualizeSoundEffects}
            onChange={(e) => onChange({ ...settings, visualizeSoundEffects: e.target.checked })}
          />
          音の可視化（Visualize Sound Effects）
        </label>
        <div style={{ fontSize: 12, color: "rgba(255,255,255,0.7)", marginTop: 4, lineHeight: 1.6 }}>
          オンにすると足音・銃声・宝箱・ストーム警告をクロスヘア周りの方向アイコンで表示します（本家と同じ。既定オフ）。音を出せない環境でも索敵情報が分かります。
        </div>

        {/* ---- 拾得 ---- */}
        <div style={{ fontSize: 15, fontWeight: 800, marginTop: 18 }}>拾得</div>
        <label style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 8, fontSize: 14, cursor: "pointer" }}>
          <input
            type="checkbox"
            checked={settings.autoPickupWeapons}
            onChange={(e) => onChange({ ...settings, autoPickupWeapons: e.target.checked })}
          />
          武器の自動拾得（オフ＝Eキーで拾う。本家の「Auto Pick Up Weapons」と同じ既定オフ）
        </label>
        <div style={{ fontSize: 12, color: "rgba(255,255,255,0.7)", marginTop: 4, lineHeight: 1.6 }}>
          オフのときは武器だけEキーで拾い、弾薬・回復・素材は自動で拾います。満杯のときの自動交換は「同じ武器種のより高いレア度」のときだけです。
        </div>

        {/* ---- 操作（2102 #1/#2/#4） ---- */}
        <div style={{ fontSize: 15, fontWeight: 800, marginTop: 18 }}>操作</div>
        <label style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 8, fontSize: 14, cursor: "pointer" }}>
          <input
            type="checkbox"
            data-testid="fortnite-turbo-building"
            checked={settings.turboBuilding}
            onChange={(e) => onChange({ ...settings, turboBuilding: e.target.checked })}
          />
          ターボ建築（長押しで連続設置。本家の「Turbo Building」と同じ既定オン）
        </label>
        <div style={{ fontSize: 12, color: "rgba(255,255,255,0.7)", marginTop: 4, lineHeight: 1.6 }}>
          オンにすると建築モードで左クリックを押し続けるだけで連続設置できます（最大20個/秒）。オフにすると1クリック1ピースになります。
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 8, fontSize: 14, cursor: "pointer" }}>
          <input
            type="checkbox"
            data-testid="fortnite-toggle-crouch"
            checked={settings.toggleCrouch}
            onChange={(e) => onChange({ ...settings, toggleCrouch: e.target.checked })}
          />
          しゃがみトグル（本家の「Toggle Crouch」。オフ＝長押しが既定）
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 8, fontSize: 14, cursor: "pointer" }}>
          <input
            type="checkbox"
            data-testid="fortnite-toggle-targeting"
            checked={settings.toggleTargeting}
            onChange={(e) => onChange({ ...settings, toggleTargeting: e.target.checked })}
          />
          照準トグル（本家の「Toggle Targeting」。オフ＝右クリック長押しが既定）
        </label>
        <div style={{ fontSize: 12, color: "rgba(255,255,255,0.7)", marginTop: 4, lineHeight: 1.6 }}>
          オンのときは右クリック1回ごとに照準のオン／オフが切り替わります。ゲームパッドのLT・タッチの照準ボタンも同じ方式になります。
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 8, fontSize: 14, cursor: "pointer" }}>
          <input
            type="checkbox"
            data-testid="fortnite-mark-danger-when-targeting"
            checked={settings.markDangerWhenTargeting}
            onChange={(e) => onChange({ ...settings, markDangerWhenTargeting: e.target.checked })}
          />
          ADS中のマーカーを危険マーカーにする（本家の「Mark Danger When Targeting」。既定オン）
        </label>
        <div style={{ fontSize: 12, color: "rgba(255,255,255,0.7)", marginTop: 4, lineHeight: 1.6 }}>
          オンにすると照準中に置いたマーカーが赤い危険マーカーになります。オフにすると照準中でも黄色い位置マーカーのままです。
        </div>

        {/* ---- キー変更 ---- */}
        <div style={{ fontSize: 15, fontWeight: 800, marginTop: 18 }}>キー設定</div>
        <div style={{ fontSize: 12, color: "rgba(255,255,255,0.7)", marginTop: 4, lineHeight: 1.6 }}>
          行をクリックしてからキーまたはマウスボタン（左・右・中・サイド）を押すと割り当てが変わります。Escでキャンセル。
          1〜6キーは武器スロット切替（6＝つるはし）の予約キーのため割り当てできません。
          左・右クリックは発射／照準と兼用になります。
          本家デフォルト（F＝修理、G＝建築編集、E＝使う、M＝マップなど）と違う配置は、
          ここでキーを変えることで本家に寄せられます。
        </div>
        {CATEGORIES.map((cat) => (
          <div key={cat} style={{ marginTop: 10 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "#ffd54f" }}>{cat}</div>
            {FORTNITE_ACTIONS.filter((a) => a.category === cat).map((a) => (
              <div key={a.id} style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 6 }}>
                <span style={{ flex: 1, fontSize: 14 }}>
                  {a.label}
                  {a.note && (
                    <span style={{ display: "block", fontSize: 11, color: "rgba(255,255,255,0.6)", lineHeight: 1.5 }}>
                      {a.note}
                    </span>
                  )}
                </span>
                <button
                  onClick={() => setCapturing(a.id)}
                  style={{
                    minWidth: 110,
                    padding: "6px 12px",
                    borderRadius: 8,
                    border: capturing === a.id ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)",
                    background: capturing === a.id ? "rgba(255,213,79,0.25)" : "rgba(255,255,255,0.08)",
                    color: "#fff",
                    fontSize: 14,
                    cursor: "pointer",
                  }}
                >
                  {capturing === a.id ? "キーを押してください…" : keyLabel(settings.keys[a.id])}
                </button>
              </div>
            ))}
          </div>
        ))}

        <div style={{ display: "flex", gap: 10, marginTop: 20 }}>
          <button
            onClick={() => {
              const d = resetFortniteSettings();
              onChange(d);
            }}
            style={{ fontSize: 14, padding: "8px 18px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: "pointer" }}
          >
            デフォルトに戻す
          </button>
          <button
            onClick={onClose}
            style={{ fontSize: 14, fontWeight: 700, padding: "8px 22px", borderRadius: 999, border: "none", background: "#ffd54f", color: "#222", cursor: "pointer" }}
          >
            完了
          </button>
        </div>
        <div style={{ fontSize: 11, color: "rgba(255,255,255,0.55)", marginTop: 12, lineHeight: 1.6 }}>
          ※ Mキー（マップ）は、対応する機能（マップUI）がまだ無いため今回はキー一覧に入れていません。
        </div>
      </div>
    </div>
  );
}
