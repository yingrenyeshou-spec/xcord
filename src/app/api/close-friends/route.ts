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
import { lockBlockPair, isBlockedPair } from "@/lib/blockPairLock";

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
  // 2026-12-13 連続スイープ 1541 #58: DB 照会の前に試行用レート制限を
  // 付ける (従来は対象解決・ブロック確認の後で、存在しない相手への
  // 試行で DB を叩き放題だった)。新規追加の本制限 (30回/分) は従来通り。
  if (isRateLimited(`close-friends-attempt:${session.user.id}`, 60, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  // 2026-12-12 連続スイープ 2341 #14: parseJsonBody (1MB 上限・413)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  // 1541 #58: 型・長さを検証する (従来は String() 強制で数値や
  // オブジェクトも文字列化され、長さも無制限だった)。
  if (typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  }
  if (body.username !== undefined && (typeof body.username !== "string" || body.username.length > 64)) {
    return NextResponse.json({ error: "username が不正です" }, { status: 400 });
  }
  if (body.userId !== undefined && (typeof body.userId !== "string" || body.userId.length > 64)) {
    return NextResponse.json({ error: "userId が不正です" }, { status: 400 });
  }
  const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
  const userId = typeof body.userId === "string" && body.userId ? body.userId : null;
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
    // 2026-12-13 連続スイープ 1541 #25: ブロック掃除と競合しないよう、
    // block-pair ロック内でブロック関係を再確認してから作る。
    await lockBlockPair(tx, session.user.id, target.id);
    if (await isBlockedPair(tx, session.user.id, target.id)) return "blocked" as const;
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
  if (added === "blocked") {
    return NextResponse.json({ error: "この相手は追加できません" }, { status: 403 });
  }
  if (!added) {
    return NextResponse.json({ error: `親しい友達は${MAX_CLOSE_FRIENDS}人までです` }, { status: 400 });
  }

  return NextResponse.json({ ok: true, user: target });
}
