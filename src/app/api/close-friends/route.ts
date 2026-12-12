// 親しい友達 (Close Friends) の一覧取得 / 追加。
// - GET  : 自分が「親しい友達」に指定した相手の一覧
// - POST : { username } を親しい友達に追加
//   ※ Instagram に倣い、相手にはこの指定は通知されない(サイレント)
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

const MAX_CLOSE_FRIENDS = 100;

const userBrief = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  isVerified: true,
  isAdmin: true,
  isPrivate: true,
} as const;

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-07 blitz C1 (2341 #13): 兄弟ルートと同じユーザー単位
  // 30回/分のバケットを付ける。POST の `close-friends:` バケットとは
  // 別キーにする (GET の連打で追加の 30回/分枠を食い潰さないため)。
  if (isRateLimited(`close-friends-get:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  // 2026-12-07 連続スイープ 2341 #8: ブロック関係の相手は一覧に出さない
  // （ブロック時に行は消すが、競合で残った行の二重の防壁）。
  const blocks = await prisma.block.findMany({
    where: { OR: [{ blockerId: session.user.id }, { blockedId: session.user.id }] },
    select: { blockerId: true, blockedId: true },
  });
  const blockedIds = new Set(blocks.map((b) => (b.blockerId === session.user.id ? b.blockedId : b.blockerId)));
  const rows = await prisma.closeFriend.findMany({
    where: { ownerId: session.user.id },
    orderBy: { createdAt: "desc" },
    include: { target: { select: userBrief } },
  });
  return NextResponse.json(rows.filter((r) => !blockedIds.has(r.targetId)).map((r) => ({ id: r.id, createdAt: r.createdAt, user: r.target })));
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  // 2026-12-12 連続スイープ 2341 #14: parseJsonBody (1MB 上限・413)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const username = String(body.username || "").trim().toLowerCase();
  const userId = typeof body.userId === "string" ? body.userId : null;
  if (!username && !userId) return NextResponse.json({ error: "username か userId が必要です" }, { status: 400 });

  const target = userId
    ? await prisma.user.findUnique({ where: { id: userId }, select: userBrief })
    : await prisma.user.findFirst({ where: { username }, select: userBrief });

  if (!target) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });
  if (target.id === session.user.id) {
    return NextResponse.json({ error: "自分自身は親しい友達に指定できません" }, { status: 400 });
  }

  // ブロック関係がある場合は追加不可
  const blocked = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: session.user.id, blockedId: target.id },
        { blockerId: target.id, blockedId: session.user.id },
      ],
    },
    select: { id: true },
  });
  if (blocked) return NextResponse.json({ error: "この相手は追加できません" }, { status: 403 });

  // 親しい友達は 100 人まで。追加の連打も 1分に30回まで。
  if (isRateLimited(`close-friends:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "追加の回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-11-21 B2 (0741 #10): 100 人上限のチェック→追加のレースを防ぐため、
  // ユーザー単位のアドバイザリロックで直列化してから件数を数え直す。
  const added = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"close-friends:" + session.user.id}))`;
    const alreadyAdded = await tx.closeFriend.findUnique({
      where: { ownerId_targetId: { ownerId: session.user.id, targetId: target.id } },
      select: { id: true },
    });
    if (alreadyAdded) return true;
    const count = await tx.closeFriend.count({ where: { ownerId: session.user.id } });
    if (count >= MAX_CLOSE_FRIENDS) return false;
    await tx.closeFriend.create({ data: { ownerId: session.user.id, targetId: target.id } });
    return true;
  });
  if (!added) {
    return NextResponse.json({ error: `親しい友達は${MAX_CLOSE_FRIENDS}人までです` }, { status: 400 });
  }

  return NextResponse.json({ ok: true, user: target });
}
