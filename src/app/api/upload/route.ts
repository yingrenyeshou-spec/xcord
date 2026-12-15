import { getClientIp } from "@/lib/clientIp";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getImageKit } from "@/lib/imagekit-server";
import { videoPosterUrl } from "@/lib/imagekitUrl";
import { isRateLimited } from "@/lib/rateLimit";
import { logger } from "@/lib/logger";
import { normalizeUploadMimeType, validateUploadFile } from "@/lib/uploadValidation";
import { prisma } from "@/lib/prisma";
import { jstDayKey, jstDayStart } from "@/lib/dayLog";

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

// 2026-12-15 連続スイープ 0941 A #1: ユーザー単位の日次総量クォータ。
// 従来は 20回/分・最大40MB/件のみで総量無制限 (理論上 40MB×20×60×24
// = 約1.1TB/日・人) となり、ImageKit の容量・帯域を1アカウントで
// 枯渇させられた。1GiB/日・200件/日なら 40MB 動画を25本/日まで
// 許容しつつ (通常の投稿・DM・ストーリー利用ではまず届かない)、
// 枯渇速度を1人あたり1GiB/日に抑える。
// 数え方: 当日 (JST) の UploadLedger 合計を初期値とし、以後は
// プロセス内カウンタで予約する。台帳行が消えるのは7日掃除のとき
// だけなので当日分は残る。マイグレーション未着地 (size 列なし) や
// DB 障害時は件数だけ台帳から拾い、バイト数はプロセス内分のみで
// 数える best-effort (アップロード自体は止めない)。
// 並行すり抜け対策: ユーザー単位ロックで「初期値取得→判定→予約」を
// 直列化する (同時アップロード自体も1人1本に制限済みだが、枠上限を
// 緩めた場合や複数インスタンスでも台帳初期値で大半を捕まえる)。
const DAILY_UPLOAD_MAX_BYTES = 1024 * 1024 * 1024; // 1GiB/日
const DAILY_UPLOAD_MAX_COUNT = 200; // 200件/日

type DailyUploadUsage = { dayKey: string; bytes: number; count: number; seeded: boolean };
const dailyUploadUsageByUser = new Map<string, DailyUploadUsage>();
const dailyUploadLocks = new Map<string, Promise<unknown>>();

function withDailyUploadLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const prev = dailyUploadLocks.get(userId) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  dailyUploadLocks.set(userId, run.catch(() => {}));
  return run;
}

function currentDailyUsage(userId: string): DailyUploadUsage {
  const dayKey = jstDayKey(new Date());
  let usage = dailyUploadUsageByUser.get(userId);
  if (!usage || usage.dayKey !== dayKey) {
    usage = { dayKey, bytes: 0, count: 0, seeded: false };
    dailyUploadUsageByUser.set(userId, usage);
  }
  return usage;
}

async function seedDailyUsage(userId: string, usage: DailyUploadUsage): Promise<void> {
  const since = jstDayStart(usage.dayKey);
  try {
    const agg = await prisma.uploadLedger.aggregate({
      where: { userId, createdAt: { gte: since } },
      _sum: { size: true },
      _count: { _all: true },
    });
    usage.bytes = Math.max(usage.bytes, agg._sum.size ?? 0);
    usage.count = Math.max(usage.count, agg._count._all);
    usage.seeded = true;
  } catch {
    // size 列未着地など。件数だけでも台帳から拾う (次回また試す)。
    try {
      const count = await prisma.uploadLedger.count({
        where: { userId, createdAt: { gte: since } },
      });
      usage.count = Math.max(usage.count, count);
    } catch {
      // 台帳自体が無い/DB障害: プロセス内カウンタのみで続行する。
    }
  }
}

/** 本文受信前の早期判定 (content-length 基準・予約はしない)。 */
async function dailyQuotaWouldExceed(userId: string, approxBytes: number): Promise<boolean> {
  return withDailyUploadLock(userId, async () => {
    const usage = currentDailyUsage(userId);
    if (!usage.seeded) await seedDailyUsage(userId, usage);
    // multipart のオーバーヘッド分だけ緩め、最終判定は実サイズで行う。
    return (
      usage.count >= DAILY_UPLOAD_MAX_COUNT ||
      usage.bytes + approxBytes > DAILY_UPLOAD_MAX_BYTES + 512 * 1024
    );
  });
}

/** 実サイズで予約する。成功したら true (失敗時は呼び出し側で解放)。 */
async function reserveDailyQuota(userId: string, bytes: number): Promise<boolean> {
  return withDailyUploadLock(userId, async () => {
    const usage = currentDailyUsage(userId);
    if (!usage.seeded) await seedDailyUsage(userId, usage);
    if (usage.count + 1 > DAILY_UPLOAD_MAX_COUNT || usage.bytes + bytes > DAILY_UPLOAD_MAX_BYTES) {
      return false;
    }
    usage.count += 1;
    usage.bytes += bytes;
    return true;
  });
}

function releaseDailyQuota(userId: string, bytes: number): void {
  const usage = dailyUploadUsageByUser.get(userId);
  if (!usage) return;
  usage.count = Math.max(0, usage.count - 1);
  usage.bytes = Math.max(0, usage.bytes - bytes);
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
const ALLOWED_FOLDERS = new Set(["posts", "avatars", "dm", "channels", "emojis", "stories", "servers", "games", "wiki", "logs", "live"]);

// 画像に加えて、動画・音声・一般的なドキュメント/アーカイブを添付できる。
// 実行可能ファイルやHTMLなど、ブラウザ実行につながりやすい形式は許可しない。
const ALLOWED_PREFIXES = ["image/", "video/", "audio/"];
const ALLOWED_EXACT = new Set([
  "text/plain",
  "application/pdf",
  "application/zip",
]);

function isAllowedType(type: string): boolean {
  // 2026-12-15: MediaRecorder の "video/webm;codecs=vp9,opus" 等は
  // 呼び出し側で normalizeUploadMimeType により素の MIME にしてから
  // ここへ渡す。空・汎用 MIME は validateUploadFile が中身 (マジック
  // バイト) から判定するので、ここでは素通りさせて後段に任せる
  // (中身が許可形式でなければ後段が理由付きで弾く)。
  if (!type || type === "application/octet-stream") return true;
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
  // 日次総量クォータの早期判定。本文 (最大40MB) を受け切ってから
  // 弾くのは帯域の無駄なので、content-length で明らかな超過は先に返す。
  if (await dailyQuotaWouldExceed(session.user.id, Math.max(0, contentLength))) {
    return NextResponse.json(
      { error: "本日のアップロード上限 (1GB・200件) に達しています" },
      { status: 429 }
    );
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

    const mimeType = normalizeUploadMimeType("type" in file ? (file as File).type : "");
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
    // MIME 空で中身から画像と判定された場合も画像上限 (25MB) を守る。
    if (validation.mimeType.startsWith("image/") && file.size > MAX_IMAGE_BYTES) {
      return NextResponse.json(
        { error: `ファイルが大きすぎます(${Math.floor(MAX_IMAGE_BYTES / (1024 * 1024))}MBまで)` },
        { status: 400 }
      );
    }

    // 実サイズで日次クォータを予約する (並行すり抜け防止)。
    if (!(await reserveDailyQuota(session.user.id, file.size))) {
      return NextResponse.json(
        { error: "本日のアップロード上限 (1GB・200件) に達しています" },
        { status: 429 }
      );
    }
    let quotaSettled = false;
    try {
      const arrayBuffer = await withDeadline(file.arrayBuffer(), deadlineAt);
      const buffer = Buffer.from(arrayBuffer);
      // 保存拡張子は検証済みの正しいものを使う (元の名前の拡張子が
      // 中身とずれている場合に偽装したまま保存しない)。
      const ext = validation.ext || resolveExtension(originalName, validation.mimeType);

      quotaSettled = true; // 転送開始後はタイムアウトでも裏で完了しうるため予約を保持する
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
        validation.mimeType.startsWith("video/") ? videoPosterUrl(result.url) : null;
      // 2026-11-26 1341 #1 (Team C): fileId も返す。DB には URL しか保存
      // されない現状では削除時に URL から逆引きするが、将来 fileId 列が
      // 追加されれば (要マイグレーション) こちらを保存して直接削除できる。
      // 2026-12-15 連続スイープ 0541 DM #6: アップロード台帳へ記録する。
      // 送らなかった添付は server.js の定期掃除が未参照のまま7日で消す。
      // 台帳テーブル未着地 (マイグレーション前) でもアップロード自体は
      // 成功させるため best-effort。
      try {
        await prisma.uploadLedger.create({
          data: { userId: session.user.id, url: result.url, fileId: result.fileId ?? null, folder, size: file.size },
        });
      } catch {
        // size 列未着地 (マイグレーション前) では size なしで記録し、
        // 孤児掃除用の台帳自体は欠かさない。
        try {
          await prisma.uploadLedger.create({
            data: { userId: session.user.id, url: result.url, fileId: result.fileId ?? null, folder },
          });
        } catch (ledgerErr) {
          logger.warn("upload ledger record failed", {
            message: ledgerErr instanceof Error ? ledgerErr.message : String(ledgerErr),
          });
        }
      }
      return NextResponse.json({ url: result.url, posterUrl, fileId: result.fileId });
    } catch (err) {
      // 転送開始前の失敗・明確な転送失敗は予約を戻す。転送中の
      // タイムアウトは裏で完了している可能性があるため戻さない。
      if (!quotaSettled || !(err instanceof UploadTimeoutError)) {
        releaseDailyQuota(session.user.id, file.size);
      }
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
