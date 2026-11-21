// 画面共有のキャプチャ取得。映像＋システム音声を要求し、音声が取れない
// 環境（ブラウザ非対応・共有対象に音声が無い等）では映像のみにフォールバックする。
// ユーザーが共有ダイアログをキャンセルした場合は再試行しない（再プロンプトを出さない）。

export interface ScreenCapture {
  /** 取得したストリーム（映像＋取れれば音声）。 */
  stream: MediaStream;
  videoTrack: MediaStreamTrack;
  /** システム音声トラック。取れなかった場合は null（映像のみの共有になる）。 */
  audioTrack: MediaStreamTrack | null;
}

export async function captureScreen(): Promise<ScreenCapture> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
  } catch (e: any) {
    // キャンセルはそのまま失敗として返す（再プロンプトしない）。
    if (e?.name === "NotAllowedError" || e?.name === "AbortError") throw e;
    // 音声キャプチャに非対応のブラウザ等では映像のみで再試行する。
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
  }
  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error("screen capture has no video track");
  }
  return { stream, videoTrack, audioTrack: stream.getAudioTracks()[0] ?? null };
}
