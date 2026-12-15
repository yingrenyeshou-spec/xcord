import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { normalizeVisibility, isValidVisibility, canViewPost, getCloseFriendOwnerIds, getFollowingIds } from "@/lib/visibility";
import { attachmentMetaSchema, contentSchema, imageUrlSchema } from "@/lib/validation";
import { hasActiveTimeout } from "@/lib/timeout";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { requireAdminSession } from "@/lib/requireAdmin";
import { runChatCommand } from "@/lib/chatCommands";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";

const MAX_SCHEDULE_DAYS = 30;
const MAX_ACTIVE = 100;

// src/app/api/posts/route.ts の canViewPrivateAccount と同じ判定
// (鍵アカの投稿は、フォロワー・本人・管理者だけが引用できる)。
// src/lib/visibility.ts には無いため、ここで最小限に実装する。
function canViewPrivateAccount({
  meId,
  isAdmin,
  authorId,
  authorPrivate,
  allowedAuthorIds,
}: {
  meId?: string;
  isAdmin?: boolean;
  authorId: string;
  authorPrivate?: boolean | null;
  allowedAuthorIds: Set<string>;
}) {
  if (isAdmin) return true;
  if (!authorPrivate) return true;
  if (meId && meId === authorId) return true;
  return allowedAuthorIds.has(authorId);
}

// GET /api/scheduled-posts → 自分の予約投稿一覧（日時順）
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const posts = await prisma.scheduledPost.findMany({
    where: { authorId: session.user.id },
    orderBy: { scheduledAt: "asc" },
  });
  return NextResponse.json({ posts });
}

// POST /api/scheduled-posts  body: { content, images?, attachmentMeta?, visibility?, replyPolicy?, quotePostId?, isSensitive?, scheduledAt }
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

  if (isRateLimited(`schedule-post:${me}`, 20, 3_600_000)) {
    return NextResponse.json({ error: "予約の回数が多すぎます。しばらく待ってください" }, { status: 429 });
  }

  // 2026-12-09 連続スイープ 1941 #8: 生 req.json() を parseJsonBody に寄せる
  // (1MB 上限・413。投稿作成・下書き POST と同じ)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  // 2026-12-15 連続スイープ 0341 #4: 予約作成の冪等キー。応答が届かず
  // 再送された場合は既存の予約を返す (日時が近づいてリードタイム判定に
  // 引っかかる前に返すため、他の検証より先に照合する)。
  const clientRequestId =
    typeof body.clientRequestId === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(body.clientRequestId)
      ? body.clientRequestId
      : null;
  if (clientRequestId) {
    const existing = await prisma.scheduledPost.findFirst({
      where: { authorId: me, clientRequestId },
    }).catch(() => null);
    if (existing) return NextResponse.json({ ok: true, post: existing });
  }
  // 2026-11-20 19:41 #13: 500 字超は無言で切り詰めず 400 にする
  // (通常投稿の postCreateSchema と同じ)。切り詰めると末尾が欠けた
  // 本文で予約・公開されてしまい投稿者が気づかないため。
  // 2026-11-23 0341 #18: 予約作成の API 直叩きでもチャットコマンドを展開する
  // (コンポーザーは展開済みで送るため、展開済み文言は runChatCommand が null を
  // 返してそのまま通る。二重展開は起きない)。
  const content = runChatCommand(typeof body.content === "string" ? body.content.trim() : "") ?? (typeof body.content === "string" ? body.content.trim() : "");
  if (content.length > 500) return NextResponse.json({ error: "本文は500字までです" }, { status: 400 });
  // 19:41 #4: 予約投稿も投稿作成と同じ制御文字チェックを受ける。
  // contentSchema は safeText(500) (制御文字を含むと 400)。
  if (content && !contentSchema.safeParse(content).success) {
    return NextResponse.json({ error: "制御文字は使用できません" }, { status: 400 });
  }
  // 19:41 #4: タイムアウト中の予約は 403 (投稿作成・編集と同じ)。
  if (await hasActiveTimeout(me)) {
    return NextResponse.json({ error: "タイムアウト中は予約投稿できません" }, { status: 403 });
  }
  // C1 (2026-11-19): 予約投稿も投稿と同じホスト制限 (ImageKit + Giphy) を適用する。
  // 従来は https?:// 形式のみで、予約の公開時は /api/internal/scheduled-posts が
  // postCreateSchema を通さず直接 prisma.post.create するため、外部 URL が
  // そのまま公開投稿になっていた。400 にはせず不許可 URL だけ除去する。
  const images = Array.isArray(body.images) ? body.images.filter((u: any) => typeof u === "string" && imageUrlSchema.safeParse(u).success).slice(0, 4) : [];
  // 2026-12-09 連続スイープ 1941 #4: 引用のみの予約はできない
  // (通常投稿の 0341 #4 と同じ。引用にはコメントまたは画像が必要)。
  // 旧コメント「引用のみの投稿も予約できる」は 0341 #4 以前の記述で陳腐化していた。
  const quotePostIdEarly = typeof body.quotePostId === "string" && body.quotePostId ? body.quotePostId : null;
  if (!content && images.length === 0 && !quotePostIdEarly) return NextResponse.json({ error: "投稿内容を入力してください" }, { status: 400 });
  if (quotePostIdEarly && !content && images.length === 0) return NextResponse.json({ error: "引用にはコメントまたは画像が必要です" }, { status: 400 });

  const scheduledAt = new Date(body.scheduledAt);
  if (Number.isNaN(scheduledAt.getTime())) return NextResponse.json({ error: "予約日時が不正です" }, { status: 400 });
  const now = Date.now();
  // 2026-12-09 連続スイープ 1941 #18: 最小リードタイム 60 秒を要求する
  // (クライアント PostComposer と同条件。数秒先の予約はワーカーの 60 秒周期で
  // 公開が遅れるため、サーバー側でも弾く)。
  if (scheduledAt.getTime() < now + 60_000) return NextResponse.json({ error: "予約日時は現在から1分以上先にしてください" }, { status: 400 });
  if (scheduledAt.getTime() > now + MAX_SCHEDULE_DAYS * 24 * 60 * 60 * 1000) {
    return NextResponse.json({ error: `予約できるのは${MAX_SCHEDULE_DAYS}日先までです` }, { status: 400 });
  }

  // 2026-12-04 連続スイープ 1141 #13: ここは早期の速攻チェックにすぎない。
  // 本当の上限判定は作成時のトランザクション内で行う (下の $transaction 参照)。
  const activeCount = await prisma.scheduledPost.count({ where: { authorId: me } });
  if (activeCount >= MAX_ACTIVE) return NextResponse.json({ error: `予約投稿は${MAX_ACTIVE}件までです` }, { status: 400 });

  // attachmentMetaSchema は .optional() のため未指定でも safeParse が成功し
  // data が undefined になる。body を直接 filter すると 500 になるため、
  // パース済みの data を使う (未指定・不正なら null)。
  const parsedAttachmentMeta = attachmentMetaSchema.safeParse(body.attachmentMeta);
  const attachmentMeta = parsedAttachmentMeta.success && parsedAttachmentMeta.data
    ? parsedAttachmentMeta.data.filter((m: any) => images.includes(m.url))
    : null;
  // 不正な visibility は public へ丸めず 400 にする (fail-open 防止)。
  // scheduled-posts/[id] の編集時と同じ文言。
  if (body.visibility !== undefined && !isValidVisibility(body.visibility)) {
    return NextResponse.json({ error: "公開範囲が不正です" }, { status: 400 });
  }
  const visibility = normalizeVisibility(body.visibility);
  // 2026-12-10 連続スイープ 1141 #9: 無効な replyPolicy は黙って
  // "everyone" 化せず 400 にする (PATCH 側と同じ。未指定は従来通り "everyone")。
  if (body.replyPolicy !== undefined && !["everyone", "following", "mentioned"].includes(body.replyPolicy)) {
    return NextResponse.json({ error: "返信設定が不正です" }, { status: 400 });
  }
  const replyPolicy = ["everyone", "following", "mentioned"].includes(body.replyPolicy) ? body.replyPolicy : "everyone";
  // 2026-11-19 03:41 連続スイープ D1: 引用・センシティブ指定も予約に含める。
  // quotePostId は存在する投稿 ID か検証する (無い ID を黙って予約しない)。
  const quotePostId = typeof body.quotePostId === "string" && body.quotePostId ? body.quotePostId : null;
  // 2026-11-20 03:41 #13: 予約した引用の quoteMode を保存する
  // ("normal" | "image-only"、それ以外は "normal")。
  const quoteMode = body.quoteMode === "image-only" ? "image-only" : "normal";
  if (quotePostId) {
    const quoted = await prisma.post.findUnique({
      where: { id: quotePostId },
      include: { author: { select: { id: true, isPrivate: true } } },
    });
    if (!quoted) return NextResponse.json({ error: "引用元の投稿が見つかりません" }, { status: 404 });
    // 2026-11-20 03:41 #10: 予約作成時も通常投稿 (posts/route.ts:1107-1131)
    // と同じ引用チェックを適用する (鍵アカ・visibility・close/self 引用禁止)。
    // 存在確認だけでは見られないはずの投稿を予約経由で引用できてしまう。
    // 2026-11-21 B8 #10: JWT の isAdmin クレームは降格後も最大 30 日残るため、
    // 管理者判定は DB で再確認する (通常投稿・投票と同じ)。
    const isAdmin = session.user.isAdmin ? !!(await requireAdminSession()) : false;
    const [followingIdsForQuote, closeFriendOwnerIdsForQuote] = await Promise.all([
      getFollowingIds(me),
      getCloseFriendOwnerIds(me),
    ]);
    const quoteAccountAllowed = canViewPrivateAccount({
      meId: me,
      isAdmin,
      authorId: quoted.authorId,
      authorPrivate: quoted.author.isPrivate,
      allowedAuthorIds: followingIdsForQuote,
    });
    const quoteVisibilityAllowed = canViewPost({
      meId: me,
      isAdmin,
      authorId: quoted.authorId,
      visibility: quoted.visibility,
      followingIds: followingIdsForQuote,
      closeFriendOwnerIds: closeFriendOwnerIdsForQuote,
    });
    // 2026-12-13 連続スイープ 1941 #2: 通常投稿と同じくブロック／ミュート
    // 除外集合も通す (予約経由の引用だけ素通りしていた)。
    const excludedAuthorIdsForQuote = await getExcludedAuthorIds(me);
    if (
      !quoteAccountAllowed ||
      !quoteVisibilityAllowed ||
      ["close", "self"].includes(quoted.visibility) ||
      (!isAdmin && quoted.authorId !== me && excludedAuthorIdsForQuote.has(quoted.authorId))
    ) {
      return NextResponse.json({ error: "この投稿を引用する権限がありません" }, { status: 403 });
    }
    // 2026-11-20 11:41 #19: 引用の引用は禁止する (通常投稿と同じ)。
    // 引用付き投稿を引用すると内側の引用が無言で落ちるため。
    if (quoted.quotePostId) {
      return NextResponse.json({ error: "引用付きの投稿をさらに引用することはできません。元の投稿を直接引用してください" }, { status: 400 });
    }
  }
  // 2026-12-07 blitz 1941 #8: 真偽値以外は 400 にする。従来は
  // `!!body.isSensitive` で文字列 "false" も真とみなしていた
  // (通常投稿は zod z.boolean()、下書き POST は真偽値以外で 400)。
  if (body.isSensitive !== undefined && typeof body.isSensitive !== "boolean") {
    return NextResponse.json({ error: "isSensitive は真偽値で指定してください" }, { status: 400 });
  }
  const isSensitive = body.isSensitive === true;

  // 2026-12-04 連続スイープ 1141 #13: 上限チェックを count + create と同じ
  // トランザクション内で行う (check-then-create の競合で 101 件以上になるのを防ぐ)。
  // Read Committed では並行トランザクションが両方 99 件を見て素通りしうるため
  // Serializable 分離レベルで実行し、直列化失敗 (P2034) は再試行する。
  // 3 回とも直列化失敗したら 409 (ピン留めの CAS と同じ文言)。
  let created: Awaited<ReturnType<typeof prisma.scheduledPost.create>> | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      created = await prisma.$transaction(
        async (tx) => {
          const countInTx = await tx.scheduledPost.count({ where: { authorId: me } });
          if (countInTx >= MAX_ACTIVE) return null;
          return tx.scheduledPost.create({
            data: { authorId: me, content, images, attachmentMeta, visibility, replyPolicy, quotePostId, quoteMode, isSensitive, scheduledAt, clientRequestId },
          });
        },
        { isolationLevel: "Serializable" }
      );
      break;
    } catch (e: any) {
      // 2026-12-15 連続スイープ 0341 #4: 並行再送の冪等キー競合は
      // 先に作られた予約を成功として返す。
      if (e?.code === "P2002" && clientRequestId) {
        const existing = await prisma.scheduledPost.findFirst({
          where: { authorId: me, clientRequestId },
        }).catch(() => null);
        if (existing) return NextResponse.json({ ok: true, post: existing });
      }
      if (e?.code === "P2034" && attempt < 2) continue;
      if (e?.code === "P2034") return NextResponse.json({ error: "混雑しています。もう一度お試しください" }, { status: 409 });
      throw e;
    }
  }
  if (!created) return NextResponse.json({ error: `予約投稿は${MAX_ACTIVE}件までです` }, { status: 400 });
  return NextResponse.json({ ok: true, post: created });
}
