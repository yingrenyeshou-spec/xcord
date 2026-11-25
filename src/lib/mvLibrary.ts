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
 * "direct" (現在): 直リンクをネイティブ <video> で流す。
 * 直リンク先は drive.usercontent.google.com/download?id=... を直接使う。
 * drive.google.com/uc?id=... は Origin ヘッダ付きのリクエストを 403 で
 * 弾くため使えない (2026-11-25 実測: MV 62曲全て 403。Origin 無しの
 * curl だと 303 で usercontent へ飛ぶので、サーバー側の 200/206 確認
 * では問題が見えなかった。ブラウザの <video crossOrigin="anonymous">
 * は必ず Origin を付けるため、uc では全曲再生不能だった)。
 * usercontent 直なら Origin 付きでも 206 + video/mp4 +
 * Access-Control-Allow-Origin: * が返る (同日 62曲全てで実測)。
 * プレビュー iframe はサードパーティ Cookie が要るため学校 PC で止まる恐れがあり、直リンクを採用。
 * 直リンクは混雑時に「ダウンロード上限を超えた」で止まることがある。その場合は "preview" に戻すこと。
 * 注意：usercontent は Cross-Origin-Resource-Policy: same-site を返すため、
 * crossorigin 無しの <video> (no-cors) ではクロスサイト読み込みがブロックされ即エラーになる。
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
  // 第4弾 (2026-11-22) で 32曲追加し、合計 62曲。
  { songId: "ive-heya", driveFileId: "1QTp0tPPMyGtMiM03B3jrXN7V1X9gpSxj", title: "HEYA", artist: "IVE", durationSec: 190 },
  { songId: "ive-rebel-heart", driveFileId: "1rT2_erw2SVAOSZuKzg9wki0KOg5o4iCR", title: "REBEL HEART", artist: "IVE", durationSec: 193 },
  { songId: "ive-attitude", driveFileId: "1gssJegcf6hcBuPU1lJ2U-2zSBMj713Uq", title: "ATTITUDE", artist: "IVE", durationSec: 206 },
  { songId: "ive-accendio", driveFileId: "1SEPTu3lIEFmOGHelQUc_56XEaxi9z_HP", title: "Accendio", artist: "IVE", durationSec: 223 },
  { songId: "h2h-style", driveFileId: "107mpob8bLTTIvAx1tNHWDRC6IBpQzKPb", title: "STYLE", artist: "Hearts2Hearts", durationSec: 224 },
  { songId: "h2h-butterflies", driveFileId: "1Rs6afsSvDP47Sx6pqNQxSD1VTsvMakAT", title: "Butterflies", artist: "Hearts2Hearts", durationSec: 189 },
  { songId: "newjeans-eta", driveFileId: "1KlaBpjNJu__kHxuOv7p7wJdEa0xXvTX_", title: "ETA", artist: "NewJeans", durationSec: 217 },
  { songId: "newjeans-bubble-gum", driveFileId: "19LUsBdfR9AS4kMrqxAg2JR8ciU8kSHDF", title: "Bubble Gum", artist: "NewJeans", durationSec: 221 },
  { songId: "newjeans-cool-with-you", driveFileId: "1a4cixRzIgMhC_n0Iyi80EfG6TThktfMf", title: "Cool With You", artist: "NewJeans", durationSec: 240 },
  { songId: "newjeans-supernatural", driveFileId: "1WcVCG9m0UEYfI-vCYxw1MPIvTrdJg4oC", title: "Supernatural", artist: "NewJeans", durationSec: 191 },
  { songId: "newjeans-new-jeans", driveFileId: "1QpaBgb-mTF-AzdNP5vj5t_dw5tXKbnOV", title: "New Jeans", artist: "NewJeans", durationSec: 210 },
  { songId: "aespa-black-mamba", driveFileId: "13IhvLu5SD0MKfkMgjHmS9Jv1dXLdSjxV", title: "Black Mamba", artist: "aespa", durationSec: 229 },
  { songId: "aespa-savage", driveFileId: "1ziEOfp5tDmvCPIDuzrNx5nFU4nbfUk1I", title: "Savage", artist: "aespa", durationSec: 258 },
  { songId: "aespa-spicy", driveFileId: "1Tj8Y5M5VE5dol7egy2hEm625Qg1XnuNL", title: "Spicy", artist: "aespa", durationSec: 204 },
  { songId: "aespa-dirty-work", driveFileId: "1cOZc10QgGfKc-IenyxOXYeZkMT7oryjt", title: "Dirty Work", artist: "aespa", durationSec: 189 },
  { songId: "lessera-perfect-night", driveFileId: "1Nf2aRYIWoEe2S0XSRnO2qWVGtKoi_FKm", title: "Perfect Night", artist: "LE SSERAFIM", durationSec: 182 },
  { songId: "lessera-crazy", driveFileId: "1vBpEBTPEkyFEfbZw4GgAy9mrUYPk_gbr", title: "CRAZY", artist: "LE SSERAFIM", durationSec: 170 },
  { songId: "lessera-smart", driveFileId: "1Tnz1yJJyHLtY4MuVwPwKYGjX850FhBQp", title: "Smart", artist: "LE SSERAFIM", durationSec: 194 },
  { songId: "lessera-unforgiven", driveFileId: "1iSW0d4zg01lumhde7t76ZbWFT6JIvUXc", title: "UNFORGIVEN (feat. Nile Rodgers)", artist: "LE SSERAFIM", durationSec: 259 },
  { songId: "twice-feel-special", driveFileId: "1fxCPNypdIBDyEO_dUjaxw3nz89cjfdlj", title: "Feel Special", artist: "TWICE", durationSec: 220 },
  { songId: "twice-i-cant-stop-me", driveFileId: "1qOzJI9nsrQspl5NRyYAH4O_HKAmgZliE", title: "I CAN'T STOP ME", artist: "TWICE", durationSec: 221 },
  { songId: "twice-likey", driveFileId: "1-Bl2jyFhZbPqBsYfW3aJ-2CD4EyaWzzN", title: "LIKEY", artist: "TWICE", durationSec: 221 },
  { songId: "twice-the-feels", driveFileId: "17tCiEhgpg-FmM_Lq8L91EWN3TW466iRk", title: "The Feels", artist: "TWICE", durationSec: 232 },
  { songId: "illit-lucky-girl-syndrome", driveFileId: "1SPB2Ryy-6fp_eJjNr71g3ZPwMwJcPF84", title: "Lucky Girl Syndrome", artist: "ILLIT", durationSec: 146 },
  { songId: "illit-tick-tack", driveFileId: "1nkO1Xtnm-9-696dk6drWVY87aa_Ex6zp", title: "Tick-Tack", artist: "ILLIT", durationSec: 177 },
  { songId: "kingnu-hakujitsu", driveFileId: "1ciP8ZDhv3aMnljtOWs0SgRxRyxewPBUb", title: "白日", artist: "King Gnu", durationSec: 280 },
  { songId: "kingnu-specialz", driveFileId: "1Wo5c2MzuqNGZ4GTrWfO35WeY3ZJyH6vw", title: "SPECIALZ", artist: "King Gnu", durationSec: 241 },
  { songId: "vaundy-kaiju-no-hanauta", driveFileId: "1ar0JdnqEGiQLCRU319LzBM76HrEmdnwU", title: "怪獣の花唄", artist: "Vaundy", durationSec: 233 },
  { songId: "vaundy-shiawase", driveFileId: "10eayuMdPlbt-Xa5bkBnN-VV05c71-AhT", title: "しわあわせ", artist: "Vaundy", durationSec: 338 },
  { songId: "higedan-pretender", driveFileId: "1MxlCasgsC2TZ1FUp7etpIkBcwVVqzACl", title: "Pretender", artist: "Official HIGE DANdism", durationSec: 336 },
  { songId: "higedan-subtitle", driveFileId: "1qJW_ylG0GltIsiIaetyYBM5CHZSKvLgb", title: "Subtitle", artist: "Official HIGE DANdism", durationSec: 322 },
  { songId: "yoasobi-idol", driveFileId: "19Amz09jRfeX_kdjeEHo6bssiWE1tQ0_H", title: "アイドル", artist: "YOASOBI", durationSec: 226 },
];

/** エントリーから再生 URL を作る (URL の組み立てはこの1箇所に集約)。 */
export function getMvUrl(entry: MvEntry): string | null {
  if (!entry.driveFileId) return null;
  if (MV_PLAYBACK === "direct") {
    // usercontent 直リンク (drive.google.com/uc は Origin 付きだと 403)。
    // export=download を付けると Drive が Content-Disposition: attachment を返し、
    // <video> が即 error 4 (MEDIA_ERR_SRC_NOT_SUPPORTED) になるため付けない。
    // (2026-11-25 実測: Origin 付き Range 取得で 62曲全て 206 video/mp4)。
    return `https://drive.usercontent.google.com/download?id=${entry.driveFileId}`;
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
