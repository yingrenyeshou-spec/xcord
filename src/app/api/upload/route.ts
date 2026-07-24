import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getImageKit } from "@/lib/imagekit-server";
import { isRateLimited } from "@/lib/rateLimit";
import { logger } from "@/lib/logger";
import { validateUploadFile } from "@/lib/uploadValidation";

// 投稿/アイコン/DM/チャンネル画像を ImageKit にアップロードし、URLだけを返す
// (DBには画像本体ではなくこのURLを保存する)

export const runtime = "nodejs";

// 8MB → 25MB (Nitro風にアニメGIFアイコン/絵文字/バナーを無料開放するため、
// 圧縮をスキップしてそのままアップロードされるアニメ画像にも十分な余裕を持たせる)
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_OTHER_BYTES = 40 * 1024 * 1024; // 40MB (動画・その他ファイル)
const ALLOWED_FOLDERS = new Set(["posts", "avatars", "dm", "channels", "emojis", "stories"]);

// 画像に加えて、動画・HTMLファイルなどメッセージへの添付を許可する種類。
// 実行可能ファイルやスクリプト等、危険なものは含めない。
const ALLOWED_PREFIXES = ["image/", "video/", "audio/"];
const ALLOWED_EXACT = new Set([
  "text/html",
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
    "text/html": "html",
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

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (isRateLimited(`upload:user:${session.user.id}`, 20, 60_000) || isRateLimited(`upload:ip:${ip}`, 60, 60_000)) {
    return NextResponse.json({ error: "アップロード回数が多すぎます" }, { status: 429 });
  }

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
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
  const validation = validateUploadFile(file, originalName, mimeType, folder);
  if (!validation.ok) return NextResponse.json({ error: validation.error }, { status: 400 });

  try {
    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const ext = resolveExtension(originalName, mimeType);

    const result = await getImageKit().upload({
      file: buffer,
      fileName: `${session.user.id}-${Date.now()}.${ext}`,
      folder: `/${folder}`,
      useUniqueFileName: true,
    });

    return NextResponse.json({ url: result.url });
  } catch (err) {
    logger.error("ImageKit upload error", { message: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: "アップロードに失敗しました" }, { status: 400 });
  }
}
