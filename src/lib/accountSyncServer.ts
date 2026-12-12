// アカウント同期 API (Team B) のサーバー側共有ヘルパ。
// 2026-11-26 アカウント同期ラウンド: ゲーム進捗・投稿下書きをサーバー保存する。
// クライアント側ヘルパは src/lib/accountSync.ts (Team C)。
// - userId は常に NextAuth セッション由来。クライアントが送る userId は絶対に使わない。
// - GameProgress の Prisma フィールドは `game` (契約書の gameKey は API パラメータ名)。
//   schema.prisma の GameProgress は { id, userId, game, data, updatedAt }
//   (createdAt は無い) で @@unique([userId, game])。
// - PostDraft は既存モデルを流用する。userId に @unique は無い
//   (既存 /api/drafts は1ユーザー複数行) ため、アカウント同期の下書きは
//   既存の自動下書きと同じ isAuto=true の行を1ユーザー1件として使う。
// - User.progressMigratedAt は Team A のマイグレーション着地前は
//   schema に存在しない。そのため参照は生 SQL + try/catch の
//   ベストエフォートにし、カラムが無くても API が動くようにしてある。
//   カラム着地後はフラグがそのまま有効になる (再デプロイ不要)。

import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { authOptions } from "./auth";
import { prisma } from "./prisma";
import { isJsonBodyTooLargeError, parseJsonBody } from "./safeJson";

// gameKey: [a-z0-9-_]、最大64文字。
export const GAME_KEY_RE = /^[a-z0-9-_]{1,64}$/;
// data JSON 1件あたりの上限 (バイト)。
export const MAX_DATA_BYTES = 256 * 1024;
// 2026-12-12 連続スイープ 2341 #11: 1ユーザーあたりの進捗キー数・
// 総量の上限。クライアントの正規キーは 11 件 (accountSync.ts の
// GameKey) で各セーブは数KB程度のため、100件・合計4MBあれば通常
// 利用は壊れない。従来はキー任意・無制限で約150MB/時の DB 肥大化が
// 可能だった。
export const MAX_PROGRESS_KEYS = 100;
export const MAX_PROGRESS_TOTAL_BYTES = 4 * 1024 * 1024;
// 下書き content の上限 (文字数)。投稿の500字制限はユーザー決定で撤廃方針の
// ため、ここでは 5000字まで受け付ける (500字制限はかけない)。
export const MAX_DRAFT_CHARS = 5000;

export function isValidGameKey(value: unknown): value is string {
  return typeof value === "string" && GAME_KEY_RE.test(value);
}

export function jsonByteSize(value: unknown): number {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? 0 : Buffer.byteLength(text, "utf8");
  } catch {
    // 2026-11-27 0941 #13: 深くネストした data で JSON.stringify が
    // RangeError を投げ、500 になっていた。サイズ上限超過として扱い、
    // 呼び出し側が 413 で拒否できるようにする (Infinity は常に上限超え)。
    return Number.POSITIVE_INFINITY;
  }
}

export function err(status: number, message: string): NextResponse {
  return NextResponse.json({ ok: false, error: message }, { status });
}

export const unauth = () => err(401, "未認証");

/** セッションから userId を取る。無ければ null。 */
export async function requireUserId(): Promise<string | null> {
  const session = await getServerSession(authOptions);
  const id = (session?.user as { id?: unknown } | undefined)?.id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

/** JSON ボディを読む。パース失敗は 400。巨大ボディは 413。
 * 2026-11-27 0941 #8: 生 req.json() ではサイズ上限がなく、チャンク転送で
 * ミドルウェアの 2MB 上限 (Content-Length 経由のみ) を迂回できたため、
 * parseJsonBody (1MB 上限) に寄せる。呼び出し側の { ok, res } 契約は維持する。 */
export async function readJsonBody(
  req: Request
): Promise<{ ok: true; body: unknown } | { ok: false; res: NextResponse }> {
  let body: unknown;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) {
      return { ok: false, res: err(413, "リクエストボディが大きすぎます") };
    }
    return { ok: false, res: err(400, "JSON ボディが不正です") };
  }
  return { ok: true, body };
}

/** User.progressMigratedAt を読む。カラム未着地 (Team A のマイグレーション前) は null。 */
export async function getProgressMigratedAt(userId: string): Promise<Date | null> {
  try {
    const rows = await prisma.$queryRaw<Array<{ progressMigratedAt: Date | null }>>`
      SELECT "progressMigratedAt" FROM "User" WHERE id = ${userId}`;
    return rows[0]?.progressMigratedAt ?? null;
  } catch {
    return null;
  }
}

/** User.progressMigratedAt を設定する。カラム未着地の場合は false を返し、呼び出し側は無視する。 */
export async function setProgressMigratedAt(userId: string): Promise<boolean> {
  try {
    await prisma.$executeRaw`
      UPDATE "User" SET "progressMigratedAt" = NOW() WHERE id = ${userId}`;
    return true;
  } catch {
    return false;
  }
}

/** アカウント同期用の下書き (isAuto=true) を1件取得する。 */
export async function findAccountDraft(userId: string) {
  return prisma.postDraft.findFirst({
    where: { userId, isAuto: true },
    orderBy: { updatedAt: "desc" },
  });
}
