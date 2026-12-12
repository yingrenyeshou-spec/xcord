// サーバー専用のImageKitクライアント。
// このファイルは絶対にクライアントコンポーネント("use client")からimportしないこと。
// IMAGEKIT_PRIVATE_KEY はブラウザに漏れてはいけない秘密鍵のため、
// Next.jsのAPI Route(サーバー側)からのみ使用する。
import ImageKit from "imagekit";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

// ここで即座に `new ImageKit(...)` すると、環境変数が無いときに
// ImageKit SDK 自体が例外を投げ、Next.js のビルド(ページデータ収集)時に
// このファイルが import された瞬間にビルド全体が失敗してしまう。
// そのため実際に使う瞬間まで初期化を遅らせる(遅延初期化)。
let _imagekit: ImageKit | null = null;

export function getImageKit(): ImageKit {
  if (_imagekit) return _imagekit;

  const publicKey = process.env.IMAGEKIT_PUBLIC_KEY;
  const privateKey = process.env.IMAGEKIT_PRIVATE_KEY;
  const urlEndpoint = process.env.IMAGEKIT_URL_ENDPOINT;

  if (!publicKey || !privateKey || !urlEndpoint) {
    throw new Error(
      "IMAGEKIT_PUBLIC_KEY / IMAGEKIT_PRIVATE_KEY / IMAGEKIT_URL_ENDPOINT が未設定です。Renderダッシュボードの Environment で設定してください。"
    );
  }

  _imagekit = new ImageKit({ publicKey, privateKey, urlEndpoint });
  return _imagekit;
}

// ---------------------------------------------------------------------------
// 2026-11-26 1341 #1 (Team C): ImageKit 添付ファイルの削除。
// 背景: メッセージ行は imageUrl／images[] に公開 CDN URL だけを保存して
// おり (prisma/schema.prisma の DirectMessage／GroupMessage)、ImageKit
// の fileId を保存する列が無い。fileId を保存するには schema 変更＋
// マイグレーションが必要なため、既存メッセージの削除は URL から fileId
// を逆引きする方式を取る。アップロード API (imagekit SDK v5) は
// deleteFile(fileId) のみで URL 指定の削除は無いため、listFiles で
// 同じ filePath のファイルを探してから削除する。
// 新規アップロードについては /api/upload が fileId も返すようになり、
// 将来 fileId 列が追加されればこの逆引きを迂回できる。
// ---------------------------------------------------------------------------


// ---------------------------------------------------------------------------
// 2026-12-10 連続スイープ 1341 #1: 転送で共有された添付 URL の参照確認。
// 背景: 転送は URL を再アップロードせずそのまま複写する
// (src/lib/messageForward.ts・チャンネル転送ルート) のに、削除は
// 参照確認なしに ImageKit からファイルを消していたため、転送先コピーの
// 画像・ボイスが壊れた。消えるメッセージの転送先も期限切れ掃除で壊れた。
// そのため削除の前に、他の DirectMessage／GroupMessage／ChannelMessage
// 行が同じ URL を参照していないか確認し、参照が残っていれば消さない。
// 呼び出し側は DB 行の削除後に呼ぶ前提 (削除済みの行は残っていないため、
// 残る参照はすべて生きた行)。転送と削除の間の TOCTOU (参照確認後に
// 転送される) までは防げない点に注意。
// ---------------------------------------------------------------------------

/** URL の #fragment・クエリを除いた同一ファイル判定用の正規化形。 */
function normalizeAttachmentUrl(url: string): string {
  return url.split("#")[0].split("?")[0];
}

/**
 * 添付 URL が他のメッセージ行から参照されているか。ボイス URL は
 * "#voice" 付きで保存されるため、生 URL・正規化形・正規化形+"#voice"
 * の 3 バリアントで imageUrl／images[] を見る。
 */
export async function isAttachmentUrlReferenced(url: string): Promise<boolean> {
  if (!url) return false;
  const clean = normalizeAttachmentUrl(url);
  const variants = [...new Set([url, clean, `${clean}#voice`])];
  const where = { OR: [{ imageUrl: { in: variants } }, { images: { hasSome: variants } }] };
  const [dm, gm, cm] = await Promise.all([
    prisma.directMessage.findFirst({ where, select: { id: true } }),
    prisma.groupMessage.findFirst({ where, select: { id: true } }),
    prisma.channelMessage.findFirst({ where, select: { id: true } }),
  ]);
  return !!(dm || gm || cm);
}

/** 公開 CDN URL から ImageKit 内の filePath (例: "/dm/abc-123.jpg") を抜く。 */
/** 自分の ImageKit エンドポイント配下でない URL・不正な URL は null。 */
export function extractImageKitFilePath(url: string): string | null {
  try {
    const endpoint = process.env.IMAGEKIT_URL_ENDPOINT;
    if (!endpoint) return null;
    const clean = url.split("#")[0].split("?")[0];
    const base = endpoint.replace(/\/$/, "");
    if (!clean.startsWith(base + "/")) return null;
    const filePath = clean.slice(base.length);
    // filePath は "/dm/xxx.jpg" 形式。空・ディレクトリ指定は弾く。
    if (!filePath || filePath.endsWith("/")) return null;
    return filePath;
  } catch {
    return null;
  }
}

/** fileId 指定で 1 件削除する。失敗時は false を返す (throw しない)。 */
export async function deleteImageKitFile(fileId: string): Promise<boolean> {
  try {
    await getImageKit().deleteFile(fileId);
    return true;
  } catch (err) {
    logger.warn("ImageKit deleteFile failed", { fileId, message: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/** 公開 URL 指定で 1 件削除する。fileId を listFiles で逆引きする。 */
export async function deleteImageKitFileByUrl(url: string): Promise<boolean> {
  const filePath = extractImageKitFilePath(url);
  if (!filePath) return false;
  const slash = filePath.lastIndexOf("/");
  const folder = slash > 0 ? filePath.slice(0, slash) : "/";
  const name = filePath.slice(slash + 1);
  try {
    const files = await getImageKit().listFiles({ path: folder, name, limit: 1 });
    const match = (files as unknown as { fileId: string; filePath: string; url: string }[]).find(
      (f) => f.filePath === filePath
    );
    if (!match) {
      logger.warn("ImageKit delete: file not found for URL", { url, filePath });
      return false;
    }
    return deleteImageKitFile(match.fileId);
  } catch (err) {
    logger.warn("ImageKit delete by URL failed", { url, message: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/**
 * メッセージの添付 URL 群 (imageUrl + images[]) をまとめて削除する。
 * 他のメッセージ行から参照されている URL は消さず skipped に数える
 * (2026-12-10 連続スイープ 1341 #1)。1 件でも失敗しても他は続行し、
 * 最後に件数を返す。throw しないため呼び出し側 (メッセージ削除 API・
 * 期限切れ掃除) は DB 削除を止めない。
 */
export async function deleteImageKitAttachments(
  urls: (string | null | undefined)[]
): Promise<{ deleted: number; failed: number; skipped: number }> {
  const targets = [...new Set(urls.filter((u): u is string => typeof u === "string" && u.length > 0))];
  let deleted = 0;
  let failed = 0;
  let skipped = 0;
  for (const url of targets) {
    // 2026-12-10 連続スイープ 1341 #1: 他のメッセージ行 (転送先コピー
    // など) が同じ URL を参照している間は ImageKit から消さない。
    // 参照確認は throw しない (失敗時は安全側＝消さずに skipped にする)。
    let referenced = false;
    try {
      referenced = await isAttachmentUrlReferenced(url);
    } catch (err) {
      logger.warn("ImageKit delete: reference check failed, skipping delete", { url, message: err instanceof Error ? err.message : String(err) });
      referenced = true;
    }
    if (referenced) {
      skipped += 1;
      continue;
    }
    // 2026-12-11 連続スイープ 2141 #13: deleteFile 直前に参照確認を
    // もう一度行う。最初の確認と削除の間に転送が同じ URL を参照する行を
    // 作ると、転送先コピーの添付が壊れる（確認〜deleteFile の TOCTOU）。
    // 再確認で参照が見つかれば消さずに skipped にする。確認自体が失敗
    // した場合は安全側＝消さない。
    let referencedAgain = false;
    try {
      referencedAgain = await isAttachmentUrlReferenced(url);
    } catch (err) {
      logger.warn("ImageKit delete: re-check failed, skipping delete", { url, message: err instanceof Error ? err.message : String(err) });
      referencedAgain = true;
    }
    if (referencedAgain) {
      skipped += 1;
      continue;
    }
    if (await deleteImageKitFileByUrl(url)) deleted += 1;
    else failed += 1;
  }
  return { deleted, failed, skipped };
}
