// MV (ミュージックビデオ) の対応表。/music の曲ごとに MV を観られるようにする。
// YouTube は学校の PC でブロックされるため、公式 MV をダウンロードして
// Google ドライブ (専用フォルダ xcord-mv) に置き、そこから流す。
// 映像は 480p (854x480) H.264 + AAC 128kbps、再エンコードなし。
// 第1弾は 10曲。全部の曲 (142曲) を少しずつ追加していく (バッチ2以降はここに追記するだけ)。
export interface MvEntry {
  /** 曲 ID (musicLibrary.ts と同じ)。 */
  songId: string;
  /** Google ドライブのファイル ID。空のときは未公開 (MV ボタンも出ない)。 */
  driveFileId: string;
  /** 表示用タイトル。 */
  title: string;
  /** 表示用アーティスト名。 */
  artist: string;
  /** MV の長さ (秒)。 */
  durationSec: number;
}

/**
 * 再生方法。
 * "preview" (既定): Google の正式な方法であるプレビュー iframe。
 * "direct": 直リンク (uc?export=download) をネイティブ <video> で流す。
 * 直リンクは混雑時に「ダウンロード上限を超えた」で止まることがあるため、
 * 未認証での実測で直リンクの方が安定すると確認できた場合のみ "direct" にする。
 */
export const MV_PLAYBACK: "preview" | "direct" = "preview";

/** ドライブの専用フォルダ名 (アップロード先)。 */
export const MV_DRIVE_FOLDER = "xcord-mv";

export const MV_ENTRIES: MvEntry[] = [
  { songId: "ive-looks-can-kill", driveFileId: "", title: "Looks Can Kill", artist: "IVE", durationSec: 242 },
  { songId: "newjeans-how-sweet", driveFileId: "", title: "How Sweet", artist: "NewJeans", durationSec: 243 },
  { songId: "h2h-iconic-heart", driveFileId: "", title: "ICONIC HEART", artist: "Hearts2Hearts", durationSec: 233 },
  { songId: "illit-magnetic", driveFileId: "", title: "Magnetic", artist: "ILLIT", durationSec: 188 },
  { songId: "aespa-supernova", driveFileId: "", title: "Supernova", artist: "aespa", durationSec: 193 },
  { songId: "aespa-whiplash", driveFileId: "", title: "Whiplash", artist: "aespa", durationSec: 191 },
  { songId: "twice-cheer-up", driveFileId: "", title: "CHEER UP", artist: "TWICE", durationSec: 241 },
  { songId: "twice-tt", driveFileId: "", title: "TT", artist: "TWICE", durationSec: 254 },
  { songId: "ive-after-like", driveFileId: "", title: "After LIKE", artist: "IVE", durationSec: 181 },
  { songId: "newjeans-ditto", driveFileId: "", title: "Ditto", artist: "NewJeans", durationSec: 277 },
];

/** エントリーから再生 URL を作る (URL の組み立てはこの1箇所に集約)。 */
export function getMvUrl(entry: MvEntry): string | null {
  if (!entry.driveFileId) return null;
  if (MV_PLAYBACK === "direct") {
    return `https://drive.google.com/uc?export=download&id=${entry.driveFileId}`;
  }
  return `https://drive.google.com/file/d/${entry.driveFileId}/preview`;
}

/** 曲 ID から MV の対応表を引く。MV が無い曲は undefined。 */
export function getMvEntry(songId: string | null | undefined): MvEntry | undefined {
  if (!songId) return undefined;
  return MV_ENTRIES.find((e) => e.songId === songId);
}

/** その曲の MV が観られるか (対応表にあり、ドライブのファイル ID が入っている)。 */
export function hasMv(songId: string | null | undefined): boolean {
  const entry = getMvEntry(songId);
  return !!entry && entry.driveFileId !== "";
}
