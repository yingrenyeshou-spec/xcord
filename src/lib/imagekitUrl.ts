// P1-5: 画像の最適化 (ImageKit 変換パラメータ)。
// next/image は使わない判断: next.config.js の remotePatterns は env 由来の
// ImageKit ホスト + AI 許可ホストだけで、AI 画像など非 ImageKit ホストの画像も
// 同じ <img> で表示しているため、全画像を next/image に置き換えると
// remotePatterns 外の画像が最適化エラーで表示できなくなる恐れがある。
// そのため ImageKit の CDN URL にだけ `?tr=w-...,q-auto,f-auto` を付け、
// それ以外は URL をそのまま返す (表示は壊さない)。
// next.config.js の remotePatterns には触っていない。

// 2026-12-14 連続スイープ 0941 #4: 保存 URL の ImageKit 変換パラメータ
// (?tr=w-9999,h-9999 等) がユーザー指定のまま表示されていた。自前で
// 付ける変換 (optimizedImageUrl / videoPosterUrl) は既存 tr= を上書きし、
// 保存・描画の許可判定 (isAllowedPostImageUrl) では安全な形の tr= 以外を
// 弾く。パス形式の変換 (/tr:w-9999/ セグメント) も同じく弾く／外す。
const SAFE_TR_COMPONENT =
  /^(?:w-(?:[1-9]\d{0,2}|1[0-5]\d\d|1600)|h-(?:[1-9]\d{0,2}|1[0-5]\d\d|1600)|q-auto|q-(?:[1-9]\d?|100)|f-(?:auto|jpg|jpeg|png|webp|avif|gif)|so-(?:\d|[1-9]\d|[1-5]\d\d|600))$/;

function isSafeTransformValue(tr: string): boolean {
  if (!tr || tr.length > 80) return false;
  return tr.split(",").every((part) => SAFE_TR_COMPONENT.test(part.trim()));
}

function hasPathTransform(pathname: string): boolean {
  return pathname.split("/").some((seg) => /^tr[:,-]/i.test(seg));
}

/** 既存の tr= (クエリ・パス形式とも) を外して自前の変換を付け直す。 */
function withTransform(url: string, tr: string): string {
  try {
    const u = new URL(url);
    u.searchParams.delete("tr");
    u.pathname = u.pathname
      .split("/")
      .filter((seg) => !/^tr[:,-]/i.test(seg))
      .join("/");
    // tr のカンマは URLSearchParams だと %2C に化けるため手で付ける。
    const hash = u.hash;
    u.hash = "";
    const base = u.toString();
    return `${base}${u.search ? "&" : "?"}tr=${tr}${hash}`;
  } catch {
    const sep = url.includes("?") ? "&" : "?";
    return `${url}${sep}tr=${tr}`;
  }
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
// アバター / バナー / 絵文字 / サーバーアイコン / リストバナーもこの判定を使う
// (各ルートの書き込み時 + Avatar の描画時)。
// AI 画像は /api/ai/image が ImageKit へ保存し直してから URL を返すため、
// Pollinations 等の AI 側ホストをここに足す必要はない。
const GIPHY_HOST_SUFFIX = "." + ["giphy", "com"].join(".");
const GIPHY_HOST = ["giphy", "com"].join(".");

// 2026-12-15 連続スイープ 0141 #9: Giphy は縮小レンディションのみ許可。
// 従来は *.giphy.com のパス無制限で、API 直叩きで原寸 (giphy.gif 等の
// 多フレーム・巨大寸法) を設定でき、アップロード側の寸法上限を経由
// しなかった。正規の GIF ピッカー (/api/gifs) が返すのは
// fixed_height (200.gif) と fixed_width_small (100w.gif) なので、
// fixed 系 (200/200w/100/100w と静止・ダウンサンプル派生) と
// preview・480w 静止画だけを許可し、original / downsized 系は弾く。
// ホストもメディア配信 (media*.giphy.com / i.giphy.com) に限る。
const GIPHY_RENDITION_RE =
  /^(?:(?:200|200w|100|100w)(?:_s|_d)?\.(?:gif|webp|mp4)|giphy-preview\.(?:gif|webp)|480w_s\.jpg)$/;

export function isAllowedGiphyMediaUrl(u: URL): boolean {
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!/^media\d*\./.test(host) && host !== "i" + GIPHY_HOST_SUFFIX) return false;
  if (!host.endsWith(GIPHY_HOST_SUFFIX)) return false;
  if (u.port && u.port !== "443") return false;
  const segments = u.pathname.split("/").filter(Boolean);
  // /media/<id>/200.gif や /media/v1.<cid>/<id>/200.gif の形。
  if (segments.length < 2) return false;
  return GIPHY_RENDITION_RE.test(segments[segments.length - 1].toLowerCase());
}

// 2026-12-15 連続スイープ 0941 B班 #1: DM 添付 (dm/) と今ログ/BeReal
// (logs/) は私的フォルダ。従来は isAllowedPostImageUrl がフォルダ無制限で、
// DM で受け取った画像 URL を公開投稿・アバター・サーバーアイコン・絵文字・
// webhook 等へ流用して全員に見せられた (isValidProfileImageUrl の dm 除外は
// プロフィール系だけ)。既定では私的フォルダを弾き、正規の私的表示面
// (DM/グループ添付・今ログ/BeReal) だけが allowPrivateFolders で
// 必要なフォルダを明示して許可する。チャンネルは公開寄りのため既定のまま。
const PRIVATE_IMAGE_FOLDERS = ["dm", "logs"] as const;

export type AllowedPostImageUrlOptions = {
  allowPrivateFolders?: readonly string[];
  // 2026-12-16 連続スイープ 0941 #7: 画像として保存・描画する面
  // (アバター・サムネイル・Wiki 画像・BeReal 等) では画像拡張子を必須に
  // する。従来はホスト/変換のみで、自 ImageKit 上の .mp4/.pdf/.zip/.txt
  // (最大 40MB) を画像として仕込めた。投稿/DM 添付は動画・ファイルも
  // 正規のため既定では付けない。
  requireImageExtension?: boolean;
};

const IMAGE_EXTENSION_RE = /\.(?:jpe?g|png|gif|webp|avif|heic|heif|bmp)$/i;

export function hasImageExtension(url: string): boolean {
  try {
    const segments = new URL(url).pathname.split("/").filter(Boolean);
    return IMAGE_EXTENSION_RE.test(segments[segments.length - 1] || "");
  } catch {
    return false;
  }
}

function hasDisallowedPrivateFolder(pathname: string, options?: AllowedPostImageUrlOptions): boolean {
  const allowed = new Set((options?.allowPrivateFolders ?? []).map((f) => f.toLowerCase()));
  return pathname
    .split("/")
    .filter(Boolean)
    .some((seg) => {
      let decoded = seg;
      try {
        decoded = decodeURIComponent(seg);
      } catch {
        // 壊れた % エンコードは生セグメントのまま判定する。
      }
      const name = decoded.toLowerCase();
      return (PRIVATE_IMAGE_FOLDERS as readonly string[]).includes(name) && !allowed.has(name);
    });
}

export function isAllowedPostImageUrl(url: string, options?: AllowedPostImageUrlOptions): boolean {
  // 2026-12-13 連続スイープ 0141 #2: CSS url() を閉じたり文字列を
  // 壊したりできる文字を含む URL は許可しない。バナー URL は
  // backgroundImage に補間されるため、パス中の `),url(https://evil/…)`
  // で allowlist を迂回して第2レイヤーを仕込めた (閲覧者全員が攻撃者
  // ホストへ GET)。描画側の cssBackgroundUrl クォートと二重に防ぐ。
  // カンマは ImageKit 変換パラメータ (?tr=w-1200,q-auto) で正規に
  // 使われるため弾かない (クォート内では無害)。
  if (/[\s"'()<>`\\]/.test(url)) return false;
  // 2026-12-15 連続スイープ 0141 #8: パス中の %2f / %5c / %2e は
  // 一律拒否する。セグメント比較 (自アカウント前方一致・dm/ 除外・
  // channels/ 判定) は生セグメントで行うため、CDN 側が %2f 等を
  // 区切り・ドットとして正規化すると他アカウントや dm/ 配下を
  // 参照できてしまう (条件付き迂回)。URL パーサは %2e%2e を
  // ドットセグメントとして畳むため、パース前の生パスで判定する。
  // クエリ (?tr= 等) は対象外。
  const rawPath = url.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*/, "").split(/[?#]/)[0];
  if (/%(?:2f|5c|2e)/i.test(rawPath)) return false;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return false;
    // userinfo 付き URL (https://user:pass@host/...) は弾く。ホストが
    // ImageKit でも認証情報が URL に載るのは表示詐称・漏洩の元になる。
    if (u.username || u.password) return false;
    // #4: ユーザー指定の巨大変換 (?tr=w-9999 や /tr:w-9999/) を保存・
    // 描画の両方で弾く。自前の最適化・動画ポスターの形だけ許可する。
    if (hasPathTransform(u.pathname)) return false;
    for (const tr of u.searchParams.getAll("tr")) {
      if (!isSafeTransformValue(tr)) return false;
    }
    if (isOwnImageKitUrl(u)) {
      if (hasDisallowedPrivateFolder(u.pathname, options)) return false;
      return !options?.requireImageExtension || hasImageExtension(url);
    }
    // #9: Giphy は縮小レンディションのみ (ポート 443 限定含む)。
    // 画像必須の面では Giphy の .mp4 レンディションも弾く (#7)。
    if (isAllowedGiphyMediaUrl(u)) {
      return !options?.requireImageExtension || hasImageExtension(url);
    }
    return false;
  } catch {
    return false;
  }
}

// 2026-12-15 連続スイープ 0941 B班 #2: 伝言ゲーム描画専用の判定。
// 正規描画は /api/upload folder=games の PNG (クエリ・フラグメント無し)。
// 従来の提出検証はホスト一致のみで、他アカウント ImageKit・dm/ 画像・
// 任意拡張子・?tr= 変換・userinfo・別ポートが通った。提出 (gameApi) と
// 描画 (GamePanel/GameRevealModal) の両方でこの判定を使い、保存済みの
// 不正 URL も表示しない。server.js 側は同規則を複製している。
export function isAllowedGameDrawingUrl(url: string): boolean {
  if (typeof url !== "string" || !url || url.length > 2048) return false;
  if (!isAllowedPostImageUrl(url)) return false;
  try {
    const u = new URL(url);
    if (u.search || u.hash) return false;
    const segments = u.pathname.split("/").filter(Boolean);
    // エンドポイントが分かれば、その直下 games/<file>.png ちょうどに限る
    // (自アカウント内でも他フォルダ配下の games/ すり替えを防ぐ)。
    // 分からない場合 (ブラウザ描画の保険フォールバックのみ。サーバーは
    // isAllowedPostImageUrl 側で fail-closed) は末尾2セグメントで判定する。
    const endpoint =
      typeof process !== "undefined"
        ? process.env.NEXT_PUBLIC_IMAGEKIT_URL_ENDPOINT || process.env.IMAGEKIT_URL_ENDPOINT
        : undefined;
    if (endpoint) {
      const basePath = new URL(String(endpoint).replace(/\/$/, "")).pathname.replace(/\/$/, "");
      const baseSegments = basePath.split("/").filter(Boolean);
      const rest = segments.slice(baseSegments.length);
      if (baseSegments.some((seg, i) => segments[i] !== seg)) return false;
      return rest.length === 2 && rest[0] === "games" && /\.png$/i.test(rest[1]);
    }
    if (segments.length < 2) return false;
    if (segments[segments.length - 2] !== "games") return false;
    return /\.png$/i.test(segments[segments.length - 1]);
  } catch {
    return false;
  }
}

// 2026-12-17 連続スイープ 1741 #10: AIセッション画像 (kind:"image" の
// content と添付 thumbnail) 専用の許可判定。保存 (ai/sessions) と描画
// (AiStudioChat) の両方で使う。正規の生成画像は /api/ai/image が
// ImageKit (ai-studio フォルダ) へ保存した URL、添付 thumbnail は
// canvas 由来の data:image/jpeg;base64。任意ホストを許すと細工
// セッションを開いただけで攻撃者ホストへ GET が飛ぶため、
// isAllowedPostImageUrl か data:image/ (ラスタ画像・base64) のみに限る。
const AI_SESSION_DATA_IMAGE_RE =
  /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[A-Za-z0-9+/]+={0,2}$/;

export function isAllowedAiSessionImageUrl(url: unknown): url is string {
  if (typeof url !== "string" || !url) return false;
  if (url.startsWith("data:")) return AI_SESSION_DATA_IMAGE_RE.test(url);
  return isAllowedPostImageUrl(url);
}

// B1 (2026-11-21 01:41 #9): ImageKit の許可判定をホスト一致から、自サイトの
// IMAGEKIT_URL_ENDPOINT のパス前方一致に変える。ホスト一致だけだと攻撃者自身の
// 無料 ImageKit アカウントの画像 (https://ik.imagekit.io/<攻撃者のID>/track.png)
// も通ってしまう。
// 2026-12-12 連続スイープ 1741 #4: ブラウザでは非 NEXT_PUBLIC_ の env が
// 見えず、従来はホスト一致フォールバックに落ちて他アカウントが通っていた。
// NEXT_PUBLIC_IMAGEKIT_URL_ENDPOINT (画像 URL 自体に含まれる公開情報。
// Render に IMAGEKIT_URL_ENDPOINT と同じ値を設定しビルド時に埋め込む) を
// 優先し、サーバー側では従来の IMAGEKIT_URL_ENDPOINT も使う。どちらも
// 未設定なら自アカウントを特定できないため許可しない (fail-closed)。
// 2026-12-14: NEXT_PUBLIC_ 未設定でも画像が消えないよう、next.config.js が
// ビルド時に IMAGEKIT_URL_ENDPOINT を NEXT_PUBLIC_ へ橋渡しし、万一それも
// 無い場合はブラウザ描画時のみホスト一致へ緩める (下記)。Render へ
// NEXT_PUBLIC_ を別途設定する必要はない。
function isOwnImageKitUrl(u: URL): boolean {
  // NEXT_PUBLIC_ はリテラル参照でないと Next.js がビルド時に埋め込まない。
  const endpoint =
    typeof process !== "undefined"
      ? process.env.NEXT_PUBLIC_IMAGEKIT_URL_ENDPOINT || process.env.IMAGEKIT_URL_ENDPOINT
      : undefined;
  if (!endpoint) {
    // 2026-12-14 画像全滅修正: NEXT_PUBLIC_ 未設定のままデプロイされ、
    // ブラウザ側で正規の ImageKit 画像 (アバター・投稿・サーバーアイコン・
    // 絵文字・Wiki画像) が全部弾かれて表示されなくなった。
    // 保存 URL は書き込み時にサーバー側 (env あり) で自アカウント判定を
    // 通っているため、ブラウザ描画時に endpoint が分からない場合は
    // ImageKit ホスト一致 (https・443 のみ、tr 検査は呼び出し側で済み)
    // まで緩めて表示を壊さない。サーバー側は従来どおり fail-closed で、
    // 書き込み判定は緩めない。通常は next.config.js がビルド時に
    // IMAGEKIT_URL_ENDPOINT を NEXT_PUBLIC_ へ橋渡しするため、ここには
    // 来ず自アカウントの厳格判定が効く。これは保険のフォールバック。
    if (typeof window === "undefined") return false;
    const h = u.hostname.toLowerCase().replace(/\.$/, "");
    if (u.port && u.port !== "443") return false;
    return h === IMAGEKIT_HOST || h.endsWith(IMAGEKIT_HOST_SUFFIX);
  }
  try {
    const base = new URL(String(endpoint).replace(/\/$/, ""));
    if (base.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase().replace(/\.$/, "");
    const baseHost = base.hostname.toLowerCase().replace(/\.$/, "");
    if (host !== baseHost) return false;
    // ポートは既定 (443) のみ。:8443 等の別ポートは弾く。
    if (u.port && u.port !== "443") return false;
    const basePath = base.pathname.replace(/\/$/, "");
    if (!basePath) {
      // パス無しエンドポイント: カスタムドメインならホスト一致で自アカウントと
      // 特定できるが、ik.imagekit.io 等の共有ホストでは特定できないため弾く。
      return baseHost !== IMAGEKIT_HOST && !baseHost.endsWith(IMAGEKIT_HOST_SUFFIX);
    }
    return u.pathname === basePath || u.pathname.startsWith(basePath + "/");
  } catch {
    return false;
  }
}

// 2026-12-13 連続スイープ 0141 #2: backgroundImage 等の CSS url() へ
// URL を入れるときは必ずこれを通す。未クォート補間 `url(${url})` は
// URL 内の `)` で url() を閉じて別レイヤーを追加できるため、ダブル
// クォートで囲み、内部の " と \ をエスケープする。
export function cssBackgroundUrl(url: string): string {
  return `url("${url.replace(/["\\]/g, "\\$&")}")`;
}

// 2026-12-13 連続スイープ 0741 #8: プロフィール画像 (アバター/バナー)
// 専用の厳格判定をここへ共有する。従来は me/route.ts 内のローカル関数で、
// 復旧経路 (account-recovery/restore) が isAllowedPostImageUrl のみで
// DM フォルダ配下・非画像拡張子の URL をアバターに設定できていた。
// 許可ホスト判定に加え、画像拡張子 (アップロード検証で許可される
// jpeg/png/gif/webp) であることと、DM フォルダ配下でないことを要求する。
// Giphy は GIF ピッカー由来のため従来どおり許可する。
export function isValidProfileImageUrl(v: string): boolean {
  if (!isAllowedPostImageUrl(v)) return false;
  try {
    const u = new URL(v);
    const host = u.hostname.toLowerCase();
    if (host === GIPHY_HOST || host.endsWith(GIPHY_HOST_SUFFIX)) return true;
    const segments = u.pathname.toLowerCase().split("/").filter(Boolean);
    if (segments.includes("dm") || segments.includes("logs")) return false;
    const last = segments[segments.length - 1] || "";
    return /\.(jpe?g|png|gif|webp)$/.test(last);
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
  // #4: 既存 tr= (ユーザー指定含む) は素通りさせず自前パラメータで上書き。
  const w = Math.max(16, Math.min(1600, Math.round(width) || 800));
  return withTransform(url, `w-${w},q-auto,f-auto`);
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
// ImageKit 以外の URL はポスターを作れないため null。既存 tr= は
// #4 のとおり外して自前のポスター変換を付け直す。
export function videoPosterUrl(url: string, seconds = 1, width = 800): string | null {
  if (!url || !isImageKitUrl(url)) return null;
  const s = Math.max(0, Math.min(600, Math.round(seconds)));
  const w = Math.max(16, Math.min(1600, Math.round(width) || 800));
  return withTransform(url, `so-${s},f-jpg,w-${w},q-auto`);
}
