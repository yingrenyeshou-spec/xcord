import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { dmCreateSchema } from "@/lib/validation";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { pushDmMessage, pushUnreadChanged } from "@/lib/realtimeNotify";
import { hasActiveTimeout } from "@/lib/timeout";
import { ensureDMRequest } from "@/lib/dmRequests";

const replyInclude = {
  replyTo: {
    select: {
      id: true,
      content: true,
      images: true,
      sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
    },
  },
} as const;

export async function GET(req: Request, context: { params: Promise<{ userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  const other = params.userId;

  // B6: POST と同じく、ブロック関係がある相手の履歴は返さない。
  // 従来の GET はブロック確認なしに最大 200 件返し、既読まで付けていた。
  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: me, blockedId: other },
        { blockerId: other, blockedId: me },
      ],
    },
    select: { id: true },
  });
  if (block) return NextResponse.json({ error: "ブロック関係のため表示できません" }, { status: 403 });

  // P0-7: カーソルページング（チャンネル/グループと同じ契約）。
  // `before=<ISO時刻>` でそれより前の 50 件を新しい順に取り、時系列に反転して返す。
  const { searchParams } = new URL(req.url);
  const beforeParam = searchParams.get("before");
  const beforeDate =
    beforeParam && !Number.isNaN(Date.parse(beforeParam)) ? new Date(beforeParam) : null;

  const messages = await prisma.directMessage.findMany({
    where: {
      OR: [
        { senderId: me, receiverId: other },
        { senderId: other, receiverId: me },
      ],
      ...(beforeDate ? { createdAt: { lt: beforeDate } } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 50,
    include: {
      sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      reactions: { select: { userId: true, emoji: true } },
      ...replyInclude,
    },
  });

  // 初回表示（before なし）のときだけ既読化する。過去分を辿る取得では
  // すでに開いた会話の既読状態を変えない。
  if (!beforeDate) {
    const marked = await prisma.directMessage.updateMany({
      where: { senderId: other, receiverId: me, read: false },
      data: { read: true },
    });
    // 既読にした分、自分の全端末のバッジを更新させる
    if (marked.count > 0) pushUnreadChanged([me], { kind: "dm", partnerId: other });
  }

  return NextResponse.json(messages.reverse());
}

export async function POST(req: Request, context: { params: Promise<{ userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  if (params.userId === session.user.id) {
    return NextResponse.json({ error: "自分自身にはDMを送信できません" }, { status: 400 });
  }

  const recipient = await prisma.user.findUnique({ where: { id: params.userId }, select: { id: true } });
  if (!recipient) {
    return NextResponse.json({ error: "送信先ユーザーが見つかりません" }, { status: 404 });
  }

  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: session.user.id, blockedId: params.userId },
        { blockerId: params.userId, blockedId: session.user.id },
      ],
    },
  });
  if (block) return NextResponse.json({ error: "ブロック関係のためDMを送信できません" }, { status: 403 });

  // F3: タイムアウト中は DM を送信できない (従来はチャンネル投稿のみ制限されていた)
  if (await hasActiveTimeout(session.user.id)) {
    return NextResponse.json({ error: "タイムアウト中はメッセージを送信できません" }, { status: 403 });
  }

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (isRateLimited(`dm:user:${session.user.id}`, 10, 10_000) || isRateLimited(`dm:ip:${ip}`, 30, 10_000)) {
    return NextResponse.json({ error: "メッセージの送信間隔が短すぎます" }, { status: 429 });
  }

  const parsed = dmCreateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  const body = parsed.data;
  const content = body.content;
  const images = body.images;
  const replyToId = body.replyToId || null;
  if (!content.trim() && images.length === 0 && !body.imageUrl) return NextResponse.json({ error: "内容が空です" }, { status: 400 });

  let safeReplyToId: string | null = null;
  if (replyToId) {
    const replyTarget = await prisma.directMessage.findFirst({
      where: {
        id: replyToId,
        OR: [
          { senderId: session.user.id, receiverId: params.userId },
          { senderId: params.userId, receiverId: session.user.id },
        ],
      },
    });
    if (!replyTarget) return NextResponse.json({ error: "返信先メッセージが見つかりません" }, { status: 400 });
    safeReplyToId = replyTarget.id;
  }

  try {
    const dm = await prisma.$transaction(async (tx) =>
      tx.directMessage.create({
        data: {
          senderId: session.user.id,
          receiverId: params.userId,
          content,
          imageUrl: images[0] || body.imageUrl || null,
          images,
          replyToId: safeReplyToId,
        },
        include: {
          sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
          ...replyInclude,
        },
      })
    );

    pushDmMessage({ ...dm, reactions: [] });
    // フォロー外からの DM はメッセージ申請になる（承認されるまで相手の一覧に出ない）。
    await ensureDMRequest(session.user.id, params.userId);
    return NextResponse.json({ ...dm, reactions: [] });
  } catch (error) {
    return prismaErrorResponse(error, "dm.create");
  }
}
