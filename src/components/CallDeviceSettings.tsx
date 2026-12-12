"use client";
// 2026-12-10 連続スイープ 0541 通話 #15: 通話のデバイス選択 UI。
// マイク／カメラ／スピーカーの <select> を出し、選択は localStorage
// に保存する（src/lib/callDevices.ts）。マイク／カメラは通話中なら
// onSwitchAudio / onSwitchVideo（フックの replaceTrack 経由）で即
// 切り替え、通話前なら次回の getUserMedia から使う。スピーカーは
// 常駐音声層（CallModal の RemoteAudio・VoiceResidentAudio）が
// app:call-devices-changed を受けて setSinkId で付け直す。
// 通話フロー自体は触らない：切替に失敗しても通話は続く。
import { useCallback, useEffect, useState } from "react";
import { Settings2 } from "lucide-react";
import {
  listCallDevices,
  getCallDeviceId,
  setCallDeviceId,
  type CallDeviceKind,
} from "@/lib/callDevices";

function fallbackLabel(kind: MediaDeviceKind, index: number): string {
  if (kind === "audioinput") return `マイク ${index + 1}`;
  if (kind === "audiooutput") return `スピーカー ${index + 1}`;
  return `カメラ ${index + 1}`;
}

export default function CallDeviceSettings({
  onSwitchAudio,
  onSwitchVideo,
  compact,
}: {
  /** 通話中のマイク即時切替。未指定なら保存のみ（次回取得から使う）。 */
  onSwitchAudio?: (deviceId: string) => Promise<boolean>;
  /** 通話中のカメラ即時切替。未指定なら保存のみ（次回取得から使う）。 */
  onSwitchVideo?: (deviceId: string) => Promise<boolean>;
  /** 小さいボタン表示（フローティングバー用）。 */
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [micId, setMicId] = useState<string>("");
  const [camId, setCamId] = useState<string>("");
  const [spkId, setSpkId] = useState<string>("");
  const [switchError, setSwitchError] = useState("");
  // 2026-12-11 連続スイープ 0541 通話 #1: 切替中はセレクトを無効化する。
  // フック側の switchingDeviceRef ガードだけだと、連打した2回目の選択が
  // 保存だけ進んで表示と実際のトラックが食い違うため、UI 側でも弾く。
  const [switching, setSwitching] = useState(false);

  const refresh = useCallback(async () => {
    const list = await listCallDevices();
    setDevices(list);
    setMicId(getCallDeviceId("audioinput") || "");
    setCamId(getCallDeviceId("videoinput") || "");
    setSpkId(getCallDeviceId("audiooutput") || "");
  }, []);

  useEffect(() => {
    if (!open) return;
    void refresh();
    const onChange = () => void refresh();
    navigator.mediaDevices?.addEventListener?.("devicechange", onChange);
    return () => navigator.mediaDevices?.removeEventListener?.("devicechange", onChange);
  }, [open, refresh]);

  const pick = async (
    kind: CallDeviceKind,
    deviceId: string,
    apply?: (id: string) => Promise<boolean>,
  ) => {
    // 2026-12-12 連続スイープ 2341 #24: スピーカー選択は保存＋付け直し
    // だけなので、マイク／カメラ切替中でも捨てない。従来は switching
    // ガードで無言で捨てられ、表示も保存もされなかった。
    if (switching && kind !== "audiooutput") return;
    setSwitchError("");
    setCallDeviceId(kind, deviceId || null);
    if (kind === "audioinput") setMicId(deviceId);
    if (kind === "videoinput") setCamId(deviceId);
    if (kind === "audiooutput") setSpkId(deviceId);
    // 2026-12-12 連続スイープ 通話 #8: 既定デバイス（deviceId=""）へ
    // 戻す選択も通話中の今のトラックへ反映する。フック側は空文字を
    // 保存削除として扱い、制約なし（既定デバイス）で取り直す。
    if (apply) {
      setSwitching(true);
      try {
        const ok = await apply(deviceId);
        if (!ok) setSwitchError("このデバイスに切り替えられませんでした。選択は保存しました。");
      } finally {
        setSwitching(false);
      }
    }
  };

  const byKind = (kind: MediaDeviceKind) => devices.filter((d) => d.kind === kind);
  const mics = byKind("audioinput");
  const cams = byKind("videoinput");
  const spks = byKind("audiooutput");

  return (
    <div className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={compact
          ? "w-8 h-8 rounded-full flex items-center justify-center bg-tertiary"
          : "w-10 h-10 rounded-full flex items-center justify-center bg-secondary text-white"}
        title="マイク・カメラ・スピーカーの選択"
        aria-label="デバイス選択"
        aria-expanded={open}
      >
        <Settings2 size={compact ? 14 : 17} />
      </button>
      {open && (
        <div className="absolute bottom-full mb-2 right-0 z-50 w-64 rounded-xl bg-primary border border-app shadow-2xl p-3 text-left space-y-2.5">
          <div className="text-xs font-bold">デバイス</div>
          <label className="block">
            <span className="text-[11px] text-muted">マイク</span>
            <select
              value={micId}
              disabled={switching}
              onChange={(e) => void pick("audioinput", e.target.value, onSwitchAudio)}
              className="mt-0.5 w-full rounded-lg bg-tertiary px-2 py-1.5 text-xs"
              aria-label="マイクを選択"
            >
              <option value="">既定のデバイス</option>
              {mics.map((d, i) => (
                <option key={d.deviceId} value={d.deviceId}>{d.label || fallbackLabel(d.kind, i)}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-[11px] text-muted">カメラ</span>
            <select
              value={camId}
              disabled={switching}
              onChange={(e) => void pick("videoinput", e.target.value, onSwitchVideo)}
              className="mt-0.5 w-full rounded-lg bg-tertiary px-2 py-1.5 text-xs"
              aria-label="カメラを選択"
            >
              <option value="">既定のデバイス</option>
              {cams.map((d, i) => (
                <option key={d.deviceId} value={d.deviceId}>{d.label || fallbackLabel(d.kind, i)}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-[11px] text-muted">スピーカー</span>
            <select
              value={spkId}
              onChange={(e) => void pick("audiooutput", e.target.value)}
              className="mt-0.5 w-full rounded-lg bg-tertiary px-2 py-1.5 text-xs"
              aria-label="スピーカーを選択"
            >
              <option value="">既定のデバイス</option>
              {spks.map((d, i) => (
                <option key={d.deviceId} value={d.deviceId}>{d.label || fallbackLabel(d.kind, i)}</option>
              ))}
            </select>
          </label>
          {spks.length === 0 && mics.length === 0 && (
            <div className="text-[11px] text-muted">デバイス一覧を取得できませんでした。通話を開始すると表示されます。</div>
          )}
          {switchError && <div className="text-[11px] text-red-400">{switchError}</div>}
        </div>
      )}
    </div>
  );
}
