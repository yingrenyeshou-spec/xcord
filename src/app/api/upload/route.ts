import { getClientIp } from "@/lib/clientIp";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getImageKit } from "@/lib/imagekit-server";
import { videoPosterUrl } from "@/lib/imagekitUrl";
import { isRateLimited } from "@/lib/rateLimit";
import { logger } from "@/lib/logger";
import { validateUploadFile } from "@/lib/uploadValidation";
import { prisma } from "@/lib/prisma";

// 投稿/アイコン/DM/チャンネル画像を ImageKit にアップロードし、URLだけを返す
// (DBには画像本体ではなくこのURLを保存する)

export const runtime = "nodejs";

// 8MB → 25MB (Nitro風にアニメGIFアイコン/絵文字/バナーを無料開放するため、
// 圧縮をスキップしてそのままアップロードされるアニメ画像にも十分な余裕を持たせる)
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_OTHER_BYTES = 40 * 1024 * 1024; // 40MB (動画・その他ファイル)
const MAX_REQUEST_BYTES = MAX_OTHER_BYTES + 512 * 1024;
// 2026-11-26 11:41 #9: グローバル枠 2 → 8。2人分の動画アップロード
// (最大 40MB、ImageKit への転送待ちでスロットを長時間占有) だけで
// アバター・DM・ストーリーを含む全ユーザーのアップロードが 429 に
// なっていた。アップロードは I/O 待ち中心で CPU はほぼ使わないため、
// シングルプロセスでも 8 並行は余裕がある。ユーザー単位上限 1 は
// そのままなので、1人が枠を独占できない。8 × 40MB = 最大 320MB の
// メモリ使用が上限の目安で、無料プランのメモリにも収まる範囲。
// これ以上大きくするとメモリ逼迫・ImageKit 側の制限に近づくため 8 に留める。
// 2026-12-14 連続スイープ 0941 #10: 本文受信＋ImageKit 転送の全体
// デッドライン。従来は枠確保後に formData() を無期限に待ち、本文を
// 少しずつ流す少数アカウントで全ユーザーのアップロードが 429 になった。
const UPLOAD_DEADLINE_MS = 180_000;
const MAX_CONCURRENT_UPLOADS = 8;
const MAX_CONCURRENT_PER_USER = 1;
const activeUploadsByUser = new Map<string, number>();
let activeUploads = 0;

function acquireUploadSlot(userId: string): boolean {
  const userActive = activeUploadsByUser.get(userId) || 0;
  if (activeUploads >= MAX_CONCURRENT_UPLOADS || userActive >= MAX_CONCURRENT_PER_USER) return false;
  activeUploads += 1;
  activeUploadsByUser.set(userId, userActive + 1);
  return true;
}

function releaseUploadSlot(userId: string): void {
  activeUploads = Math.max(0, activeUploads - 1);
  const userActive = activeUploadsByUser.get(userId) || 0;
  if (userActive <= 1) activeUploadsByUser.delete(userId);
  else activeUploadsByUser.set(userId, userActive - 1);
}

class UploadTimeoutError extends Error {
  constructor() {
    super("アップロードがタイムアウトしました");
    this.name = "UploadTimeoutError";
  }
}

/** 残り時間で打ち切る。打ち切り後も元の処理は裏で続く場合があるが、
 * 枠 (finally の release) は即解放される。 */
function withDeadline<T>(promise: Promise<T>, deadlineAt: number): Promise<T> {
  const remainingMs = deadlineAt - Date.now();
  if (remainingMs <= 0) {
    promise.catch(() => {});
    return Promise.reject(new UploadTimeoutError());
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new UploadTimeoutError()), remainingMs);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

class RequestBodyTooLargeError extends Error {
  constructor() {
    super("アップロードリクエストが大きすぎます");
    this.name = "RequestBodyTooLargeError";
  }
}

function withRequestBodyLimit(req: Request, maxBytes: number): Request {
  if (!req.body) return req;
  let received = 0;
  const limiter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received > maxBytes) {
        controller.error(new RequestBodyTooLargeError());
        return;
      }
      controller.enqueue(chunk);
    },
  });
  return new Request(req, {
    body: req.body.pipeThrough(limiter),
    duplex: "half",
  } as RequestInit & { duplex: "half" });
}
const ALLOWED_FOLDERS = new Set(["posts", "avatars", "dm", "channels", "emojis", "stories", "servers", "games", "wiki", "logs"]);

// 画像に加えて、動画・音声・一般的なドキュメント/アーカイブを添付できる。
// 実行可能ファイルやHTMLなど、ブラウザ実行につながりやすい形式は許可しない。
const ALLOWED_PREFIXES = ["image/", "video/", "audio/"];
const ALLOWED_EXACT = new Set([
  "text/plain",
  "application/pdf",
  "application/zip",
]);

function isAllowedType(type: string): boolean {
  // 以前はここだけ空のMIMEタイプを素通りさせていたが、後段の validateUploadFile() は
  // 空のMIMEタイプを拒否する実装になっており、2つのチェックの判定基準がずれていた。
  // そのため一部の画像(ブラウザがtypeを付けずに送るケース)がここは通過するのに
  // 後段で弾かれ、「ファイル形式を確認してください」という紛らわしい失敗になっていた。
  // 両方とも「MIMEタイプ必須」に統一する。
  if (!type) return false;
  if (ALLOWED_PREFIXES.some((p) => type.startsWith(p))) return true;
  return ALLOWED_EXACT.has(type);
}

// アップロード先ファイル名の拡張子を、実際のファイル(またはMIMEタイプ)に合わせて決める。
// 以前は常に ".jpg" 固定だったため、動画やHTMLを送ると拡張子が偽装されて壊れて見えていた。
function resolveExtension(originalName: string, mimeType: string): string {
  const fromName = originalName.includes(".") ? originalName.split(".").pop() : "";
  if (fromName && /^[a-zA-Z0-9]{1,8}$/.test(fromName)) return fromName.toLowerCase();
  const map: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/gif": "gif",
    "image/webp": "webp",
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/quicktime": "mov",
    "text/plain": "txt",
    "application/pdf": "pdf",
    "application/zip": "zip",
  };
  return map[mimeType] || "bin";
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "未認証" }, { status: 401 });
  }

  const ip = getClientIp(req.headers);
  if (isRateLimited(`upload:user:${session.user.id}`, 20, 60_000) || isRateLimited(`upload:ip:${ip}`, 60, 60_000)) {
    return NextResponse.json({ error: "アップロード回数が多すぎます" }, { status: 429 });
  }

  const contentLength = Number(req.headers.get("content-length") || 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BYTES) {
    return NextResponse.json({ error: "アップロード容量が大きすぎます" }, { status: 413 });
  }
  if (!acquireUploadSlot(session.user.id)) {
    return NextResponse.json({ error: "現在アップロードが混み合っています。少し待ってからお試しください" }, { status: 429 });
  }

  const deadlineAt = Date.now() + UPLOAD_DEADLINE_MS;
  try {
    let formData: FormData;
    try {
      const limitedRequest = withRequestBodyLimit(req, MAX_REQUEST_BYTES);
      formData = await withDeadline(limitedRequest.formData(), deadlineAt);
    } catch (err) {
      if (err instanceof UploadTimeoutError) {
        return NextResponse.json({ error: "アップロードがタイムアウトしました" }, { status: 408 });
      }
      if (err instanceof RequestBodyTooLargeError) {
        return NextResponse.json({ error: "アップロード容量が大きすぎます" }, { status: 413 });
      }
      return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
    }

    const file = formData.get("file");
    const folderRaw = String(formData.get("folder") || "posts");
    const folder = ALLOWED_FOLDERS.has(folderRaw) ? folderRaw : "posts";

    if (!(file instanceof Blob)) {
      return NextResponse.json({ error: "ファイルがありません" }, { status: 400 });
    }

    const mimeType = "type" in file ? (file as File).type : "";
    const originalName = "name" in file ? (file as File).name : "";
    const isImage = mimeType.startsWith("image/");
    const maxBytes = isImage ? MAX_IMAGE_BYTES : MAX_OTHER_BYTES;

    if (file.size > maxBytes) {
      return NextResponse.json(
        { error: `ファイルが大きすぎます(${Math.floor(maxBytes / (1024 * 1024))}MBまで)` },
        { status: 400 }
      );
    }
    if (!isAllowedType(mimeType)) {
      return NextResponse.json(
        { error: "この種類のファイルはアップロードできません(画像・動画・音声・PDF・ZIPのみ)" },
        { status: 400 }
      );
    }
    const validation = await validateUploadFile(file, originalName, mimeType, folder);
    if (!validation.ok) return NextResponse.json({ error: validation.error }, { status: 400 });

    try {
      const arrayBuffer = await withDeadline(file.arrayBuffer(), deadlineAt);
      const buffer = Buffer.from(arrayBuffer);
      const ext = resolveExtension(originalName, mimeType);

      const result = await withDeadline(getImageKit().upload({
        file: buffer,
        fileName: `${session.user.id}-${Date.now()}.${ext}`,
        folder: `/${folder}`,
        useUniqueFileName: true,
      }), deadlineAt);

      // P2-2: 動画は ImageKit の変換でポスター URL を派生させる (URL の組み立てだけ。
      // 変換がプラン/設定で無効な場合はポスター無しと同じ扱いになるため、
      // クライアントは posterUrl があっても無くても表示を壊さない)。
      const posterUrl =
        !isImage && mimeType.startsWith("video/") ? videoPosterUrl(result.url) : null;
      // 2026-11-26 1341 #1 (Team C): fileId も返す。DB には URL しか保存
      // されない現状では削除時に URL から逆引きするが、将来 fileId 列が
      // 追加されれば (要マイグレーション) こちらを保存して直接削除できる。
      // 2026-12-15 連続スイープ 0541 DM #6: アップロード台帳へ記録する。
      // 送らなかった添付は server.js の定期掃除が未参照のまま7日で消す。
      // 台帳テーブル未着地 (マイグレーション前) でもアップロード自体は
      // 成功させるため best-effort。
      try {
        await prisma.uploadLedger.create({
          data: { userId: session.user.id, url: result.url, fileId: result.fileId ?? null, folder },
        });
      } catch (ledgerErr) {
        logger.warn("upload ledger record failed", {
          message: ledgerErr instanceof Error ? ledgerErr.message : String(ledgerErr),
        });
      }
      return NextResponse.json({ url: result.url, posterUrl, fileId: result.fileId });
    } catch (err) {
      if (err instanceof UploadTimeoutError) {
        return NextResponse.json({ error: "アップロードがタイムアウトしました" }, { status: 408 });
      }
      logger.error("ImageKit upload error", { message: err instanceof Error ? err.message : String(err) });
      return NextResponse.json({ error: "アップロードに失敗しました" }, { status: 400 });
    }
  } finally {
    releaseUploadSlot(session.user.id);
  }
}
