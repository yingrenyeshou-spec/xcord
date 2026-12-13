"use client";
import { useEffect, useRef, useState } from "react";
import { Mic, Send, Trash2, Loader2 } from "lucide-react";
import { uploadAttachments } from "@/lib/upload";

// ボイスメッセージ (WhatsApp / Telegram 風の録音メッセージ)。
// MediaRecorder で録音し、/api/upload へ送って返ってきた音声 URL を
// onRecorded へ渡す。呼び出し側はそれをメッセージの images 配列へ
// 追加するだけ (API の変更は不要。メッセージの images は URL だけを
// 保存するため、音声 URL もそのまま送れる)。
// URL には #voice フラグメントを付ける。/api/upload はファイル名を
// {userId}-{ts}.{ext} に書き換えるため録音ファイルの名前は URL に
// 残らず、.webm は動画 (video/webm) と区別がつかない。getAttachmentKind
// はこのフラグメントで音声だと判定する。フラグメントはサーバーへ
// 送られないので再生には影響しない。
export const VOICE_MESSAGE_MAX_SECONDS = 120;

type UploadFolder = "posts" | "avatars" | "dm" | "channels" | "emojis" | "stories" | "servers";

function pickMimeType(): string | undefined {
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/ogg", "audio/mp4"];
  if (typeof MediaRecorder === "undefined") return undefined;
  for (const c of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(c)) return c;
    } catch {
      // isTypeSupported が例外を投げる環境では無視して次へ
    }
  }
  return undefined;
}

function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export default function VoiceMessageRecorder({
  folder = "posts",
  onRecorded,
  disabled = false,
  className = "chat-composer-icon-btn",
  generationRef,
  resetKey,
}: {
  folder?: UploadFolder;
  onRecorded: (url: string) => void;
  disabled?: boolean;
  className?: string;
  // 2026-11-24 1341 #5: 送信世代カウンタ (呼び出し側の sendGenerationRef)。
  // 録音開始時の世代を覚え、送信後にアップロードが完了した録音の
  // onRecorded を破棄する。未指定なら従来どおり常に onRecorded を呼ぶ。
  generationRef?: { current: number };
  // 2026-12-04 1341 #4: 会話切替キー (DM 画面は otherId を渡す)。変わったら
  // 録音中のものは破棄する。アンマウント時の stop() だけでは onstop 経由の
  // finishUpload が走り、切替先の添付に URL が入ってしまうため。
  resetKey?: string;
}) {
  const [recording, setRecording] = useState(false);
  // 2026-12-13 連続スイープ 0541 #29: マイク許可待ち (getUserMedia)
  // の最中かどうか。待ちの間に会話切替／アンマウントしたら、
  // 許可が下りても録音を開始しない (切替先で録音開始・マイク
  // 開きっぱなしになるため)。startAttemptRef はその世代番号。
  const [starting, setStarting] = useState(false);
  const startingRef = useRef(false);
  const startAttemptRef = useRef(0);
  const mountedRef = useRef(true);
  const [seconds, setSeconds] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const secondsRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelRef = useRef(false);
  // 2026-11-24 1341 #5: 録音開始時に見た送信世代。finishUpload 完了時に
  // 世代が進んでいたら、その録音は送信済みメッセージの前のものとして破棄する。
  const recordingGenerationRef = useRef(0);

  const stopStream = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  };
  const clearTimer = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };
  const showError = (message: string) => {
    setError(message);
    if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
    errorTimerRef.current = setTimeout(() => setError(null), 5000);
  };

  // 2026-12-04 1341 #4: resetKey (会話切替) が変わったら録音中のものを
  // 破棄する。cancelRef を立ててから stop するため、onstop 経由の
  // finishUpload は冒頭で return し、切替先へ URL が渡らない。
  const prevResetKeyRef = useRef(resetKey);
  useEffect(() => {
    if (prevResetKeyRef.current === resetKey) return;
    prevResetKeyRef.current = resetKey;
    // 許可待ち中の開始要求を無効化する (下りた stream は開始側で止める)。
    startAttemptRef.current += 1;
    startingRef.current = false;
    setStarting(false);
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      cancelRef.current = true;
      clearTimer();
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // すでに停止済み
      }
      chunksRef.current = [];
      stopStream();
      setRecording(false);
    } else if (uploading) {
      // アップロード中のものも破棄する (完了後の onRecorded を抑止)。
      cancelRef.current = true;
    }
  }, [resetKey, uploading]);

  // アンマウント時に録音中なら破棄する。
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      startAttemptRef.current += 1;
      cancelRef.current = true;
      clearTimer();
      if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // すでに停止済み
        }
      }
      stopStream();
    };
  }, []);

  const finishUpload = async () => {
    clearTimer();
    stopStream();
    setRecording(false);
    if (cancelRef.current) return;
    const chunks = chunksRef.current;
    if (chunks.length === 0) return;
    const mimeType = mediaRecorderRef.current?.mimeType || "audio/webm";
    const blob = new Blob(chunks, { type: mimeType });
    if (blob.size === 0) return;
    const ext = mimeType.includes("mp4") ? "m4a" : mimeType.includes("ogg") ? "ogg" : "webm";
    const file = new File([blob], `voice-${Date.now()}.${ext}`, { type: mimeType });
    setUploading(true);
    try {
      const { urls, errors } = await uploadAttachments([file], folder, 1);
      // 2026-12-04 1341 #4: アップロード中に会話切替で破棄されていたら
      // URL を渡さない (開始時のチェックだけでは飛行中の分を止められない)。
      if (cancelRef.current) return;
      if (urls.length > 0) {
        // 2026-11-24 1341 #5: 録音開始後に送信が行われていたら (世代が進んで
        // いたら)、この音声 URL は次のメッセージの添付にしない。アップロード
        // 自体は完了しているが、URL を渡さなければ添付として残らない。
        if (generationRef && generationRef.current !== recordingGenerationRef.current) return;
        onRecorded(`${urls[0]}#voice`);
      } else {
        showError(errors[0] || "アップロードできませんでした");
      }
    } catch (e) {
      showError(e instanceof Error ? e.message : "アップロードに失敗しました");
    } finally {
      setUploading(false);
    }
  };

  const startRecording = async () => {
    if (recording || uploading || startingRef.current || disabled) return;
    setError(null);
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      showError("このブラウザーは音声録音に対応していません");
      return;
    }
    startingRef.current = true;
    setStarting(true);
    const attempt = ++startAttemptRef.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      // 許可待ちの間に会話切替／アンマウントしていたら開始しない。
      // 取得した stream はここで止め、マイクを開いたままにしない。
      if (attempt !== startAttemptRef.current || !mountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;
      chunksRef.current = [];
      cancelRef.current = false;
      // 2026-11-24 1341 #5: 録音開始時の送信世代を覚える。
      recordingGenerationRef.current = generationRef?.current ?? 0;
      const mimeType = pickMimeType();
      const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      mediaRecorderRef.current = rec;
      rec.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };
      rec.onstop = () => {
        void finishUpload();
      };
      rec.start(250);
      secondsRef.current = 0;
      setSeconds(0);
      setRecording(true);
      timerRef.current = setInterval(() => {
        secondsRef.current += 1;
        setSeconds(secondsRef.current);
        if (secondsRef.current >= VOICE_MESSAGE_MAX_SECONDS) {
          // 上限 120 秒で自動停止する (送信はしない。送信ボタンで送る)。
          if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
            mediaRecorderRef.current.stop();
          }
        }
      }, 1000);
    } catch {
      // 切替／アンマウント後に下りた拒否は切替先に表示しない。
      if (attempt === startAttemptRef.current && mountedRef.current) {
        showError("マイクが使えませんでした（許可を確認してください）");
        stopStream();
      }
    } finally {
      if (attempt === startAttemptRef.current) {
        startingRef.current = false;
        if (mountedRef.current) setStarting(false);
      }
    }
  };

  // 2026-11-24 0541 #3: 停止ボタンは送信しないのに、従来の文言は
  // 送信すると読めた。自動送信への変更は挙動が大きいため、今回は
  // 文言だけ「録音を止める」に改める (title / aria-label も統一)。
  const stopRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }
  };

  const cancelRecording = () => {
    cancelRef.current = true;
    clearTimer();
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }
    chunksRef.current = [];
    stopStream();
    setRecording(false);
  };

  const progress = Math.min(100, (seconds / VOICE_MESSAGE_MAX_SECONDS) * 100);

  return (
    <>
      {recording && (
        <div className="absolute inset-x-2 bottom-full z-30 mb-2 rounded-2xl bg-red-500/95 text-white shadow-lg px-3 py-2">
          <div className="flex items-center gap-2">
            <span className="relative flex h-2.5 w-2.5 shrink-0">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-white opacity-75" />
              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-white" />
            </span>
            <span className="text-sm font-bold tabular-nums">
              {formatTime(seconds)} / {formatTime(VOICE_MESSAGE_MAX_SECONDS)}
            </span>
            <span className="flex-1 text-xs text-white/80">録音中…</span>
            <button type="button" onClick={cancelRecording} className="p-1.5 rounded-full hover:bg-white/20" title="破棄する" aria-label="録音を破棄">
              <Trash2 size={16} />
            </button>
            <button type="button" onClick={stopRecording} className="p-1.5 rounded-full bg-white text-red-500 hover:bg-white/90" title="録音を止める" aria-label="録音を止める">
              <Send size={16} />
            </button>
          </div>
          <div className="mt-1.5 h-1 rounded-full bg-white/30 overflow-hidden">
            <div className="h-full bg-white rounded-full" style={{ width: `${progress}%` }} />
          </div>
        </div>
      )}
      {error && !recording && (
        <div className="absolute inset-x-2 bottom-full z-30 mb-2 rounded-2xl bg-red-500/95 text-white shadow-lg px-3 py-2 text-xs">{error}</div>
      )}
      <button
        type="button"
        onClick={startRecording}
        disabled={disabled || uploading || starting}
        className={`${className} disabled:opacity-40`}
        title="ボイスメッセージを録音"
        aria-label="ボイスメッセージを録音"
      >
        {uploading || starting ? <Loader2 size={18} className="animate-spin" /> : <Mic size={18} />}
      </button>
    </>
  );
}
