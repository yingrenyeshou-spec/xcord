"use client";
// リズムゲームの背景 MV (プレイ画面で MV を背景再生する)。
// MV がある曲だけ、映像だけを流す (音声は出さない。リズムゲームの音源が主)。
// 再生位置は楽曲の <audio> に合わせる (RhythmGame.tsx の rAF ループが
// ずれを補正する)。設定は localStorage に保存し、既定は ON。
// MV とアルバム音源は同じ録音だが編集が違うため、映像の時刻は
// 楽曲の時刻 + MV_OFFSET_SEC (曲ごとの開始オフセット) に合わせる。
// オフセットは 2026-11-20 に MV 版とアルバム版の音声を RMS エンベロープの
// 相互相関で実測した (例: ICONIC HEART は MV の 33.25 秒から曲が始まる)。
// 曲中でオフセットが変わる曲 (Magnetic は +0.7s → +10.55s) もあり、
// 単一オフセットでは曲の後半は数秒ずれる。背景の飾りとしては許容範囲。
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

/**
 * MV 版の曲開始オフセット (秒)。映像の時刻 = 楽曲の時刻 + この値。
 * MV はアルバム音源より長いイントロを持つことが多く (MV の尺は
 * アルバムより 2〜91 秒長い)、オフセットなしでは映像が曲の
 * イントロ部分を映したままになってしまう。2026-11-20 に MV 版と
 * アルバム版の音声を RMS エンベロープの相互相関で実測した値。
 * 載っていない曲は 0 (MV とアルバムの開始がほぼ同じ)。
 * 注意: 曲中でオフセットが変わる曲もある (Magnetic は開始 +0.7s
 * だが 130 秒付近で +10.55s、Supernova は +2.35s → +4.35s)。
 * 単一オフセットでは後半は数秒ずれるが、背景の飾りとしては許容する。
 */
export const MV_OFFSET_SEC: Record<string, number> = {
  "aespa-armageddon": 6.85,
  "aespa-drama": 6.05,
  "aespa-next-level": 8.0,
  "aespa-supernova": 2.35,
  "h2h-focus": 1.75,
  "h2h-iconic-heart": 33.25,
  "h2h-the-chase": 1.6,
  "illit-cherish": 12.0,
  "illit-magnetic": 0.7,
  "ive-baddie": 10.45,
  "ive-looks-can-kill": 13.9,
  "lessera-antifragile": 18.2,
  "lessera-easy": 20.65,
  "lessera-fearless": 0.25,
  // newjeans-attention は 69.45s。開始オフセット測定の探索窓は 60s まで
  // しかないため、区間別照合で確定した値 (区間 7/17 が +69.45s で一致)。
  "newjeans-attention": 69.45,
  "newjeans-ditto": 0.3,
  "newjeans-how-sweet": 11.9,
  "newjeans-super-shy": 41.35,
  "twice-cheer-up": 12.35,
  "twice-tt": 27.1,
  "twice-what-is-love": 3.65,
};

/** 曲の MV 開始オフセット (秒)。表に無い曲は 0。 */
export function mvOffsetSec(mvSongId: string): number {
  return MV_OFFSET_SEC[mvSongId] ?? 0;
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
 * 2026-11-20 変更: 40ms → 80ms、かつ BG_MV_HEAVY_WINDOWS 回連続で
 * 超えたときだけ止める。40ms/1 回では学校の低スペック PC で開始
 * 数秒で止まってしまい「背景が出ない」になった (ごみ PC ではゲーム
 * 自体が 25fps 前後で動くため)。80ms (12.5fps 相当) が 2 回連続なら
 * ゲーム自体がほぼ動いていないので、そのときだけ止める。
 * 判定は音 (audio.currentTime) から取るため、描画が重くても判定自体は
 * 正確だが、ノーツの動きがカクつくと叩きにくいので映像を止める。 */
export const BG_MV_HEAVY_FRAME_MS = 80;
export const BG_MV_HEAVY_FRAMES = 60;
/** 重さで止めるまでに必要な連続した重い窓の回数。 */
export const BG_MV_HEAVY_WINDOWS = 2;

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
      crossOrigin="anonymous"
      muted
      playsInline
      preload="auto"
      loop
      disablePictureInPicture
      aria-hidden="true"
      tabIndex={-1}
      className="pointer-events-none absolute inset-0 h-full w-full object-cover"
      onError={onError}
    />
  );
}
