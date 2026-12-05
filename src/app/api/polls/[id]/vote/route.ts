// 投票エンドポイント
// POST /api/polls/[id]/vote  body: { optionIds: string[] }
//   - 単一選択の投票では、既存の自分の票をすべて削除してから1件だけ入れる
//   - 複数選択の投票では、送られてきた optionIds をそのまま自分の投票集合として上書き
//   - 期限切れの投票には投票不可
// GET  /api/polls/[id]/vote  現時点の集計 (匿名) を返す
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { shapePoll } from "@/lib/pollTypes";
import { isRateLimited } from "@/lib/rateLimit";
import { canInteractWithPost } from "@/lib/postAccess";
import { hasActiveTimeout } from "@/lib/timeout";
import { requireAdminSession } from "@/lib/requireAdmin";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";

export async function GET(_req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  // 2026-11-21 B8 #11: 全投票行ではなく「選択肢ごとの件数（_count）＋自分の投票」
  // だけ取得する（フィード・詳細と同じ shapePoll の _count 形式）。
  const poll = await prisma.poll.findUnique({
    where: { id: params.id },
    include: {
      options: { include: { _count: { select: { votes: true } } } },
      votes: meId ? { where: { userId: meId }, select: { optionId: true, userId: true } } : false,
    },
  });
  if (!poll) return NextResponse.json({ error: "投票が見つかりません" }, { status: 404 });
  // 2026-11-20 19:41 #16: JWT の isAdmin クレームは降格後も最大 30 日残るため、
  // 管理者判定は DB で再確認する (詳細 GET と同じ)。
  const isAdmin = session?.user?.isAdmin ? !!(await requireAdminSession()) : false;
  // 19:41 #5: フォロワー限定・親しい友達限定の投票の途中経過が、
  // 見られなくなったはずの相手にも読めないよう、紐づく投稿の
  // 可視性・ブロック確認を通す (POST と同じ canInteractWithPost)。
  const post = await prisma.post.findUnique({
    where: { id: poll.postId },
    include: { author: { select: { isPrivate: true } } },
  });
  if (!post) return NextResponse.json({ error: "投票が見つかりません" }, { status: 404 });
  const allowed = await canInteractWithPost({
    meId,
    isAdmin,
    authorId: post.authorId,
    visibility: post.visibility,
    authorPrivate: post.author?.isPrivate,
  });
  if (!allowed) return NextResponse.json({ error: "この投稿は表示できません" }, { status: 403 });
  return NextResponse.json(shapePoll(poll, meId));
}

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  // 2026-11-20 19:41 #6: タイムアウト中は投票できない (投稿・編集・リアクションと同じ)。
  if (await hasActiveTimeout(session.user.id)) {
    return NextResponse.json({ error: "タイムアウト中は投票できません" }, { status: 403 });
  }

  // 01:41 #4: 投票の連打で票を書き換え続けるのを防ぐ (30回/分)。
  if (isRateLimited(`poll-vote:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "投票が多すぎます。少し待ってください" }, { status: 429 });
  }

  // 2026-12-04 連続スイープ 1141 #20: 生 req.json() を parseJsonBody に寄せる
  // (1MB 上限・413)。不正 JSON は従来通り {} 扱い (有効な選択肢なしの 400 になる)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const optionIds: string[] = Array.isArray(body.optionIds) ? body.optionIds.filter((x: any) => typeof x === "string") : [];

  const poll = await prisma.poll.findUnique({
    where: { id: params.id },
    include: { options: { select: { id: true } } },
  });
  if (!poll) return NextResponse.json({ error: "投票が見つかりません" }, { status: 404 });
  // 03:41 #3 / 19:41 #5: 投票も紐づく投稿の可視性・ブロック確認を通す
  // (GET と同じ canInteractWithPost)。見られない投稿には投票できない。
  const post = await prisma.post.findUnique({
    where: { id: poll.postId },
    include: { author: { select: { isPrivate: true } } },
  });
  if (!post) return NextResponse.json({ error: "投票が見つかりません" }, { status: 404 });
  // 2026-11-20 19:41 #16: JWT の isAdmin クレームは降格後も最大 30 日残るため、
  // 管理者判定は DB で再確認する (詳細 GET と同じ)。
  const isAdmin = session.user.isAdmin ? !!(await requireAdminSession()) : false;
  const allowed = await canInteractWithPost({
    meId: session.user.id,
    isAdmin,
    authorId: post.authorId,
    visibility: post.visibility,
    authorPrivate: post.author?.isPrivate,
  });
  if (!allowed) return NextResponse.json({ error: "この投稿は表示できません" }, { status: 403 });
  if (poll.closesAt.getTime() <= Date.now()) {
    return NextResponse.json({ error: "この投票は締め切られています" }, { status: 400 });
  }

  const validIds = new Set(poll.options.map((o) => o.id));
  const requested = optionIds.filter((id) => validIds.has(id));
  if (requested.length === 0) {
    return NextResponse.json({ error: "有効な選択肢がありません" }, { status: 400 });
  }
  if (!poll.multiSelect && requested.length > 1) {
    return NextResponse.json({ error: "この投票は単一選択です" }, { status: 400 });
  }

  // 自分の既存票を全削除 → 送られてきた optionIds を新規追加
  await prisma.$transaction([
    prisma.pollVote.deleteMany({ where: { pollId: poll.id, userId: session.user.id } }),
    prisma.pollVote.createMany({
      data: requested.map((oid) => ({
        pollId: poll.id,
        optionId: oid,
        userId: session.user.id!,
      })),
      skipDuplicates: true,
    }),
  ]);

  const updated = await prisma.poll.findUnique({
    where: { id: poll.id },
    include: {
      options: { include: { _count: { select: { votes: true } } } },
      votes: { where: { userId: session.user.id }, select: { optionId: true, userId: true } },
    },
  });
  return NextResponse.json(shapePoll(updated, session.user.id));
}
