"use client";
// 2026-12-10 連続スイープ 0541 通話 #15: 通話のデバイス選択 UI。
// マイク／カメラ／スピーカーの <select> を出し、選択は localStorage
// に保存する（src/lib/callDevices.ts）。マイク／カメラは通話中なら
// onSwitchAudio / onSwitchVideo（フックの replaceTrack 経由）で即
// 切り替え、通話前なら次回の getUserMedia から使う。スピーカーは
// 常駐音声層（CallModal の RemoteAudio・VoiceResidentAudio）が
// app:call-devices-changed を受けて setSinkId で付け直す。
// 通話フロー自体は触らない：切替に失敗しても通話は続く。
import { useCallback, useEffect, useRef, useState } from "react";
import { Settings2, SwitchCamera } from "lucide-react";
import {
  listCallDevices,
  dedupeCallDevices,
  getCallDeviceId,
  setCallDeviceId,
  callAudioConstraints,
  cameraFacingFromLabel,
  cameraFacingText,
  nextCameraDeviceId,
  getActiveVideoDeviceId,
  getUserMediaWithSavedMicFallback,
  type CallDeviceKind,
} from "@/lib/callDevices";

function deviceLabel(d: MediaDeviceInfo, index: number): string {
  const base = d.label || fallbackLabel(d.kind, index);
  if (d.kind !== "videoinput") return base;
  const hint = cameraFacingText(cameraFacingFromLabel(d.label));
  return hint && !base.includes(hint) ? `${hint}（${base}）` : base;
}

function fallbackLabel(kind: MediaDeviceKind, index: number): string {
  if (kind === "audioinput") return `マイク ${index + 1}`;
  if (kind === "audiooutput") return `スピーカー ${index + 1}`;
  return `カメラ ${index + 1}`;
}

export default function CallDeviceSettings({
  onSwitchAudio,
  onSwitchVideo,
  compact,
  micOnly,
  micTest,
  placement = "top",
}: {
  /** 通話中のマイク即時切替。未指定なら保存のみ（次回取得から使う）。 */
  onSwitchAudio?: (deviceId: string) => Promise<boolean>;
  /** 通話中のカメラ即時切替。未指定なら保存のみ（次回取得から使う）。 */
  onSwitchVideo?: (deviceId: string) => Promise<boolean>;
  /** 小さいボタン表示（フローティングバー用）。 */
  compact?: boolean;
  /** 2026-12-15 外部マイク対応: マイク選択だけ出す（録音・配信・今ログ用）。 */
  micOnly?: boolean;
  /** パネルを開いている間、選択中マイクの入力レベルを表示する。 */
  micTest?: boolean;
  /** パネルをボタンの上 (top) / 下 (bottom) のどちらに出すか。 */
  placement?: "top" | "bottom";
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
  const [level, setLevel] = useState(0);
  const [granting, setGranting] = useState(false);
  const testStreamRef = useRef<MediaStream | null>(null);
  const [camCount, setCamCount] = useState(0);
  // 外カメ/内カメのワンタップ切替ボタンを出すため、カメラが2台以上あるかを常時見ておく。
  useEffect(() => {
    if (micOnly || !onSwitchVideo) return;
    let alive = true;
    const count = async () => {
      const list = await listCallDevices();
      if (alive) setCamCount(list.filter((d) => d.kind === "videoinput").length);
    };
    void count();
    navigator.mediaDevices?.addEventListener?.("devicechange", count);
    return () => { alive = false; navigator.mediaDevices?.removeEventListener?.("devicechange", count); };
  }, [micOnly, onSwitchVideo]);

  const refresh = useCallback(async () => {
    const list = dedupeCallDevices(await listCallDevices());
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

  // 2026-12-15 外部マイク対応: 選択したマイクに声が入っているか
  // その場で分かるよう、パネル表示中だけ入力レベルを測る。
  // 再生はしない (エコー防止)。閉じたら即止める。
  useEffect(() => {
    if (!open || !micTest) return;
    let cancelled = false;
    let raf = 0;
    let ctx: AudioContext | null = null;
    (async () => {
      try {
        const stream = await getUserMediaWithSavedMicFallback(() =>
          navigator.mediaDevices.getUserMedia({ audio: callAudioConstraints() }),
        );
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
        testStreamRef.current = stream;
        ctx = new AudioContext();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        ctx.createMediaStreamSource(stream).connect(analyser);
        const data = new Uint8Array(analyser.fftSize);
        const tick = () => {
          if (cancelled) return;
          analyser.getByteTimeDomainData(data);
          let peak = 0;
          for (const v of data) peak = Math.max(peak, Math.abs(v - 128) / 128);
          setLevel(Math.min(1, peak * 1.6));
          raf = requestAnimationFrame(tick);
        };
        tick();
        void refresh();
      } catch {
        if (!cancelled) setSwitchError("マイクを開けませんでした。許可と接続を確認してください。");
      }
    })();
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      testStreamRef.current?.getTracks().forEach((t) => t.stop());
      testStreamRef.current = null;
      void ctx?.close().catch(() => {});
      setLevel(0);
    };
  }, [open, micTest, micId, refresh]);

  // ラベルはマイク許可がないと空で、外部マイクがどれか分からない。
  // 一度許可を取ってから一覧を読み直す。
  const grantAndRefresh = async () => {
    setGranting(true);
    setSwitchError("");
    try {
      // 2026-12-15 グループ通話調査: OS既定マイクが使えない環境でも
      // 保存済み外部マイクで許可を取れるよう、通常取得と同じ経路にする
      // (抜去時は既定へフォールバックする)。
      const stream = await getUserMediaWithSavedMicFallback(() =>
        navigator.mediaDevices.getUserMedia({ audio: callAudioConstraints() }),
      );
      stream.getTracks().forEach((t) => t.stop());
      await refresh();
    } catch {
      setSwitchError("マイクの許可が下りませんでした。ブラウザのサイト設定で許可してください。");
    } finally {
      setGranting(false);
    }
  };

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

  const flipCamera = async () => {
    if (switching || !onSwitchVideo) return;
    setSwitchError("");
    const list = dedupeCallDevices(await listCallDevices()).filter((d) => d.kind === "videoinput");
    // 2141 通話 #7: 保存IDではなく現在トラックの deviceId を基準にする
    // (既定カメラ使用時に同じカメラを選び直さない)。
    const next = nextCameraDeviceId(list, getActiveVideoDeviceId() || getCallDeviceId("videoinput"));
    if (!next) { setSwitchError("切り替えられるカメラが見つかりません。カメラの許可を確認してください。"); setOpen(true); return; }
    await pick("videoinput", next, onSwitchVideo);
  };

  const byKind = (kind: MediaDeviceKind) => devices.filter((d) => d.kind === kind);
  const mics = byKind("audioinput");
  const cams = byKind("videoinput");
  const spks = byKind("audiooutput");
  // 2026-12-15 グループ通話調査: 保存済みデバイスが抜去されて一覧に
  // 無いと、select は先頭の「既定のデバイス」を表示するのに実際は
  // 保存IDが残り、表示と実態が食い違った。接続されていない選択を
  // 明示する行を足す (再接続すればそのまま使えるよう保存は消さない)。
  const missingOption = (selectedId: string, list: MediaDeviceInfo[]) =>
    selectedId && list.length > 0 && !list.some((d) => d.deviceId === selectedId) ? (
      <option value={selectedId}>選択中のデバイス（接続されていません）</option>
    ) : null;

  return (
    <div className="relative shrink-0 inline-flex items-center gap-1.5">
      {!micOnly && onSwitchVideo && camCount >= 2 && (
        <button
          type="button"
          onClick={() => void flipCamera()}
          disabled={switching}
          className={compact
            ? "w-8 h-8 rounded-full flex items-center justify-center bg-tertiary disabled:opacity-50"
            : "w-10 h-10 rounded-full flex items-center justify-center bg-secondary text-white disabled:opacity-50"}
          title="外カメ／内カメを切り替え"
          aria-label="外カメと内カメを切り替える"
        >
          <SwitchCamera size={compact ? 14 : 17} />
        </button>
      )}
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
        <div className={`absolute ${placement === "bottom" ? "top-full mt-2" : "bottom-full mb-2"} right-0 z-50 w-64 rounded-xl bg-primary border border-app shadow-2xl p-3 text-left space-y-2.5`}>
          <div className="text-xs font-bold">{micOnly ? "マイク" : "デバイス"}</div>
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
              {missingOption(micId, mics)}
              {mics.map((d, i) => (
                <option key={d.deviceId} value={d.deviceId}>{d.label || fallbackLabel(d.kind, i)}</option>
              ))}
            </select>
          </label>
          {!micOnly && <label className="block">
            <span className="text-[11px] text-muted">カメラ</span>
            <select
              value={camId}
              disabled={switching}
              onChange={(e) => void pick("videoinput", e.target.value, onSwitchVideo)}
              className="mt-0.5 w-full rounded-lg bg-tertiary px-2 py-1.5 text-xs"
              aria-label="カメラを選択"
            >
              <option value="">既定のデバイス</option>
              {missingOption(camId, cams)}
              {cams.map((d, i) => (
                <option key={d.deviceId} value={d.deviceId}>{deviceLabel(d, i)}</option>
              ))}
            </select>
          </label>}
          {!micOnly && <label className="block">
            <span className="text-[11px] text-muted">スピーカー</span>
            <select
              value={spkId}
              onChange={(e) => void pick("audiooutput", e.target.value)}
              className="mt-0.5 w-full rounded-lg bg-tertiary px-2 py-1.5 text-xs"
              aria-label="スピーカーを選択"
            >
              <option value="">既定のデバイス</option>
              {missingOption(spkId, spks)}
              {spks.map((d, i) => (
                <option key={d.deviceId} value={d.deviceId}>{d.label || fallbackLabel(d.kind, i)}</option>
              ))}
            </select>
          </label>}
          {micTest && (
            <div>
              <div className="text-[11px] text-muted">入力レベル（声を出して動けばOK）</div>
              <div className="mt-1 h-2 overflow-hidden rounded-full bg-tertiary">
                <div className="h-full rounded-full bg-emerald-400 transition-[width] duration-75" style={{ width: `${Math.round(level * 100)}%` }} />
              </div>
            </div>
          )}
          {mics.length > 0 && mics.every((d) => !d.label) && (
            <button type="button" disabled={granting} onClick={() => void grantAndRefresh()} className="w-full rounded-lg bg-tertiary px-2 py-1.5 text-xs disabled:opacity-50">
              {granting ? "許可を確認中…" : "マイク名を表示する（許可が必要）"}
            </button>
          )}
          {spks.length === 0 && mics.length === 0 && (
            <div>
              <div className="text-[11px] text-muted">デバイス一覧を取得できませんでした。マイクを許可すると表示されます。</div>
              <button type="button" disabled={granting} onClick={() => void grantAndRefresh()} className="mt-1 w-full rounded-lg bg-tertiary px-2 py-1.5 text-xs disabled:opacity-50">
                {granting ? "許可を確認中…" : "マイクを許可して一覧を表示"}
              </button>
            </div>
          )}
          {switchError && <div className="text-[11px] text-red-400">{switchError}</div>}
        </div>
      )}
    </div>
  );
}
