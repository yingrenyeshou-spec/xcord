// MV (ミュージックビデオ) の対応表。/music の曲ごとに MV を観られるようにする。
// YouTube は学校の PC でブロックされるため、公式 MV をダウンロードして
// Google ドライブ (専用フォルダ xcord-mv) に置き、そこから流す。
// 映像は 480p (854x480) H.264 + AAC 128kbps、再エンコードなし。
// 第1弾は 10曲。全部の曲 (142曲) を少しずつ追加していく (バッチ2以降はここに追記するだけ)。
// 第2弾 (2026-11-20) で 10曲追加し、合計 20曲。
// 第3弾 (2026-11-20) で 10曲追加し、合計 30曲。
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
 * "preview": Google の正式な方法であるプレビュー iframe。
 * "direct" (現在): 直リンク (uc?export=download) をネイティブ <video> で流す。
 * 2026-11-20 未認証で実測: 10曲すべて直リンクで 206 Partial Content / video/mp4 が返った。
 * プレビュー iframe はサードパーティ Cookie が要るため学校 PC で止まる恐れがあり、直リンクを採用。
 * 直リンクは混雑時に「ダウンロード上限を超えた」で止まることがある。その場合は "preview" に戻すこと。
 * 注意 (2026-11-21)：直リンク先 (drive.usercontent.google.com) は
 * Cross-Origin-Resource-Policy: same-site を返すため、crossorigin 無しの
 * <video> (no-cors) ではクロスサイト読み込みがブロックされ即エラーになる。
 * 使う側 (MvPlayer.tsx / RhythmBgMv.tsx) は必ず crossOrigin="anonymous"
 * を付けること (CORS 取得になり Access-Control-Allow-Origin: * で通る)。
 */
export const MV_PLAYBACK: "preview" | "direct" = "direct";

/** ドライブの専用フォルダ名 (アップロード先)。 */
export const MV_DRIVE_FOLDER = "xcord-mv";

export const MV_ENTRIES: MvEntry[] = [
  { songId: "ive-looks-can-kill", driveFileId: "1Lq-w-lS0JE2UrlBpRdYVl0cs7kn41ROr", title: "Looks Can Kill", artist: "IVE", durationSec: 242 },
  { songId: "newjeans-how-sweet", driveFileId: "1T8PE4d6BLLjSgg0zbkdMW6SRgiJ8Xd0w", title: "How Sweet", artist: "NewJeans", durationSec: 243 },
  { songId: "h2h-iconic-heart", driveFileId: "1aL7HTXiYNP3aLhLesxeRRcTJqnFcpEGt", title: "ICONIC HEART", artist: "Hearts2Hearts", durationSec: 233 },
  { songId: "illit-magnetic", driveFileId: "17WWiNhGltcpy5FHtB_i-jFp8WiuzOpBI", title: "Magnetic", artist: "ILLIT", durationSec: 188 },
  { songId: "aespa-supernova", driveFileId: "1HGm8VWm-5q4x9Zd3kJHUkvwRCMvJwI45", title: "Supernova", artist: "aespa", durationSec: 193 },
  { songId: "aespa-whiplash", driveFileId: "1kc7k6SzIY2dEeSwge-nftYA4Jf_5PbMj", title: "Whiplash", artist: "aespa", durationSec: 191 },
  { songId: "twice-cheer-up", driveFileId: "1oqoZunTaK0iQknspnmoNOfyb9FPGFgnT", title: "CHEER UP", artist: "TWICE", durationSec: 241 },
  { songId: "twice-tt", driveFileId: "16e-P8MSyAtFbs2bLXbrEYRhHd0rrf7rB", title: "TT", artist: "TWICE", durationSec: 254 },
  { songId: "ive-after-like", driveFileId: "1ysKDOt59S8OlUv2iuTbIqjDe55z-OKIH", title: "After LIKE", artist: "IVE", durationSec: 181 },
  { songId: "newjeans-ditto", driveFileId: "1duiqfzYak8N0T7V44uNtYKRkLoL4oRut", title: "Ditto", artist: "NewJeans", durationSec: 277 },
  // 第2弾 (2026-11-20)
  { songId: "twice-fancy", driveFileId: "14eJE7mjehCnkIBW1_TRNKS26e5y6hs-o", title: "FANCY", artist: "TWICE", durationSec: 219 },
  { songId: "newjeans-super-shy", driveFileId: "1T5ewAAgWaqDhIA57-nQCEuquS0HxrG-P", title: "Super Shy", artist: "NewJeans", durationSec: 201 },
  { songId: "newjeans-hype-boy", driveFileId: "1WE9mX8W-qlZhRzATlX8tFgrJcWMkXjS6", title: "Hype Boy", artist: "NewJeans", durationSec: 178 },
  { songId: "ive-love-dive", driveFileId: "13-3QpMyazoqxUxFzwQqD2EWck6fdaHpe", title: "LOVE DIVE", artist: "IVE", durationSec: 179 },
  { songId: "ive-kitsch", driveFileId: "1xhWhcDEN_3Hw-_4y6SAegub_uXFjY-Vl", title: "Kitsch", artist: "IVE", durationSec: 201 },
  { songId: "aespa-next-level", driveFileId: "1VqqwzBIMVigWPnXvmBe6G0_qwdrsBjqf", title: "Next Level", artist: "aespa", durationSec: 236 },
  { songId: "illit-cherish", driveFileId: "1LHtzBxUBJ0G0CVWVi1wgiywqLTj-KTxC", title: "Cherish (My Love)", artist: "ILLIT", durationSec: 215 },
  { songId: "h2h-focus", driveFileId: "1yYiZfo-_fK1QGVACQE6MCMAyVFlar4rW", title: "FOCUS", artist: "Hearts2Hearts", durationSec: 189 },
  { songId: "twice-what-is-love", driveFileId: "10f8-sxI0mZvj5KtSwWKN_J-FA1oUKeqC", title: "What is Love?", artist: "TWICE", durationSec: 223 },
  { songId: "ive-eleven", driveFileId: "1cwtU9y6MkczvWrBDtokgWgTgCi3gZADe", title: "ELEVEN", artist: "IVE", durationSec: 183 },
  { songId: "lessera-fearless", driveFileId: "1Kb2l6Xfpq0kTlUI1JlUQwJfd7wPFlL0-", title: "FEARLESS", artist: "LE SSERAFIM", durationSec: 183 },
  { songId: "lessera-antifragile", driveFileId: "1pEfR3027HN5jPph9NEmFBszZcvQJ-2ci", title: "ANTIFRAGILE", artist: "LE SSERAFIM", durationSec: 232 },
  { songId: "lessera-easy", driveFileId: "1J6OSqn64Q3639FpjL3LGIVRaBi4PrHok", title: "EASY", artist: "LE SSERAFIM", durationSec: 190 },
  { songId: "ive-i-am", driveFileId: "1_RYcpjvLpLf2r5oK_u4gjSpPIWYxXvjn", title: "I AM", artist: "IVE", durationSec: 185 },
  { songId: "ive-baddie", driveFileId: "1ZkJKlrZGh03SmTi2yrAUiVWQlzJhXFqo", title: "Baddie", artist: "IVE", durationSec: 169 },
  { songId: "aespa-drama", driveFileId: "1rMLb4Qb7w2uz2gIQCiIdcPp3kueUaGd7", title: "Drama", artist: "aespa", durationSec: 228 },
  { songId: "aespa-armageddon", driveFileId: "18WGWixhk7Qk04QCv6-w-7LDDvnm1kswv", title: "Armageddon", artist: "aespa", durationSec: 213 },
  { songId: "newjeans-omg", driveFileId: "1-c-2mKn4SnWsUTwDVxcBS46oBcwvZH7v", title: "OMG", artist: "NewJeans", durationSec: 220 },
  { songId: "newjeans-attention", driveFileId: "1hzpin3Fs1KtDqxI3R4D4EDuO7iTxuPZ7", title: "Attention", artist: "NewJeans", durationSec: 262 },
  { songId: "h2h-the-chase", driveFileId: "1nxdG93uaoL9rmNVRMgU4d_3uoPJQVYt7", title: "The Chase", artist: "Hearts2Hearts", durationSec: 193 },
];

/** エントリーから再生 URL を作る (URL の組み立てはこの1箇所に集約)。 */
export function getMvUrl(entry: MvEntry): string | null {
  if (!entry.driveFileId) return null;
  if (MV_PLAYBACK === "direct") {
    // export=download を付けると Drive が Content-Disposition: attachment を返し、
    // <video> が即 error 4 (MEDIA_ERR_SRC_NOT_SUPPORTED) になる。パラメータ無しなら
    // drive.usercontent.google.com/download?id=... が inline で返り再生できる (2026-11-20 確認)。
    return `https://drive.google.com/uc?id=${entry.driveFileId}`;
  }
  return `https://drive.google.com/file/d/${entry.driveFileId}/preview`;
}

/**
 * mvLibrary の曲 ID と musicLibrary / リズムゲームの曲 ID の違いを吸収する。
 * ILLIT だけ musicLibrary の ID は素のもの ("magnetic") で、mvLibrary は
 * "illit-magnetic" のように接頭辞つき (2026-11-20 の第1弾からの慣習)。
 * どちらで引いても見つかるようにする。見つからなければ undefined。
 * 注意: この食い違いのせいで以前は Magnetic / Cherish の MV ボタンが
 * /music に出なかった (getMvEntry("magnetic") が undefined だった)。
 */
function findMvEntry(songId: string): MvEntry | undefined {
  const direct = MV_ENTRIES.find((e) => e.songId === songId);
  if (direct) return direct;
  const prefixed = MV_ENTRIES.find((e) => e.songId === `illit-${songId}`);
  if (prefixed) return prefixed;
  if (songId.startsWith("illit-")) {
    const bare = songId.slice("illit-".length);
    return MV_ENTRIES.find((e) => e.songId === bare);
  }
  return undefined;
}

/** 曲 ID から MV の対応表を引く。MV が無い曲は undefined。 */
export function getMvEntry(songId: string | null | undefined): MvEntry | undefined {
  if (!songId) return undefined;
  return findMvEntry(songId);
}

/** プレビュー iframe 用の URL (直リンクが失敗したときのフォールバック)。
 * Google の正式なプレビュー表示。サードパーティ Cookie が要るため学校 PC で
 * 止まる恐れはあるが、直リンクが上限エラー等で死んだときの次善策。 */
export function getMvPreviewUrl(entry: MvEntry): string | null {
  if (!entry.driveFileId) return null;
  return `https://drive.google.com/file/d/${entry.driveFileId}/preview`;
}

/** その曲の MV が観られるか (対応表にあり、ドライブのファイル ID が入っている)。 */
export function hasMv(songId: string | null | undefined): boolean {
  const entry = getMvEntry(songId);
  return !!entry && entry.driveFileId !== "";
}
