// B5: 自分宛てのフォロー申請 (pending) 一覧。鍵アカウントの所有者が
// 設定画面から承認・拒否するために使う。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-06 連続スイープ 0741 #11: 他の読み取り系と同じユーザー単位
  // 30回/分のバケットを付ける。ついでに take 上限も付ける (従来は全件返却)。
  if (isRateLimited(`follow-requests:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const { searchParams } = new URL(req.url);
  const cursorParam = searchParams.get("cursor");
  const cursorIdParam = searchParams.get("cursorId") || "";
  const cursorDate = cursorParam && !Number.isNaN(Date.parse(cursorParam)) ? new Date(cursorParam) : null;
  if (cursorParam && Number.isNaN(Date.parse(cursorParam))) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  // 2026-12-13 連続スイープ 2341 #14: cursorId 単独指定は 400。
  if (!cursorParam && cursorIdParam) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }

  // 2026-12-09 連続スイープ 1541 #5: ブロック関係のある申請は DB 側の
  // where で除外する。従来は take: 100 の後でフィルタしていたため、
  // ブロック済み申請が先頭 100 件に混ざると表示が 100 件未満になり、
  // 101 件目以降の申請に到達できなかった。自分のブロック関係者 id を
  // 先に集め、requesterId の notIn で絞る。
  const meId = session.user.id;
  // 2026-12-13 連続スイープ 2341 #14: 除外集合の取得失敗を
  // 空集合で握りつぶさない (fail-open でブロック／ミュート相手の
  // 申請が一覧に出た)。失敗はエラー応答にする。
  const blocks = await prisma.block.findMany({
    where: { OR: [{ blockerId: meId }, { blockedId: meId }] },
    select: { blockerId: true, blockedId: true },
  });
  const blockedIds = Array.from(
    new Set(blocks.map((b) => (b.blockerId === meId ? b.blockedId : b.blockerId)))
  );
  // 2026-12-12 連続スイープ 2341 #20: ミュートした相手の申請も一覧に
  // 出さない (ブロックのみ除外されていた)。
  const mutes = await prisma.mute.findMany({
    where: { muterId: meId },
    select: { mutedId: true },
  });
  const excludedIds = Array.from(new Set([...blockedIds, ...mutes.map((m) => m.mutedId)]));
  const where: any = {
    targetId: meId,
    status: "pending",
    ...(excludedIds.length > 0 ? { requesterId: { notIn: excludedIds } } : {}),
  };
  const total = await prisma.followRequest.count({ where });
  const cursorWhere = cursorDate
    ? cursorIdParam
      ? { OR: [{ createdAt: { lt: cursorDate } }, { createdAt: cursorDate, id: { lt: cursorIdParam } }] }
      : { createdAt: { lt: cursorDate } }
    : {};
  const requests = await prisma.followRequest.findMany({
    where: { ...where, ...cursorWhere },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 101,
    include: {
      requester: {
        select: { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true },
      },
    },
  });
  const hasMore = requests.length > 100;
  const items = requests.slice(0, 100);
  const last = hasMore ? items[items.length - 1] : null;
  return NextResponse.json({
    items,
    hasMore,
    nextCursor: hasMore && last ? new Date(last.createdAt).toISOString() : null,
    nextCursorId: hasMore ? last?.id ?? null : null,
    total,
  });
}
