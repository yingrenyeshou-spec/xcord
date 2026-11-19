// 音源・カバー画像のキャッシュバスター。
//
// 背景: next.config.js は `*-audio` 配下に
// `Cache-Control: public, max-age=31536000, immutable` を付けている。
// ところが 2026-11-19 のアルバム版置換のように、音源の中身が同じパスで
// 差し替わることがある。immutable 付きでキャッシュされた旧音源 (MV版)
// はブラウザが最大1年間返し続け、URL が同じ限り新しい音源は届かない。
// そのため音源・カバー画像を fetch する箇所はすべてこのバージョン付き
// URL を使い、クエリが変わればブラウザは別キャッシュとして取り直す。
//
// 運用ルール: `*-audio` 配下のファイルの中身を同じパスで差し替えたら、
// 必ず AUDIO_CACHE_VERSION を上げること (album1 → album2 …)。
// ファイル名・音質は変えない。再エンコード・縮小は禁止。
export const AUDIO_CACHE_VERSION = "album1";

/** 音源・カバー画像の fetch 用 URL にバージョニングクエリを付ける。 */
export function versionedAudioUrl(path: string): string {
  if (path.includes("?")) return path;
  return `${path}?v=${AUDIO_CACHE_VERSION}`;
}
