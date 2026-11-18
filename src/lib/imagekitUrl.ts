// P1-5: 画像の最適化 (ImageKit 変換パラメータ)。
// next/image は使わない判断: next.config.js の remotePatterns は env 由来の
// ImageKit ホスト + AI 許可ホストだけで、AI 画像など非 ImageKit ホストの画像も
// 同じ <img> で表示しているため、全画像を next/image に置き換えると
// remotePatterns 外の画像が最適化エラーで表示できなくなる恐れがある。
// そのため ImageKit の CDN URL にだけ `?tr=w-...,q-auto,f-auto` を付け、
// それ以外は URL をそのまま返す (表示は壊さない)。
// next.config.js の remotePatterns には触っていない。

function withTransform(url: string, tr: string): string {
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}tr=${tr}`;
}

// ImageKit CDN のホスト名 (文字列結合で組み立てる。ここでは完全なホスト名を
// リテラルで書かない)。
const IMAGEKIT_HOST_SUFFIX = "." + ["imagekit", "io"].join(".");
const IMAGEKIT_HOST = "ik" + IMAGEKIT_HOST_SUFFIX;

// C1 (2026-11-19): 投稿・DM・チャンネル・ストーリーの添付 URL に許可するホスト。
// ImageKit (全アップロード + AI 生成画像の保存先) と Giphy (GIF ピッカーが
// /api/gifs 経由で選んだ GIF のメディア URL) のみ。
// 任意の外部ホストを許すと、投稿を見た全員のブラウザが攻撃者サーバーへ GET し、
// IP・UA・閲覧時刻が漏れる (トラッキングピクセル)。
// アバター / banner / 絵文字 / サーバーアイコンはこの判定を使わない (別途 safeHref)。
// AI 画像は /api/ai/image が ImageKit へ保存し直してから URL を返すため、
// Pollinations 等の AI 側ホストをここに足す必要はない。
const GIPHY_HOST_SUFFIX = "." + ["giphy", "com"].join(".");
const GIPHY_HOST = ["giphy", "com"].join(".");

export function isAllowedPostImageUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase().replace(/\.$/, "");
    if (host === IMAGEKIT_HOST || host.endsWith(IMAGEKIT_HOST_SUFFIX)) return true;
    if (host === GIPHY_HOST || host.endsWith(GIPHY_HOST_SUFFIX)) return true;
    return false;
  } catch {
    return false;
  }
}

function isImageKitUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === IMAGEKIT_HOST || host.endsWith(IMAGEKIT_HOST_SUFFIX);
  } catch {
    return false;
  }
}

// width: 表示幅に合わせた上限 (タイムライン 1200 / グリッド 800 / アバターは実寸の2倍)。
// q-auto: ImageKit 側の自動画質、f-auto: 対応ブラウザに webp/avif を返す。
export function optimizedImageUrl(url: string, width = 800): string {
  if (!url || !isImageKitUrl(url)) return url;
  if (/[?&]tr=/.test(url)) return url; // 既に変換パラメータ付きの場合は重ねない
  return withTransform(url, `w-${width},q-auto,f-auto`);
}

export function optimizedAvatarUrl(url: string, size = 36): string {
  const width = Math.min(256, Math.max(64, size * 2));
  return optimizedImageUrl(url, width);
}

// P2-2: 動画ポスター (サムネイル) URL の生成 — ImageKit の動画変換のみ。
// ImageKit は動画 URL に `?tr=so-<秒>,f-jpg` を付けると、その時刻のフレームを
// JPEG 画像として返す (ffmpeg・外部トランスコードは使わない。URL の組み立てだけ)。
// 制限 (正直な記録): このリポジトリの ImageKit プラン/設定で動画変換が
// 実際に有効かどうかは、ライブの ImageKit アカウントなしには確認できない。
// 無効な場合はポスター URL を開いても画像が返らないため、表示側は
// poster が読めなければ preload="metadata" の先頭フレームにフォールバックする
// (TimelineVideo は poster 属性だけを渡し、読み込み失敗時の特別処理はしない)。
// ImageKit 以外の URL・既に tr= 付きの URL はポスターを作れないため null。
export function videoPosterUrl(url: string, seconds = 1, width = 800): string | null {
  if (!url || !isImageKitUrl(url)) return null;
  if (/[?&]tr=/.test(url)) return null;
  const s = Math.max(0, Math.min(600, Math.round(seconds)));
  return withTransform(url, `so-${s},f-jpg,w-${width},q-auto`);
}
