"use client";
// リズムゲームの背景 MV (プレイ画面で MV を背景再生する)。
// MV がある曲だけ、映像だけを流す (音声は出さない。リズムゲームの音源が主)。
// 再生位置は楽曲の <audio> に合わせる (RhythmGame.tsx の rAF ループが
// ずれを補正する)。設定は localStorage に保存し、既定は ON。
// 依存なし・Node でも動く (load/save・shouldSeekVideo の単体テスト用)。

/**
 * リズムゲームの曲 ID を mvLibrary の曲 ID に変換する。
 * リズムの曲 ID は ILLIT だけ素の ID ("magnetic") で、他は "aespa-supernova" のように
 * グループ接頭辞つき。mvLibrary (musicLibrary と同じ) は全曲接頭辞つき
 * ("illit-magnetic") のため、接頭辞がなければ group を付ける。
 * mvLibrary.ts には触らない (この変換はリズムゲーム側の ID の違いが原因)。
 */
export function rhythmMvSongId(songId: string, group: string): string {
  return songId.startsWith(`${group}-`) ? songId : `${group}-${songId}`;
}

/** 背景 MV のオン/オフの localStorage キー。 */
export const RHYTHM_BG_MV_KEY = "xcord:rhythm:bg-mv";

/** 背景 MV のオン/オフを読む。既定は ON (true)。壊れていたら ON。 */
export function loadRhythmBgMvEnabled(): boolean {
  try {
    if (typeof localStorage === "undefined") return true;
    const v = localStorage.getItem(RHYTHM_BG_MV_KEY);
    if (v === null) return true;
    return v !== "0" && v !== "false";
  } catch {
    return true;
  }
}

/** 背景 MV のオン/オフを保存する。 */
export function saveRhythmBgMvEnabled(enabled: boolean): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(RHYTHM_BG_MV_KEY, enabled ? "1" : "0");
  } catch {
    /* 保存できなくても進む */
  }
}

/** 映像と楽曲のずれ (秒)。これ以上ずれたらシークで合わせ直す。
 * 0.15 秒ならノーツの見た目 (PERFECT ±40ms) には影響しない範囲で、
 * 頻繁なシークによるカクつきも起きない。 */
export const BG_MV_DRIFT_MAX_SEC = 0.15;

/** 映像の再生位置を楽曲に合わせ直すべきか (純粋関数。単体テスト用)。
 * 映像が止まっている・終わっている・時刻が読めないときは false
 * (呼び出し側が play() で再開する)。 */
export function shouldSeekVideo(
  videoTimeSec: number,
  audioTimeSec: number,
  videoPaused: boolean,
  videoEnded: boolean,
  thresholdSec: number = BG_MV_DRIFT_MAX_SEC,
): boolean {
  if (videoPaused || videoEnded) return false;
  if (!Number.isFinite(videoTimeSec) || !Number.isFinite(audioTimeSec)) return false;
  return Math.abs(videoTimeSec - audioTimeSec) > thresholdSec;
}

/** 背景 MV が重いとみなす平均フレーム時間 (ms)。60fps なら約 16.7ms。
 * 40ms (25fps 相当) を 60 フレーム (約 1.5〜3 秒) 続けたら重いとみなす。
 * 判定は音 (audio.currentTime) から取るため、描画が重くても判定自体は
 * 正確だが、ノーツの動きがカクつくと叩きにくいので映像を止める。 */
export const BG_MV_HEAVY_FRAME_MS = 40;
export const BG_MV_HEAVY_FRAMES = 60;

/** 背景 MV の <video>。プレイフィールドの背面に敷く。
 * 音声は出さない (muted)。iOS でもインライン再生する (playsInline)。
 * 再生位置の同期・ポーズ/再開は RhythmGame.tsx 側が videoRef 経由で行う。
 * 読み込みに失敗したら onError が呼ばれる (呼び出し側は通常背景に
 * フォールバックする。ドライブの上限ロック等で読めない場合があるため)。 */
export default function RhythmBgMv({
  videoRef,
  src,
  active,
  onError,
}: {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  /** MV の直リンク (getMvUrl)。null のときは表示しない。 */
  src: string | null;
  /** false のときは表示しない (MV がない曲・設定 OFF・読み込み失敗時)。 */
  active: boolean;
  onError?: () => void;
}) {
  if (!active || !src) return null;
  return (
    <video
      ref={videoRef}
      src={src}
      muted
      playsInline
      preload="auto"
      disablePictureInPicture
      aria-hidden="true"
      tabIndex={-1}
      className="pointer-events-none absolute inset-0 h-full w-full object-cover"
      onError={onError}
    />
  );
}
